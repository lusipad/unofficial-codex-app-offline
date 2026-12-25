#!/usr/bin/env node

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import modelCatalogCompat from "./desktop-patches/model-catalog-compat.cjs";

const execFileAsync = promisify(execFile);
const {
  ASTRA_MODEL_SLUG,
  makeAstraCatalogModelVisible,
} = modelCatalogCompat;

const OPENAI_CATALOG_URL =
  "https://raw.githubusercontent.com/openai/codex/rust-v{version}/codex-rs/models-manager/models.json";
// The latest catalog is read from a pinned `main` commit (resolved per build
// and recorded in the result) so a build is reproducible from its metadata.
const OPENAI_REPO_URL = "https://github.com/openai/codex";
const OPENAI_COMMIT_CATALOG_URL =
  "https://raw.githubusercontent.com/openai/codex/{commit}/codex-rs/models-manager/models.json";
const DEEPSEEK_SETUP_URL =
  "https://cdn.deepseek.com/api-docs/codex-deepseek-setup-en.ps1";
const ASTRA_CATALOG_SHA256 =
  "d1d24c2cbcf0c5d489b27eb622d6487a4731dc6909cd9af30e9321f7b8a51f54";
// The versioned rust-v<cli> catalog stays the source of truth for every model
// it contains. Models that only exist on `main` are backfilled when they are
// listed, API-supported and declare a minimal_client_version the bundled CLI
// satisfies, so new models (GPT-6.3-Astra landed after rust-v0.177.1) ship
// without a code change. These slugs must be present after the merge either
// way, so a model can never silently drop out of the published catalog.
const REQUIRED_LATEST_SLUGS = Object.freeze(["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra"]);
const DEEPSEEK_CATALOG_SHA256 =
  "a152c463c488b77098baa612266ce803d39c9f83d19d25788855328fcffb5c12";

const GPT_56_SLUGS = ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"];
const GPT_56_UPSTREAM_MULTI_AGENT_VERSIONS = Object.freeze({
  "gpt-5.6-sol": "v2",
  "gpt-5.6-terra": "v2",
  "gpt-5.6-luna": "v1",
});
// GPT-6 Sol / Luna ship with the same Codex-backend-only request shape as
// GPT-5.6, so custom providers need the same temporary override.
const GPT_6_SLUGS = ["gpt-6-sol", "gpt-6-luna"];
const GPT_6_UPSTREAM_MULTI_AGENT_VERSIONS = Object.freeze({
  "gpt-6-sol": "v2",
  "gpt-6-luna": "v2",
});
const CUSTOM_PROVIDER_MODEL_VERSIONS = Object.freeze({
  [ASTRA_MODEL_SLUG]: "v2",
  "gpt-6.3-astra": "v2",
  "gpt-6.2-sol": "v2",
  "gpt-6.2-astra": "v2",
  ...GPT_56_UPSTREAM_MULTI_AGENT_VERSIONS,
  ...GPT_6_UPSTREAM_MULTI_AGENT_VERSIONS,
});
// DeepSeek folded the separate vision variant into deepseek-flash: upstream
// renamed deepseek-v4-flash and dropped deepseek-v4-flash-vision-exp, and its
// setup script cleans the old slugs out of existing configs.
const DEEPSEEK_SLUGS = ["deepseek-flash", "deepseek-v4-pro"];
const DEEPSEEK_VISION_SLUG = "deepseek-flash";
// Reviewed upstream capabilities, asserted per model so a later flip is caught
// instead of being averaged away by a blanket "must be true".
const DEEPSEEK_EXPECTED_CAPABILITIES = Object.freeze({
  "deepseek-flash": Object.freeze({
    supports_search_tool: true,
    web_search_tool_type: "text",
    use_responses_lite: false,
  }),
  "deepseek-v4-pro": Object.freeze({
    supports_search_tool: false,
    web_search_tool_type: "text",
    use_responses_lite: false,
  }),
});
const OPENAI_CUSTOM_PROVIDER_PATCH = Object.freeze({
  tool_mode: null,
  multi_agent_version: null,
  use_responses_lite: false,
});

function usage() {
  return [
    "Usage:",
    "  node scripts/build-api-model-catalog.mjs --codex-binary <path> --output <path> [--latest-commit <sha>]",
    "  node scripts/build-api-model-catalog.mjs --codex-version <version> --output <path> [--latest-commit <sha>]",
  ].join("\n");
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!["--codex-binary", "--codex-version", "--output", "--latest-commit"].includes(key)) {
      throw new Error(`Unknown argument: ${key}\n${usage()}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${key}\n${usage()}`);
    }
    values[key.slice(2)] = value;
    index += 1;
  }

  if (!values.output) {
    throw new Error(`--output is required\n${usage()}`);
  }
  if (Boolean(values["codex-binary"]) === Boolean(values["codex-version"])) {
    throw new Error(
      `Specify exactly one of --codex-binary or --codex-version\n${usage()}`,
    );
  }
  return values;
}

function normalizeVersion(version) {
  const normalized = String(version).trim().replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(normalized)) {
    throw new Error(`Unsupported Codex version: ${version}`);
  }
  return normalized;
}

export function parseCodexVersion(output) {
  const match = String(output).match(/\bcodex-cli\s+([^\s]+)/);
  if (!match) {
    throw new Error(`Could not parse Codex version from: ${String(output).trim()}`);
  }
  return normalizeVersion(match[1]);
}

async function readCodexVersion(binaryPath) {
  const { stdout, stderr } = await execFileAsync(binaryPath, ["--version"], {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  return parseCodexVersion(`${stdout}\n${stderr}`);
}

const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

async function fetchText(url, label) {
  const maxAttempts = 4;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": "codex-app-offline-model-catalog-builder" },
        signal: AbortSignal.timeout(60_000),
      });
      if (response.ok) {
        return response.text();
      }
      lastError = new Error(`${label} download failed: HTTP ${response.status} ${url}`);
      if (!RETRYABLE_HTTP_STATUSES.has(response.status) || attempt === maxAttempts) {
        throw lastError;
      }
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts || (error instanceof Error && /download failed: HTTP /.test(error.message) && !/HTTP (429|502|503|504) /.test(error.message))) {
        throw error;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500 * (2 ** (attempt - 1))));
  }
  throw lastError;
}

function parseCatalog(text, label) {
  let catalog;
  try {
    catalog = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }
  validateCatalog(catalog, label);
  return catalog;
}

function validateCatalog(catalog, label) {
  if (!catalog || typeof catalog !== "object" || !Array.isArray(catalog.models)) {
    throw new Error(`${label} must contain a models array`);
  }

  const slugs = new Set();
  for (const model of catalog.models) {
    if (!model || typeof model !== "object" || typeof model.slug !== "string") {
      throw new Error(`${label} contains a model without a string slug`);
    }
    if (slugs.has(model.slug)) {
      throw new Error(`${label} contains duplicate model slug: ${model.slug}`);
    }
    slugs.add(model.slug);
  }
}

function sortForHash(value) {
  if (Array.isArray(value)) return value.map(sortForHash);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortForHash(value[key])]),
  );
}

export function catalogSha256(catalog) {
  return createHash("sha256")
    .update(JSON.stringify(sortForHash(catalog)))
    .digest("hex");
}

export function extractDeepSeekCatalog(setupScript) {
  const match = String(setupScript).match(
    /^\s*\$ModelsJson\s*=\s*@'\r?\n(?<json>\{[\s\S]*?\})\r?\n'@\s*$/m,
  );
  if (!match?.groups?.json) {
    throw new Error("DeepSeek setup script does not contain the expected ModelsJson block");
  }
  return parseCatalog(match.groups.json, "DeepSeek model catalog");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function parseNumericVersion(value) {
  const raw = String(value).trim().replace(/^v/, "");
  const [base, prerelease = ""] = raw.split("-", 2);
  if (!/^\d+(?:\.\d+)*$/.test(base)) return null;
  return { parts: base.split(".").map((part) => Number.parseInt(part, 10)), prerelease };
}

function compareVersions(left, right) {
  const a = parseNumericVersion(left);
  const b = parseNumericVersion(right);
  if (!a || !b) return null;
  for (let index = 0; index < Math.max(a.parts.length, b.parts.length); index += 1) {
    const diff = (a.parts[index] ?? 0) - (b.parts[index] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (a.prerelease === b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;
  return a.prerelease < b.prerelease ? -1 : 1;
}

export function isBackfillableLatestModel(model, codexVersion) {
  if (model?.visibility !== "list" || model.supported_in_api !== true) return false;
  if (model.minimal_client_version == null || codexVersion == null) return true;
  const cmp = compareVersions(model.minimal_client_version, codexVersion);
  return cmp !== null && cmp <= 0;
}

export function mergeModelCatalogs(
  openAiCatalog,
  deepSeekCatalog,
  astraModel = null,
  latestModels = [],
  { codexVersion = null } = {},
) {
  validateCatalog(openAiCatalog, "OpenAI model catalog");
  validateCatalog(deepSeekCatalog, "DeepSeek model catalog");

  const merged = clone(openAiCatalog);
  const modelsBySlug = new Map(merged.models.map((model) => [model.slug, model]));

  if (!modelsBySlug.has(ASTRA_MODEL_SLUG)) {
    if (!astraModel || astraModel.slug !== ASTRA_MODEL_SLUG) {
      throw new Error(
        `Astra model catalog is missing required model: ${ASTRA_MODEL_SLUG}`,
      );
    }
    const visibleAstra = makeAstraCatalogModelVisible(clone(astraModel));
    merged.models.unshift(visibleAstra);
    modelsBySlug.set(ASTRA_MODEL_SLUG, visibleAstra);
  } else {
    const visibleAstra = makeAstraCatalogModelVisible(
      modelsBySlug.get(ASTRA_MODEL_SLUG),
    );
    if (visibleAstra !== modelsBySlug.get(ASTRA_MODEL_SLUG)) {
      const astraIndex = merged.models.findIndex(
        (model) => model.slug === ASTRA_MODEL_SLUG,
      );
      merged.models[astraIndex] = visibleAstra;
      modelsBySlug.set(ASTRA_MODEL_SLUG, visibleAstra);
    }
  }

  const addedLatestModels = [];
  for (const candidate of latestModels) {
    if (modelsBySlug.has(candidate.slug) || !isBackfillableLatestModel(candidate, codexVersion)) {
      continue;
    }
    const model = clone(candidate);
    addedLatestModels.push(model);
    modelsBySlug.set(model.slug, model);
  }
  merged.models.unshift(...addedLatestModels);

  for (const slug of REQUIRED_LATEST_SLUGS) {
    const model = modelsBySlug.get(slug);
    if (!model) {
      throw new Error(`OpenAI model catalog is missing required model: ${slug}`);
    }
    if (model.visibility !== "list" || model.supported_in_api !== true) {
      throw new Error(`${slug} must be visible and supported in the API`);
    }
  }

  const strictlyPatchedSlugs = [ASTRA_MODEL_SLUG, ...REQUIRED_LATEST_SLUGS, ...GPT_56_SLUGS, ...GPT_6_SLUGS];
  for (const slug of strictlyPatchedSlugs) {
    const model = modelsBySlug.get(slug);
    if (!model) {
      throw new Error(`OpenAI model catalog is missing required model: ${slug}`);
    }
    if (model.supports_search_tool !== true || !model.web_search_tool_type) {
      throw new Error(`${slug} no longer advertises native web search; review the patch`);
    }
    if (
      model.tool_mode !== "code_mode_only" ||
      model.multi_agent_version !== CUSTOM_PROVIDER_MODEL_VERSIONS[slug] ||
      model.use_responses_lite !== true
    ) {
      throw new Error(`${slug} compatibility fields changed upstream; review the temporary patch`);
    }
    Object.assign(model, OPENAI_CUSTOM_PROVIDER_PATCH);
  }
  // Backfilled models outside the strictly reviewed list get the same
  // custom-provider workaround when they use the Codex-backend-only shape;
  // any other tool shape is new and stops the build for review.
  for (const model of addedLatestModels) {
    if (strictlyPatchedSlugs.includes(model.slug)) continue;
    if (
      model.tool_mode == null &&
      model.multi_agent_version == null &&
      model.use_responses_lite !== true
    ) {
      continue;
    }
    if (
      model.tool_mode !== "code_mode_only" ||
      typeof model.multi_agent_version !== "string" ||
      model.use_responses_lite !== true
    ) {
      throw new Error(`${model.slug} uses an unreviewed tool shape; review before backfilling it`);
    }
    Object.assign(model, OPENAI_CUSTOM_PROVIDER_PATCH);
  }

  const deepSeekModels = new Map(
    deepSeekCatalog.models.map((model) => [model.slug, clone(model)]),
  );
  for (const slug of DEEPSEEK_SLUGS) {
    const model = deepSeekModels.get(slug);
    if (!model) {
      throw new Error(`DeepSeek model catalog is missing required model: ${slug}`);
    }
    const expected = DEEPSEEK_EXPECTED_CAPABILITIES[slug];
    if (
      !expected ||
      model.supports_search_tool !== expected.supports_search_tool ||
      model.web_search_tool_type !== expected.web_search_tool_type ||
      model.use_responses_lite !== expected.use_responses_lite
    ) {
      throw new Error(`${slug} capability fields changed upstream; review before publishing`);
    }
    if (slug === DEEPSEEK_VISION_SLUG) {
      if (
        !Array.isArray(model.input_modalities) ||
        !model.input_modalities.includes("image") ||
        model.supports_image_detail_original !== true
      ) {
        throw new Error(
          `${slug} image capability fields changed upstream; review before publishing`,
        );
      }
    }
  }

  for (const model of deepSeekCatalog.models) {
    if (modelsBySlug.has(model.slug)) {
      throw new Error(
        `OpenAI catalog now contains ${model.slug}; remove the manual DeepSeek merge`,
      );
    }
    merged.models.push(clone(model));
    modelsBySlug.set(model.slug, model);
  }

  validateCatalog(merged, "Merged API model catalog");
  return merged;
}

async function resolveOpenAiMainCommit() {
  const { stdout } = await execFileAsync(
    "git",
    ["ls-remote", OPENAI_REPO_URL, "refs/heads/main"],
    { encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  const commit = stdout.trim().split(/\s+/)[0];
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) {
    throw new Error(`Could not resolve ${OPENAI_REPO_URL} main commit: ${stdout.trim()}`);
  }
  return commit;
}

export async function buildApiModelCatalog({
  codexVersion,
  outputPath,
  latestCommit = null,
  resolveLatestCommit = resolveOpenAiMainCommit,
}) {
  const version = normalizeVersion(codexVersion);
  const openAiUrl = OPENAI_CATALOG_URL.replace("{version}", version);
  const resolvedLatestCommit = latestCommit ?? (await resolveLatestCommit());
  if (!/^[0-9a-f]{40}$/i.test(resolvedLatestCommit ?? "")) {
    throw new Error(`Invalid OpenAI catalog commit: ${resolvedLatestCommit}`);
  }
  const latestUrl = OPENAI_COMMIT_CATALOG_URL.replace("{commit}", resolvedLatestCommit);
  const [openAiText, latestText, deepSeekSetupScript] = await Promise.all([
    fetchText(openAiUrl, "OpenAI model catalog"),
    fetchText(latestUrl, "Latest OpenAI model catalog"),
    fetchText(DEEPSEEK_SETUP_URL, "DeepSeek setup script"),
  ]);

  const openAiCatalog = parseCatalog(openAiText, "OpenAI model catalog");
  const latestOpenAiCatalog = parseCatalog(latestText, "Latest OpenAI model catalog");
  const deepSeekCatalog = extractDeepSeekCatalog(deepSeekSetupScript);
  let astraModel = openAiCatalog.models.find(
    (model) => model.slug === ASTRA_MODEL_SLUG,
  );
  let astraHash = null;
  if (!astraModel) {
    astraModel = latestOpenAiCatalog.models.find(
      (model) => model.slug === ASTRA_MODEL_SLUG,
    );
    if (!astraModel) {
      throw new Error(
        `Latest OpenAI model catalog is missing required model: ${ASTRA_MODEL_SLUG}`,
      );
    }
    astraHash = catalogSha256({ models: [astraModel] });
    if (astraHash !== ASTRA_CATALOG_SHA256) {
      throw new Error(
        `OpenAI Astra model changed (${astraHash}); review it and update the pinned hash`,
      );
    }
  }
  const deepSeekHash = catalogSha256(deepSeekCatalog);
  if (deepSeekHash !== DEEPSEEK_CATALOG_SHA256) {
    throw new Error(
      `DeepSeek model catalog changed (${deepSeekHash}); review it and update the pinned hash`,
    );
  }

  const versionedSlugs = new Set(openAiCatalog.models.map((model) => model.slug));
  const merged = mergeModelCatalogs(
    openAiCatalog,
    deepSeekCatalog,
    astraModel,
    latestOpenAiCatalog.models,
    { codexVersion: version },
  );
  const backfilledSlugs = merged.models
    .map((model) => model.slug)
    .filter((slug) =>
      !versionedSlugs.has(slug) &&
      latestOpenAiCatalog.models.some((model) => model.slug === slug));
  const skippedLatestSlugs = latestOpenAiCatalog.models
    .map((model) => model.slug)
    .filter((slug) => !versionedSlugs.has(slug) && !backfilledSlugs.includes(slug));
  const resolvedOutput = path.resolve(outputPath);
  await mkdir(path.dirname(resolvedOutput), { recursive: true });
  await writeFile(resolvedOutput, `${JSON.stringify(merged, null, 2)}\n`, "utf8");

  return {
    codexVersion: version,
    astraCatalogSha256: astraHash,
    astraCatalogUrl: astraHash ? latestUrl : openAiUrl,
    deepSeekCatalogSha256: deepSeekHash,
    modelCount: merged.models.length,
    openAiCatalogUrl: openAiUrl,
    latestCatalogCommit: resolvedLatestCommit,
    latestCatalogUrl: latestUrl,
    backfilledSlugs,
    skippedLatestSlugs,
    deepSeekSetupUrl: DEEPSEEK_SETUP_URL,
    outputPath: resolvedOutput,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const codexVersion = args["codex-version"]
    ? normalizeVersion(args["codex-version"])
    : await readCodexVersion(path.resolve(args["codex-binary"]));
  const result = await buildApiModelCatalog({
    codexVersion,
    outputPath: args.output,
    latestCommit: args["latest-commit"] ?? null,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

const isMain = process.argv[1]
  ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;

if (isMain) {
  main().catch((error) => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
}

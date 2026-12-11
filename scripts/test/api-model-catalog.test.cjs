"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const modulePromise = import(
  pathToFileURL(path.resolve(__dirname, "../build-api-model-catalog.mjs"))
);

const REVIEWED_LATEST_SLUGS = ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra"];

function openAiModel(slug, multiAgentVersion = "v2") {
  return {
    slug,
    display_name: slug,
    visibility: "list",
    supported_in_api: true,
    supports_search_tool: true,
    web_search_tool_type: "text_and_image",
    tool_mode: "code_mode_only",
    multi_agent_version: multiAgentVersion,
    use_responses_lite: true,
  };
}

function deepSeekModel(slug) {
  const model = {
    slug,
    display_name: slug,
    // Upstream turned the search tool off for v4-pro while keeping it on flash.
    supports_search_tool: slug !== "deepseek-v4-pro",
    web_search_tool_type: "text",
    tool_mode: null,
    multi_agent_version: "v2",
    use_responses_lite: false,
  };
  if (slug === "deepseek-flash") {
    model.input_modalities = ["text", "image"];
    model.supports_image_detail_original = true;
  }
  return model;
}

function astraModel() {
  return {
    ...openAiModel("gpt-6-astra"),
    display_name: "GPT-6-Astra",
    description: "Our most capable model for complex, demanding work.",
    visibility: "hide",
    minimal_client_version: "0.153.0",
  };
}

function fixtures() {
  return {
    openAi: {
      models: [
        { slug: "gpt-5.5", display_name: "GPT-5.5" },
        openAiModel("gpt-6.3-astra"),
        openAiModel("gpt-6.2-sol"),
        openAiModel("gpt-6.2-astra"),
        openAiModel("gpt-5.6-sol"),
        openAiModel("gpt-5.6-terra"),
        openAiModel("gpt-5.6-luna", "v1"),
        openAiModel("gpt-6-sol"),
        openAiModel("gpt-6-luna"),
      ],
    },
    astra: astraModel(),
    deepSeek: {
      models: [
        deepSeekModel("deepseek-flash"),
        deepSeekModel("deepseek-v4-pro"),
      ],
    },
  };
}

test("merges Astra and DeepSeek entries and applies the OpenAI provider workaround", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  const { openAi, astra, deepSeek } = fixtures();
  const merged = mergeModelCatalogs(openAi, deepSeek, astra);
  const expected = structuredClone(openAi);
  expected.models.unshift(structuredClone(astra));
  for (const slug of [
    "gpt-6-astra",
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.6-luna",
    "gpt-6-sol",
    "gpt-6-luna",
  ]) {
    Object.assign(
      expected.models.find((model) => model.slug === slug),
      {
        tool_mode: null,
        multi_agent_version: null,
        use_responses_lite: false,
      },
    );
  }
  expected.models[0].visibility = "list";
  expected.models.push(...structuredClone(deepSeek.models));

  assert.deepEqual(merged, expected);

  assert.deepEqual(
    merged.models.map((model) => model.slug),
    [
      "gpt-6-astra",
      "gpt-5.5",
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      "gpt-6.2-astra",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "gpt-6-sol",
      "gpt-6-luna",
      "deepseek-flash",
      "deepseek-v4-pro",
    ],
  );
  assert.equal(merged.models[0].display_name, "GPT-6-Astra");
  assert.equal(merged.models[0].visibility, "list");
  assert.deepEqual(merged.models[1], openAi.models[0]);

  for (const slug of [
    "gpt-6-astra",
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.6-luna",
    "gpt-6-sol",
    "gpt-6-luna",
  ]) {
    const model = merged.models.find((entry) => entry.slug === slug);
    assert.equal(model.tool_mode, null);
    assert.equal(model.multi_agent_version, null);
    assert.equal(model.use_responses_lite, false);
    assert.equal(model.supports_search_tool, true);
    assert.equal(model.web_search_tool_type, "text_and_image");
  }

  assert.equal(astra.tool_mode, "code_mode_only");
  assert.equal(astra.visibility, "hide");
  assert.equal(openAi.models[1].tool_mode, "code_mode_only");
  assert.equal(openAi.models[1].use_responses_lite, true);
});

test("adds the missing 6.2 models from the reviewed fallback without duplicating versioned entries", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  for (const missingSlug of REVIEWED_LATEST_SLUGS) {
    const { openAi, astra, deepSeek } = fixtures();
    const models = openAi.models.filter((model) => REVIEWED_LATEST_SLUGS.includes(model.slug));
    openAi.models = openAi.models.filter((model) => model.slug !== missingSlug);
    const fallback = models.map((model) => model.slug === missingSlug
      ? model
      : { ...model, display_name: "Must not replace versioned model" });

    const merged = mergeModelCatalogs(openAi, deepSeek, astra, fallback);
    for (const model of models) {
      const matches = merged.models.filter((entry) => entry.slug === model.slug);
      assert.equal(matches.length, 1);
      assert.equal(matches[0].display_name, model.display_name);
      assert.equal(matches[0].visibility, "list");
      assert.equal(matches[0].tool_mode, null);
      assert.equal(matches[0].multi_agent_version, null);
      assert.equal(matches[0].use_responses_lite, false);
      assert.equal(model.tool_mode, "code_mode_only");
    }
  }
});

test("adds all reviewed latest models when none is in the versioned catalog", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  const { openAi, astra, deepSeek } = fixtures();
  const fallback = openAi.models.filter((model) => REVIEWED_LATEST_SLUGS.includes(model.slug));
  openAi.models = openAi.models.filter((model) => !REVIEWED_LATEST_SLUGS.includes(model.slug));

  const merged = mergeModelCatalogs(openAi, deepSeek, astra, fallback);
  assert.deepEqual(merged.models.slice(0, 3).map((model) => model.slug), [
    "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra",
  ]);
  assert.ok(fallback.every((model) => model.tool_mode === "code_mode_only"));
});

test("requires each missing 6.2 model rather than silently publishing an incomplete catalog", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  for (const slug of REVIEWED_LATEST_SLUGS) {
    const { openAi, astra, deepSeek } = fixtures();
    openAi.models = openAi.models.filter((model) => model.slug !== slug);
    assert.throws(
      () => mergeModelCatalogs(openAi, deepSeek, astra),
      new RegExp(`missing required model: ${slug.replaceAll(".", "\\.")}`),
    );
  }
});

test("rejects 6.2 entries that are hidden or no longer available for API use", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  for (const slug of REVIEWED_LATEST_SLUGS) {
    for (const [field, value] of [["visibility", "hide"], ["supported_in_api", false]]) {
      const { openAi, astra, deepSeek } = fixtures();
      openAi.models.find((model) => model.slug === slug)[field] = value;
      assert.throws(
        () => mergeModelCatalogs(openAi, deepSeek, astra),
        /must be visible and supported in the API/,
      );
    }
  }
});

test("backfills eligible new models from latest catalog while filtering ineligible ones", async () => {
  const { mergeModelCatalogs, isBackfillableLatestModel } = await modulePromise;
  const { openAi, astra, deepSeek } = fixtures();
  const latestModels = [
    // Eligible new model with Codex-backend tool shape -> backfilled and patched.
    { ...openAiModel("gpt-6.4-astra"), minimal_client_version: "0.177.0" },
    // Eligible standard model (no Codex-backend-only flags) -> backfilled untouched.
    {
      slug: "gpt-6.4-mini",
      display_name: "GPT-6.4-Mini",
      visibility: "list",
      supported_in_api: true,
      minimal_client_version: "0.170.0",
      tool_mode: null,
      multi_agent_version: null,
      use_responses_lite: false,
    },
    // Requires newer CLI -> skipped.
    { ...openAiModel("gpt-7-future"), minimal_client_version: "0.178.0" },
    // Hidden model -> skipped.
    { ...openAiModel("gpt-hidden-exp"), visibility: "hide", minimal_client_version: "0.170.0" },
    // Not supported in API -> skipped.
    { ...openAiModel("gpt-chat-only"), supported_in_api: false, minimal_client_version: "0.170.0" },
    // Unparseable version -> fail closed and skip.
    { ...openAiModel("gpt-bad-ver"), minimal_client_version: "invalid" },
    // Already present in versioned catalog -> must not overwrite versioned metadata.
    { ...openAiModel("gpt-6.2-sol"), display_name: "Changed on main", minimal_client_version: "0.166.0" },
  ];

  assert.equal(isBackfillableLatestModel(latestModels[0], "0.177.1"), true);
  assert.equal(isBackfillableLatestModel(latestModels[2], "0.177.1"), false);
  assert.equal(isBackfillableLatestModel(latestModels[3], "0.177.1"), false);
  assert.equal(isBackfillableLatestModel(latestModels[4], "0.177.1"), false);
  assert.equal(isBackfillableLatestModel(latestModels[5], "0.177.1"), false);
  assert.equal(isBackfillableLatestModel({ ...openAiModel("pre"), minimal_client_version: "0.177.1" }, "0.177.1-alpha.1"), false);

  const merged = mergeModelCatalogs(openAi, deepSeek, astra, latestModels, { codexVersion: "0.177.1" });
  const slugs = merged.models.map((model) => model.slug);
  assert.deepEqual(slugs.slice(0, 2), ["gpt-6.4-astra", "gpt-6.4-mini"]);
  assert.ok(!slugs.includes("gpt-7-future"));
  assert.ok(!slugs.includes("gpt-hidden-exp"));
  assert.ok(!slugs.includes("gpt-chat-only"));
  assert.ok(!slugs.includes("gpt-bad-ver"));

  const patched64 = merged.models.find((model) => model.slug === "gpt-6.4-astra");
  assert.equal(patched64.tool_mode, null);
  assert.equal(patched64.multi_agent_version, null);
  assert.equal(patched64.use_responses_lite, false);

  const standard64 = merged.models.find((model) => model.slug === "gpt-6.4-mini");
  assert.equal(standard64.tool_mode, null);
  assert.equal(standard64.use_responses_lite, false);

  const versioned62 = merged.models.find((model) => model.slug === "gpt-6.2-sol");
  assert.equal(versioned62.display_name, "gpt-6.2-sol");
});

test("rejects an auto-backfilled model with an unreviewed tool shape", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  for (const overrides of [
    { tool_mode: "experimental_mode", multi_agent_version: "v2", use_responses_lite: true },
    { tool_mode: "code_mode_only", multi_agent_version: null, use_responses_lite: true },
    { tool_mode: null, multi_agent_version: "v3", use_responses_lite: false },
  ]) {
    const { openAi, astra, deepSeek } = fixtures();
    const latestModels = [
      { ...openAiModel("gpt-6.4-unknown"), minimal_client_version: "0.177.0", ...overrides },
    ];
    assert.throws(
      () => mergeModelCatalogs(openAi, deepSeek, astra, latestModels, { codexVersion: "0.177.1" }),
      /gpt-6\.4-unknown uses an unreviewed tool shape/,
    );
  }
});

test("pins latest catalog fetch to a 40-char commit SHA instead of floating main", async () => {
  const { buildApiModelCatalog } = await modulePromise;
  const originalFetch = globalThis.fetch;
  const pinnedCommit = "d5532b08a11d1af132be7c9e268511aac65172a8";
  const requestedUrls = [];
  try {
    await assert.rejects(
      () => buildApiModelCatalog({
        codexVersion: "0.177.1",
        outputPath: "unused.json",
        latestCommit: "main",
      }),
      /Invalid OpenAI catalog commit/,
    );

    const { openAi, astra, deepSeek } = fixtures();
    openAi.models.push(astra);
    globalThis.fetch = async (url) => {
      requestedUrls.push(url);
      return {
        ok: true,
        text: async () => url.includes("deepseek.com")
          ? `$ModelsJson = @'\n${JSON.stringify(deepSeek)}\n'@`
          : JSON.stringify(openAi),
      };
    };
    await assert.rejects(
      () => buildApiModelCatalog({
        codexVersion: "0.177.1",
        outputPath: "unused.json",
        resolveLatestCommit: async () => pinnedCommit,
      }),
      /DeepSeek model catalog changed/,
    );
    assert.ok(
      requestedUrls.some((url) => url.includes(`/${pinnedCommit}/codex-rs/models-manager/models.json`)),
      `expected pinned commit URL, got: ${requestedUrls.join(", ")}`,
    );
    assert.ok(
      !requestedUrls.some((url) => url.includes("/main/")),
      `must not fetch floating /main/ URL, got: ${requestedUrls.join(", ")}`,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("extracts the official DeepSeek ModelsJson PowerShell block", async () => {
  const { extractDeepSeekCatalog } = await modulePromise;
  const script = [
    "$ModelsJson = @'",
    JSON.stringify(fixtures().deepSeek, null, 2),
    "'@",
  ].join("\n");

  assert.deepEqual(extractDeepSeekCatalog(script), fixtures().deepSeek);
});

test("rejects an upstream GPT-5.6 / GPT-6 metadata change instead of silently overwriting it", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  for (const slug of ["gpt-5.6-sol", "gpt-6-sol", "gpt-6-luna", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra"]) {
    for (const [field, value] of [
      ["tool_mode", null],
      ["multi_agent_version", null],
      ["use_responses_lite", false],
    ]) {
      const { openAi, astra, deepSeek } = fixtures();
      openAi.models.find((model) => model.slug === slug)[field] = value;
      assert.throws(
        () => mergeModelCatalogs(openAi, deepSeek, astra),
        /compatibility fields changed upstream/,
      );
    }
  }
});

test("rejects a GPT-6 Sol / Luna entry that no longer advertises native web search", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  for (const slug of ["gpt-6-sol", "gpt-6-luna"]) {
    const { openAi, astra, deepSeek } = fixtures();
    openAi.models.find((model) => model.slug === slug).supports_search_tool = false;
    assert.throws(
      () => mergeModelCatalogs(openAi, deepSeek, astra),
      new RegExp(`${slug} no longer advertises native web search`),
    );
  }
});

test("requires an official Astra entry when the versioned catalog does not contain it", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  const { openAi, deepSeek } = fixtures();

  assert.throws(
    () => mergeModelCatalogs(openAi, deepSeek),
    /Astra model catalog is missing required model: gpt-6-astra/,
  );
});

test("rejects duplicate DeepSeek slugs already supplied by OpenAI", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  const { openAi, astra, deepSeek } = fixtures();
  openAi.models.push(deepSeekModel("deepseek-flash"));

  assert.throws(
    () => mergeModelCatalogs(openAi, deepSeek, astra),
    /remove the manual DeepSeek merge/,
  );
});

test("rejects deepseek-flash losing the image input it now carries", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  const { openAi, astra, deepSeek } = fixtures();
  const flash = deepSeek.models.find((model) => model.slug === "deepseek-flash");
  delete flash.input_modalities;
  delete flash.supports_image_detail_original;

  assert.throws(
    () => mergeModelCatalogs(openAi, deepSeek, astra),
    /deepseek-flash image capability fields changed upstream/,
  );
});

test("rejects a DeepSeek model whose search support flips unreviewed", async () => {
  const { mergeModelCatalogs } = await modulePromise;
  const { openAi, astra, deepSeek } = fixtures();
  const pro = deepSeek.models.find((model) => model.slug === "deepseek-v4-pro");
  pro.supports_search_tool = true;

  assert.throws(
    () => mergeModelCatalogs(openAi, deepSeek, astra),
    /deepseek-v4-pro capability fields changed upstream/,
  );
});

test("parses the exact Codex CLI prerelease version", async () => {
  const { parseCodexVersion } = await modulePromise;
  assert.equal(parseCodexVersion("codex-cli 0.147.0-alpha.6.5\n"), "0.147.0-alpha.6.5");
});

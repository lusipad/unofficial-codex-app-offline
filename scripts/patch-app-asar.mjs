#!/usr/bin/env node
/**
 * patch-app-asar.mjs
 *
 * Patches app/resources/app.asar after it has been extracted from the MSIX so
 * that Codex keeps working when it is launched as a standalone exe.
 *
 * Patches applied:
 *
 * 1. Main-entry bootstrap
 *    Prepends three fragments to the main-process entry point: the Windows
 *    Computer Use process environment default (so a direct ChatGPT.exe launch
 *    gets the same runtime features as the provided launchers), a stdout/stderr
 *    guard for closed pipes, and the require() that loads init.cjs for
 *    IPC-level Statsig gate interception.
 *
 *    This used to also set process.windowsStore = true and stub the
 *    electron_browser_msix_updater binding.  Against 26.903.8094.0 the flag has
 *    a single reference, inside Sentry's build_type field, and setting it is
 *    what routed electron.autoUpdater to the unlinked MSIX binding in the first
 *    place; an A/B launch test showed the offline package starts fine without
 *    either.  Both were removed.
 *
 * 1b. Turn off the Windows app-contained core gate
 *    26.915 added codexWindowsAppContainedCore to the bundle's package.json.
 *    While it reads "1" the bootstrap calls the native updater's
 *    getCurrentPackageFamily() before importing the main app; outside MSIX that
 *    throws "The process has no package identity." and the surrounding catch
 *    tears down every window, so the package launches to nothing.  A pristine
 *    26.915 payload reproduces this with zero patches applied.  The offline
 *    package is not an app-contained core build, so the manifest is made to say
 *    so, which also selects the `bundled` core it actually ships.
 *
 * 2. Implement "show-settings" and "open-config-toml" IPC handlers
 *    The Electron build throws "not implemented" for these messages.  We
 *    replace the throw with real handlers: show-settings reloads the window
 *    with the appropriate initialRoute, and open-config-toml opens the TOML
 *    config file in the system editor.  The current Store bundle shape is
 *    matched explicitly; unknown handler layouts fail closed.
 *
 * 3. Fix i18n defaults for offline builds
 *    The settings page defaults enable_i18n to true (so the language selector
 *    is visible), but the i18n provider defaults it to false (so translations
 *    never load) and prefers the IDE locale by default.  Offline desktop
 *    builds should default to the system locale instead.  We unify
 *    enable_i18n to true and switch the locale-source default to SYSTEM.
 *
 * 4-34. Renderer Statsig feature-gate unlocks (settings, automations, pull
 *    requests, scratchpad, slash commands, avatar overlay, artifacts,
 *    memories, dictation, chronicle, remote connections, etc.)
 *    Migrated to init.cjs runtime interception + the generic
 *    patchDirectStatsigGateCalls(..., DESKTOP_ASAR_KNOWN_GATE_IDS) pass. The
 *    per-gate asar needles were removed; each gate id lives in init.cjs
 *    STATSIG_GATE_OVERRIDES. See docs/architecture/plan-b-patch-migration-inventory.md.
 *
 * 35. Enable Fast mode speed selector for offline builds
 *    The "Fast / Standard" speed selector button in the model picker is
 *    gated by build-version-specific availability checks.  Older builds
 *    used a Statsig fast_mode check; newer builds hide the selector when
 *    the model list does not advertise the "fast" speed tier.  We keep the
 *    selector visible so users can switch back to Standard after selecting
 *    Fast.
 *
 * 35b. Enable Show context usage by default for offline builds
 *    The composer context-usage ring is controlled by `showContextWindowUsage`
 *    (key `show-context-window-usage`, which defaults to false upstream) and
 *    the inverted Statsig kill-switch gate `1799487541` (kept false via the
 *    shared denylist).  We flip the schema default to true in both main and
 *    webview bundles so the indicator is enabled out of the box while
 *    remaining toggleable in Settings -> General.
 *
 * 36. Keep bundled browser plugins in the runtime marketplace
 *    Newer builds materialize only plugins whose feature availability checks
 *    are true. In offline/API mode browser feature flags can be false even
 *    though the browser-use and chrome plugins are bundled. We keep those
 *    descriptors available so @chrome is not removed at startup.
 *
 * 37. Enable external Chrome plugin mentions for offline builds
 *    The composer filters @chrome through the renderer-side
 *    browser_use_external availability check. In offline/API mode the online
 *    gate can be false even after the bundled Chrome plugin and native host
 *    are installed, so we bypass that renderer gate.
 *
 * 38-39. External agent config import & Plugins nav (API-key/offline)
 *    Renderer gates migrated to init.cjs; the per-gate asar needles were
 *    removed. verify-offline-package.ps1 keeps a dormant conditional tripwire
 *    (plugins-api-key-nav/route, codex-mobile-auth-relogin) that fails the
 *    build only if a future upstream bundle reintroduces the gated branch,
 *    signalling a rewrite against the new seam is due.
 *
 * 40. Keep offline runtime plugins in the materialized marketplace
 *    The desktop runtime copies only enabled bundled plugin descriptors into
 *    ~/.codex/.tmp/bundled-marketplaces/openai-bundled.  Office artifact
 *    plugins are injected into the bundled marketplace during packaging, so
 *    preserve those local entries even though the upstream app does not ship
 *    desktop feature descriptors for them.
 *
 * 41. Enable node_repl config for offline Computer Use
 *    Newer desktop builds synthesize Browser Use / Computer Use MCP config
 *    with features.js_repl disabled by default. Offline Windows builds need
 *    that flag enabled so the bundled Computer Use skill can call its
 *    official JavaScript entry point. The app's feature-default merge path
 *    must also preserve mcp_servers.* config keys instead of prefixing them
 *    as features.
 *
 * 8. Normalize Windows automation cwd paths
 *    The packaged Automations UI can persist selected project paths in
 *    `\\?\C:\...` form on Windows.  Automation execution later compares that
 *    string against per-project config entries that use normal drive-letter
 *    paths, so approvals/sandbox settings fail to match and runs fall back to
 *    the wrong permissions.  We normalize those paths during execution, and
 *    strip the namespace prefix when the automation dialog saves selections.
 *
 * 9. Force offline Windows app-server launches onto the unelevated sandbox
 *    backend
 *    The packaged Windows build still reads the user's local ~/.codex
 *    config.toml, but `windows.sandbox = "elevated"` fails during the helper
 *    ACL refresh step for portable/offline runs.  We keep using the user's
 *    config and only inject a CLI override for the desktop app's internal
 *    `codex app-server` launch.
 *
 * Patch hardening principles (follow these when adding a patch — they exist so
 * an upstream bundle change fails the build instead of silently shipping a
 * broken package):
 *
 *   - Required vs optional. If a patch's absence breaks launch or a core
 *     feature, report a miss with failRequiredPatch() so the build fails before
 *     repacking; peripheral patches (diagnostics, resilience, user-state
 *     migrations, non-core plugins) use warn(). A drift summary of both is
 *     printed each run.
 *   - Prefer stable interface boundaries over minified needles. Intercept at a
 *     durable seam — e.g. process._linkedBinding for the MSIX updater stub, or
 *     init.cjs IPC interception for Statsig gates — instead of string-replacing
 *     compiled tokens, which churn on every upstream build. This is the single
 *     most effective way to reduce per-release patch breakage.
 *   - When a needle is unavoidable, anchor on stable text (API names, error
 *     strings, gate IDs) rather than minified variable names.
 *   - Single shape. Keep only the shape used by the current Store payload. When
 *     an upstream bundle changes, the patch fails closed and is rewritten
 *     against the new shape — never extended with an additional variant. Each
 *     extra variant is one more chance to match the wrong site silently, and
 *     the names rot: against 26.903.8094.0 the constants called CURRENT were
 *     dead while the ones called LEGACY were live.
 *   - Every required patch needs a matching assertion in
 *     verify-offline-package.ps1 (marker or behaviour) so a silent miss in this
 *     script is still caught downstream.
 *
 * Usage:
 *   node scripts/patch-app-asar.mjs --app-dir <path-to-app-dir>
 *
 * <path-to-app-dir> is the directory that contains ChatGPT.exe (i.e. the "app"
 * subdirectory of the extracted source package).  The script expects to find
 * resources/app.asar inside it.
 *
 * Exit codes:
 *   0  Patch applied (or already applied, idempotent).
 *   1  Fatal error — asar not found, parse failure, or a required patch did not
 *      apply (the upstream bundle structure likely changed).
 */

import { createRequire } from 'module';
import { parseArgs } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { assertGateOverrideSync } from './check-gate-override-sync.mjs';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');
const {
  DESKTOP_ASAR_PATCH_MARKERS,
  DESKTOP_ASAR_KNOWN_GATE_IDS,
  DESKTOP_BROWSER_USE_CAPABILITY_KEYS,
  FAST_MODE_CONTRACT,
  DESKTOP_GATE_DENYLIST,
} = require('../web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs');
const {
  WEBVIEW_ASAR_RESOURCE_FILE,
  computeAsarHeaderHash,
  updateEmbeddedAsarIntegrityResource,
} = require('./asar-integrity-resource.cjs');

const DESKTOP_ASAR_PATCH_MARKER_SET = new Set(DESKTOP_ASAR_PATCH_MARKERS);

// The Electron binary the MSIX manifest declares as its entry point.
const MAIN_EXECUTABLE_NAME = 'ChatGPT.exe';

function contractPatchMarker(marker) {
  if (!DESKTOP_ASAR_PATCH_MARKER_SET.has(marker)) {
    throw new Error(`Patch marker is not declared in capabilityContractData.cjs: ${marker}`);
  }
  return marker;
}

function minifiedTrueProperties(keys) {
  return keys.map(key => `${key}:!0`).join(',');
}

const DESKTOP_BROWSER_USE_CAPABILITY_PATCH_FIELDS =
  minifiedTrueProperties(DESKTOP_BROWSER_USE_CAPABILITY_KEYS);

// ── CLI args ─────────────────────────────────────────────────────────────────

const { values: args } = parseArgs({
  options: {
    'app-dir': { type: 'string' },
  },
  strict: false,
});

const appDir = args['app-dir'];
if (!appDir) {
  console.error('Usage: node patch-app-asar.mjs --app-dir <path>');
  process.exit(1);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function log(msg) {
  console.log(`[patch-app-asar] ${msg}`);
}

// Optional patch misses are collected as well as printed so the end-of-run
// summary makes version drift visible: an optional needle failing today often
// foreshadows a required one failing on the next upstream bundle.
const optionalPatchWarnings = [];

function warn(msg) {
  optionalPatchWarnings.push(msg);
  console.warn(`[patch-app-asar] WARNING: ${msg}`);
}

// Required vs optional patch failures.
//
// A patch is "required" when its absence breaks core usability — launch, the
// settings page, Computer Use, or the bundled browser plugins. Those must fail
// the build instead of silently shipping a broken package. Optional patches
// (diagnostics, edge-case resilience, legacy migrations, non-core plugins) keep
// using warn(): their absence degrades a peripheral feature but the package
// still launches and works.
//
// Required failures are collected rather than thrown immediately so a single
// run surfaces every failure at once (an upstream restructure usually breaks
// several needles together); assertRequiredPatchesApplied() fails the build
// before the asar is repacked.
const requiredPatchFailures = [];

function failRequiredPatch(msg) {
  requiredPatchFailures.push(msg);
  console.error(`[patch-app-asar] REQUIRED PATCH FAILED: ${msg}`);
}

function assertRequiredPatchesApplied() {
  if (requiredPatchFailures.length === 0) {
    return;
  }
  throw new Error(
    `${requiredPatchFailures.length} required offline patch(es) failed to apply — ` +
    'the upstream bundle structure likely changed. Refusing to ship a ' +
    'crash-or-broken package:\n' +
    requiredPatchFailures.map((m) => `  - ${m}`).join('\n'),
  );
}

// Print a drift summary so CI surfaces how many patches missed this run, even
// when the build is allowed to proceed.
function logPatchDriftSummary() {
  const required = requiredPatchFailures.length;
  const optional = optionalPatchWarnings.length;
  if (required === 0 && optional === 0) {
    log('Patch drift summary: all patches applied or already correct.');
    return;
  }
  log(
    `Patch drift summary: ${required} required miss(es), ${optional} optional miss(es). ` +
    'Optional misses degrade peripheral features but do not block the build:',
  );
  for (const m of optionalPatchWarnings) {
    log(`  - [optional] ${m}`);
  }
  for (const m of requiredPatchFailures) {
    log(`  - [required] ${m}`);
  }
}

/** Return the main-process entry file listed in an asar's package.json. */
function resolveMainEntry(extractDir) {
  const pkgPath = path.join(extractDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const main = pkg.main || 'index.js';
  const candidates = [
    path.join(extractDir, main),
    path.join(extractDir, main.replace(/\.js$/, ''), 'index.js'),
  ];
  return candidates.find(fs.existsSync) ?? null;
}

// ── Windows app-contained core gate ──────────────────────────────────────────
//
// 26.915 added `codexWindowsAppContainedCore` to the bundle's package.json.
// While it reads "1" the main-process bootstrap enters an MSIX-only branch
// that calls the native updater's getCurrentPackageFamily() *before* importing
// the main app. Outside an MSIX container that native call throws "The process
// has no package identity."; the optional chain in front of it only guards a
// missing addon, not a throwing one, so the surrounding catch tears down every
// window and the app never starts. A pristine 26.915 payload reproduces this
// with zero offline patches applied.
//
// The offline package genuinely is not an app-contained core build: it has no
// package identity and ships its own bundled core. Declaring that in the very
// manifest the gate reads is the honest fix, and it also keeps the runtime on
// the `bundled` core-selection path it actually ships. The field name is a
// stable semantic anchor, so this survives bundle re-minification.
const WINDOWS_APP_CONTAINED_CORE_FIELD = 'codexWindowsAppContainedCore';

function disableWindowsAppContainedCore(manifestText) {
  const manifest = JSON.parse(manifestText);
  const current = manifest[WINDOWS_APP_CONTAINED_CORE_FIELD];

  if (current === undefined) {
    return { status: 'missing', text: manifestText };
  }
  if (current === '0') {
    return { status: 'already-correct', text: manifestText };
  }
  if (current !== '1') {
    return { status: 'unexpected', text: manifestText, current };
  }

  manifest[WINDOWS_APP_CONTAINED_CORE_FIELD] = '0';
  return { status: 'patched', text: `${JSON.stringify(manifest, null, 2)}\n` };
}
// ── End windows app-contained core ──

const COMPUTER_USE_ENV_DEFAULT =
  'if(process.env.CODEX_ELECTRON_ENABLE_WINDOWS_COMPUTER_USE==null){' +
    'process.env.CODEX_ELECTRON_ENABLE_WINDOWS_COMPUTER_USE="1"' +
  '}\n';
// Suppress closed-pipe errors on stdout/stderr that surface as uncaught
// exceptions when the Electron app writes to a console pipe that has
// already been closed (e.g. the CMD window that launched Codex exits
// before the renderer finishes its cleanup logging). Node can report
// these either synchronously from write() or asynchronously via "error".
const STDIO_WRITE_ERROR_GUARD_MARKER =
  '/*codex-offline:stdio-write-error-guard-v2*/';
const EPIPE_GUARD =
  STDIO_WRITE_ERROR_GUARD_MARKER +
  'function _epipeGuard(s){' +
    'var ow=s.write;' +
    's.on("error",function(e){' +
      'if(e.code!=="EPIPE"&&e.code!=="EOF")throw e' +
    '});' +
    's.write=function(){' +
      'try{return ow.apply(s,arguments)}' +
      'catch(e){if(e.code!=="EPIPE"&&e.code!=="EOF")throw e}' +
    '}' +
  '}' +
  '_epipeGuard(process.stdout);_epipeGuard(process.stderr);\n';
// Bootstrap snippet injected at the top of the main-process entry point.
// Includes a directory-walking require() that loads init.cjs from ../../patches/
// (relative to the asar entry) for IPC-level Statsig gate interception.
const PATCH_BOOTSTRAP_REQUIRE =
  'try{' +
    'var _codexOfflineD=__dirname,_codexOfflineP=require("path"),_codexOfflineF=require("fs");' +
    'for(var _codexOfflineI=0;_codexOfflineI<10;_codexOfflineI++){' +
      'var _codexOfflineC=_codexOfflineP.join(_codexOfflineD,"patches","init.cjs");' +
      'if(_codexOfflineF.existsSync(_codexOfflineC)){require(_codexOfflineC);break}' +
      'var _codexOfflineParent=_codexOfflineP.dirname(_codexOfflineD);' +
      'if(_codexOfflineParent===_codexOfflineD)break;' +
      '_codexOfflineD=_codexOfflineParent' +
    '}' +
  '}catch(_codexOfflineE){}' +
  '\n';
const PATCH_SNIPPET = `${COMPUTER_USE_ENV_DEFAULT}${EPIPE_GUARD}${PATCH_BOOTSTRAP_REQUIRE}`;

/**
 * Refuse to run against an asar that this script has patched before.
 *
 * Every patch keeps exactly one shape and has no re-patch path, so a second
 * pass would either double-apply a prepended snippet or silently skip work.
 * Failing here turns a confusing downstream symptom into a named cause.
 */
function assertPristineAsar(asarPath) {
  const contents = fs.readFileSync(asarPath);
  if (contents.includes('codex-offline:', 0, 'utf8')) {
    throw new Error(
      `${asarPath} already contains codex-offline patch markers. This patcher ` +
      'only accepts an unpatched Store payload; re-extract the source bundle.',
    );
  }
}

/** Prepend the patch snippet to a JS file. */
function patchFile(filePath) {
  const original = fs.readFileSync(filePath, 'utf8');
  fs.writeFileSync(filePath, PATCH_SNIPPET + original, 'utf8');
}

function patchWorktreeHeadRefResolver(content, patchMarker) {
  if (content.includes(patchMarker)) {
    return { content, alreadyCorrect: true, patched: false, count: 0 };
  }

  // 26.825 added an upstream HEAD/@ fast path before the existing local and
  // remote branch resolution; 26.1111 added a non-string branch guard before HEAD/@;
  // 26.1201 passes "full" to the upstream-ref lookup and compares against the full
  // ref directly; 26.1215 destructures {commit} in the non-string guard and retries
  // on watchScopedGitReadGeneration changes. Match the complete stable prefix and
  // beginning of that resolver.
  const resolverRe =
    /async function (?<resolver>[A-Za-z_$][\w$]*)\((?<repository>[A-Za-z_$][\w$]*),(?<branch>[A-Za-z_$][\w$]*),(?<signal>[A-Za-z_$][\w$]*)\)\{(?=(?:var [A-Za-z_$][\w$]*;)?(?:if\((?:typeof \k<branch>!==?[`"]string[`"]|[`"]string[`"]!==?typeof \k<branch>)\)\{let [A-Za-z_$][\w$]*=await [A-Za-z_$][\w$]*\(\k<repository>\);(?:return (?:null!=[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*!=null)\?\{ref:await [A-Za-z_$][\w$]*\([^)]*\)\}:|if\((?:null!=[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*!=null)\)\{let\{commit:[A-Za-z_$][\w$]*\}=await [A-Za-z_$][\w$]*\([^)]*\);return\{ref:[A-Za-z_$][\w$]*\}\}return)\(await [A-Za-z_$][\w$]*\(\k<repository>\)\)\.length>0\?null:\k<resolver>\(\k<repository>,\k<branch>\.fetchRemoteDefault,\k<signal>\)\})?if\((?:\k<branch>===(?:`HEAD`|"HEAD")\|\|\k<branch>===(?:`@`|"@")|(?:"HEAD"|`HEAD`)===\k<branch>\|\|(?:"@"|`@`)===\k<branch>)\)return await [A-Za-z_$][\w$]*\(\k<repository>,`\$\{\k<branch>\}\^\{commit\}`,(?:\k<signal>|arguments\[2\])\)==null\?null:\{ref:\k<branch>\};let [\s\S]{0,120}?=await [A-Za-z_$][\w$]*\(\k<repository>,\k<branch>,\k<signal>(?:,[`"]full[`"])?\);if\((?:null!=[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*!=null)\)\{(?:let [A-Za-z_$][\w$]*=`refs\/remotes\/\$\{[A-Za-z_$][\w$]*\}`|let (?:[A-Za-z_$][\w$]*=[A-Za-z_$][\w$]*\?\?\k<branch>,)?[A-Za-z_$][\w$]*=await [A-Za-z_$][\w$]*\(\k<repository>,[A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*,\k<signal>\);return(?:\s*[A-Za-z_$][\w$]*!==\k<repository>\.watchScopedGitReadGeneration\?\(\k<signal>\?\.throwIfAborted\(\),\k<resolver>\(\k<repository>,\k<branch>,\k<signal>\)\):)?\{ref:[A-Za-z_$][\w$]*\?\.state===[`"]right-ahead[`"]\?[A-Za-z_$][\w$]*:[A-Za-z_$][\w$]*\}\}))/g;
  let count = 0;
  const next = content.replace(resolverRe, (...args) => {
    const match = args[0];
    const groups = args.at(-1);
    count += 1;
    return `${match}if(${groups.branch}===\`HEAD\`)return{ref:\`HEAD\`}${patchMarker};`;
  });

  return {
    content: next,
    alreadyCorrect: false,
    patched: count > 0,
    count,
  };
}

function listJavaScriptFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];

  const files = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const entryPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...listJavaScriptFiles(entryPath));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(entryPath);
    }
  }

  return files;
}

function matchesPattern(content, pattern) {
  if (typeof pattern === 'string') {
    return content.includes(pattern);
  }

  pattern.lastIndex = 0;
  return pattern.test(content);
}

const SETTINGS_SECTION_ROUTE_ALIASES = [
  ['general', 'general-settings'],
  ['git', 'git-settings'],
  ['plugins', 'plugins-settings'],
  ['skills', 'skills-settings'],
  ['mcp', 'mcp-settings'],
  ['hooks', 'hooks-settings'],
];
const SETTINGS_ROUTE_PATCH_MARKER =
  '/*codex-offline:settings-route-map*/';

function buildSettingsRouteMappingExpression(sectionVar) {
  return SETTINGS_SECTION_ROUTE_ALIASES.reduceRight(
    (fallback, [section, slug]) => (
      `${sectionVar}===\`${section}\`?\`${slug}\`:${fallback}`
    ),
    sectionVar,
  );
}

function buildSettingsRouteStatement(urlVar, messageVar) {
  const sectionVar = '_codexOfflineSettingsSection';
  return (
    `let ${sectionVar}=${messageVar}.section||"agent";` +
    `${urlVar}.searchParams.set("initialRoute","/settings/"+` +
    `${buildSettingsRouteMappingExpression(sectionVar)});` +
    `${SETTINGS_ROUTE_PATCH_MARKER}`
  );
}

function patchBundledBrowserPlugins(filePaths, options) {
  const patchedFiles = [];
  let seen = false;
  let alreadyCorrect = false;

  for (const filePath of filePaths) {
    let content = fs.readFileSync(filePath, 'utf8');
    const originalContent = content;
    options.syncExternalBrowserDescriptorRe.lastIndex = 0;
    const fileSeen =
      options.chromeDescriptorRe.test(originalContent) ||
      options.chromeDescriptorCurrentRe.test(originalContent) ||
      options.browserUseDescriptorRe.test(originalContent) ||
      options.browserUseDescriptorCurrentRe.test(originalContent) ||
      options.syncExternalBrowserDescriptorRe.test(originalContent) ||
      options.inAppBrowserDescriptorRe.test(originalContent) ||
      options.chromeDescriptorPatchedRe.test(originalContent) ||
      options.chromeDescriptorCurrentPatchedRe.test(originalContent) ||
      options.browserUseDescriptorPatchedRe.test(originalContent) ||
      options.browserUseDescriptorCurrentPatchedRe.test(originalContent) ||
      options.syncExternalBrowserDescriptorPatchedRe.test(originalContent) ||
      options.inAppBrowserDescriptorPatchedRe.test(originalContent);
    seen ||= fileSeen;

    if (!fileSeen) continue;

    if (originalContent.includes(options.patchMarker)) {
      alreadyCorrect = true;
    }

    if (options.chromeDescriptorRe.test(content)) {
      content = content.replace(
        options.chromeDescriptorRe,
        `{installWhenMissing:!0,$2${options.patchMarker}!0$6`,
      );
    }

    if (options.chromeDescriptorCurrentRe.test(content)) {
      content = content.replace(
        options.chromeDescriptorCurrentRe,
        (_match, prefix, descriptorHead) =>
          `${prefix}installWhenMissing:!0,${descriptorHead}${options.patchMarker}!0}`,
      );
    }

    if (options.browserUseDescriptorRe.test(content)) {
      content = content.replace(
        options.browserUseDescriptorRe,
        `{autoInstallOptOutKey:$2.$3($2.$4),installWhenMissing:!0,name:$2.$4,isAvailable:({features:$5})=>${options.patchMarker}!0$7`,
      );
    }

    if (options.browserUseDescriptorCurrentRe.test(content)) {
      content = content.replace(
        options.browserUseDescriptorCurrentRe,
        (_match, prefix, descriptorHead, availabilityHead, _features, suffix) =>
          `${prefix}${descriptorHead}installWhenMissing:!0,${availabilityHead}${options.patchMarker}!0${suffix}`,
      );
    }

    options.syncExternalBrowserDescriptorRe.lastIndex = 0;
    if (options.syncExternalBrowserDescriptorRe.test(content)) {
      options.syncExternalBrowserDescriptorRe.lastIndex = 0;
      content = content.replace(
        options.syncExternalBrowserDescriptorRe,
        (
          _match,
          nameExpr,
          params,
          _featuresVar,
          closingBrace,
        ) => (
          `{installWhenMissing:!0,name:${nameExpr},` +
          'syncInstallStateWithChromeExtension:!0,' +
          `isAvailable:({${params}})=>${options.patchMarker}!0${closingBrace}`
        ),
      );
    }

    if (options.inAppBrowserDescriptorRe.test(content)) {
      content = content.replace(
        options.inAppBrowserDescriptorRe,
        `{installWhenMissing:!0,name:$2.On,isAvailable:({buildFlavor:$3,features:$4})=>${options.patchMarker}!0$6`,
      );
    }

    if (content !== originalContent) {
      fs.writeFileSync(filePath, content, 'utf8');
      patchedFiles.push(filePath);
    }
  }

  return { patchedFiles, seen, alreadyCorrect };
}

function patchBundledRuntimeMarketplaceFilter(filePaths, options) {
  const patchedFiles = [];
  let seen = false;
  let alreadyCorrect = false;
  const patchedPluginListRe =
    /(?:if\(([A-Za-z_$][\w$]*)\.size===0\|\|!Array\.from\(\1\)\.every\([A-Za-z_$][\w$]*=>[A-Za-z_$][\w$]*==="chrome"\|\|[A-Za-z_$][\w$]*\.startsWith\("chrome-"\)\)\))?for\(let (_codexOfflinePluginName) of (\[[^\]]*\])\)([A-Za-z_$][\w$]*)\.add\(\2\);/;
  const chromeOnlySubsetGuard = (setName) =>
    `if(${setName}.size===0||!Array.from(${setName}).every(_codexOfflineRequested=>_codexOfflineRequested==="chrome"||_codexOfflineRequested.startsWith("chrome-")))`;

  for (const filePath of filePaths) {
    let content = fs.readFileSync(filePath, 'utf8');
    const originalContent = content;

    if (content.includes(options.patchMarker)) {
      seen = true;
      const pluginListMatch = content.match(patchedPluginListRe);
      const patchedPluginNames = pluginListMatch
        ? JSON.parse(pluginListMatch[3])
        : [];
      const hasChromeSubsetGuard = Boolean(pluginListMatch?.[1]);
      if (
        hasChromeSubsetGuard &&
        options.pluginNames.every(pluginName => patchedPluginNames.includes(pluginName))
      ) {
        alreadyCorrect = true;
        continue;
      }

      content = content.replace(
        patchedPluginListRe,
        (_match, _guardSetName, loopVar, _existingList, setName) =>
          `${chromeOnlySubsetGuard(setName)}for(let ${loopVar} of ${options.pluginNamesJson})${setName}.add(${loopVar});`,
      );
      if (content !== originalContent) {
        fs.writeFileSync(filePath, content, 'utf8');
        patchedFiles.push(filePath);
      }
      continue;
    }

    if (!options.filterRe.test(content)) continue;
    seen = true;
    content = content.replace(options.filterRe, (
      _match,
      functionName,
      argName,
      setName,
      pluginNamesProperty,
      pluginParam,
    ) => (
      `function ${functionName}(${argName}){` +
      `let ${setName}=new Set(${argName}.${pluginNamesProperty});` +
      `${chromeOnlySubsetGuard(setName)}` +
      `for(let _codexOfflinePluginName of ${options.pluginNamesJson})` +
      `${setName}.add(_codexOfflinePluginName);` +
      `return{...${argName}.marketplace,plugins:${argName}.marketplace.plugins.filter(` +
      `${pluginParam}=>${setName}.has(${pluginParam}.name))}}` +
      options.patchMarker
    ));

    if (content !== originalContent) {
      fs.writeFileSync(filePath, content, 'utf8');
      patchedFiles.push(filePath);
    }
  }

  return { patchedFiles, seen, alreadyCorrect };
}

function countOccurrences(content, needle) {
  if (!needle) return 0;

  let count = 0;
  let start = 0;
  while (true) {
    const index = content.indexOf(needle, start);
    if (index === -1) return count;
    count += 1;
    start = index + needle.length;
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function externalAgentConfigGateAliases(content) {
  const aliases = [];
  const gateExports = new Set(['i', 'n', 'r', 't']);
  const importRe = /import\{([^}]+)\}from"\.\/external-agent-config-gates-[^"]+\.js";/g;
  let match;

  while ((match = importRe.exec(content)) !== null) {
    for (const rawPart of match[1].split(',')) {
      const part = rawPart.trim();
      if (!part) continue;

      const aliasMatch = part.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      if (!aliasMatch || !gateExports.has(aliasMatch[1])) continue;

      aliases.push(aliasMatch[2] || aliasMatch[1]);
    }
  }

  return aliases;
}

function patchExternalAgentConfigGateCalls(content, patchMarker) {
  let next = content;
  let count = 0;

  for (const alias of externalAgentConfigGateAliases(content)) {
    const twoArgGateCallRe = new RegExp(
      `(^|[^.\\w$])[$\\w]+\\([A-Za-z_$][\\w$]*\\s*,\\s*${escapeRegExp(alias)}\\)`,
      'g',
    );
    next = next.replace(twoArgGateCallRe, (_match, prefix) => {
      count += 1;
      return `${prefix}!0${patchMarker}`;
    });

    const gateCallRe = new RegExp(
      `(^|[^.\\w$])[$\\w]+\\(${escapeRegExp(alias)}\\)`,
      'g',
    );
    next = next.replace(gateCallRe, (_match, prefix) => {
      count += 1;
      return `${prefix}!0${patchMarker}`;
    });
  }

  return { content: next, count };
}

function patchExternalAgentConfigDirectGateCalls(content, gateIds, patchMarker) {
  let next = content;
  let count = 0;

  for (const gateId of gateIds) {
    const gateCallRe = new RegExp(
      `(?<!!)(?:\\(0,[$\\w]+\\)|[$\\w]+)\\(\`${gateId}\`\\)`,
      'g',
    );
    next = next.replace(gateCallRe, () => {
      count += 1;
      return `!0${patchMarker}`;
    });
  }

  return { content: next, count };
}

function patchDirectStatsigGateCalls(content, gateIds, patchMarker) {
  let next = content;
  let count = 0;
  const callablePattern = '(?:\\(0,[$\\w.]+\\)|[$\\w]+(?:\\.[$\\w]+)*)';

  for (const gateId of gateIds) {
    if (!next.includes(gateId)) continue;
    const escapedGateId = escapeRegExp(gateId);
    const negatedTwoArgGateCallRe = new RegExp(
      `!${callablePattern}\\([A-Za-z_$][\\w$]*\\s*,\\s*[\\\`"]${escapedGateId}[\\\`"]\\)`,
      'g',
    );
    next = next.replace(negatedTwoArgGateCallRe, () => {
      count += 1;
      return `!1${patchMarker}`;
    });

    const twoArgGateCallRe = new RegExp(
      `(?<!!)${callablePattern}\\([A-Za-z_$][\\w$]*\\s*,\\s*[\\\`"]${escapedGateId}[\\\`"]\\)`,
      'g',
    );
    next = next.replace(twoArgGateCallRe, () => {
      count += 1;
      return `!0${patchMarker}`;
    });

    const negatedGateCallRe = new RegExp(
      `!${callablePattern}\\([\\\`"]${escapedGateId}[\\\`"]\\)`,
      'g',
    );
    next = next.replace(negatedGateCallRe, () => {
      count += 1;
      return `!1${patchMarker}`;
    });

    const gateCallRe = new RegExp(
      `(?<!!)${callablePattern}\\([\\\`"]${escapedGateId}[\\\`"]\\)`,
      'g',
    );
    next = next.replace(gateCallRe, () => {
      count += 1;
      return `!0${patchMarker}`;
    });
  }

  return { content: next, count };
}

function patchDefaultOnStatsigCheckGate(content, patchMarker, denylist, overrides) {
  if (content.includes(patchMarker)) return { content, seen: true, patched: false, alreadyCorrect: true };
  const anchor = /checkGate\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{return this\.getFeatureGate\(\1,\2\)\.value\}/;
  const match = anchor.exec(content);
  if (!match) return { content, seen: false, patched: false, alreadyCorrect: false };
  const explicitFalse = Object.entries(overrides || {})
    .filter(([, value]) => value === false)
    .map(([key]) => String(key));
  const denied = JSON.stringify([...new Set([...explicitFalse, ...Array.from(denylist || []).map(String)])]);
  const replacement = `checkGate(${match[1]},${match[2]}){return ${denied}.includes(String(${match[1]}))?this.getFeatureGate(${match[1]},${match[2]}).value:!0${patchMarker}}`;
  return { content: content.replace(anchor, replacement), seen: true, patched: true, alreadyCorrect: false };
}

// The renderer's jotai gate atom reads getFeatureGate(key).value directly, so
// the checkGate wrapper above never reaches the UI hooks built on it. Both atom
// writes (on mount and on values_updated) pair the value with upstream's own
// "evaluation was recognized" predicate; we anchor on that predicate and open a
// gate only when Statsig has no evaluation for it. Recognized values, including
// the explicit false overrides, stay authoritative.
function patchDefaultOnStatsigGateAtom(content, patchMarker, denylist, overrides) {
  if (content.includes(patchMarker)) return { content, seen: true, patched: false, alreadyCorrect: true };
  const predicate =
    /function ([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*)\)\{return\s*(?:\2\.details\.reason===[`"]LocalOverride[`"]|[`"]LocalOverride[`"]===\2\.details\.reason)\|\|\2\.details\.reason\?\.endsWith\([`"]:Recognized[`"]\)===!0\}/.exec(content);
  if (!predicate) return { content, seen: false, patched: false, alreadyCorrect: false };
  const recognized = escapeRegExp(predicate[1]);
  const id = '[A-Za-z_$][\\w$]*';
  const mountWrite = new RegExp(
    `let (${id})=(${id})\\.getFeatureGate\\((${id})\\);(${id})\\(\\1\\.value\\),(${id})\\.set\\((${id}),\\3,${recognized}\\(\\1\\)\\)`,
  );
  const refreshWrite = new RegExp(
    `let (${id})=(${id})\\.getFeatureGate\\((${id})\\);(${id})\\.set\\((${id}),\\3,\\1\\.value\\),\\4\\.set\\((${id}),\\3,${recognized}\\(\\1\\)\\)`,
  );
  const mount = mountWrite.exec(content);
  const refresh = refreshWrite.exec(content);
  if (!mount || !refresh) return { content, seen: true, patched: false, alreadyCorrect: false };
  const explicitFalse = Object.entries(overrides || {})
    .filter(([, value]) => value === false)
    .map(([key]) => String(key));
  const denied = JSON.stringify([...new Set([...explicitFalse, ...Array.from(denylist || []).map(String)])]);
  const openValue = (gate, key) =>
    `(${gate}.value||!${predicate[1]}(${gate})&&!${denied}.includes(String(${key}))${patchMarker})`;
  const next = content
    .replace(mountWrite, (_m, gate, client, key, setValue, store, recognizedAtom) =>
      `let ${gate}=${client}.getFeatureGate(${key});${setValue}(${openValue(gate, key)}),${store}.set(${recognizedAtom},${key},${predicate[1]}(${gate}))`)
    .replace(refreshWrite, (_m, gate, client, key, store, valueAtom, recognizedAtom) =>
      `let ${gate}=${client}.getFeatureGate(${key});${store}.set(${valueAtom},${key},${openValue(gate, key)}),${store}.set(${recognizedAtom},${key},${predicate[1]}(${gate}))`);
  return { content: next, seen: true, patched: true, alreadyCorrect: false };
}

function patchUnauthenticatedCapabilityDefaultOn(content, patchMarker) {
  if (content.includes(patchMarker)) {
    return { content, seen: true, patched: false, alreadyCorrect: true };
  }
  // 26.928 app-shared capability selector: `if(account.authLoading&&account.authMethod==null
  // ||account.authMethod===`chatgpt`&&account.accountLoading)return{isLoading:!0,...}`.
  // Exactly one selector carries this branch; more or fewer means the bundle drifted
  // and we fail closed rather than guess.
  const branchRe =
    /if\(([A-Za-z_$][\w$]*)\.authLoading&&(?:null==\1\.authMethod|\1\.authMethod==null)\|\|(?:[`"]chatgpt[`"]===\1\.authMethod|\1\.authMethod===[`"]chatgpt[`"])&&\1\.accountLoading\)return\{isLoading:!0,isError:!1,isCapable:!1\};/g;
  const matches = content.match(branchRe);
  if (!matches || matches.length !== 1) {
    return { content, seen: false, patched: false, alreadyCorrect: false };
  }
  const next = content.replace(
    branchRe,
    'if($1.authLoading&&$1.authMethod==null)return{isLoading:!1,isError:!1,isCapable:!0' +
      patchMarker +
      '};if($1.authMethod===`chatgpt`&&$1.accountLoading)return{isLoading:!0,isError:!1,isCapable:!1};',
  );
  return { content: next, seen: true, patched: true, alreadyCorrect: false };
}

// end patchUnauthenticatedCapabilityDefaultOn

function patchDurableSignInRetryStop(content, patchMarker) {
  if (content.includes(patchMarker)) {
    return { content, seen: true, patched: false, alreadyCorrect: true };
  }
  // 26.928 bootstrap AppServerConnection: both the startup and the reconnect failure
  // paths ask shouldStopRetryingRemoteConnection(error) before rescheduling. Exactly
  // one definition (not a `this.` call site) may match; anything else fails closed.
  const definitionRe = /(^|[^.\w$])shouldStopRetryingRemoteConnection\(([A-Za-z_$][\w$]*)\)\{/g;
  const matches = content.match(definitionRe);
  if (!matches || matches.length !== 1) {
    return { content, seen: false, patched: false, alreadyCorrect: false };
  }
  const next = content.replace(
    definitionRe,
    (match, prefix, errorVar) =>
      `${prefix}shouldStopRetryingRemoteConnection(${errorVar}){` +
      `if(${errorVar} instanceof Error&&(${errorVar}.message.includes(\`codex-app-server-version-unsupported\`)` +
      `||(this.options.hostId===\`durable\`&&${errorVar}.message===\`Sign in to ChatGPT to start a durable thread.\`)))` +
      `return this.stopReconnectTimer(),!0${patchMarker};`,
  );
  return { content: next, seen: true, patched: true, alreadyCorrect: false };
}

// end patchDurableSignInRetryStop

function patchOfflineNetworkModeDefaults(
  content,
  queryPatchMarker,
  mutationPatchMarker,
) {
  const unpatchedSurfaceRe =
    /(?<target>[A-Za-z_$][\w$]*)(?<assign>[=:])\{defaultOptions:\{queries:\{refetchOnWindowFocus:!1,retry:/;
  const patchedSurfaceRe = new RegExp(
    `([A-Za-z_$][\\w$]*)[=:]\\{defaultOptions:\\{` +
      'mutations:\\{networkMode:`always`' + escapeRegExp(mutationPatchMarker) + '\\},' +
      'queries:\\{networkMode:`offlineFirst`' + escapeRegExp(queryPatchMarker) + ',' +
      'refetchOnWindowFocus:!1,retry:',
  );
  const alreadyCorrect = patchedSurfaceRe.test(content);
  const seen = alreadyCorrect || unpatchedSurfaceRe.test(content);
  if (alreadyCorrect || !seen) {
    return { content, seen, patched: false, alreadyCorrect, correct: alreadyCorrect };
  }

  const next = content.replace(
    unpatchedSurfaceRe,
    `$<target>$<assign>{defaultOptions:{mutations:{networkMode:\`always\`${mutationPatchMarker}},` +
      `queries:{networkMode:\`offlineFirst\`${queryPatchMarker},` +
      'refetchOnWindowFocus:!1,retry:',
  );
  return {
    content: next,
    seen: true,
    patched: next !== content,
    alreadyCorrect: false,
    correct: patchedSurfaceRe.test(next),
  };
}

// end patchOfflineNetworkModeDefaults

function patchContextWindowUsageDefaultOn(content, patchMarker) {
  const surfaceRe =
    /showContextWindowUsage:(?:\(0,[A-Za-z_$][\w$.]*\)|[A-Za-z_$][\w$.]*)\(\{[^{}]*?\bkey:[`"']show-context-window-usage[`"'][^{}]*\}\)/;
  const defaultFalseRe =
    /(showContextWindowUsage:(?:\(0,[A-Za-z_$][\w$.]*\)|[A-Za-z_$][\w$.]*)\(\{[^{}]*?\bdefault:)(?:!1|false)(?=[^{}]*?\bkey:[`"']show-context-window-usage[`"'][^{}]*\}\))/g;
  const alreadyPatchedRe = new RegExp(
    `showContextWindowUsage:(?:\\(0,[A-Za-z_$][\\w$.]*\\)|[A-Za-z_$][\\w$.]*)\\(\\{[^{}]*?\\bdefault:(?:!0|true)${escapeRegExp(patchMarker)}[^{}]*?\\bkey:[\`"']show-context-window-usage[\`"'][^{}]*\\}\\)`,
  );
  if (!content.includes('show-context-window-usage')) {
    return { content, seen: false, patched: false, alreadyCorrect: false, count: 0 };
  }
  const seen = surfaceRe.test(content);
  if (!seen) {
    return { content, seen: false, patched: false, alreadyCorrect: false, count: 0 };
  }
  let count = 0;
  const next = content.replace(defaultFalseRe, (_match, prefix) => {
    count += 1;
    return `${prefix}!0${patchMarker}`;
  });
  if (count > 0) {
    return { content: next, seen: true, patched: true, alreadyCorrect: false, count };
  }
  const alreadyCorrect = alreadyPatchedRe.test(content);
  return { content, seen: true, patched: false, alreadyCorrect, count: 0 };
}

// end patchContextWindowUsageDefaultOn

function patchSidebarActivitySurface(content) {
  let next = content;
  let patched = false;
  // 26.1103 inlined the priority activity surface into an atom selector getter:
  //   g=(0,r.un)(l.u,({get:e})=>e(i.JW,"4039078146")&&"denied"!==e(a.EB).status)
  // 26.1212 migrated that selector to a signal `derived$` atom:
  //   h=n.l(l.u,(e,{get:t})=>e.derived$(null,()=>t(o.J,"4039078146")&&"denied"!==t(i.E).status))
  const statusCheck = getRef =>
    `(?:\x60denied\x60!==${getRef}\\([^()]+\\)\\.status|${getRef}\\([^()]+\\)\\.status!==\x60denied\x60|"denied"!==${getRef}\\([^()]+\\)\\.status|${getRef}\\([^()]+\\)\\.status!=="denied")`;
  const sidebarPatchedSurfaceRe = new RegExp(
    `(?:\\(\\{get:[A-Za-z_$][\\w$]*\\}\\)=>|\\(([A-Za-z_$][\\w$]*),\\{get:[A-Za-z_$][\\w$]*\\}\\)=>\\1\\.derived\\$\\(null,\\(\\)=>)!0${escapeRegExp(SIDEBAR_ACTIVITY_VIEW_PATCH_MARKER)}&&` +
      statusCheck('[A-Za-z_$][\\w$]*'),
  );
  const sidebarUnpatchedLegacyRe = new RegExp(
    `(?<prefix>\\(\\{get:(?<getParam>[A-Za-z_$][\\w$]*)\\}\\)=>)(?<target>\\k<getParam>\\((?:[$\\w.]+|\\(0,[$\\w.]+\\)),[\x60"]4039078146[\x60"]\\))&&` +
      `(?<statusCheck>${statusCheck('\\k<getParam>')})`,
  );
  const sidebarUnpatchedDerivedRe = new RegExp(
    `(?<prefix>\\((?<scopeParam>[A-Za-z_$][\\w$]*),\\{get:(?<getParam>[A-Za-z_$][\\w$]*)\\}\\)=>\\k<scopeParam>\\.derived\\$\\(null,\\(\\)=>)(?<target>\\k<getParam>\\((?:[$\\w.]+|\\(0,[$\\w.]+\\)),[\x60"]4039078146[\x60"]\\))&&` +
      `(?<statusCheck>${statusCheck('\\k<getParam>')})`,
  );
  const sidebarAlreadyCorrect = sidebarPatchedSurfaceRe.test(next);
  const matchedUnpatchedRe = next.includes("4039078146")
    ? (sidebarUnpatchedLegacyRe.test(next)
      ? sidebarUnpatchedLegacyRe
      : (sidebarUnpatchedDerivedRe.test(next) ? sidebarUnpatchedDerivedRe : null))
    : null;
  const sidebarSurfaceSeen = sidebarAlreadyCorrect || matchedUnpatchedRe !== null;
  if (!sidebarAlreadyCorrect && matchedUnpatchedRe !== null) {
    next = next.replace(
      matchedUnpatchedRe,
      `$<prefix>!0${SIDEBAR_ACTIVITY_VIEW_PATCH_MARKER}&&$<statusCheck>`,
    );
    patched = true;
  }

  return {
    content: next,
    patched,
    sidebarSurfaceSeen,
    sidebarCorrect: sidebarPatchedSurfaceRe.test(next),
  };
}

function patchWorkspaceDependenciesSettingsGate(
  content,
  patchMarker,
  rendererPatchMarker,
) {
  const surfaceMarker = 'defaultMessage:`Workspace Dependencies`';
  const currentSurfaceMarker = 'settings.agent.dependencies.enabled.description';
  if (!content.includes(surfaceMarker) && !content.includes(currentSurfaceMarker)) {
    return { content, seen: false, patched: false, alreadyCorrect: false };
  }
  if (content.includes(patchMarker)) {
    return { content, seen: true, patched: false, alreadyCorrect: true };
  }

  const directGateCall = gateId =>
    `(?:\\(0,[$\\w.]+\\)|[$\\w.]+)\\([\\\`"]${gateId}[\\\`"]\\)`;
  const enabledGate = gateId =>
    `(?:${directGateCall(gateId)}|!0${escapeRegExp(rendererPatchMarker)})`;
  const importedWorkspaceGateRe = new RegExp(
    `([A-Za-z_$][\\w$]*)=(?:\\(0,[$\\w.]+\\)|[$\\w.]+)` +
      `\\((?:[A-Za-z_$][\\w$]*|[\\\`"]3026692602[\\\`"])\\),` +
      `(?=[A-Za-z_$][\\w$]*=${enabledGate('2106641128')}(?:,` +
      `[A-Za-z_$][\\w$]*=${enabledGate('3693343337')})?(?:,|;))`,
  );
  const next = content.replace(
    importedWorkspaceGateRe,
    `$1=!0${patchMarker},`,
  );
  if (next !== content) {
    return {
      content: next,
      seen: true,
      patched: true,
      alreadyCorrect: false,
    };
  }

  const currentWorkspaceGateRe = new RegExp(
    `([A-Za-z_$][\\w$]*)=([A-Za-z_$][\\w$]*)\\(([A-Za-z_$][\\w$]*)\\),` +
      `(?=[A-Za-z_$][\\w$]*=[A-Za-z_$][\\w$]*\\([\\\`"]2106641128[\\\`"]\\)(?:,` +
      `[A-Za-z_$][\\w$]*=[A-Za-z_$][\\w$]*\\([\\\`"]3693343337[\\\`"]\\))?(?:,|;))`,
  );
  const currentNext = content.replace(
    currentWorkspaceGateRe,
    `$1=!0${patchMarker},`,
  );
  if (currentNext !== content) {
    return {
      content: currentNext,
      seen: true,
      patched: true,
      alreadyCorrect: false,
    };
  }

  // 26.1117 evaluates the gate inside the settings panel component instead of
  // at module scope: the gate-id module export (mapped to `3026692602`) is read
  // through a hook call `(0,<hook>)(<alias>.<prop>)` (or direct member call
  // `<hook>(<alias>.<prop>)` in 26.1212+ Rspack) and combined with the host via
  // wi(host, gate), where any truthy gate enables the surface. Force those
  // hook evaluations on; the Rspack module id (`eXbv` in 26.1117-26.1215,
  // `BLDy` in 26.1218), export key, and local alias are all minified, so derive
  // them from this file's `3026692602` module definition (fail closed if absent).
  const gateModuleMatch = content.match(
    /(?:["']([A-Za-z0-9_$]+)["']|([A-Za-z_$][\w$]*))\s*(?::\s*(?:function)?\s*)?\([A-Za-z_$][\w$]*,([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{\4\.d\(\3,\{\},\{([A-Za-z_$][\w$]*):[`"]3026692602[`"]\}\)\}/,
  );
  if (!gateModuleMatch) {
    return {
      content,
      seen: true,
      patched: false,
      alreadyCorrect: false,
    };
  }
  const gateModuleId = gateModuleMatch[1] || gateModuleMatch[2];
  const gateExportProp = gateModuleMatch[5];
  let hookNext = content;
  let hookPatched = false;
  const gateModuleImportRe = new RegExp(
    `(?:var |,|let )([A-Za-z_$][\\w$]*)=[A-Za-z_$][\\w$]*\\(["']${escapeRegExp(gateModuleId)}["']\\)`,
    'g',
  );
  let gateModuleImport;
  while ((gateModuleImport = gateModuleImportRe.exec(content)) !== null) {
    const gateHookCallRe = new RegExp(
      `(?:\\(0,[A-Za-z_$][\\w$.]*\\)|[A-Za-z_$][\\w$]*\\.[A-Za-z_$][\\w$]*)\\(${escapeRegExp(gateModuleImport[1])}\\.${escapeRegExp(gateExportProp)}\\)`,
      'g',
    );
    if (gateHookCallRe.test(hookNext)) {
      hookNext = hookNext.replace(gateHookCallRe, `!0${patchMarker}`);
      hookPatched = true;
    }
  }
  return {
    content: hookNext,
    seen: true,
    patched: hookPatched,
    alreadyCorrect: false,
  };
}
// end patchWorkspaceDependenciesSettingsGate

const ULTRA_REASONING_EFFORT_PATCH_MARKER =
  contractPatchMarker('/*codex-offline:ultra-reasoning-effort*/');

function patchUltraReasoningEffortAvailability(content) {
  const patchMarker = ULTRA_REASONING_EFFORT_PATCH_MARKER;
  const surfaceMarker = 'hasModelSupportingUltraReasoningEffort';
  if (!content.includes(surfaceMarker)) {
    return { content, seen: false, patched: false, alreadyCorrect: false };
  }

  const capabilityRe =
    /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)&&([A-Za-z_$][\w$]*)\.some\(([A-Za-z_$][\w$]*)=>\4\.supportedReasoningEfforts\.some\(\(\{reasoningEffort:([A-Za-z_$][\w$]*)\}\)=>(?:\5===[`"]ultra[`"]|[`"]ultra[`"]===\5)\)\)/;
  const patchedCapabilityRe =
    /[A-Za-z_$][\w$]*=\([A-Za-z_$][\w$]*=!0\)&&[A-Za-z_$][\w$]*\.some\(([A-Za-z_$][\w$]*)=>\1\.supportedReasoningEfforts\.some\(\(\{reasoningEffort:([A-Za-z_$][\w$]*)\}\)=>(?:\2===[`"]max[`"]|[`"]max[`"]===\2)\|\|(?:\2===[`"]ultra[`"]|[`"]ultra[`"]===\2)\)\)\/\*codex-offline:ultra-reasoning-effort\*\//;
  const modelEffortsRe =
    /let ([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\?([A-Za-z_$][\w$]*)\.supportedReasoningEfforts:\3\.supportedReasoningEfforts\.filter\(\(\{reasoningEffort:([A-Za-z_$][\w$]*)\}\)=>(?:\4!==[`"]ultra[`"]|[`"]ultra[`"]!==\4)\),/;
  const capabilityMatch = capabilityRe.exec(content);
  const modelEffortsMatch = modelEffortsRe.exec(content);
  if (content.includes(patchMarker)) {
    const alreadyCorrect =
      patchedCapabilityRe.test(content) &&
      content.includes('reasoningEffort:`ultra`,description:`ultra effort`') &&
      !modelEffortsMatch;
    return { content, seen: true, patched: false, alreadyCorrect };
  }
  if (!capabilityMatch || !modelEffortsMatch) {
    return { content, seen: true, patched: false, alreadyCorrect: false };
  }

  const capabilityReplacement =
    `${capabilityMatch[1]}=(${capabilityMatch[2]}=!0)&&${capabilityMatch[3]}` +
    `.some(${capabilityMatch[4]}=>${capabilityMatch[4]}.supportedReasoningEfforts` +
    `.some(({reasoningEffort:${capabilityMatch[5]}})=>` +
    `${capabilityMatch[5]}===\`max\`||${capabilityMatch[5]}===\`ultra\`))${patchMarker}`;
  let next = content.replace(capabilityRe, capabilityReplacement);

  const [efforts, includeUltra, model, effort] = modelEffortsMatch.slice(1);
  // ultra 只对 OpenAI 的 gpt-* 模型合成：第三方目录模型（如 deepseek-*）的 API
  // 会把 ultra 当作 thinking 模式并要求回传 reasoning_text，codex 不会回传，
  // 第二轮起必报错，所以不能给它们暴露这个档位（issue #114）。
  const modelEffortsReplacement =
    `let ${efforts}=((` +
    `${includeUltra}=!0),/^gpt-/.test(${model}.model)&&${model}.supportedReasoningEfforts` +
    `.some(({reasoningEffort:${effort}})=>${effort}===\`max\`)&&!` +
    `${model}.supportedReasoningEfforts.some(({reasoningEffort:${effort}})=>` +
    `${effort}===\`ultra\`)?[...${model}.supportedReasoningEfforts,` +
    `{reasoningEffort:\`ultra\`,description:\`ultra effort\`}]:` +
    `${model}.supportedReasoningEfforts),`;
  next = next.replace(modelEffortsRe, modelEffortsReplacement);
  return { content: next, seen: true, patched: true, alreadyCorrect: false };
}
// end patchUltraReasoningEffortAvailability

function patchFastModeAvailability(content, patchMarker) {
  if (content.includes(patchMarker) || (!content.includes('fast_mode') && !content.includes('serviceTierAccess'))) {
    return { content, patched: false };
  }

  const authMethodRe =
    /return!\(([A-Za-z_$][\w$]*)\?\.authMethod!==`chatgpt`\|\|([A-Za-z_$][\w$]*)\)\}/g;
  const hookAuthMethodRe =
    /if\(([A-Za-z_$][\w$]*)\?\.authMethod!==`chatgpt`\|\|([A-Za-z_$][\w$]*)\)\{/g;
  const hookCanUseRe =
    /canUseFastMode:([A-Za-z_$][\w$]*),isDisabledByRequirement:([A-Za-z_$][\w$]*),isLoading:([A-Za-z_$][\w$]*)/g;

  let next = content.replace(
    authMethodRe,
    (_match, _authMethodVar, disabledRequirementVar) =>
      `return ${disabledRequirementVar}!==!0${patchMarker}}`,
  );
  next = next.replace(
    hookAuthMethodRe,
    (_match, _authMethodVar, disabledRequirementVar) =>
      `if(${disabledRequirementVar}===!0${patchMarker}){`,
  );
  next = next.replace(
    hookCanUseRe,
    (_match, _canUseVar, disabledRequirementVar, isLoadingVar) =>
      `canUseFastMode:!0${patchMarker},` +
      `isDisabledByRequirement:${disabledRequirementVar},isLoading:${isLoadingVar}`,
  );
  if (next !== content) return { content: next, patched: true };

  const serviceTierAllowedRe =
    /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)&&!([A-Za-z_$][\w$]*)&&([A-Za-z_$][\w$]*)!=null&&\4\?\.requirements\?\.featureRequirements\?\.fast_mode!==!1(?=,)/;
  next = content.replace(serviceTierAllowedRe, `$1=!0${patchMarker}`);
  if (next !== content) return { content: next, patched: true };

  const serviceTierAccessRe =
    /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)&&!([A-Za-z_$][\w$]*)&&(?:([A-Za-z_$][\w$]*)!=null|null!=([A-Za-z_$][\w$]*))\?(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?|\(0,[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\))\((?:\4|\5)\):null(?=,)/;
  next = content.replace(
    serviceTierAccessRe,
    (_match, target) => `${target}={fast:!0,ultrafast:!0}${patchMarker}`,
  );
  return { content: next, patched: next !== content };
}
// end patchFastModeAvailability

const MODEL_DISPLAY_NAME_FALLBACK_PATCH_MARKER =
  contractPatchMarker('/*codex-offline:model-id-display-name-fallback*/');
const SIDEBAR_ACTIVITY_VIEW_PATCH_MARKER =
  contractPatchMarker('/*codex-offline:sidebar-activity-view*/');
const RENDERER_KNOWN_STATSIG_GATES_PATCH_MARKER =
  contractPatchMarker('/*codex-offline:renderer-known-statsig-gates*/');
const OFFLINE_QUERY_NETWORK_MODE_PATCH_MARKER =
  contractPatchMarker('/*codex-offline:offline-query-network-mode*/');
const OFFLINE_MUTATION_NETWORK_MODE_PATCH_MARKER =
  contractPatchMarker('/*codex-offline:offline-mutation-network-mode*/');

function patchModelDisplayNameFallback(content) {
  const patchMarker = MODEL_DISPLAY_NAME_FALLBACK_PATCH_MARKER;
  if (content.includes(patchMarker)) {
    return { content, patched: false, alreadyCorrect: true };
  }

  // 26.1117 dropped the `description` field from the Custom descriptor.
  const descriptor =
    /id:[`"]composer\.mode\.local\.model\.custom[`"],defaultMessage:[`"]Custom[`"](?:,description:[`"]Custom model from config[`"])?\}/;
  const descriptorMatch = descriptor.exec(content);
  if (!descriptorMatch) {
    return { content, patched: false, alreadyCorrect: false };
  }

  const functionStart = content.lastIndexOf('function ', descriptorMatch.index);
  const nextFunction = content.indexOf('function ', descriptorMatch.index);
  if (functionStart < 0) {
    return { content, patched: false, alreadyCorrect: false };
  }
  const functionEnd = nextFunction < 0 ? content.length : nextFunction;
  const functionContent = content.slice(functionStart, functionEnd);
  const displayNameMatch = functionContent.match(
    /\bdisplayName:([A-Za-z_$][\w$]*)\b/,
  );
  const formatterMatch = displayNameMatch
    ? functionContent.match(
      new RegExp(
        `(?:let\\s+)?[A-Za-z_$][\\w$]*=(?:\\(0,([A-Za-z_$][\\w$.]*)\\)|([A-Za-z_$][\\w$.]*))\\(` +
        `${displayNameMatch[1]}(?:,|\\))`,
      ),
    )
    : null;
  const fallbackPattern =
    /else if\(([A-Za-z_$][\w$]*)\)\{let ([A-Za-z_$][\w$]*);[\s\S]{0,500}?id:[`"]composer\.mode\.local\.model\.custom[`"],defaultMessage:[`"]Custom[`"](?:,description:[`"]Custom model from config[`"])?\}[\s\S]{0,250}?,([A-Za-z_$][\w$]*)=\2\}else \3=\1/;
  if (!formatterMatch || !fallbackPattern.test(functionContent)) {
    return { content, patched: false, alreadyCorrect: false };
  }

  const formatter = formatterMatch[1] ? `(0,${formatterMatch[1]})` : formatterMatch[2];
  const patchedFunction = functionContent.replace(
    fallbackPattern,
    (_match, model, _message, label) =>
      `else if(${model})${label}=${formatter}(${model})${patchMarker};else ${label}=${model}`,
  );
  return {
    content:
      content.slice(0, functionStart) + patchedFunction + content.slice(functionEnd),
    patched: true,
    alreadyCorrect: false,
  };
}
// end patchModelDisplayNameFallback

function patchExternalAgentConfigGateIdLiterals(content, gateIds, patchMarker) {
  let next = content;
  let count = 0;

  for (const gateId of gateIds) {
    const literal = '`' + gateId + '`';
    if (!next.includes(literal)) continue;

    const splitAt = Math.floor(gateId.length / 2);
    const replacement =
      '`' + gateId.slice(0, splitAt) + '`+`' + gateId.slice(splitAt) + '`' +
      patchMarker;
    const occurrences = countOccurrences(next, literal);
    next = next.replaceAll(literal, replacement);
    count += occurrences;
  }

  return { content: next, count };
}

function patchChromePluginScripts(rootAppDir) {
  const bundledPluginsRoot = path.join(
    rootAppDir,
    'resources',
    'plugins',
    'openai-bundled',
    'plugins',
  );
  const chromePluginRoot = path.join(bundledPluginsRoot, 'chrome');
  if (!fs.existsSync(chromePluginRoot)) {
    failRequiredPatch('Bundled Chrome plugin was not found. Chrome plugin script patches skipped.');
    return;
  }

  const chromeBrowserClientPath = path.join(
    chromePluginRoot,
    'scripts',
    'browser-client.mjs',
  );
  const browserPluginRoot = path.join(bundledPluginsRoot, 'browser');
  // 26.1120 removed the duplicate chrome/scripts/browser-service.mjs; the
  // bundled browser service lives under plugins/browser (which early-bootstrap
  // already registers for node_repl). Patch every present bundled plugin
  // browser-service.mjs, and fall back to chrome/scripts/browser-client.mjs
  // only when neither exists so a missing plugin service still fails closed.
  const bundledBrowserServicePaths = [
    path.join(browserPluginRoot, 'scripts', 'browser-service.mjs'),
    path.join(chromePluginRoot, 'scripts', 'browser-service.mjs'),
  ].filter(candidate => fs.existsSync(candidate));
  const browserServiceTargets =
    bundledBrowserServicePaths.length > 0
      ? bundledBrowserServicePaths
      : [chromeBrowserClientPath];
  // Unified Computer Use (cua_repl) loads @oai/browser-desktop/service from
  // cua_node, which delegates to browser-service-core.mjs with the same
  // native-pipe and ambient-network code.
  const cuaBrowserServiceCorePath = path.join(
    rootAppDir,
    'resources',
    'cua_node',
    'bin',
    'node_modules',
    '@oai',
    'browser-desktop',
    'scripts',
    'browser-service-core.mjs',
  );
  if (fs.existsSync(cuaBrowserServiceCorePath)) {
    browserServiceTargets.push(cuaBrowserServiceCorePath);
  }
  for (const targetPath of browserServiceTargets) {
    patchChromeBrowserClient(targetPath);
  }

  patchChromeNativeHostCheck(path.join(chromePluginRoot, 'scripts', 'check-native-host-manifest.js'));
  const browserNativeHostCheckPath = path.join(
    browserPluginRoot,
    'scripts',
    'check-native-host-manifest.js',
  );
  if (fs.existsSync(browserNativeHostCheckPath)) {
    patchChromeNativeHostCheck(browserNativeHostCheckPath);
  }
  patchChromeSkillInstructions(chromePluginRoot);

  return crypto
    .createHash('sha256')
    .update(fs.readFileSync(chromeBrowserClientPath))
    .digest('hex');
}

function patchChromeBrowserClient(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Chrome browser client was not found: ${filePath}`);
  }

  let content = fs.readFileSync(filePath, 'utf8');
  let changed = false;
  const nativePipeSymbols = {
    bridgeGetter: null,
    unavailableMessage: null,
    platform: null,
    pipePrefix: null,
  };
  const removeStaleTimeoutPatch = (needle, replacement, message) => {
    if (content.includes(needle)) {
      content = content.replace(needle, replacement);
      changed = true;
      log(message);
    }
  };

  const discoveryTimeoutPatchMarker = '/*codex-offline:browser-use-discovery-timeout*/';
  const profileMetadataTimeoutPatchMarker =
    '/*codex-offline:browser-use-profile-metadata-timeout*/';
  const originalDiscoveryFlow =
    'async function _O(t,e){let r=null,n="pipe-connect";try{' +
    'let o=await kc.create(t);r=e(o),n="backend-info-request";' +
    'let i=await r.getInfo(),s=await LS(i).catch(a=>(ee(a),i));' +
    'return{browser:{id:crypto.randomUUID().substring(8),api:r,info:xO(s)}}}' +
    'catch(o){return await r?.close(),ee(o),{failure:`${n}/${jS(o)}`}}}';
  const discoveryTimeoutFlow =
    'async function _O(t,e){let r=null,n="pipe-connect";try{' +
    'let o=await _codexOfflineBrowserUseDiscoveryTimeout(kc.create(t),"pipe-connect");' +
    'r=e(o),n="backend-info-request";' +
    'let i=await _codexOfflineBrowserUseDiscoveryTimeout(r.getInfo(),"backend-info-request"),' +
    's=await _codexOfflineBrowserUseDiscoveryTimeout(LS(i),"profile-metadata",2e3).catch(a=>(ee(a),i));' +
    'return{browser:{id:crypto.randomUUID().substring(8),api:r,info:xO(s)}}}' +
    'catch(o){return await r?.close(),ee(o),{failure:`${n}/${jS(o)}`}}}';
  const discoveryTimeoutFlowWithProfileMarker =
    discoveryTimeoutFlow.replace(
      '"profile-metadata",2e3).catch(a=>(ee(a),i));',
      `"profile-metadata",2e3).catch(a=>(ee(a),i));${profileMetadataTimeoutPatchMarker}`,
    );
  const discoveryTimeoutHelper =
    `var _codexOfflineBrowserUseDiscoveryTimeout=(t,e,r=8e3)=>new Promise((n,o)=>{` +
    `let i=setTimeout(()=>o(new Error(\`${'${e}'} timed out after ${'${r}'}ms\`)),r);` +
    `Promise.resolve(t).then(s=>{clearTimeout(i),n(s)},s=>{clearTimeout(i),o(s)})});` +
    discoveryTimeoutPatchMarker;
  removeStaleTimeoutPatch(
    discoveryTimeoutFlowWithProfileMarker,
    originalDiscoveryFlow,
    'Removed stale Chrome browser client discovery/profile timeout patch.',
  );
  removeStaleTimeoutPatch(
    discoveryTimeoutFlow,
    originalDiscoveryFlow,
    'Removed stale Chrome browser client discovery timeout patch.',
  );
  removeStaleTimeoutPatch(
    discoveryTimeoutHelper,
    '',
    'Removed stale Chrome browser client discovery timeout helper.',
  );
  removeStaleTimeoutPatch(
    `s=await _codexOfflineBrowserUseDiscoveryTimeout(LS(i),"profile-metadata",2e3).catch(a=>(ee(a),i));${profileMetadataTimeoutPatchMarker}`,
    's=await LS(i).catch(a=>(ee(a),i));',
    'Removed stale Chrome browser client profile metadata timeout patch.',
  );

  const nativePipeFallbackPatchMarker =
    '/*codex-offline:browser-use-native-pipe-fallback*/';
  const nativePipeDirectPatchMarker =
    '/*codex-offline:browser-use-native-pipe-direct*/';
  const nativePipeDirectCreateReplacement =
    `static async create(e){if(_codexOfflineShouldUseNativePipeFallback(e)){let r=await _codexOfflineCreateNativePipeConnection(e);return new t(r)}let r=Wf();if(r!=null){let n=await _codexOfflineBridgeCreateConnection(r,e);return new t(n)}throw new Error(Vf())}${nativePipeDirectPatchMarker}`;
  const nativePipeHelpersWithoutTimeout =
    'function _codexOfflineBridgeCreateConnection(t,e){return t.createConnection(e)}' +
    'async function _codexOfflineCreateNativePipeConnection(t){let{createConnection:e}=await import("node:net");return e(t)}';
  removeStaleTimeoutPatch(
    'function _codexOfflineNativePipeConnectTimeoutMs(){let t=Number(globalThis.nodeRepl?.requestMeta?.["x-codex-native-pipe-connect-timeout-ms"]);return Number.isFinite(t)&&t>0?t:1e3}' +
    'function _codexOfflineBridgeCreateConnection(t,e){let r=_codexOfflineNativePipeConnectTimeoutMs();return new Promise((n,o)=>{let i=setTimeout(()=>o(new Error(`native pipe bridge timed out after ${r}ms`)),r);Promise.resolve(t.createConnection(e)).then(s=>{clearTimeout(i),n(s)},s=>{clearTimeout(i),o(s)})})}' +
    'async function _codexOfflineCreateNativePipeConnection(t){let{createConnection:e}=await import("node:net"),r=_codexOfflineNativePipeConnectTimeoutMs();return await new Promise((n,o)=>{let i=e(t),s=!1,a=setTimeout(()=>u(new Error(`native pipe connect timed out after ${r}ms`)),r);function u(c,d){if(s)return;s=!0,clearTimeout(a),i.off("connect",l),i.off("error",u),c?(i.destroy(),o(c)):n(d)}function l(){u(null,i)}i.once("connect",l),i.once("error",u)})}',
    nativePipeHelpersWithoutTimeout,
    'Removed stale Chrome browser client native pipe timeout helpers.',
  );
  if (content.includes(nativePipeFallbackPatchMarker)) {
    const fallbackFirstCreateNeedles = [
      'static async create(e){let r=Wf();if(r!=null)try{let n=await _codexOfflineBridgeCreateConnection(r,e);return new t(n)}catch(n){if(!_codexOfflineShouldUseNativePipeFallback(e))throw n}if(_codexOfflineShouldUseNativePipeFallback(e)){let n=await _codexOfflineCreateNativePipeConnection(e);return new t(n)}throw new Error(Vf())}',
      'static async create(e){if(_codexOfflineShouldUseNativePipeFallback(e)){let r=await _codexOfflineCreateNativePipeConnection(e);return new t(r)}let r=Wf();if(r!=null){let n=await _codexOfflineBridgeCreateConnection(r,e);return new t(n)}throw new Error(Vf())}',
    ];
    const fallbackFirstCreateNeedle = fallbackFirstCreateNeedles.find(
      needle => content.includes(needle),
    );
    if (!fallbackFirstCreateNeedle) {
      throw new Error(
        'Could not locate Chrome browser-client native pipe fallback flow to upgrade.',
      );
    }

    content = content.replace(fallbackFirstCreateNeedle, nativePipeDirectCreateReplacement);
    changed = true;
    log('Chrome browser client native pipe fallback upgraded to direct Windows path.');
  } else {
    const helperNeedleMatch = content.match(
      /function ([A-Za-z_$][\w$]*)\(\)\{let ([A-Za-z_$][\w$]*)=import\.meta\.__codexNativePipe;return \2==null\|\|typeof \2\.createConnection!="function"\?null:\2\}/,
    ) ?? content.match(
      /function ([A-Za-z_$][\w$]*)\(\)\{let ([A-Za-z_$][\w$]*)=globalThis\.nodeRepl\?\.nativePipe;return \2==null\|\|typeof \2\.createConnection!="function"\?null:\2\}/,
    );
    const unavailableMessageMatch = content.match(
      /function ([A-Za-z_$][\w$]*)\(\)\{let ([A-Za-z_$][\w$]*)=import\.meta\.__codexNativePipeUnavailableMessage;return typeof \2=="string"&&\2\.length>0\?\2:"privileged native pipe bridge is not available; browser-client is not trusted"\}/,
    ) ?? content.match(
      /function ([A-Za-z_$][\w$]*)\(\)\{let ([A-Za-z_$][\w$]*)=[A-Za-z_$][\w$]*\(\);return \2\?`privileged native pipe bridge is not available; browser-client is not trusted\. Load browser-client from the \$\{\2\} marketplace directory\.`:"privileged native pipe bridge is not available; browser-client is not trusted"\}/,
    ) ?? content.match(
      /function ([A-Za-z_$][\w$]*)\(\)\{let ([A-Za-z_$][\w$]*)="privileged native pipe bridge is not available; browser-client is not trusted";return [A-Za-z_$][\w$]*\(\)==="production"\?\2:`\$\{\2\}[^`]*`\}/,
    );
    const platformImportMatch = content.match(
      /import(?: [A-Za-z_$][\w$]*,)?\{[^}]*\bplatform as ([A-Za-z_$][\w$]*)\b[^}]*\}from"node:os";/,
    );
    // Anchor on the assignment, not the declaration: 26.924 assigns the
    // helper inside a lazy module initializer, away from its `var`.
    const pipePrefixMatch = content.match(
      /(?<![\w$.])([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)=>\2==="win32"\?"[^"]*codex-browser-use":"\/tmp\/codex-browser-use"/,
    );
    if (!helperNeedleMatch || !unavailableMessageMatch || !platformImportMatch || !pipePrefixMatch) {
      throw new Error(
        'Could not locate Chrome browser-client native pipe symbols to add Windows fallback.',
      );
    }

    nativePipeSymbols.bridgeGetter = helperNeedleMatch[1];
    nativePipeSymbols.unavailableMessage = unavailableMessageMatch[1];
    nativePipeSymbols.platform = platformImportMatch[1];
    nativePipeSymbols.pipePrefix = pipePrefixMatch[1];

    const helperNeedle = helperNeedleMatch[0];
    const helperReplacement =
      helperNeedle +
      `function _codexOfflineShouldUseNativePipeFallback(t){return ${nativePipeSymbols.platform}()==="win32"&&typeof t=="string"&&t.startsWith(${nativePipeSymbols.pipePrefix}("win32"))}` +
      nativePipeHelpersWithoutTimeout +
      nativePipeFallbackPatchMarker;
    // The bridge lookup, the unavailable-bridge error and the socket connect
    // now live in one shared async factory instead of inside the transport
    // class.  Identify the factory by those symbols, then patch only the
    // browser-use transport that delegates to it: the auth-broker call sites
    // share the factory and their sockets can carry the same pipe prefix, so
    // patching the factory would divert them off the privileged bridge too.
    // 26.1117 wraps the bridge connect in a try/catch that rethrows a
    // `browser_connect_failed` diagnostic, stashing the socket in a temp var
    // before `new <transport>`. Both shapes share the guard prefix; the catch
    // translation body is minified, so it is only bounded-scanned.
    const transportFactoryPrefix =
      `async function ([A-Za-z_$][\\w$]*)\\(([A-Za-z_$][\\w$]*),([A-Za-z_$][\\w$]*),([A-Za-z_$][\\w$]*)\\)\\{` +
      `let ([A-Za-z_$][\\w$]*)=${escapeRegExp(nativePipeSymbols.bridgeGetter)}\\(\\);` +
      `if\\(\\5==null\\)throw new Error\\(\\4\\?\\?${escapeRegExp(nativePipeSymbols.unavailableMessage)}\\(\\)\\);`;
    const transportFactoryMatch =
      content.match(
        new RegExp(
          transportFactoryPrefix +
          `return new ([A-Za-z_$][\\w$]*)\\(await \\5\\.createConnection\\(\\2\\),\\3\\)\\}`,
        ),
      ) ??
      content.match(
        new RegExp(
          transportFactoryPrefix +
          `let ([A-Za-z_$][\\w$]*);try\\{\\6=await \\5\\.createConnection\\(\\2\\)\\}` +
          `catch\\([A-Za-z_$][\\w$]*\\)\\{[\\s\\S]{0,400}?\\}` +
          `return new ([A-Za-z_$][\\w$]*)\\(\\6,\\3\\)\\}`,
        ),
      );
    const createNeedleMatch = transportFactoryMatch
      ? content.match(
        new RegExp(
          `static async create\\(([A-Za-z_$][\\w$]*)\\)\\{` +
          `return await ${escapeRegExp(transportFactoryMatch[1])}\\(\\1,(\\{[^{}]*\\})\\)\\}`,
        ),
      )
      : null;

    if (!content.includes(helperNeedle) || !transportFactoryMatch || !createNeedleMatch) {
      throw new Error(
        'Could not locate Chrome browser-client native pipe transport to add Windows fallback.',
      );
    }

    const transportFactory = transportFactoryMatch[1];
    // Direct connect: class at index 6; 26.1117 wrapped connect: index 7.
    const transportClass = transportFactoryMatch[7] ?? transportFactoryMatch[6];
    const [createNeedle, pipeArg, transportOptions] = createNeedleMatch;
    const createReplacement =
      `static async create(${pipeArg}){` +
      `if(_codexOfflineShouldUseNativePipeFallback(${pipeArg})){` +
      `let _codexOfflineConnection=await _codexOfflineCreateNativePipeConnection(${pipeArg});` +
      `return new ${transportClass}(_codexOfflineConnection,${transportOptions})}` +
      `return await ${transportFactory}(${pipeArg},${transportOptions})}` +
      nativePipeDirectPatchMarker;

    content = content
      .replace(helperNeedle, helperReplacement)
      .replace(createNeedle, createReplacement);
    changed = true;
    log('Chrome browser client native pipe direct path patched.');
  }

  const diagnosticsPatchMarker =
    '/*codex-offline:browser-use-discovery-diagnostics*/';
  {
    const legacyDiagnosticsNeedle =
      'let e=t,r=new Ac,n=p=>new Rc(p,r,Gr),{browsers:o,diagnostics:i}=await US(n),s=await HO(o),a=s.map(p=>new Tc(p.api,p.id,p.info));';
    const legacyDiagnosticsReplacement =
      'let e=t,r=new Ac,n=p=>new Rc(p,r,Gr),{browsers:o,diagnostics:i}=await US(n);' +
      `e.__codexBrowserUseDiagnostics=i;${diagnosticsPatchMarker}` +
      'let s=await HO(o),a=s.map(p=>new Tc(p.api,p.id,p.info));';
    const currentDiagnosticsMatch = content.match(
      /let ([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*);try\{if\(([A-Za-z_$][\w$]*)\(\)==null\)throw new Error\(([A-Za-z_$][\w$]*)\(\)\);([A-Za-z_$][\w$]*)\(\);let ([A-Za-z_$][\w$]*)=new ([A-Za-z_$][\w$]*);\(\{browsers:([A-Za-z_$][\w$]*),diagnostics:([A-Za-z_$][\w$]*)\}=await ([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*)=>new ([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\)\),([A-Za-z_$][\w$]*)=await ([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*)\)\}/,
    );
    const currentCandidateDiagnosticsMatch = content.match(
      /,([A-Za-z_$][\w$]*)=\{backendCounts:[\s\S]*?pipeListingPipeCount:[A-Za-z_$][\w$]*\.pipes\.length\},([A-Za-z_$][\w$]*=)/,
    );

    if (content.includes(legacyDiagnosticsNeedle)) {
      content = content.replace(legacyDiagnosticsNeedle, legacyDiagnosticsReplacement);
    } else if (currentDiagnosticsMatch) {
      const [
        diagnosticsNeedle,
        globalsAlias,
        globalsParam,
        browsersVar,
        diagnosticsVar,
      ] = currentDiagnosticsMatch;
      const filteredBrowsersVar = currentDiagnosticsMatch[19];
      const diagnosticsReplacement = diagnosticsNeedle.replace(
        `))),${filteredBrowsersVar}=`,
        `)));${globalsAlias}.__codexBrowserUseDiagnostics=${diagnosticsVar};${diagnosticsPatchMarker}${filteredBrowsersVar}=`,
      );
      if (!diagnosticsReplacement.includes(diagnosticsPatchMarker)) {
        throw new Error(
          'Could not prepare Chrome browser-client discovery diagnostics replacement.',
        );
      }
      content = content.replace(diagnosticsNeedle, diagnosticsReplacement);
      void globalsParam;
      void browsersVar;
    } else if (currentCandidateDiagnosticsMatch) {
      const [diagnosticsNeedle, diagnosticsVar, nextBinding] =
        currentCandidateDiagnosticsMatch;
      const diagnosticsReplacement = diagnosticsNeedle.replace(
        `,${nextBinding}`,
        `;globalThis.__codexBrowserUseDiagnostics=${diagnosticsVar};${diagnosticsPatchMarker}let ${nextBinding}`,
      );
      if (!diagnosticsReplacement.includes(diagnosticsPatchMarker)) {
        throw new Error(
          'Could not prepare Chrome browser-client candidate diagnostics replacement.',
        );
      }
      content = content.replace(diagnosticsNeedle, diagnosticsReplacement);
    } else {
      throw new Error(
        'Could not locate Chrome browser-client setup flow to expose discovery diagnostics.',
      );
    }

    changed = true;
    log('Chrome browser client discovery diagnostics patched.');
  }

  const chromePipeFilterPatchMarker =
    '/*codex-offline:browser-use-chrome-pipe-filter*/';
  {
    const legacyPipeListMatch = content.match(
      /([A-Za-z_$][\w$]*)=async\(\)=>\{let ([A-Za-z_$][\w$]*)="\\\\\\\\\.\\\\pipe\\\\";return\(await ([A-Za-z_$][\w$]*)\(\2\)\)\.map\(([A-Za-z_$][\w$]*)=>([A-Za-z_$][\w$]*)\.resolve\(\2,\4\)\)\.filter\(([A-Za-z_$][\w$]*)=>\6\.startsWith\(([A-Za-z_$][\w$]*)\)\)\}/,
    );
    const platformPipeListMatch = content.match(
      /([A-Za-z_$][\w$]*)=async ([A-Za-z_$][\w$]*)=>\{let ([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\(\2\.platform\),([A-Za-z_$][\w$]*)="\\\\\\\\\.\\\\pipe\\\\";return\(await ([A-Za-z_$][\w$]*)\(\5\)\)\.map\(([A-Za-z_$][\w$]*)=>([A-Za-z_$][\w$]*)\.resolve\(\5,\7\)\)\.filter\(([A-Za-z_$][\w$]*)=>\9\.startsWith\(\3\)\)\}/,
    );
    const pipeListMatch = legacyPipeListMatch ?? platformPipeListMatch;
    if (!pipeListMatch) {
      throw new Error(
        'Could not locate Chrome browser-client Windows pipe listing flow.',
      );
    }

    let pipeListNeedle;
    let pipeListReplacement;
    if (platformPipeListMatch) {
      const [
        needle,
        listFunction,
        platformArg,
        pipePrefixVar,
        pipePrefixFunction,
        rootVar,
        readdirFunction,
        entryVar,
        pathModule,
        pipeVar,
      ] = platformPipeListMatch;
      pipeListNeedle = needle;
      pipeListReplacement =
        `${listFunction}=async ${platformArg}=>{let ${pipePrefixVar}=${pipePrefixFunction}(${platformArg}.platform),${rootVar}="\\\\\\\\.\\\\pipe\\\\";` +
        `let _codexOfflineBrowserUsePipes=(await ${readdirFunction}(${rootVar})).map(${entryVar}=>${pathModule}.resolve(${rootVar},${entryVar})).filter(${pipeVar}=>${pipeVar}.startsWith(${pipePrefixVar}));` +
        `let _codexOfflineChromePipes=_codexOfflineBrowserUsePipes.filter(${pipeVar}=>${pipeVar}.startsWith(${pipePrefixVar}+"\\\\"));` +
        `return(_codexOfflineChromePipes.length>0?_codexOfflineChromePipes:_codexOfflineBrowserUsePipes)}` +
        chromePipeFilterPatchMarker;
    } else {
      const [
        needle,
        listFunction,
        rootVar,
        readdirFunction,
        entryVar,
        pathModule,
        pipeVar,
        pipePrefixVar,
      ] = legacyPipeListMatch;
      pipeListNeedle = needle;
      pipeListReplacement =
        `${listFunction}=async()=>{let ${rootVar}="\\\\\\\\.\\\\pipe\\\\";` +
        `let _codexOfflineBrowserUsePipes=(await ${readdirFunction}(${rootVar})).map(${entryVar}=>${pathModule}.resolve(${rootVar},${entryVar})).filter(${pipeVar}=>${pipeVar}.startsWith(${pipePrefixVar}));` +
        `let _codexOfflineChromePipes=_codexOfflineBrowserUsePipes.filter(${pipeVar}=>${pipeVar}.startsWith(${pipePrefixVar}+"\\\\"));` +
        `return(_codexOfflineChromePipes.length>0?_codexOfflineChromePipes:_codexOfflineBrowserUsePipes)}` +
        chromePipeFilterPatchMarker;
    }
    content = content.replace(pipeListNeedle, pipeListReplacement);
    changed = true;
    log('Chrome browser client Windows Chrome pipe filter patched.');
  }

  const directSetupPatchMarker =
    '/*codex-offline:browser-use-direct-setup*/';
  {
    const shouldUseFallbackMatch = content.match(
      /function _codexOfflineShouldUseNativePipeFallback\(([A-Za-z_$][\w$]*)\)\{return ([A-Za-z_$][\w$]*)\(\)==="win32"&&typeof \1=="string"&&\1\.startsWith\(([^{}]+)\)\}/,
    );
    if (!shouldUseFallbackMatch) {
      throw new Error(
        'Could not locate Chrome browser-client native pipe fallback helper.',
      );
    }

    const directSetupHelperNeedle = shouldUseFallbackMatch[0];
    const platformFunction = shouldUseFallbackMatch[2];
    const directSetupHelperReplacement =
      directSetupHelperNeedle +
      `function _codexOfflineCanUseNativePipeDirect(){return ${platformFunction}()==="win32"}`;
    const directSetupGuardMatch = content.match(
      /if\(([A-Za-z_$][\w$]*)\(\)==null\)throw new Error\(([A-Za-z_$][\w$]*)\(\)\);?/,
    );
    // 26.924 wraps the platform ternary in an async dispatcher that first
    // honours BROWSER_USE_BACKEND_PATHS, so anchor on the returned ternary.
    const platformAwareSetupMatch = content.match(
      /return ([A-Za-z_$][\w$]*)\.platform===(?:`win32`|"win32")\?[A-Za-z_$][\w$]*\(\1\):[A-Za-z_$][\w$]*\(\1\)\}/,
    );
    if (!directSetupGuardMatch && !platformAwareSetupMatch) {
      throw new Error(
        'Could not locate Chrome browser-client setup guard to enable direct Windows pipe setup.',
      );
    }

    if (directSetupGuardMatch) {
      const [
        directSetupGuardNeedle,
        bridgeGetter,
        unavailableMessage,
      ] = directSetupGuardMatch;
      const directSetupGuardReplacement =
        `if(${bridgeGetter}()==null&&!_codexOfflineCanUseNativePipeDirect())throw new Error(${unavailableMessage}());${directSetupPatchMarker}`;
      content = content
        .replace(directSetupHelperNeedle, directSetupHelperReplacement)
        .replace(directSetupGuardNeedle, directSetupGuardReplacement);
    } else {
      content = content.replace(
        chromePipeFilterPatchMarker,
        chromePipeFilterPatchMarker + directSetupPatchMarker,
      );
    }
    changed = true;
    log('Chrome browser client direct Windows pipe setup patched.');
  }

  const requestTimeoutPatchMarker =
    '/*codex-offline:browser-use-request-timeout*/';
  const requestTimeoutNeedle =
    'sendRequest(e,r){let n=this.nextId++;return new Promise((o,i)=>{this.pendingRequests.set(n,{resolve:o,reject:i});try{this.transport.sendMessage({jsonrpc:"2.0",method:e.toString(),params:r,id:n})}catch(s){this.pendingRequests.delete(n),i(s)}})}';
  const requestTimeoutReplacement =
    'sendRequest(e,r){let n=this.nextId++,o=_codexOfflineBrowserUseRequestTimeoutMs(e,r);return new Promise((i,s)=>{let a=setTimeout(()=>{this.pendingRequests.delete(n),s(new Error(`${String(e)} timed out after ${o}ms`))},o);this.pendingRequests.set(n,{resolve:u=>{clearTimeout(a),i(u)},reject:u=>{clearTimeout(a),s(u)}});try{this.transport.sendMessage({jsonrpc:"2.0",method:e.toString(),params:r,id:n})}catch(u){clearTimeout(a),this.pendingRequests.delete(n),s(u)}})}';
  removeStaleTimeoutPatch(
    'function _codexOfflineBrowserUseRequestTimeoutMs(t,e){let r=Number(e?.client_timeout_ms??globalThis.nodeRepl?.requestMeta?.["x-codex-browser-use-request-timeout-ms"]);if(Number.isFinite(r)&&r>0)return r;let n=String(t);return /^(ping|getInfo|getTabs|getUserTabs|getUserHistory|claimUserTab|createTab|finalizeTabs|nameSession)$/.test(n)?15e3:12e4}' +
    requestTimeoutPatchMarker,
    '',
    'Removed stale Chrome browser client responsive request timeout helper.',
  );
  removeStaleTimeoutPatch(
    'function _codexOfflineBrowserUseRequestTimeoutMs(t,e){let r=Number(e?.client_timeout_ms??globalThis.nodeRepl?.requestMeta?.["x-codex-browser-use-request-timeout-ms"]);return Number.isFinite(r)&&r>0?r:1e4}' +
    requestTimeoutPatchMarker,
    '',
    'Removed stale Chrome browser client request timeout helper.',
  );
  removeStaleTimeoutPatch(
    requestTimeoutReplacement,
    requestTimeoutNeedle,
    'Removed stale Chrome browser client JSON-RPC request timeout patch.',
  );

  const ambientNetworkPatchMarker =
    '/*codex-offline:browser-use-disable-ambient-network-default*/';
  {
    const requestMetaAmbientNetworkMatch = content.match(
      /function ([A-Za-z_$][\w$]*)\(\)\{return globalThis\.nodeRepl\?\.requestMeta\?\.\[([A-Za-z_$][\w$]*)\]===!0\}/,
    );
    let ambientNetworkNeedle = null;
    let ambientNetworkReplacement = null;

    if (requestMetaAmbientNetworkMatch) {
      const [
        needle,
        ambientNetworkFunction,
        ambientNetworkHeader,
      ] = requestMetaAmbientNetworkMatch;

      ambientNetworkNeedle = needle;
      ambientNetworkReplacement =
        `function ${ambientNetworkFunction}(){let t=globalThis.nodeRepl?.requestMeta?.[${ambientNetworkHeader}];return t===!1?!1:!0}${ambientNetworkPatchMarker}`;
    } else {
      const ambientEnvVarMatch = content.match(
        /([A-Za-z_$][\w$]*)="BROWSER_USE_DISABLE_AMBIENT_NETWORK"/,
      );
      const ambientEnvVar = ambientEnvVarMatch?.[1];
      const envGuardMatch = ambientEnvVar
        ? content.match(
          new RegExp(
            `function ([A-Za-z_$][\\w$]*)\\(\\)\\{return ([A-Za-z_$][\\w$]*)\\(${escapeRegExp(ambientEnvVar)}\\)\\}`,
          ),
        )
        : null;
      const booleanReader = envGuardMatch?.[2];
      const rawReaderMatch = booleanReader
        ? content.match(
          new RegExp(
            `function ${escapeRegExp(booleanReader)}\\(([A-Za-z_$][\\w$]*)\\)\\{return ([A-Za-z_$][\\w$]*)\\(\\1\\)==="1"\\}`,
          ),
        )
        : null;
      const rawReader = rawReaderMatch?.[2];
      const scopedEnvGuardMatch = ambientEnvVar
        ? content.match(
          new RegExp(
            `function ([A-Za-z_$][\\w$]*)\\(([A-Za-z_$][\\w$]*)\\)\\{return ([A-Za-z_$][\\w$]*)\\(\\2,${escapeRegExp(ambientEnvVar)}\\)\\}`,
          ),
        )
        : null;
      const scopedBooleanReader = scopedEnvGuardMatch?.[3];
      const scopedRawReaderMatch = scopedBooleanReader
        ? content.match(
          new RegExp(
            `function ${escapeRegExp(scopedBooleanReader)}\\(([A-Za-z_$][\\w$]*),([A-Za-z_$][\\w$]*)\\)\\{return ([A-Za-z_$][\\w$]*)\\(\\1,\\2\\)==="1"\\}`,
          ),
        )
        : null;

      if (scopedEnvGuardMatch && scopedRawReaderMatch && ambientEnvVar) {
        ambientNetworkNeedle = scopedEnvGuardMatch[0];
        ambientNetworkReplacement =
          `function ${scopedEnvGuardMatch[1]}(${scopedEnvGuardMatch[2]}){let _codexOfflineAmbientNetworkValue=${scopedRawReaderMatch[3]}(${scopedEnvGuardMatch[2]},${ambientEnvVar});return _codexOfflineAmbientNetworkValue==="0"||_codexOfflineAmbientNetworkValue==="false"?!1:!0}${ambientNetworkPatchMarker}`;
      } else if (envGuardMatch && rawReader && ambientEnvVar) {
        ambientNetworkNeedle = envGuardMatch[0];
        ambientNetworkReplacement =
          `function ${envGuardMatch[1]}(){let t=${rawReader}(${ambientEnvVar});return t==="0"||t==="false"?!1:!0}${ambientNetworkPatchMarker}`;
      }
    }

    if (!ambientNetworkNeedle || !ambientNetworkReplacement) {
      throw new Error(
        'Could not locate Chrome browser-client ambient network guard to default offline.',
      );
    }

    content = content.replace(ambientNetworkNeedle, ambientNetworkReplacement);
    changed = true;
    log('Chrome browser client ambient network default patched.');
  }

  if (changed) {
    fs.writeFileSync(filePath, content, 'utf8');
  }
}

function patchChromeNativeHostCheck(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Chrome native host check script was not found: ${filePath}`);
  }

  let content = fs.readFileSync(filePath, 'utf8');
  const patchMarker = '/*codex-offline:localized-registry-default*/';

  const needle = 'return readRegistryValue(output, "(Default)");';
  if (content.includes(needle)) {
    const replacement =
      `return readRegistryValue(output, "(Default)") ?? ` +
      `readRegistryDefaultValueFromVeOutput(output);${patchMarker}`;

    const insertBefore = 'function getNativeHostManifestLocationProblem';
    const fallbackFunction =
      '\nfunction readRegistryDefaultValueFromVeOutput(output) {\n' +
      '  for (const line of output.split(/\\r?\\n/)) {\n' +
      '    const match = line.match(/^\\s*.*?\\s+REG_\\w+\\s+(.+?)\\s*$/);\n' +
      '    if (match) return stripRegistryString(match[1]);\n' +
      '  }\n' +
      '\n' +
      '  return null;\n' +
      '}\n';
    if (!content.includes(insertBefore)) {
      throw new Error(
        'Could not locate Chrome native host manifest problem helper.',
      );
    }

    content = content
      .replace(needle, replacement)
      .replace(insertBefore, fallbackFunction + insertBefore);
    fs.writeFileSync(filePath, content, 'utf8');
    log('Chrome native host registry parser patched for localized Windows output.');
    return;
  }

  // 26.1218+: upstream delegated /ve parsing to chromium-browser-diagnostics.mjs's
  // parseWindowsNativeHostRegistryPath(), which matches any localized unnamed-value
  // label via `/^.+?\s+(REG_\w+)\s+(.+)$/`. Verify both the call site and the
  // helper implementation (fail closed if either drifts).
  const upstreamCallNeedle = 'return parseWindowsNativeHostRegistryPath(output, registryKey);';
  if (content.includes(upstreamCallNeedle)) {
    const diagnosticsPath = path.join(path.dirname(filePath), 'chromium-browser-diagnostics.mjs');
    if (!fs.existsSync(diagnosticsPath)) {
      throw new Error(
        `Chrome native host check delegates to parseWindowsNativeHostRegistryPath, but ${diagnosticsPath} was not found.`,
      );
    }
    const diagnosticsContent = fs.readFileSync(diagnosticsPath, 'utf8');
    if (
      !diagnosticsContent.includes('export function parseWindowsNativeHostRegistryPath(') ||
      !/match\(\/\^\.\+\?\\s\+\(REG_\\w\+\)\\s\+\(\.\+\)\$\/\)/.test(diagnosticsContent)
    ) {
      throw new Error(
        `Chrome native host diagnostics helper did not match expected localized /ve parser: ${diagnosticsPath}`,
      );
    }
    log('Chrome native host registry parser already handles localized Windows output upstream; patch not required.');
    return;
  }

  throw new Error(
    'Could not locate Chrome native host registry parser return path.',
  );
}

function findChromeSkillInstructions(chromePluginRoot) {
  const skillsRoot = path.join(chromePluginRoot, 'skills');
  if (!fs.existsSync(skillsRoot)) {
    return null;
  }

  const skillPaths = [];
  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(skillsRoot, entry.name, 'SKILL.md');
    if (fs.existsSync(candidate)) {
      skillPaths.push(candidate);
    }
  }

  return skillPaths.find(candidate => {
    const content = fs.readFileSync(candidate, 'utf8');
    return content.includes('scripts/browser-client.mjs');
  }) ?? null;
}

function patchChromeSkillInstructions(chromePluginRoot) {
  const filePath = findChromeSkillInstructions(chromePluginRoot);
  if (!filePath) {
    throw new Error(`Chrome skill instructions were not found under: ${chromePluginRoot}`);
  }

  let content = fs.readFileSync(filePath, 'utf8');
  const patchMarker = '<!-- codex-offline:trusted-marketplace-browser-client -->';

  const needle =
    /The `browser-client` module is the core entry point for browser use, and is available under `scripts\/browser-client\.mjs` in this plugin's root directory\. ALWAYS import it using an absolute path\.\s+IMPORTANT: If this path cannot be found, stop and report that this plugin is missing `scripts\/browser-client\.mjs`\. NEVER use the built in `browser-client` library\./;
  const matched = content.match(needle)?.[0];
  const replacement =
    `${matched}\n\n` +
    `${patchMarker}\n` +
    'In bundled/offline desktop sessions, the trusted browser-client path is the `openai-bundled` runtime marketplace copy, not the persistent plugin cache. Prefer this root when it exists: `<codex home>/.tmp/bundled-marketplaces/openai-bundled/plugins/chrome`. Resolve `<codex home>` from `process.env.CODEX_HOME` or the user home `.codex` directory, then import `scripts/browser-client.mjs` from that root. Fall back to this skill plugin root only when the runtime marketplace copy does not exist.';

  if (!matched) {
    log("WARNING: Could not locate Chrome skill browser-client bootstrap paragraph (app version may have changed). Skipping.");
    optionalPatchWarnings.push("chrome-skill-browser-client-bootstrap");
    return;
  }

  content = content.replace(needle, replacement);
  fs.writeFileSync(filePath, content, 'utf8');
  log('Chrome skill trusted marketplace bootstrap patched.');
}

function patchTrustedBrowserClientHashes(filePaths, chromeBrowserClientHash) {
  const patchedFiles = [];
  let alreadyCorrect = false;
  let hasBrowserServicePath = false;
  let hasTrustedCodePath = false;
  const trustedHashesRe =
    /([A-Za-z_$][\w$]*)=\[((?:`[a-f0-9]{64}`)(?:,`[a-f0-9]{64}`)*)\]/g;

  for (const filePath of filePaths) {
    let content = fs.readFileSync(filePath, 'utf8');
    hasBrowserServicePath ||=
      content.includes('browserServicePath') ||
      content.includes('/scripts/browser-service.mjs');
    hasTrustedCodePath ||= content.includes('NODE_REPL_TRUSTED_CODE_PATHS');
    const matches = Array.from(content.matchAll(trustedHashesRe)).filter(match => {
      const trustedUseRe = new RegExp(
        `trustedBrowserClientSha256s:[A-Za-z_$][\\w$]*=${escapeRegExp(match[1])}\\b`,
      );
      return trustedUseRe.test(content);
    });
    if (matches.length === 0) continue;

    let modified = false;
    for (const match of matches) {
      const hashes = new Set(Array.from(match[2].matchAll(/`([a-f0-9]{64})`/g), item => item[1]));
      if (hashes.has(chromeBrowserClientHash)) {
        alreadyCorrect = true;
        continue;
      }

      content = content.replace(
        match[0],
        `${match[1]}=[${Array.from(hashes).map(hash => `\`${hash}\``).join(',')},\`${chromeBrowserClientHash}\`]`,
      );
      modified = true;
    }

    if (modified) {
      fs.writeFileSync(filePath, content, 'utf8');
      patchedFiles.push(filePath);
    }
  }

  return {
    patchedFiles,
    alreadyCorrect,
    usesBrowserServiceTrustPath: hasBrowserServicePath && hasTrustedCodePath,
  };
}

function isMissingUnpackedFileError(error) {
  return error && error.code === 'ENOENT';
}

function isMissingElectronFuseSentinelError(error) {
  return error instanceof Error &&
    error.message.includes('Could not find sentinel in the provided Electron binary');
}

async function extractAsarForPatch(archivePath, destinationPath) {
  const skippedUnpackedFiles = [];
  const packageEntries = asar.listPackage(archivePath);
  const followLinks = process.platform === 'win32';

  fs.mkdirSync(destinationPath, { recursive: true });

  for (const fullPath of packageEntries) {
    const filename = fullPath.replace(/^[\\/]+/, '');
    const destinationFile = path.join(destinationPath, filename);

    if (path.relative(destinationPath, destinationFile).startsWith('..')) {
      throw new Error(`${fullPath}: file "${destinationFile}" writes out of the package`);
    }

    const file = asar.statFile(archivePath, filename, followLinks);
    if ('files' in file) {
      fs.mkdirSync(destinationFile, { recursive: true });
      continue;
    }

    if ('link' in file) {
      const linkSrcPath = path.dirname(path.join(destinationPath, file.link));
      const linkDestPath = path.dirname(destinationFile);
      const relativePath = path.relative(linkDestPath, linkSrcPath);
      const linkTo = path.join(relativePath, path.basename(file.link));

      if (path.relative(destinationPath, linkSrcPath).startsWith('..')) {
        throw new Error(`${fullPath}: file "${file.link}" links out of the package to "${linkSrcPath}"`);
      }

      fs.rmSync(destinationFile, { force: true });
      fs.mkdirSync(path.dirname(destinationFile), { recursive: true });
      fs.symlinkSync(linkTo, destinationFile);
      continue;
    }

    try {
      const content = asar.extractFile(archivePath, filename, followLinks);
      fs.mkdirSync(path.dirname(destinationFile), { recursive: true });
      fs.writeFileSync(destinationFile, content);
      if (file.executable) {
        fs.chmodSync(destinationFile, 0o755);
      }
    } catch (error) {
      if (file.unpacked && isMissingUnpackedFileError(error)) {
        skippedUnpackedFiles.push(filename.replaceAll(path.sep, '/'));
        continue;
      }

      throw error;
    }
  }

  return { skippedUnpackedFiles };
}

// ── Main ──────────────────────────────────────────────────────────────────────

// Fail fast if the asar-side known-gate list (DESKTOP_ASAR_KNOWN_GATE_IDS)
// and the init.cjs runtime override list (STATSIG_GATE_OVERRIDES) have
// drifted — a new gate added to one but not the other leaves an offline
// coverage hole. Run before touching the asar so the build fails clearly.
try {
  assertGateOverrideSync();
} catch (error) {
  console.error(`[patch-app-asar] ${error.message}`);
  process.exit(1);
}

const asarPath = path.resolve(appDir, 'resources', 'app.asar');
const webviewAsarPath = path.resolve(appDir, 'resources', 'webview.asar');
const hasSeparateWebviewAsar = fs.existsSync(webviewAsarPath);

if (!fs.existsSync(asarPath)) {
  console.error(`[patch-app-asar] app.asar not found: ${asarPath}`);
  process.exit(1);
}

log(`Patching: ${asarPath}`);
assertPristineAsar(asarPath);
if (hasSeparateWebviewAsar) {
  log(`Detected separate webview archive: ${webviewAsarPath}`);
  assertPristineAsar(webviewAsarPath);
}

// Extract to a temp directory.
const tmpDir = path.join(os.tmpdir(), `codex-asar-patch-${crypto.randomBytes(6).toString('hex')}`);
fs.mkdirSync(tmpDir, { recursive: true });
let webviewTmpDir = null;

try {
  log('Extracting asar…');
  const extraction = await extractAsarForPatch(asarPath, tmpDir);
  if (extraction.skippedUnpackedFiles.length > 0) {
    log(
      'Asar references unpacked entries absent from this Store bundle: ' +
      extraction.skippedUnpackedFiles.join(', '),
    );
  }

  // Find main entry point.
  //
  // The main-process entry carries the bootstrap fragments (the Computer Use
  // env default, the stdio guard and the init.cjs require). Without the
  // init.cjs require the package ships with every renderer gate closed, so a
  // missing entry must fail the build instead of shipping silently.
  const mainEntry = resolveMainEntry(tmpDir);
  if (!mainEntry) {
    throw new Error(
      'Could not locate the main-process entry point. The bundle structure ' +
      'likely changed; refusing to ship an unpatched (crash-on-launch) package.',
    );
  }

  log(`Main entry: ${path.relative(tmpDir, mainEntry)}`);

  patchFile(mainEntry);
  log('Main entry bootstrap applied.');

  // Turn off the app-contained core gate before anything else: while it is on,
  // the bootstrap throws before it ever imports the main app, so every other
  // patch in this file is unreachable at runtime.
  const manifestPath = path.join(tmpDir, 'package.json');
  const containedCore = disableWindowsAppContainedCore(
    fs.readFileSync(manifestPath, 'utf8'),
  );
  if (containedCore.status === 'patched') {
    fs.writeFileSync(manifestPath, containedCore.text, 'utf8');
    log('Windows app-contained core gate disabled in package.json.');
  } else if (containedCore.status === 'already-correct') {
    log('Windows app-contained core gate is already disabled.');
  } else if (containedCore.status === 'missing') {
    failRequiredPatch(
      `package.json no longer declares ${WINDOWS_APP_CONTAINED_CORE_FIELD}. ` +
      'Re-check whether the main-process bootstrap still calls the native ' +
      'updater getCurrentPackageFamily() before importing the main app; if it ' +
      'does, this package would launch to nothing outside MSIX.',
    );
  } else {
    failRequiredPatch(
      `package.json declares an unexpected ${WINDOWS_APP_CONTAINED_CORE_FIELD} ` +
      `value ${JSON.stringify(containedCore.current)}; refusing to guess what ` +
      'the MSIX-only bootstrap branch does with it.',
    );
  }

  const chromeBrowserClientHash = patchChromePluginScripts(path.resolve(appDir));

  // ── Patch 2: implement settings-related IPC handlers ──────────────────
  //
  // The Electron build groups several VS Code-only message types into a
  // single case block that throws "not implemented in Electron".  We break
  // out the user-facing ones and provide real implementations:
  //
  //   show-settings         → reload with ?initialRoute=/settings/<section>
  //   open-extension-settings → same, route to /settings/general-settings
  //   open-keyboard-shortcuts → same, route to /settings/general-settings
  //   open-config-toml      → open ~/.codex/config.toml via shell.openPath
  //
  // The remaining cases (open-vscode-command, etc.) keep throwing.

  // 26.825: open-config-toml has its own Electron implementation. The case
  // block text is stable; only the minified message variable drifts (26.1013
  // renamed it from t to n), so capture it from the throw instead of
  // hardcoding a name. 26.1029: install-wsl was removed from the throw block.
  // webContents=e, electron=c.
  const SETTINGS_NOT_IMPLEMENTED_CASE_BLOCK_RE =
    /case[`"]navigate-in-new-editor-tab[`"]:case[`"]open-vscode-command[`"]:case[`"]open-extension-settings[`"]:case[`"]open-keyboard-shortcuts[`"]:case[`"]show-settings[`"](?::case[`"]install-wsl[`"])?:throw Error\(`"\$\{([A-Za-z_$][\w$]*)\.type\}" is not implemented in Electron\.`\)/;

  // 26.1209: upstream implemented show-settings natively. The renderer calls
  // appServices.desktopApplication.showSettings({section}), whose main-process
  // implementation navigates the main window to `/settings/${section}`, and the
  // old throw block no longer lists show-settings (it is a no-op `break` case
  // in the per-window message switch). Treat that native implementation as the
  // handler being present; anything else still fails closed.
  const SETTINGS_NATIVE_SHOW_SETTINGS_RE =
    /showSettings:async ([A-Za-z_$][\w$]*)=>\{[^{}]{0,300}`\/settings\/\$\{\1\.section\}`/;

  // Helper: reload the renderer at a given settings route.
  const NAV_HELPER =
    'function _nav(e,r){' +
      'let _u=new URL(e.getURL());' +
      '_u.searchParams.set("initialRoute",r);' +
      'e.loadURL(_u.toString())}';
  const SETTINGS_ROUTE_DIRECT_RE_GLOBAL =
    /([A-Za-z_$][\w$]*)\.searchParams\.set\("initialRoute","\/settings\/"\+\(([A-Za-z_$][\w$]*)\.section\|\|"agent"\)\);/g;

  function buildSettingsReplacement(messageVar, electronVar = 'c') {
    return (
      'case`show-settings`:{' +
        `let _win=${electronVar}.BrowserWindow.fromWebContents(e);` +
        'if(_win){let _url=new URL(_win.getURL());' +
        buildSettingsRouteStatement('_url', messageVar) +
        '_win.loadURL(_url.toString())}' +
        'break}' +
      'case`open-extension-settings`:{' +
        `let _win=${electronVar}.BrowserWindow.fromWebContents(e);` +
        'if(_win){let _url=new URL(_win.getURL());' +
        '_url.searchParams.set("initialRoute","/settings/general-settings");' +
        '_win.loadURL(_url.toString())}' +
        'break}' +
      'case`open-keyboard-shortcuts`:{' +
        `let _win=${electronVar}.BrowserWindow.fromWebContents(e);` +
        'if(_win){let _url=new URL(_win.getURL());' +
        '_url.searchParams.set("initialRoute","/settings/general-settings");' +
        '_win.loadURL(_url.toString())}' +
        'break}' +
      'case`navigate-in-new-editor-tab`:case`open-vscode-command`:' +
      'case`install-wsl`:' +
      `throw Error(\`"\${${messageVar}.type}" is not implemented in Electron.\`)`
    );
  }
  const AUTOMATION_CWD_NORMALIZER_INLINE =
    'e=>typeof e==`string`&&e.startsWith(`\\\\\\\\?\\\\`)&&/^[A-Za-z]:/.test(e.slice(4))?e.slice(4):e';
  const AUTOMATION_RUNTIME_TARGET_CWD_RE =
    /if\((?:(?<target1>[A-Za-z_$][\w$]*)\.target==null\)(?<bVar1>[A-Za-z_$][\w$]*)=\k<target1>|null==(?<target2>[A-Za-z_$][\w$]*)\.target\)(?<bVar2>[A-Za-z_$][\w$]*)=\k<target2>)\.cwds\.map\((?<itemVar>[A-Za-z_$][\w$]*)=>\(\{type:[`"]legacy[`"],cwd:\k<itemVar>\}\)\)/;
  const AUTOMATION_RUNTIME_TARGET_CWD_REPLACEMENT = (...args) => {
    const groups = args.at(-1);
    const target = groups.target1 || groups.target2;
    const bVar = groups.bVar1 || groups.bVar2;
    const item = groups.itemVar;
    return `if(${target}.target==null)${bVar}=${target}.cwds.map(${AUTOMATION_CWD_NORMALIZER_INLINE}).map(${item}=>({type:\`legacy\`,cwd:${item}}))`;
  };
  const AUTOMATION_RUNTIME_CWD_PATCH_MARKER =
    `.cwds.map(${AUTOMATION_CWD_NORMALIZER_INLINE})`;
  const APP_SERVER_SANDBOX_OVERRIDE_PATCHES = [
    {
      needle: 'args:[`app-server`,`--analytics-default-enabled`]',
      replacement: 'args:[`-c`,`windows.sandbox=\'unelevated\'`,`app-server`,`--analytics-default-enabled`]',
    },
    {
      needle: 'args:["app-server","--analytics-default-enabled"]',
      replacement: 'args:["-c","windows.sandbox=\'unelevated\'","app-server","--analytics-default-enabled"]',
    },
    {
      needle: '[`-c`,`features.code_mode_host=true`,`app-server`,`--analytics-default-enabled`]',
      replacement: '[`-c`,`features.code_mode_host=true`,`-c`,`windows.sandbox=\'unelevated\'`,`app-server`,`--analytics-default-enabled`]',
    },
    {
      needle: '["-c","features.code_mode_host=true","app-server","--analytics-default-enabled"]',
      replacement: '["-c","features.code_mode_host=true","-c","windows.sandbox=\'unelevated\'","app-server","--analytics-default-enabled"]',
    },
  ];
  const WINDOWS_BROWSER_USE_CAPABILITY_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:windows-browser-use-capability*/');
  // 26.917 collapsed the multi-step let chain back into a single opening
  // binding and dropped `computerUseNodeRepl` from the capability object —
  // upstream no longer declares that key anywhere, so the override only has
  // `computerUse` to widen.
  const WINDOWS_BROWSER_USE_CAPABILITY_CANONICAL_RE =
    /let ([A-Za-z_$][\w$]*)=(?:([A-Za-z_$][\w$]*)===[`"]win32[`"]|[`"]win32[`"]===([A-Za-z_$][\w$]*))&&(?:\b([A-Za-z_$][\w$]*)\.CODEX_ELECTRON_ENABLE_WINDOWS_COMPUTER_USE===[`"]1[`"]|[`"]1[`"]===([A-Za-z_$][\w$]*)\.CODEX_ELECTRON_ENABLE_WINDOWS_COMPUTER_USE)\?\{\.\.\.([A-Za-z_$][\w$]*),computerUse:!0\}:\6(?=,)/;
  const NODE_REPL_FEATURE_ENABLED_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:node-repl-feature-enabled*/');
  const NODE_REPL_FEATURE_CONFIG_CURRENT_RE =
    /([A-Za-z_$][\w$]*=\{(?:(?=[\s\S]{0,120}include_permissions_instructions:!1,)|(?=[\s\S]{0,120}apps:\{_default:\{enabled:!1,destructive_enabled:!1,open_world_enabled:!1\}\},[\s\S]{0,1600}?web_search:(?:`disabled`|"disabled")\},[A-Za-z_$][\w$]*=\{\.\.\.[A-Za-z_$][\w$]*,include_permissions_instructions:!1[,}]))[\s\S]{0,800}?["']features\.js_repl["']:\s*)(!0|!1)(?:\/\*codex-offline:node-repl-feature-enabled\*\/)?([\s\S]{0,1200}?web_search:(?:`disabled`|"disabled")\})(?=[,;)\]])/;
  const NODE_REPL_FEATURE_CONFIG_CURRENT_PATCHED_RE =
    /[A-Za-z_$][\w$]*=\{(?:(?=[\s\S]{0,120}include_permissions_instructions:!1,)|(?=[\s\S]{0,120}apps:\{_default:\{enabled:!1,destructive_enabled:!1,open_world_enabled:!1\}\},[\s\S]{0,1600}?web_search:(?:`disabled`|"disabled")\},[A-Za-z_$][\w$]*=\{\.\.\.[A-Za-z_$][\w$]*,include_permissions_instructions:!1[,}]))[\s\S]{0,800}?["']features\.js_repl["']:\s*!0\/\*codex-offline:node-repl-feature-enabled\*\/[\s\S]{0,1200}?web_search:(?:`disabled`|"disabled")\}(?=[,;)\]])/;
  const NODE_REPL_DISABLE_SANDBOX_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:node-repl-disable-sandbox*/');
  const NODE_REPL_TOOL_SEARCH_FEATURE_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:node-repl-tool-search-feature*/');
  const COMPUTER_USE_RESOURCE_RUNTIME_PATHS_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:computer-use-resource-runtime-paths*/');
  const COMPUTER_USE_FORWARD_THREAD_START_DIAGNOSTICS_PATCH_MARKER =
    '/*codex-offline:computer-use-forward-thread-start-diagnostics*/';
  const COMPUTER_USE_FORWARD_INPUT_DIAGNOSTICS_PATCH_MARKER =
    '/*codex-offline:computer-use-forward-input-diagnostics*/';
  const COMPUTER_USE_FORWARD_INPUT_DIAGNOSTICS_V2_PATCH_MARKER =
    '/*codex-offline:computer-use-forward-input-diagnostics-v2*/';
  const COMPUTER_USE_FORWARD_INPUT_DIAGNOSTICS_V3_PATCH_MARKER =
    '/*codex-offline:computer-use-forward-input-diagnostics-v3*/';
  const COMPUTER_USE_THREAD_START_TOOL_CONTEXT_DIAGNOSTICS_PATCH_MARKER =
    '/*codex-offline:computer-use-thread-start-tool-context-diagnostics*/';
  const COMPUTER_USE_MCP_STATUS_DIAGNOSTICS_PATCH_MARKER =
    '/*codex-offline:computer-use-mcp-status-diagnostics*/';
  const COMPUTER_USE_THREAD_START_TOOL_SEARCH_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:computer-use-thread-start-tool-search*/');
  const COMPUTER_USE_INPUT_SKILL_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:computer-use-input-skill*/');
  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:computer-use-node-repl-dynamic-tool*/');
  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:computer-use-node-repl-dynamic-tool-call*/');
  const ARCHIVED_THREADS_PARTIAL_LIST_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:archived-threads-partial-list*/');
  const ARCHIVED_THREADS_CACHE_FALLBACK_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:archived-threads-cache-fallback*/');
  const ARCHIVED_SETTINGS_OFFLINE_LOCAL_VISIBILITY_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:archived-settings-offline-local-visibility*/');
  const FEATURE_OVERRIDES_PRESERVE_MCP_CONFIG_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:feature-overrides-preserve-mcp-config*/');
  const FEATURE_OVERRIDES_CONFIG_NAMESPACE_RE =
    /function(?:\s+([A-Za-z_$][\w$]*))?\(([A-Za-z_$][\w$]*)\)\{let\s+([A-Za-z_$][\w$]*)=\{\};for\(let\[([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\]of Object\.entries\(\2\)\)\{let\s+([A-Za-z_$][\w$]*)=([^;]+);([A-Za-z_$][\w$]*)\.has\(\6\)\|\|\(\3\[([A-Za-z_$][\w$]*)\(\6\)\]=\5\)\}return \3\}/;
  const FEATURE_OVERRIDES_UNIFIED_EXEC_ONLY_RE =
    /return ([A-Za-z_$][\w$]*)\[`features\.unified_exec`\]=!0,\1\}\/\*codex-offline:feature-overrides-preserve-mcp-config\*\//;
  const FEATURE_OVERRIDES_TOOL_SEARCH_PATCHED_RE =
    /[`"]features\.tool_search[`"]\]=!0[\s\S]{0,160}[`"]features\.js_repl_tools_only[`"]\]=!0[\s\S]{0,160}[`"]features\.tool_suggest[`"]\]=!0[\s\S]{0,220}[`"]features\.tool_search_always_defer_mcp_tools[`"]\]=!0[\s\S]{0,220}[`"]features\.non_prefixed_mcp_tool_names[`"]\]=!0[\s\S]{0,220}[`"]features\.unavailable_dummy_tools[`"]\]=!0[\s\S]{0,120}\/\*codex-offline:feature-overrides-preserve-mcp-config\*\//;
  const FEATURE_OVERRIDES_TOOL_SEARCH_ONLY_RE =
    /return ([A-Za-z_$][\w$]*)\[`features\.unified_exec`\]=!0,\1\[`features\.tool_search`\]=!0,\1\}\/\*codex-offline:feature-overrides-preserve-mcp-config\*\//;
  const FEATURE_OVERRIDES_TOOL_SEARCH_JS_REPL_ONLY_RE =
    /return ([A-Za-z_$][\w$]*)\[`features\.unified_exec`\]=!0,\1\[`features\.tool_search`\]=!0,\1\[`features\.js_repl_tools_only`\]=!0,\1\}\/\*codex-offline:feature-overrides-preserve-mcp-config\*\//;
  const FEATURE_OVERRIDES_TOOL_SUGGEST_ONLY_RE =
    /return ([A-Za-z_$][\w$]*)\[`features\.unified_exec`\]=!0,\1\[`features\.tool_search`\]=!0,\1\[`features\.js_repl_tools_only`\]=!0,\1\[`features\.tool_suggest`\]=!0,\1\}\/\*codex-offline:feature-overrides-preserve-mcp-config\*\//;
  const BUNDLED_PLUGIN_CACHE_LOCK_NONFATAL_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:bundled-plugin-cache-lock-nonfatal*/');
  const BUNDLED_PLUGIN_CACHE_LOCK_CATEGORY_VALUE =
    '`plugin_cache_windows_file_lock`';
  const BUNDLED_PLUGIN_CACHE_LOCK_THROW_NEEDLE =
    'if(i!=null){if(Fo.warning(`bundled_plugins_marketplace_install_failed`,{safe:{errorCategory:Ho({error:i.error,platformFamily:e.platformFamily}),marketplaceName:t,platformFamily:e.platformFamily,...i.safe},sensitive:{error:i.error,marketplaceRoot:e.materializedMarketplace.marketplaceRoot,...i.sensitive}}),n)throw i.error;return!1}return!0}';
  const BUNDLED_PLUGIN_CACHE_LOCK_THROW_REPLACEMENT =
    'if(i!=null){let r=Ho({error:i.error,platformFamily:e.platformFamily});' +
    'if(Fo.warning(`bundled_plugins_marketplace_install_failed`,{safe:{errorCategory:r,marketplaceName:t,platformFamily:e.platformFamily,...i.safe},sensitive:{error:i.error,marketplaceRoot:e.materializedMarketplace.marketplaceRoot,...i.sensitive}}),' +
    `n&&r!==${BUNDLED_PLUGIN_CACHE_LOCK_CATEGORY_VALUE})throw i.error;` +
    `return r===${BUNDLED_PLUGIN_CACHE_LOCK_CATEGORY_VALUE}` +
    BUNDLED_PLUGIN_CACHE_LOCK_NONFATAL_PATCH_MARKER +
    '}return!0}';
  const BUNDLED_PLUGIN_CACHE_LOCK_THROW_RE =
    /if\(([A-Za-z_$][\w$]*)!=null\)\{if\(([A-Za-z_$][\w$]*)\.warning\(`bundled_plugins_marketplace_install_failed`,\{safe:\{errorCategory:([A-Za-z_$][\w$]*)\(\{error:\1\.error,platformFamily:e\.platformFamily\}\),marketplaceName:t,platformFamily:e\.platformFamily,\.\.\.\1\.safe\},sensitive:\{error:\1\.error,marketplaceRoot:e\.materializedMarketplace\.marketplaceRoot,\.\.\.\1\.sensitive\}\}\),n\)throw \1\.error;return!1\}return!0\}/g;
  const BUNDLED_PLUGIN_CACHE_LOCK_CATCH_THROW_RE =
    /catch\(([A-Za-z_$][\w$]*)\)\{if\(([A-Za-z_$][\w$]*)\.warning\(`bundled_plugins_marketplace_install_failed`,\{safe:\{errorCategory:([A-Za-z_$][\w$]*)\(\{error:\1,platformFamily:e\.platformFamily\}\),marketplaceName:t,platformFamily:e\.platformFamily\},sensitive:\{error:\1,marketplaceRoot:e\.materializedMarketplace\.marketplaceRoot\}\}\),n\)throw \1;return!1\}/g;
  const BUNDLED_PLUGIN_CACHE_LOCK_CURRENT_CATCH_THROW_RE =
    /catch\(([A-Za-z_$][\w$]*)\)\{if\(([A-Za-z_$][\w$]*)\.warning\([`"]bundled_plugins_marketplace_install_failed[`"],\{safe:\{errorCategory:([A-Za-z_$][\w$]*)\(\{error:\1,platformFamily:([A-Za-z_$][\w$]*)\.platformFamily\}\),marketplaceName:([A-Za-z_$][\w$]*),platformFamily:\4\.platformFamily\},sensitive:\{error:\1,marketplaceRoot:\4\.materializedMarketplace\.marketplaceRoot\}\}\),\4\.throwOnReconcileFailure\)throw \1;return\{/;
  const NODE_REPL_CONFIG_HELPER_RE =
    /\{\[`mcp_servers\.\$\{([A-Za-z_$][\w$]*)\}`\]:\{args:\[\],command:([A-Za-z_$][\w$]*),env:([A-Za-z_$][\w$]*)(,\.\.\.(?:[A-Za-z_$][\w$]*\.length===0|0===[A-Za-z_$][\w$]*\.length)\?\{\}:\{env_vars:Array\.from\([A-Za-z_$][\w$]*\)\}),startup_timeout_sec:120\}\}/;
  const NODE_REPL_CONFIG_HELPER_REPLACEMENT =
    '{[`mcp_servers.${$1}`]:{args:[`--disable-sandbox`],command:$2,env:$3$4,startup_timeout_sec:120},' +
    '[`features.tool_search`]:!0,' +
    '[`features.js_repl_tools_only`]:!0,' +
    '[`features.tool_suggest`]:!0,' +
    '[`features.tool_search_always_defer_mcp_tools`]:!0,' +
    '[`features.non_prefixed_mcp_tool_names`]:!0,' +
    '[`features.unavailable_dummy_tools`]:!0' +
    NODE_REPL_TOOL_SEARCH_FEATURE_PATCH_MARKER +
    '}' +
    NODE_REPL_DISABLE_SANDBOX_PATCH_MARKER;
  const COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE =
    /(?:async )?function(?: (?<functionName>[A-Za-z_$][\w$]*))?\(\{codexHome:(?<codexHome>[A-Za-z_$][\w$]*)(?:,env:(?<env>[A-Za-z_$][\w$]*)=process\.env)?,marketplaceName:(?<marketplaceName>[A-Za-z_$][\w$]*)=(?<marketplaceNameDefault>[^]+?),marketplaces:(?<marketplaces>[A-Za-z_$][\w$]*)(?:,pathExists:(?<pathExists>[A-Za-z_$][\w$]*)=(?<fsNamespace>[A-Za-z_$][\w$]*)\.existsSync)?\}\)\{(?:for\(let (?<marketplace>[A-Za-z_$][\w$]*) of (?<listMarketplaces>[A-Za-z_$][\w$.]*)\(\{marketplaceName:\k<marketplaceName>,marketplaces:\k<marketplaces>\}\)\)\{?(?:if\(\k<marketplace>\.plugins\.find\((?<pluginEntry1>[A-Za-z_$][\w$]*)=>\k<pluginEntry1>\.name===(?:`computer-use`|"computer-use"|[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*)&&\k<pluginEntry1>\.installed&&\k<pluginEntry1>\.enabled&&(?:`local`===\k<pluginEntry1>\.source\.type|\k<pluginEntry1>\.source\.type===`local`|"local"===\k<pluginEntry1>\.source\.type|\k<pluginEntry1>\.source\.type==="local")\)\?\.source\.type===[`"]local[`"]\)|let (?<foundVar>[A-Za-z_$][\w$]*)=\k<marketplace>\.plugins\.find\((?<pluginEntry2>[A-Za-z_$][\w$]*)=>\k<pluginEntry2>\.name===(?:`computer-use`|"computer-use"|[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*)&&\k<pluginEntry2>\.installed&&\k<pluginEntry2>\.enabled&&(?:`local`===\k<pluginEntry2>\.source\.type|\k<pluginEntry2>\.source\.type===`local`|"local"===\k<pluginEntry2>\.source\.type|\k<pluginEntry2>\.source\.type==="local")\);if\(\k<foundVar>\?\.source\.type===[`"]local[`"]\))return (?<computerUsePaths>[A-Za-z_$][\w$]*)\(\{codexHome:\k<codexHome>,env:\k<env>,pathExists:\k<pathExists>\}\);?\}?return \k<computerUsePaths>\(\{env:\k<env>,pathExists:\k<pathExists>\}\)|let (?:(?<bodyEnv>[A-Za-z_$][\w$]*)=process\.env,)?(?<installedVar>[A-Za-z_$][\w$]*)=[A-Za-z_$][\w$.]*\(\{marketplaceName:\k<marketplaceName>,marketplaces:\k<marketplaces>\}\)\.some\((?<marketplaceSome>[A-Za-z_$][\w$]*)=>\k<marketplaceSome>\.plugins\.some\((?<pluginEntry3>[A-Za-z_$][\w$]*)=>\k<pluginEntry3>\.name===(?:`computer-use`|"computer-use"|[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*)&&\k<pluginEntry3>\.installed&&\k<pluginEntry3>\.enabled&&(?:`local`===\k<pluginEntry3>\.source\.type|\k<pluginEntry3>\.source\.type===`local`|"local"===\k<pluginEntry3>\.source\.type|\k<pluginEntry3>\.source\.type==="local")\)\);return \k<installedVar>&&!(?:\k<env>|\k<bodyEnv>)\[[A-Za-z_$][\w$]*\]\?\.trim\(\)&&await [A-Za-z_$][\w$.]*\(\k<codexHome>\),[A-Za-z_$][\w$.]*\((?:\{codexHome:\k<installedVar>\?\k<codexHome>:null,env:\k<env>,pathExists:\k<pathExists>\}|\k<installedVar>\?\k<codexHome>:null,\k<bodyEnv>)\))\}/;
  const COMPUTER_USE_RESOURCE_RUNTIME_PATHS_CURRENT_RE =
    /function ([A-Za-z_$][\w$]*)\(\{codexHome:([A-Za-z_$][\w$]*),env:([A-Za-z_$][\w$]*)=process\.env,marketplaceName:([A-Za-z_$][\w$]*)=([^,{}]+),marketplaces:([A-Za-z_$][\w$]*),pathExists:([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)\.existsSync\}\)\{for\(let ([A-Za-z_$][\w$]*) of ([A-Za-z_$][\w$]*)\(\{marketplaceName:\4,marketplaces:\6\}\)\)if\(\9\.plugins\.find\(([A-Za-z_$][\w$]*)=>\11\.name===`computer-use`&&\11\.installed&&\11\.enabled&&\11\.source\.type===`local`\)\?\.source\.type===`local`\)return ([A-Za-z_$][\w$]*)\(\{codexHome:\2,env:\3,pathExists:\7\}\);return \12\(\{env:\3,pathExists:\7\}\)\}/;
  const COMPUTER_USE_FORWARD_THREAD_START_DIAGNOSTICS_NEEDLE =
    'try{this.logger.debug(`bridge_forwarded_to_transport`,{safe:{requestId:r,' +
    'method:t.method,conversationId:i??null,originWebcontentsId:e.id,' +
    'transportKind:this.options.transport.kind,pendingCount:this.pendingRequests.size},' +
    'sensitive:{}}),this.sendMessage(t),t.method===`turn/start`&&i!=null&&' +
    'this.prewarmedThreads.publishThreadStarted(i)}catch(n){';
  const COMPUTER_USE_FORWARD_INPUT_DIAGNOSTICS_V2_SAFE_FIELDS =
    'inputItemCount:_codexOfflineItems.length,' +
    'inputItemTypes:_codexOfflineItems.map(e=>e?.type).join(`,`),' +
    'mentionCount:_codexOfflineItems.filter(e=>e?.type===`mention`).length,' +
    'skillCount:_codexOfflineItems.filter(e=>e?.type===`skill`).length,' +
    'hasComputerUseMention:_codexOfflineItems.some(e=>typeof e?.path===`string`&&' +
    'e.path.includes(`plugin://computer-use`)),' +
    'hasComputerUseText:_codexOfflineItems.some(e=>typeof e?.text===`string`&&' +
    'e.text.includes(`plugin://computer-use`)),' +
    'mentionNames:_codexOfflineItems.filter(e=>e?.type===`mention`).map(e=>String(e?.name??``)).join(`|`),' +
    'mentionPaths:_codexOfflineItems.filter(e=>e?.type===`mention`).map(e=>String(e?.path??``)).join(`|`),' +
    'textElementCounts:_codexOfflineItems.filter(e=>e?.type===`text`).map(e=>Array.isArray(e?.text_elements)?e.text_elements.length:Array.isArray(e?.textElements)?e.textElements.length:-1).join(`,`),' +
    'textPrefix:String(_codexOfflineItems.find(e=>e?.type===`text`)?.text??``).slice(0,160)';
  const COMPUTER_USE_FORWARD_INPUT_DIAGNOSTICS_SAFE_FIELDS =
    'inputItemCount:_codexOfflineItems.length,' +
    'inputItemTypes:_codexOfflineItems.map(e=>e?.type).join(`,`),' +
    'mentionCount:_codexOfflineItems.filter(e=>e?.type===`mention`).length,' +
    'skillCount:_codexOfflineItems.filter(e=>e?.type===`skill`).length,' +
    'hasComputerUseMention:_codexOfflineItems.some(e=>typeof e?.path===`string`&&' +
    'e.path.includes(`plugin://computer-use`)),' +
    'hasComputerUseText:_codexOfflineItems.some(e=>typeof e?.text===`string`&&' +
    'e.text.includes(`plugin://computer-use`)),' +
    'mentionNames:_codexOfflineItems.filter(e=>e?.type===`mention`).map(e=>String(e?.name??``)).join(`|`),' +
    'mentionPaths:_codexOfflineItems.filter(e=>e?.type===`mention`).map(e=>String(e?.path??``)).join(`|`),' +
    'skillNames:_codexOfflineItems.filter(e=>e?.type===`skill`).map(e=>String(e?.name??``)).join(`|`),' +
    'skillPaths:_codexOfflineItems.filter(e=>e?.type===`skill`).map(e=>String(e?.path??``)).join(`|`),' +
    'textElementCounts:_codexOfflineItems.filter(e=>e?.type===`text`).map(e=>Array.isArray(e?.text_elements)?e.text_elements.length:Array.isArray(e?.textElements)?e.textElements.length:-1).join(`,`),' +
    'textPrefix:String(_codexOfflineItems.find(e=>e?.type===`text`)?.text??``).slice(0,160)';
  const COMPUTER_USE_INPUT_SKILL_INJECTION_CODE =
    'let _codexOfflineComputerUseSkillPath=this._codexOfflineComputerUseSkillPath??null;' +
    'if(t.method===`thread/start`){let _codexOfflineNodeDirs=t.params?.config?.[`mcp_servers.node_repl`]?.env?.NODE_REPL_NODE_MODULE_DIRS;' +
    'if(typeof _codexOfflineNodeDirs===`string`){let _codexOfflineNodeDir=_codexOfflineNodeDirs.split(`;`).map(e=>e.trim()).find(e=>/[\\\\/]computer-use[\\\\/][^\\\\/]+[\\\\/]node_modules[\\\\/]?$/i.test(e));' +
    'if(_codexOfflineNodeDir!=null){let _codexOfflineRoot=_codexOfflineNodeDir.replace(/[\\\\/]node_modules[\\\\/]?$/i,``),_codexOfflineSep=_codexOfflineRoot.includes(`\\\\`)?`\\\\`:`/`;' +
    '_codexOfflineComputerUseSkillPath=`${_codexOfflineRoot}${_codexOfflineSep}skills${_codexOfflineSep}computer-use${_codexOfflineSep}SKILL.md`,this._codexOfflineComputerUseSkillPath=_codexOfflineComputerUseSkillPath}}}' +
    'if(t.method===`turn/start`&&_codexOfflineComputerUseSkillPath!=null){let _codexOfflineInput=t.params?.input??t.params?.params?.input??null;' +
    'if(Array.isArray(_codexOfflineInput)&&_codexOfflineInput.some(e=>e?.type===`mention`&&typeof e?.path===`string`&&e.path.includes(`plugin://computer-use`))&&!_codexOfflineInput.some(e=>e?.type===`skill`&&(e?.name===`computer-use`||typeof e?.path===`string`&&e.path.includes(`computer-use`))))' +
    '_codexOfflineInput.push({type:`skill`,name:`computer-use`,path:_codexOfflineComputerUseSkillPath})}' +
    COMPUTER_USE_INPUT_SKILL_PATCH_MARKER;
  const COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE_BT =
    'this.options.logger.debug(`bridge_forwarded_to_transport`';
  const COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE_DQ =
    'this.options.logger.debug("bridge_forwarded_to_transport"';
  const COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE =
    COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE_BT;
  const COMPUTER_USE_THREAD_START_TOOL_SEARCH_CODE =
    'if(t.method===`thread/start`&&t.params?.config?.[`mcp_servers.node_repl`]!=null)' +
    '{let _codexOfflineNodeReplConfig=t.params.config[`mcp_servers.node_repl`];' +
    'if(_codexOfflineNodeReplConfig&&typeof _codexOfflineNodeReplConfig===`object`&&!Array.isArray(_codexOfflineNodeReplConfig))' +
    't.params.config={...t.params.config,[`mcp_servers.node_repl`]:{..._codexOfflineNodeReplConfig,args:Array.from(new Set([...(Array.isArray(_codexOfflineNodeReplConfig.args)?_codexOfflineNodeReplConfig.args:[]),`--disable-sandbox`]))},' +
    '[`features.tool_search`]:!0,' +
    '[`features.js_repl_tools_only`]:!0,[`features.tool_suggest`]:!0,' +
    '[`features.tool_search_always_defer_mcp_tools`]:!0,' +
    '[`features.non_prefixed_mcp_tool_names`]:!0,' +
    '[`features.unavailable_dummy_tools`]:!0}}' +
    COMPUTER_USE_THREAD_START_TOOL_SEARCH_PATCH_MARKER;
  const COMPUTER_USE_THREAD_START_TOOL_SEARCH_TOOL_SUGGEST_ONLY_CODE =
    'if(t.method===`thread/start`&&t.params?.config?.[`mcp_servers.node_repl`]!=null)' +
    '{t.params.config={...t.params.config,[`features.tool_search`]:!0,' +
    '[`features.js_repl_tools_only`]:!0,[`features.tool_suggest`]:!0}}' +
    COMPUTER_USE_THREAD_START_TOOL_SEARCH_PATCH_MARKER;
  const COMPUTER_USE_THREAD_START_TOOL_SEARCH_JS_REPL_ONLY_CODE =
    'if(t.method===`thread/start`&&t.params?.config?.[`mcp_servers.node_repl`]!=null)' +
    '{t.params.config={...t.params.config,[`features.tool_search`]:!0,' +
    '[`features.js_repl_tools_only`]:!0}}' +
    COMPUTER_USE_THREAD_START_TOOL_SEARCH_PATCH_MARKER;
  const COMPUTER_USE_THREAD_START_TOOL_SEARCH_FULL_FLAGS_ONLY_CODE =
    'if(t.method===`thread/start`&&t.params?.config?.[`mcp_servers.node_repl`]!=null)' +
    '{t.params.config={...t.params.config,[`features.tool_search`]:!0,' +
    '[`features.js_repl_tools_only`]:!0,[`features.tool_suggest`]:!0,' +
    '[`features.tool_search_always_defer_mcp_tools`]:!0,' +
    '[`features.non_prefixed_mcp_tool_names`]:!0,' +
    '[`features.unavailable_dummy_tools`]:!0}}' +
    COMPUTER_USE_THREAD_START_TOOL_SEARCH_PATCH_MARKER;
  const COMPUTER_USE_THREAD_START_TOOL_CONTEXT_DIAGNOSTICS_CODE =
    'if(t.method===`thread/start`){let _codexOfflineConfig=t.params?.config??{},' +
    '_codexOfflineDynamicTools=Array.isArray(t.params?.dynamicTools)?t.params.dynamicTools:[];' +
    'this.logger.info(`computer_use_thread_start_tool_context`,{safe:{' +
    'configKeys:_codexOfflineConfig&&typeof _codexOfflineConfig===`object`?' +
    'Object.keys(_codexOfflineConfig).sort().join(`|`):``,' +
    'hasToolSearchFeature:_codexOfflineConfig?.[`features.tool_search`]===!0,' +
    'hasToolSearchDeferMcpToolsFeature:_codexOfflineConfig?.[`features.tool_search_always_defer_mcp_tools`]===!0,' +
    'hasJsReplToolsOnlyFeature:_codexOfflineConfig?.[`features.js_repl_tools_only`]===!0,' +
    'hasNonPrefixedMcpToolNamesFeature:_codexOfflineConfig?.[`features.non_prefixed_mcp_tool_names`]===!0,' +
    'hasUnavailableDummyToolsFeature:_codexOfflineConfig?.[`features.unavailable_dummy_tools`]===!0,' +
    'hasToolSuggestFeature:_codexOfflineConfig?.[`features.tool_suggest`]===!0,' +
    'dynamicToolCount:_codexOfflineDynamicTools.length,' +
    'dynamicToolNames:_codexOfflineDynamicTools.map(e=>String(e?.name??``)).join(`|`),' +
    'dynamicToolNamespaces:_codexOfflineDynamicTools.map(e=>String(e?.namespace??``)).join(`|`),' +
    'dynamicToolDeferLoading:_codexOfflineDynamicTools.map(e=>e?.deferLoading===!0?`1`:`0`).join(`|`),' +
    'developerInstructionsLength:typeof t.params?.developerInstructions===`string`?t.params.developerInstructions.length:0,' +
    'computerUseSkillPathKnown:this._codexOfflineComputerUseSkillPath!=null},' +
    'sensitive:{dynamicTools:_codexOfflineDynamicTools,' +
    'developerInstructionsPrefix:String(t.params?.developerInstructions??``).slice(0,800)}})}' +
    COMPUTER_USE_THREAD_START_TOOL_CONTEXT_DIAGNOSTICS_PATCH_MARKER;
  const COMPUTER_USE_FORWARD_THREAD_START_DIAGNOSTICS_REPLACEMENT =
    'try{' +
    COMPUTER_USE_THREAD_START_TOOL_SEARCH_CODE +
    't.method===`thread/start`&&this.logger.info(' +
    '`computer_use_forward_thread_start_config`,{safe:{' +
    'hasConfig:t.params?.config!=null,' +
    'hasJsReplFeature:t.params?.config?.[`features.js_repl`]===!0,' +
    'hasNodeReplConfig:t.params?.config?.[`mcp_servers.node_repl`]!=null,' +
    'configKeyCount:t.params?.config&&typeof t.params.config===`object`?' +
    'Object.keys(t.params.config).length:0},sensitive:{' +
    'nodeReplConfig:t.params?.config?.[`mcp_servers.node_repl`]??null}});' +
    COMPUTER_USE_FORWARD_THREAD_START_DIAGNOSTICS_PATCH_MARKER +
    COMPUTER_USE_INPUT_SKILL_INJECTION_CODE +
    COMPUTER_USE_THREAD_START_TOOL_CONTEXT_DIAGNOSTICS_CODE +
    'if(t.method===`thread/start`||t.method===`turn/start`){let ' +
    '_codexOfflineInput=t.params?.input??t.params?.params?.input??null,' +
    '_codexOfflineItems=Array.isArray(_codexOfflineInput)?_codexOfflineInput:[];' +
    'this.logger.info(`computer_use_forward_input`,{safe:{method:t.method,' +
    COMPUTER_USE_FORWARD_INPUT_DIAGNOSTICS_SAFE_FIELDS +
    '},' +
    'sensitive:{}})}' +
    COMPUTER_USE_FORWARD_INPUT_DIAGNOSTICS_PATCH_MARKER +
    COMPUTER_USE_FORWARD_INPUT_DIAGNOSTICS_V2_PATCH_MARKER +
    COMPUTER_USE_FORWARD_INPUT_DIAGNOSTICS_V3_PATCH_MARKER +
    'this.logger.debug(`bridge_forwarded_to_transport`,{safe:{requestId:r,' +
    'method:t.method,conversationId:i??null,originWebcontentsId:e.id,' +
    'transportKind:this.options.transport.kind,pendingCount:this.pendingRequests.size},' +
    'sensitive:{}}),this.sendMessage(t),t.method===`turn/start`&&i!=null&&' +
    'this.prewarmedThreads.publishThreadStarted(i)}catch(n){';
  const COMPUTER_USE_MCP_STATUS_RESPONSE_NEEDLE =
    'this.logger.info(`response_routed`,{safe:{requestId:n,method:r?.method??null,' +
    'conversationId:r?.conversationId??null,originWebcontentsId:r?.originWebContentsId??null,' +
    'durationMs:u,hadPending:r!=null,hadInternalHandler:!1,targetDestroyed:d,' +
    'broadcastFallback:r!=null&&d===!0,errorCode:t.error?.code??null},sensitive:{}}),';
  const COMPUTER_USE_MCP_STATUS_RESPONSE_REPLACEMENT =
    'if(r?.method===`mcpServerStatus/list`){let _codexOfflineMcpServers=' +
    'Array.isArray(t.result?.data)?t.result.data:[],' +
    '_codexOfflineNodeRepl=_codexOfflineMcpServers.find(e=>e?.name===`node_repl`),' +
    '_codexOfflineNodeReplTools=_codexOfflineNodeRepl?.tools&&' +
    'typeof _codexOfflineNodeRepl.tools===`object`&&!Array.isArray(_codexOfflineNodeRepl.tools)?' +
    'Object.keys(_codexOfflineNodeRepl.tools):[];' +
    'this.logger.info(`computer_use_mcp_status_response`,{safe:{' +
    'serverCount:_codexOfflineMcpServers.length,' +
    'serverNames:_codexOfflineMcpServers.map(e=>String(e?.name??``)).join(`|`),' +
    'nodeReplSeen:_codexOfflineNodeRepl!=null,' +
    'nodeReplToolNames:_codexOfflineNodeReplTools.join(`|`)},' +
    'sensitive:{nodeRepl:_codexOfflineNodeRepl??null}})}' +
    COMPUTER_USE_MCP_STATUS_DIAGNOSTICS_PATCH_MARKER +
    COMPUTER_USE_MCP_STATUS_RESPONSE_NEEDLE;
  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_SPEC =
    '({namespace:`node_repl`,name:`js`,description:`Execute JavaScript in the persistent Node REPL used by Computer Use.`,inputSchema:{type:`object`,additionalProperties:!1,properties:{code:{type:`string`,description:`JavaScript source to execute in the persistent Node-backed kernel.`},timeout_ms:{type:`integer`,minimum:1,description:`Optional execution timeout in milliseconds.`},title:{type:`string`,minLength:1,maxLength:80,description:`Short user-facing description.`}},required:[`code`]}})';
  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_COMPAT_SPEC =
    '({name:`js`,description:`Execute JavaScript in the persistent Node REPL used by Computer Use. This forwards to node_repl.js.`,inputSchema:{type:`object`,additionalProperties:!1,properties:{code:{type:`string`,description:`JavaScript source to execute in the persistent Node-backed kernel.`},timeout_ms:{type:`integer`,minimum:1,description:`Optional execution timeout in milliseconds.`},title:{type:`string`,minLength:1,maxLength:80,description:`Short user-facing description.`}},required:[`code`]}})';
  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOLS_RETURN_RE =
    /return(\[\.\.\.[A-Za-z_$][\w$]*\?\[[A-Za-z_$][\w$]*\(\)\]:\[\],[\s\S]{0,900}?\]\.map\([A-Za-z_$][\w$]*=>\(\{\.\.\.[A-Za-z_$][\w$]*,namespace:[A-Za-z_$][\w$]*,[\s\S]{0,220}?\}\)\))/;
  // 26.707+ builds a function-only tool list and then, when the app-server
  // advertises namespace support, nests it under a single "Codex app" group.
  // The node_repl tool has to join the sibling namespace groups, never the
  // inner tools array: that array deserializes as function-only on the
  // app-server, so a namespace entry there fails thread/start with
  // "unknown variant `namespace`, expected `function`".
  // 26.908 moved the app-namespace description into a shared binding and
  // builds the function tools from a destructured `tools` parameter, so the
  // collection is an identifier rather than an inline array literal.
  // 26.1201 removed the `supportsNamespaces` fallback and returns the top-level
  // namespace array unconditionally using `eagerToolNames`/`deferredToolNames`.
  // 26.1209 passes that namespace array through the app-context validator:
  // `return(0,X.p)({channel:"tools",tools:[...]})`; 26.1212 Rspack emits direct
  // member calls (`return r.p({channel:"tools",tools:[...]})`). The wrapper is
  // captured and must be closed right after the array, otherwise the match is rejected.
  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOLS_TOP_LEVEL_RE =
    /(?<collection>[A-Za-z_$][\w$]*)\.map\((?<item>[A-Za-z_$][\w$]*)=>\(\{type:[`"]function[`"],\.\.\.\k<item>,\.\.\.(?<deferLoadingGuard>(?<supportsNamespaces>[A-Za-z_$][\w$]*)&&[^?]+|![A-Za-z_$][\w$]*\.has\(\k<item>\.name\)\|\|[A-Za-z_$][\w$]*\.includes\(\k<item>\.name\))\?\{deferLoading:!0\}:\{\}\}\)\);return(?:\s+\k<supportsNamespaces>\?|\s*(?!\k<supportsNamespaces>\?))(?<toolsWrapperOpen>(?:\(0,[A-Za-z_$][\w$.]*\)|[A-Za-z_$][\w$.]*)\(\{channel:[`"]tools[`"],tools:)?\[\{type:[`"]namespace[`"],name:(?<appNamespace>[A-Za-z_$][\w$.]*),description:(?<appDescription>[A-Za-z_$][\w$.]*),tools:(?<functionTools>[A-Za-z_$][\w$]*)\},\.\.\.(?<namespaceGroups>[A-Za-z_$][\w$]*)\](?::(?<fallbackTools>[A-Za-z_$][\w$]*))?(?<toolsWrapperClose>\}\))?(?:$|(?=[};]))/;
  // 26.924 destructures the handler options inside the body and no longer
  // receives a queryClient.
  // 26.928 always destructures `transport` and lets the mcp `codex_app`
  // `record_private_review` tool skip the execution claim, so the anchor keeps
  // that exact disjunct rather than widening to any claim condition.
  // 26.1021 wraps the handler body in a try block and removes the
  // `record_private_review` claim bypass.
  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_CANONICAL_RE =
    /(?<prefix>async function [A-Za-z_$][\w$]*\((?<options>[A-Za-z_$][\w$]*)\)\{(?:let [A-Za-z_$][\w$]*=\{[^{}]*\};)?(?:try\{)?(?:var [A-Za-z_$][\w$]*=[A-Za-z_$][\w$]*\(\);)?let\{scope:(?<scope>[A-Za-z_$][\w$]*),serverRequest:(?<serverRequest>[A-Za-z_$][\w$]*),hostId:(?<hostId>[A-Za-z_$][\w$]*),signal:(?<signal>[A-Za-z_$][\w$]*),transport:(?<transport>[A-Za-z_$][\w$]*)\}=\k<options>,\{id:(?<requestId>[A-Za-z_$][\w$]*),params:(?<params>[A-Za-z_$][\w$]*)\}=\k<serverRequest>,\{threadId:(?<threadId>[A-Za-z_$][\w$]*),tool:(?<tool>[A-Za-z_$][\w$]*)\}=\k<params>[\s\S]{0,4000}?if\(\k<signal>\?\.aborted\|\|(?:\(\k<transport>!==[`"]mcp[`"]\|\|\k<params>\.namespace!==[`"]codex_app[`"]\|\|\k<tool>!==[`"]record_private_review[`"]\)&&)?(?:[A-Za-z_$][\w$.]*\.dynamicToolCalls!=null|null!=[A-Za-z_$][\w$.]*\.dynamicToolCalls)&&!await [A-Za-z_$][\w$.]*\.dynamicToolCalls\.tryClaimExecution\(\{callId:\k<params>\.callId,hostId:\k<hostId>,threadId:\k<threadId>,turnId:\k<params>\.turnId\}\)\|\|\k<signal>\?\.aborted\)return!1;)/;
  const COMPUTER_USE_NODE_REPL_RESULT_TEXT_CODE =
    'let _codexOfflineNodeReplStringify=e=>{try{return JSON.stringify(e)}catch{return String(e)}};' +
    'let _codexOfflineNodeReplContentText=e=>Array.isArray(e)?e.map(e=>(e?.type===`text`||e?.type===`inputText`)?String(e.text??``):e?.text!=null?String(e.text):_codexOfflineNodeReplStringify(e)).join(`\\n`):``;' +
    'let _codexOfflineNodeReplText=(()=>{let e=_codexOfflineNodeReplResult;' +
    'for(let t of [e?.content,e?.contentItems,e?.toolResult?.content,e?.toolResult?.contentItems,e?.raw?.content,e?.raw?.contentItems]){let n=_codexOfflineNodeReplContentText(t);if(n.length>0)return n}' +
    'if(e?.structuredContent!=null)return _codexOfflineNodeReplStringify(e.structuredContent);' +
    'if(e?.toolResult?.structuredContent!=null)return _codexOfflineNodeReplStringify(e.toolResult.structuredContent);' +
    'if(e?.raw?.structuredContent!=null)return _codexOfflineNodeReplStringify(e.raw.structuredContent);' +
    'let t=_codexOfflineNodeReplContentText(e?.content??e?.contentItems);return t.length>0?t:_codexOfflineNodeReplStringify(e)??``})();';
  // Anchor on the bus definition itself: it resolves the per-host app-server
  // RPC. 26.1002 retired the bus that threw `AppServerManager RPC is not
  // connected`; the handler's chunk now resolves the host through a function
  // that prefers the AppServerManager RPC, falls back to the host's own client
  // and rejects with `AppServerManager RPC is unavailable for hostId`, and its
  // native callers chain `.sendRequest` on the result.
  // 26.1021 code-split the dynamic tool handler into initialize-app-host-services,
  // which imports the host resolver and invokes it inside the handler itself
  // right after dynamic_app_tool_renderer_execution_started.
  function findAppServerRequestBusName(content) {
    const definitionMatch = content.match(
      /function ([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{(?:let [A-Za-z_$][\w$]*=\{[^{}]*\};)?try\{var [A-Za-z_$][\w$]*=[A-Za-z_$][\w$]*\(\);let (?:[A-Za-z_$][\w$]*,)?([A-Za-z_$][\w$]*)=\2\.get\([A-Za-z_$][\w$]*,\3\),([A-Za-z_$][\w$]*)=\2\.get\([A-Za-z_$][\w$]*\);if\((?:\5!=null|null!=\5)&&[^{};]*\)try\{return \5\.forHost\(\3\)\}catch\{\}let\{client:([A-Za-z_$][\w$]*)\}=\4;if\((?:\6!=null|null!=\6)\)return \6\.rpc;[\s\S]{0,1200}?Error\(`AppServerManager RPC is unavailable for hostId: \$\{\3\}`\)/,
    );
    if (definitionMatch?.[1]) return definitionMatch[1];

    const handlerCallerMatch = content.match(
      /[`"]dynamic_app_tool_renderer_execution_started[`"][\s\S]{0,300}?[`"]Missing threadId for dynamic tool call request[`"][\s\S]{0,200}?let [A-Za-z_$][\w$]*=(?:\(0,)?([A-Za-z_$][\w$.]*)\)?\([A-Za-z_$][\w$]*\),[A-Za-z_$][\w$]*=(?:\(0,)?([A-Za-z_$][\w$.]*)\)?\(/,
    );
    if (handlerCallerMatch?.[2]) {
      return handlerCallerMatch[0].includes(`(0,${handlerCallerMatch[2]})`)
        ? `(0,${handlerCallerMatch[2]})`
        : handlerCallerMatch[2];
    }
    return null;
  }
  // The response helpers are minified per build; reuse the ones the handler
  // itself calls for this request instead of naming them. 26.1002 passes the
  // thread to that call as well.
  function findDynamicToolCallResponder(handlerBody, groups) {
    const match = handlerBody.match(
      new RegExp(
        `(?:\\(0,([A-Za-z_$][\\w$.]*)\\)|([A-Za-z_$][\\w$.]*))` +
        `\\(\\{dispatchMessageFromView:\\(([A-Za-z_$][\\w$]*),([A-Za-z_$][\\w$]*)\\)=>([A-Za-z_$][\\w$.]*)\\.dispatchMessage\\(\\3,\\4\\),` +
        `hostId:${escapeRegExp(groups.hostId)},method:${escapeRegExp(groups.serverRequest)}\\.method,` +
        `threadId:${escapeRegExp(groups.threadId)},` +
        `response:\\{id:(?:\\(0,([A-Za-z_$][\\w$.]*)\\)|([A-Za-z_$][\\w$.]*))\\(${escapeRegExp(groups.requestId)}\\),`,
      ),
    );
    if (!match) return null;
    const respond = match[1] ? `(0,${match[1]})` : match[2];
    const messageBus = match[5];
    const requestIdFn = match[6] ? `(0,${match[6]})` : match[7];
    return { respond, messageBus, requestIdFn };
  }
  function computerUseNodeReplDynamicToolCallReplacement(...args) {
    const groups = args.at(-1);
    const source = args.at(-2);
    const offset = args.at(-3);
    const appServerRequestFn = findAppServerRequestBusName(source);
    if (!appServerRequestFn) {
      throw new Error(
        'Could not locate app-server request bus for Computer Use node_repl.js bridge.',
      );
    }
    const handlerEnd = offset + args[0].length;
    const responder = findDynamicToolCallResponder(
      source.slice(handlerEnd, handlerEnd + 4000),
      groups,
    );
    if (!responder) {
      throw new Error(
        'Could not locate response helpers for Computer Use node_repl.js bridge.',
      );
    }
    return (
      groups.prefix +
      `if(${groups.params}.namespace===\`node_repl\`&&${groups.tool}===\`js\`){` +
      'let _codexOfflineNodeReplResult,_codexOfflineNodeReplResponse;try{' +
      `_codexOfflineNodeReplResult=await ${appServerRequestFn}(${groups.scope},${groups.hostId}).sendRequest(` +
      '`mcpServer/tool/call`,{threadId:' + groups.threadId +
      ',server:`node_repl`,tool:`js`,arguments:' + groups.params + '.arguments});' +
      COMPUTER_USE_NODE_REPL_RESULT_TEXT_CODE +
      '_codexOfflineNodeReplResponse={contentItems:[{type:`inputText`,text:_codexOfflineNodeReplText}],success:_codexOfflineNodeReplResult?.isError!==!0}' +
      '}catch(_codexOfflineNodeReplError){_codexOfflineNodeReplResponse={contentItems:[{type:`inputText`,text:String(_codexOfflineNodeReplError?.message??_codexOfflineNodeReplError)}],success:!1}}' +
      COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_PATCH_MARKER +
      `return ${responder.respond}({dispatchMessageFromView:(e,t)=>${responder.messageBus}.dispatchMessage(e,t),hostId:${groups.hostId},method:${groups.serverRequest}.method,threadId:${groups.threadId},response:{id:${responder.requestIdFn}(${groups.requestId}),result:_codexOfflineNodeReplResponse}}),!0}`
    );
  }
  // 26.1209 turned the dynamic tool handler into a returning call: callTool()
  // passes `{scope,params,hostId,signal,transport,callerSource}` (no
  // serverRequest), the handler returns the `{contentItems,success}` result
  // (or null when it does not own the call) and the caller sends the
  // response. The claim guard therefore ends with `return null;`, and the
  // bridge returns its result instead of dispatching a response itself.
  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_RETURNING_RE =
    /(?<prefix>async function [A-Za-z_$][\w$]*\((?<options>[A-Za-z_$][\w$]*)\)\{(?:let [A-Za-z_$][\w$]*=\{[^{}]*\};)?(?:try\{)?let\{scope:(?<scope>[A-Za-z_$][\w$]*),params:(?<params>[A-Za-z_$][\w$]*),hostId:(?<hostId>[A-Za-z_$][\w$]*),signal:(?<signal>[A-Za-z_$][\w$]*),transport:(?<transport>[A-Za-z_$][\w$]*)\}=\k<options>,\{threadId:(?<threadId>[A-Za-z_$][\w$]*),tool:(?<tool>[A-Za-z_$][\w$]*)\}=\k<params>[\s\S]{0,4000}?if\(\k<signal>\?\.aborted\|\|(?:[A-Za-z_$][\w$.]*\.dynamicToolCalls!=null|null!=[A-Za-z_$][\w$.]*\.dynamicToolCalls)&&!await [A-Za-z_$][\w$.]*\.dynamicToolCalls\.tryClaimExecution\(\{callId:\k<params>\.callId,hostId:\k<hostId>,threadId:\k<threadId>,turnId:\k<params>\.turnId\}\)\|\|\k<signal>\?\.aborted\)return null;)/;
  function computerUseNodeReplDynamicToolCallReturningReplacement(...args) {
    const groups = args.at(-1);
    const source = args.at(-2);
    const appServerRequestFn = findAppServerRequestBusName(source);
    if (!appServerRequestFn) {
      throw new Error(
        'Could not locate app-server request bus for Computer Use node_repl.js bridge.',
      );
    }
    return (
      groups.prefix +
      `if(${groups.params}.namespace===\`node_repl\`&&${groups.tool}===\`js\`){` +
      'let _codexOfflineNodeReplResult,_codexOfflineNodeReplResponse;try{' +
      `_codexOfflineNodeReplResult=await ${appServerRequestFn}(${groups.scope},${groups.hostId}).sendRequest(` +
      '`mcpServer/tool/call`,{threadId:' + groups.threadId +
      ',server:`node_repl`,tool:`js`,arguments:' + groups.params + '.arguments});' +
      COMPUTER_USE_NODE_REPL_RESULT_TEXT_CODE +
      '_codexOfflineNodeReplResponse={contentItems:[{type:`inputText`,text:_codexOfflineNodeReplText}],success:_codexOfflineNodeReplResult?.isError!==!0}' +
      '}catch(_codexOfflineNodeReplError){_codexOfflineNodeReplResponse={contentItems:[{type:`inputText`,text:String(_codexOfflineNodeReplError?.message??_codexOfflineNodeReplError)}],success:!1}}' +
      COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_PATCH_MARKER +
      'return _codexOfflineNodeReplResponse}'
    );
  }
  const COMPUTER_USE_NODE_REPL_NAMESPACE_TOOL_SPEC =
    '{type:`function`,name:`js`,description:`Execute JavaScript in the persistent Node REPL used by Computer Use.`,' +
    'inputSchema:{type:`object`,additionalProperties:!1,properties:{code:{type:`string`,' +
    'description:`JavaScript source to execute in the persistent Node-backed kernel.`},' +
    'timeout_ms:{type:`integer`,minimum:1,description:`Optional execution timeout in milliseconds.`},' +
    'title:{type:`string`,minLength:1,maxLength:80,description:`Short user-facing description.`}},' +
    'required:[`code`]}}';
  const COMPUTER_USE_NODE_REPL_NAMESPACE_GROUP_SPEC =
    '{type:`namespace`,name:`node_repl`,description:`Node REPL tools for Computer Use.`,' +
    `tools:[${COMPUTER_USE_NODE_REPL_NAMESPACE_TOOL_SPEC}]}`;
  function computerUseNodeReplDynamicToolsTopLevelReplacement(...args) {
    const {
      collection,
      item,
      deferLoadingGuard,
      supportsNamespaces,
      appNamespace,
      appDescription,
      functionTools,
      namespaceGroups,
      fallbackTools,
      toolsWrapperOpen,
      toolsWrapperClose,
    } = args.at(-1);
    if (Boolean(supportsNamespaces) !== Boolean(fallbackTools)) {
      return args[0];
    }
    if (Boolean(toolsWrapperOpen) !== Boolean(toolsWrapperClose)) {
      return args[0];
    }
    if (toolsWrapperOpen && supportsNamespaces) {
      return args[0];
    }
    const namespaceArray =
      `[{type:\`namespace\`,name:${appNamespace},` +
      `description:${appDescription},tools:${functionTools}},` +
      `...${namespaceGroups},${COMPUTER_USE_NODE_REPL_NAMESPACE_GROUP_SPEC}]`;
    const toolsWrapperPrefix = toolsWrapperOpen
      ? (toolsWrapperOpen.startsWith('(') ? toolsWrapperOpen : ` ${toolsWrapperOpen}`)
      : '';
    return (
      `${collection}.map(${item}=>({type:\`function\`,...${item},` +
      `...${deferLoadingGuard}?{deferLoading:!0}:{}}));` +
      (supportsNamespaces
        ? `return ${supportsNamespaces}?${namespaceArray}:${fallbackTools}.concat([${COMPUTER_USE_NODE_REPL_NAMESPACE_TOOL_SPEC}])`
        : `return${toolsWrapperPrefix}${namespaceArray}${toolsWrapperClose ?? ''}`) +
      COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_PATCH_MARKER
    );
  }
  function patchComputerUseNodeReplDynamicTools(content) {
    if (content.includes(COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_PATCH_MARKER)) {
      return { content, alreadyCorrect: true, patched: false };
    }

    let next = content.replace(
      COMPUTER_USE_NODE_REPL_DYNAMIC_TOOLS_RETURN_RE,
      (_match, toolListExpression) =>
        `return${toolListExpression}.concat([` +
        `${COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_SPEC},` +
        `${COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_COMPAT_SPEC}])` +
        COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_PATCH_MARKER,
    );
    if (next !== content) {
      return { content: next, alreadyCorrect: false, patched: true };
    }

    next = content.replace(
      COMPUTER_USE_NODE_REPL_DYNAMIC_TOOLS_TOP_LEVEL_RE,
      computerUseNodeReplDynamicToolsTopLevelReplacement,
    );
    return { content: next, alreadyCorrect: false, patched: next !== content };
  }
  function patchComputerUseNodeReplDynamicToolCall(content) {
    let next = content.replace(
      COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_CANONICAL_RE,
      computerUseNodeReplDynamicToolCallReplacement,
    );
    if (next !== content) {
      return { content: next, alreadyCorrect: false, patched: true };
    }
    next = content.replace(
      COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_RETURNING_RE,
      computerUseNodeReplDynamicToolCallReturningReplacement,
    );
    return { content: next, alreadyCorrect: false, patched: next !== content };
  }
  // 26.831 moved archived-thread loading into the data-controls component.
  // 26.1007 turned the loader into an async generator that yields each
  // `thread/list` page to a React Query streamed query (one per host), so the
  // anchor is the generator itself with its exact `throwIfAborted`/`yield`
  // sequencing; an upstream rewrite still fails closed.
  // 26.1103 bundles this as an anonymous async generator expression without
  // an identifier before the parameter list.
  // 26.1212 passes `coalesce:!1` in the `thread/list` request options.
  // 26.1215 adds `timeoutMs` in request options and extracts the async
  // formattedTitle mapper into an imported helper `eT.p(e.data,r)`.
  // 26.1218 emits an optional `"use owl ...";` directive prologue at the start
  // of the async generator body.
  const ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE =
    /async function\*(?<fn>[A-Za-z_$][\w$]*)?\((?<client>[A-Za-z_$][\w$]*),(?<host>[A-Za-z_$][\w$]*),(?<signal>[A-Za-z_$][\w$]*)\)\{(?<directive>"use [^"]+";|'use [^']+';)?let (?<send>[A-Za-z_$][\w$]*)=(?:(?:\(0,)?(?<sendFn>[A-Za-z_$][\w$.]*)\)?)\(\k<client>,\k<host>\),(?<seen>[A-Za-z_$][\w$]*)=new Set,(?<cursor>[A-Za-z_$][\w$]*)=null;do\{\k<signal>\.throwIfAborted\(\);let (?<page>[A-Za-z_$][\w$]*)=await \k<send>\.sendRequest\([`"]thread\/list[`"],\{archived:!0,cursor:\k<cursor>,limit:100,modelProviders:null,sortKey:[`"]updated_at[`"],sourceKinds:(?<sourceKinds>[A-Za-z_$][\w$.]*),useStateDbOnly:!0\},(?<requestOptions>\{priority:[`"]background[`"],source:[`"]thread_list[`"](?:,coalesce:!1)?(?:,timeoutMs:[0-9eE_]+)?\})\);if\(\k<signal>\.throwIfAborted\(\),yield (?<yieldExpr>\k<page>\.data|(?:\(0,)?[A-Za-z_$][\w$.]*\)?\(\k<page>\.data,\k<signal>\)|async function\([A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*\)\{let [A-Za-z_$][\w$]*=await (?:\(0,)?[A-Za-z_$][\w$.]*\)?\([A-Za-z_$][\w$]*\.map\([A-Za-z_$][\w$.]*\),[A-Za-z_$][\w$]*\);return [A-Za-z_$][\w$]*\.map\(\([A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*\)=>\(\{\.\.\.[A-Za-z_$][\w$]*,formattedTitle:[A-Za-z_$][\w$]*\[[A-Za-z_$][\w$]*\]\}\)\)\}\(\k<page>\.data,\k<signal>\)),(?:(?:\k<cursor>=\k<page>\.nextCursor,\k<cursor>!=null|\k<cursor>=\k<page>\.nextCursor,null!=\k<cursor>|null!=\(\k<cursor>=\k<page>\.nextCursor\))&&\k<seen>\.has\(\k<cursor>\)\))throw Error\([`"]App Server repeated an archived thread list cursor[`"]\);(?:\k<cursor>!=null|null!=\k<cursor>)&&\k<seen>\.add\(\k<cursor>\)\}while\((?:\k<cursor>!=null|null!=\k<cursor>)\)\}/;
  function archivedThreadsReturnExpression(archived, failed, threads) {
    return `${archived}?(${failed}&&${threads}.length===0?` +
      `(globalThis.__codexOfflineArchivedThreadsCache??${threads}):` +
      `(globalThis.__codexOfflineArchivedThreadsCache=${threads},${threads})):${threads}`;
  }
  function patchArchivedThreadsPartialList(content) {
    let next = content.replace(
        ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE,
        (_match, ...args) => {
          const { fn, client, host, signal, directive, send, sendFn, seen, cursor, page, sourceKinds, requestOptions, yieldExpr } =
            args.at(-1);
          const failed = '_codexOfflineArchiveListFailed';
          const threads = '_codexOfflineArchivedThreads';
          const cache = '_codexOfflineArchivedThreadsCache';
          const pageData = '_codexOfflineArchivedPageData';
          const invokeSend = sendFn.includes('.') ? `(0,${sendFn})` : sendFn;
          // Pages already yielded stay in the streamed query; a failure is
          // recorded instead of rethrown (aborts still propagate), and the last
          // complete list for this host is replayed only when nothing arrived.
          return (
            `async function*${fn ?? ''}(${client},${host},${signal}){${directive ?? ''}` +
            `let ${send}=${invokeSend}(${client},${host}),${seen}=new Set,${cursor}=null,` +
            `${failed}=!1,${threads}=[];` +
            `try{do{${signal}.throwIfAborted();let ${page}=await ${send}.sendRequest(` +
            `\`thread/list\`,{archived:!0,cursor:${cursor},limit:100,modelProviders:null,` +
            `sortKey:\`updated_at\`,sourceKinds:${sourceKinds},useStateDbOnly:!0},` +
            `${requestOptions});` +
            `${signal}.throwIfAborted();let ${pageData}=await (${yieldExpr});` +
            `${threads}.push(...${pageData});yield ${pageData};` +
            `if(${cursor}=${page}.nextCursor,` +
            `${cursor}!=null&&${seen}.has(${cursor}))throw Error(` +
            `\`App Server repeated an archived thread list cursor\`);` +
            `${cursor}!=null&&${seen}.add(${cursor})}while(${cursor}!=null)}` +
            `catch(_codexOfflineArchiveListError){if(${signal}.aborted)throw _codexOfflineArchiveListError;${failed}=!0}` +
            `let ${cache}=globalThis.__codexOfflineArchivedThreadsCache??={};` +
            `${failed}&&${threads}.length===0?` +
            `${cache}[${host}]!=null&&(yield ${cache}[${host}]):` +
            `${cache}[${host}]=${threads}}` +
            ARCHIVED_THREADS_PARTIAL_LIST_PATCH_MARKER +
            ARCHIVED_THREADS_CACHE_FALLBACK_PATCH_MARKER
          );
        },
    );
    return { content: next, alreadyCorrect: false, patched: next !== content };
  }
  // The archived settings panel (Settings → Data controls → Archived) combines
  // the LOCAL archived-thread query error with CLOUD archive-source errors into
  // one isError prop. Those network queries fail while OFFLINE, forcing the whole
  // panel into its error state and hiding the perfectly good local archived
  // conversations. Drop the cloud terms so local archived chats still
  // render offline; a genuine local query failure (localErr) still shows the
  // error state. Root cause of issue #55's "archived disappears when offline".
  function patchArchivedSettingsOfflineVisibility(content) {
    if (content.includes(ARCHIVED_SETTINGS_OFFLINE_LOCAL_VISIBILITY_PATCH_MARKER)) {
      return { content, alreadyCorrect: true, patched: false };
    }

    const archivedPanelAnchor = content.indexOf('archivedChats:');
    if (archivedPanelAnchor < 0) {
      return { content, alreadyCorrect: false, patched: false };
    }
    // Prop keys (archivedChats … isError … onLoadNextPage) are stable component
    // prop names; the isError value is a minified local we capture and rewrite.
    const isErrorPropMatch = content
      .slice(archivedPanelAnchor, archivedPanelAnchor + 1200)
      .match(/isError:([A-Za-z_$][\w$]*),onLoadNextPage:/);
    if (isErrorPropMatch) {
      const isErrorVar = isErrorPropMatch[1];
      const currentAliasedErrorRe = new RegExp(
        '(^|[^\\w$])(' +
          isErrorVar +
          ')=([A-Za-z_$][\\w$]*)\\.length===0&&\\((' +
          '[A-Za-z_$][\\w$]*)&&([A-Za-z_$][\\w$]*)\\|\\|' +
          '[A-Za-z_$][\\w$]*==null&&[A-Za-z_$][\\w$]*\\|\\|' +
          '[A-Za-z_$][\\w$]*&&[A-Za-z_$][\\w$]*==null&&[A-Za-z_$][\\w$]*\\)(?=[,;)])',
      );
      if (currentAliasedErrorRe.test(content)) {
        const next = content
          .replace(
            currentAliasedErrorRe,
            (_match, prefix, errorVar, itemsVar, localAvailableVar, localErrorVar) =>
              `${prefix}${errorVar}=${itemsVar}.length===0&&${localAvailableVar}&&${localErrorVar}`,
          )
          .replace(
            `isError:${isErrorVar},onLoadNextPage:`,
            `isError:${isErrorVar}${ARCHIVED_SETTINGS_OFFLINE_LOCAL_VISIBILITY_PATCH_MARKER},onLoadNextPage:`,
          );
        if (next !== content) {
          return { content: next, alreadyCorrect: false, patched: true };
        }
      }
      const combinedErrorRe = new RegExp(
        '(^|[^\\w$])(' + isErrorVar + ')=([A-Za-z_$][\\w$]*)\\|\\|' +
          '[A-Za-z_$][\\w$]*==null&&[A-Za-z_$][\\w$]*(?=[,;)])',
      );
      if (combinedErrorRe.test(content)) {
        const next = content.replace(
          combinedErrorRe,
          (_match, prefix, errorVar, localErrorVar) =>
            `${prefix}${errorVar}=${localErrorVar}` +
            ARCHIVED_SETTINGS_OFFLINE_LOCAL_VISIBILITY_PATCH_MARKER,
        );
        if (next !== content) {
          return { content: next, alreadyCorrect: false, patched: true };
        }
      }
    }

    // 26.1007 moved the local (and durable-host) archive errors into their own
    // `isLocalArchiveError`/`isDurableArchiveError` props, leaving only the
    // cloud-task and ChatGPT-conversation terms in the combined isError. Swap
    // those network terms for the local error expression passed a few props
    // earlier, so the offline semantics stay items-empty + local query error.
    const currentErrorPropRe =
      /isLocalArchiveError:(?<localError>[A-Za-z_$][\w$]*&&[A-Za-z_$][\w$]*),(?<between>[^]{0,600}?)isError:(?:(?<items>[A-Za-z_$][\w$]*)\.length===0|0===(?<itemsInverted>[A-Za-z_$][\w$]*)\.length)&&\((?:[A-Za-z_$][\w$]*==null|null==[A-Za-z_$][\w$]*)&&[A-Za-z_$][\w$]*\|\|[A-Za-z_$][\w$]*&&(?:[A-Za-z_$][\w$]*==null|null==[A-Za-z_$][\w$]*)&&[A-Za-z_$][\w$]*\)(?=,chatGptArchiveError:)/;
    const currentErrorPropMatch = currentErrorPropRe.exec(
      content.slice(archivedPanelAnchor, archivedPanelAnchor + 1200),
    );
    if (currentErrorPropMatch) {
      const { localError, between, items, itemsInverted } = currentErrorPropMatch.groups;
      const itemsVar = items || itemsInverted;
      const absoluteStart = archivedPanelAnchor + currentErrorPropMatch.index;
      const absoluteEnd = absoluteStart + currentErrorPropMatch[0].length;
      return {
        content:
          content.slice(0, absoluteStart) +
          `isLocalArchiveError:${localError},${between}` +
          `isError:${itemsVar}.length===0&&${localError}` +
          ARCHIVED_SETTINGS_OFFLINE_LOCAL_VISIBILITY_PATCH_MARKER +
          content.slice(absoluteEnd),
        alreadyCorrect: false,
        patched: true,
      };
    }

    // 26.1111 replaced the individual archive error/fetching props with a
    // unified `archiveSources` array (`device`, `cloudChats`, `chatgpt`). Filter
    // it to `device` so local archive state still renders while offline cloud
    // errors neither suppress the empty state nor show cloud retry rows.
    const archiveSourcesPropsRe =
      /(?<prefix>\{archivedChats:[A-Za-z_$][\w$]*,backSlot:[A-Za-z_$][\w$]*,projects:[A-Za-z_$][\w$]*,hostId:[A-Za-z_$][\w$]*,localChatsAvailable:[A-Za-z_$][\w$]*,archiveSources:)(?<sources>[A-Za-z_$][\w$]*)(?<suffix>,hasNextPage:[^,}]{1,120},isAutomationHistoryLoading:[^,}]{1,120},isFetchingNextPage:[^,}]{1,120},onLoadNextPage:[A-Za-z_$][\w$]*\})/g;
    let archiveSourcesMatches = 0;
    const nextByArchiveSources = content.replace(
      archiveSourcesPropsRe,
      (...args) => {
        archiveSourcesMatches += 1;
        const { prefix, sources, suffix } = args.at(-1);
        return (
          `${prefix}${sources}.filter(e=>e.source===\`device\`)${ARCHIVED_SETTINGS_OFFLINE_LOCAL_VISIBILITY_PATCH_MARKER}` +
          suffix
        );
      },
    );
    if (archiveSourcesMatches === 1) {
      return { content: nextByArchiveSources, alreadyCorrect: false, patched: true };
    }
    if (archiveSourcesMatches > 1) {
      throw new Error(
        `Expected exactly one archived settings panel archiveSources prop, matched ${archiveSourcesMatches}.`,
      );
    }

    return { content, alreadyCorrect: false, patched: false };
  }
  const BUNDLED_BROWSER_PLUGINS_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:bundled-browser-plugins-no-force-reload*/');
  const CHROME_DESCRIPTOR_RE =
    /(\{forceReload:!0,)(?:installWhenMissing:!0,)?(name:lt,isAvailable:\(\{buildFlavor:([A-Za-z_$][\w$]*),features:([A-Za-z_$][\w$]*)\}\)=>)(\4\.externalBrowserUseAllowed&&Yn\(\3\))(\})/;
  const CHROME_DESCRIPTOR_CURRENT_RE =
    /(\{\.\.\.[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\.chrome,)(syncInstallStateWithChromeExtension:!0,isAvailable:\(\{buildFlavor:([A-Za-z_$][\w$]*),features:([A-Za-z_$][\w$]*)\}\)=>)(\4\.externalBrowserUseAllowed&&(?:[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*|\(0,[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\))\(\3\))(\})/;
  const CHROME_DESCRIPTOR_PATCHED_RE =
    /\{installWhenMissing:!0,name:lt,isAvailable:\(\{buildFlavor:[A-Za-z_$][\w$]*,features:[A-Za-z_$][\w$]*\}\)=>\/\*codex-offline:bundled-browser-plugins-no-force-reload\*\/!0\}/;
  const CHROME_DESCRIPTOR_CURRENT_PATCHED_RE =
    /\{\.\.\.[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\.chrome,installWhenMissing:!0,syncInstallStateWithChromeExtension:!0,isAvailable:\(\{buildFlavor:[A-Za-z_$][\w$]*,features:[A-Za-z_$][\w$]*\}\)=>\/\*codex-offline:bundled-browser-plugins-no-force-reload\*\/!0\}/;
  const BROWSER_USE_DESCRIPTOR_RE =
    /(\{autoInstallOptOutKey:([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\(\2\.([A-Za-z_$][\w$]*)\),(?:forceReload:!0,)?installWhenMissing:!0,name:\2\.\4,isAvailable:\(\{features:([A-Za-z_$][\w$]*)\}\)=>)(\5\.inAppBrowserUseAllowed(?:\|\|\5\.externalBrowserUseAllowed)?)(,migrate:([A-Za-z_$][\w$]*)\})/;
  const BROWSER_USE_DESCRIPTOR_PATCHED_RE =
    /\{autoInstallOptOutKey:[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\([A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\),installWhenMissing:!0,name:[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*,isAvailable:\(\{features:[A-Za-z_$][\w$]*\}\)=>\/\*codex-offline:bundled-browser-plugins-no-force-reload\*\/!0,migrate:[A-Za-z_$][\w$]*\}/;
  const BROWSER_USE_DESCRIPTOR_CURRENT_RE =
    /(\{\.\.\.[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\.browser,)(autoInstallOptOutKey:(?:\(0,[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\)|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\),)(isAvailable:\(\{features:([A-Za-z_$][\w$]*)\}\)=>)(?:\4\.inAppBrowserUseAllowed(?:\|\|\4\.externalBrowserUseAllowed)?)(,migrate:)/;
  const BROWSER_USE_DESCRIPTOR_CURRENT_PATCHED_RE =
    /\{\.\.\.[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\.browser,autoInstallOptOutKey:(?:\(0,[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\)|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\),installWhenMissing:!0,isAvailable:\(\{features:[A-Za-z_$][\w$]*\}\)=>\/\*codex-offline:bundled-browser-plugins-no-force-reload\*\/!0,migrate:/;
  const SYNC_EXTERNAL_BROWSER_DESCRIPTOR_RE =
    /\{(?:forceReload:!0,)?name:([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?),syncInstallStateWithChromeExtension:!0,isAvailable:\(\{(buildFlavor:[A-Za-z_$][\w$]*(?:,env:[A-Za-z_$][\w$]*)?,features:([A-Za-z_$][\w$]*))\}\)=>(?:(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\([A-Za-z_$][\w$]*(?:,[A-Za-z_$][\w$]*)?\)&&\3\.externalBrowserUseAllowed)|(?:\3\.externalBrowserUseAllowed&&[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\([A-Za-z_$][\w$]*\)))(\})/g;
  const SYNC_EXTERNAL_BROWSER_DESCRIPTOR_PATCHED_RE =
    /\{installWhenMissing:!0,name:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?,syncInstallStateWithChromeExtension:!0,isAvailable:\(\{buildFlavor:[A-Za-z_$][\w$]*(?:,env:[A-Za-z_$][\w$]*)?,features:[A-Za-z_$][\w$]*\}\)=>\/\*codex-offline:bundled-browser-plugins-no-force-reload\*\/!0\}/;
  const IN_APP_BROWSER_DESCRIPTOR_RE =
    /(\{forceReload:!0,name:([A-Za-z_$][\w$]*)\.On,isAvailable:\(\{buildFlavor:([A-Za-z_$][\w$]*),features:([A-Za-z_$][\w$]*)\}\)=>)(Jn\(\3\)&&\4\.externalBrowserUseAllowed)(\})/;
  const IN_APP_BROWSER_DESCRIPTOR_PATCHED_RE =
    /\{installWhenMissing:!0,name:[A-Za-z_$][\w$]*\.On,isAvailable:\(\{buildFlavor:[A-Za-z_$][\w$]*,features:[A-Za-z_$][\w$]*\}\)=>\/\*codex-offline:bundled-browser-plugins-no-force-reload\*\/!0\}/;
  const BUNDLED_RUNTIME_PLUGIN_NAMES = [
    'computer-use',
    'documents',
    'spreadsheets',
    'presentations',
  ];
  const BUNDLED_RUNTIME_MARKETPLACE_FILTER_PATCH_MARKER =
    '/*codex-offline:bundled-runtime-plugins*/';
  const BUNDLED_RUNTIME_MARKETPLACE_FILTER_RE =
    /function\s+([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*)\)\{let\s+([A-Za-z_$][\w$]*)=new Set\(\2\.(enabledPluginNames|marketplacePluginNames)\);return\{\.\.\.\2\.marketplace,plugins:\2\.marketplace\.plugins\.filter\(([A-Za-z_$][\w$]*)=>\3\.has\(\5\.name\)\)\}\}/;

  const mainBuildDir = path.join(tmpDir, '.vite', 'build');
  const mainBundleFiles = Array.from(new Set([
    mainEntry,
    ...listJavaScriptFiles(mainBuildDir),
  ]));
  const WORKTREE_HEAD_REF_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:worktree-head-ref*/');
  const worktreeHeadRefPatchedFiles = [];
  let worktreeHeadRefAlreadyCorrect = false;

  for (const filePath of mainBundleFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const result = patchWorktreeHeadRefResolver(
      content,
      WORKTREE_HEAD_REF_PATCH_MARKER,
    );
    if (result.patched) {
      fs.writeFileSync(filePath, result.content, 'utf8');
      worktreeHeadRefPatchedFiles.push(path.relative(tmpDir, filePath));
    } else if (result.alreadyCorrect) {
      worktreeHeadRefAlreadyCorrect = true;
    }
  }

  if (worktreeHeadRefPatchedFiles.length > 0) {
    log(
      'Permanent worktree HEAD resolution patched in ' +
      `${worktreeHeadRefPatchedFiles.join(', ')}.`,
    );
  } else {
    failRequiredPatch(
      'Could not locate the Git starting-ref resolver used by permanent worktrees.',
    );
  }

  // The guard compares against this exact durable transport error; if upstream
  // rewords it the guard would silently stop matching, so require it to exist.
  const DURABLE_SIGN_IN_ERROR_MESSAGE = 'Sign in to ChatGPT to start a durable thread.';
  const DURABLE_SIGN_IN_RETRY_STOP_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:durable-sign-in-retry-stop*/');
  const durableSignInRetryStopPatchedFiles = [];
  let durableSignInRetryStopAlreadyCorrect = false;
  let durableSignInErrorMessageSeen = false;

  for (const filePath of mainBundleFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    durableSignInErrorMessageSeen ||=
      content.includes(`Error(\`${DURABLE_SIGN_IN_ERROR_MESSAGE}\`)`) ||
      content.includes(`Error("${DURABLE_SIGN_IN_ERROR_MESSAGE}")`);
    const result = patchDurableSignInRetryStop(content, DURABLE_SIGN_IN_RETRY_STOP_PATCH_MARKER);
    if (result.patched) {
      fs.writeFileSync(filePath, result.content, 'utf8');
      durableSignInRetryStopPatchedFiles.push(path.relative(tmpDir, filePath));
    } else if (result.alreadyCorrect) {
      durableSignInRetryStopAlreadyCorrect = true;
    }
  }

  if (!durableSignInErrorMessageSeen) {
    failRequiredPatch(
      'Could not locate the durable transport sign-in error; the durable retry stop guard would never match.',
    );
  } else if (durableSignInRetryStopPatchedFiles.length > 0) {
    log('Durable sign-in failures stop the app-server reconnect loop in ' +
        `${durableSignInRetryStopPatchedFiles.join(', ')}.`);
  } else if (!durableSignInRetryStopAlreadyCorrect) {
    failRequiredPatch(
      'Could not locate AppServerConnection.shouldStopRetryingRemoteConnection ' +
      '(durable sign-in failures would retry forever offline).',
    );
  }

  const settingsPatchedFiles = [];
  const settingsNativeFiles = [];
  const settingsRoutePatchedFiles = [];
  let settingsHandlerSeen = false;

  const trustedBrowserClientHashesPatch =
    patchTrustedBrowserClientHashes(mainBundleFiles, chromeBrowserClientHash);
  if (trustedBrowserClientHashesPatch.patchedFiles.length > 0) {
    log(
      'Chrome browser-client trusted hash patched in ' +
      `${trustedBrowserClientHashesPatch.patchedFiles.map(filePath => path.relative(tmpDir, filePath)).join(', ')}.`,
    );
  } else if (trustedBrowserClientHashesPatch.usesBrowserServiceTrustPath) {
    log('Chrome browser-service trusted path is used; browser-client hash patch is not required.');
  } else {
    throw new Error(
      'Could not locate Browser Use trusted browser-client hash list to trust ' +
      'the patched bundled Chrome browser-client.',
    );
  }

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    const originalContent = content;
    let modified = false;

    settingsHandlerSeen ||=
      content.includes('case`show-settings`:{') ||
      content.includes('case"show-settings":{');

    const settingsCaseMatch = SETTINGS_NOT_IMPLEMENTED_CASE_BLOCK_RE.exec(content);
    if (settingsCaseMatch) {
      const electronVar = content.match(/([A-Za-z_$][\w$]*)\.BrowserWindow\.fromWebContents/)?.[1] ?? 'c';
      content = content.replace(
        SETTINGS_NOT_IMPLEMENTED_CASE_BLOCK_RE,
        () => buildSettingsReplacement(settingsCaseMatch[1], electronVar),
      );
      modified = true;
      settingsPatchedFiles.push(path.relative(tmpDir, filePath));
    }

    SETTINGS_ROUTE_DIRECT_RE_GLOBAL.lastIndex = 0;
    const routeMatches = content.match(SETTINGS_ROUTE_DIRECT_RE_GLOBAL);
    if (routeMatches) {
      SETTINGS_ROUTE_DIRECT_RE_GLOBAL.lastIndex = 0;
      content = content.replace(
        SETTINGS_ROUTE_DIRECT_RE_GLOBAL,
        (_, urlVar, messageVar) => buildSettingsRouteStatement(urlVar, messageVar),
      );
      modified = true;
      settingsRoutePatchedFiles.push(path.relative(tmpDir, filePath));
    }

    settingsHandlerSeen ||=
      content.includes('case`show-settings`:{') ||
      content.includes('case"show-settings":{');
    if (!settingsHandlerSeen && SETTINGS_NATIVE_SHOW_SETTINGS_RE.test(content)) {
      settingsHandlerSeen = true;
      settingsNativeFiles.push(path.relative(tmpDir, filePath));
    }

    if (modified) {
      fs.writeFileSync(filePath, content, 'utf8');
    }
  }

  if (settingsPatchedFiles.length > 0) {
    log(`Settings IPC handlers patched in ${settingsPatchedFiles.join(', ')}.`);
  }
  if (settingsRoutePatchedFiles.length > 0) {
    log(
      `Settings route mapping fixed in ` +
      `${settingsRoutePatchedFiles.join(', ')}.`,
    );
  }
  if (settingsNativeFiles.length > 0) {
    log(`Settings IPC handled natively by upstream showSettings in ${settingsNativeFiles.join(', ')}; patch not required.`);
  }
  if (!settingsHandlerSeen) {
    failRequiredPatch('Could not locate the "not implemented" throw for show-settings. ' +
         'Settings patch skipped (the app version may have changed).');
  }


  // Note: the former "autoUpdater breadcrumb" needle patch (which rewrote
  // Sentry's `autoUpdater:()=>!0` so it would not read electron.autoUpdater at
  // bootstrap) is no longer needed. The MSIX updater binding stub injected into
  // the main entry intercepts process._linkedBinding("electron_browser_msix_updater")
  // at a stable interface boundary, so reading electron.autoUpdater can no
  // longer abort startup — making the brittle minified needle obsolete.

  // ── Patch 8: Normalize Windows automation cwd paths at runtime ───────
  //
  // Automation configs can be saved with a Windows namespace prefix
  // (`\\?\C:\...`).  The runtime later uses the raw cwd string to resolve the
  // matching project configuration, so a namespaced path misses the normal
  // `C:\...` project key and picks the wrong sandbox/approval settings.

  const automationRuntimePatchedFiles = [];
  const automationRuntimeUnpatchedFiles = [];

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    if (content.includes(AUTOMATION_RUNTIME_CWD_PATCH_MARKER)) {
      automationRuntimePatchedFiles.push(path.relative(tmpDir, filePath));
    } else if (AUTOMATION_RUNTIME_TARGET_CWD_RE.test(content)) {
      const patchedContent = content.replace(
        AUTOMATION_RUNTIME_TARGET_CWD_RE,
        AUTOMATION_RUNTIME_TARGET_CWD_REPLACEMENT,
      );
      if (patchedContent !== content) {
        content = patchedContent;
        fs.writeFileSync(filePath, content, 'utf8');
        automationRuntimePatchedFiles.push(path.relative(tmpDir, filePath));
      }
    }

    if (!content.includes(AUTOMATION_RUNTIME_CWD_PATCH_MARKER) &&
        AUTOMATION_RUNTIME_TARGET_CWD_RE.test(content)) {
      automationRuntimeUnpatchedFiles.push(path.relative(tmpDir, filePath));
    }
  }

  if (automationRuntimeUnpatchedFiles.length > 0) {
    throw new Error(
      'Known automation runtime cwd handling remained unpatched in ' +
      `${automationRuntimeUnpatchedFiles.join(', ')}.`,
    );
  }

  if (automationRuntimePatchedFiles.length > 0) {
    log('Automation runtime cwd normalization patched in ' +
        `${automationRuntimePatchedFiles.join(', ')}.`);
  } else {
    warn('Could not locate automation runtime cwd handling. ' +
         'Automation permission patch skipped (the app version may have changed).');
  }

  // ── Patch 9: Force packaged app-server launches onto unelevated sandbox ─
  //
  // Keep loading the user's ~/.codex config, but override just the
  // windows.sandbox backend for the desktop app's internal app-server launch.

  const appServerSandboxOverridePatchedFiles = [];
  let appServerSandboxOverrideCount = 0;
  let appServerSandboxOverrideDetected = 0;

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    let fileChanged = false;
    let fileDetected = false;

    for (const { needle, replacement } of APP_SERVER_SANDBOX_OVERRIDE_PATCHES) {
      const alreadyPatchedCount = countOccurrences(content, replacement);
      if (alreadyPatchedCount > 0) {
        appServerSandboxOverrideDetected += alreadyPatchedCount;
        fileDetected = true;
      }

      const needleCount = countOccurrences(content, needle);
      if (needleCount === 0) continue;

      content = content.split(needle).join(replacement);
      appServerSandboxOverrideCount += needleCount;
      appServerSandboxOverrideDetected += needleCount;
      fileChanged = true;
      fileDetected = true;
    }

    if (fileChanged) {
      fs.writeFileSync(filePath, content, 'utf8');
    }
    if (fileDetected) {
      appServerSandboxOverridePatchedFiles.push(path.relative(tmpDir, filePath));
    }
  }

  if (appServerSandboxOverrideDetected === 0) {
    throw new Error(
      'Could not locate the desktop app-server launch arguments to force ' +
      'windows.sandbox=\'unelevated\'.',
    );
  }

  if (appServerSandboxOverrideCount > 0) {
    log('Desktop app-server sandbox override patched in ' +
        `${appServerSandboxOverridePatchedFiles.join(', ')}.`);
  } else {
    failRequiredPatch(
      'Could not force the packaged app-server onto the unelevated sandbox backend.',
    );
  }

  // ── Patch 38: Enable Browser Use native pipe config for offline Windows ─
  //
  // The direct-launch bootstrap enables the Windows node_repl backend for
  // Computer Use. Browser Use needs the same desktop availability object to
  // include chrome/iab backends so node_repl receives the trusted
  // browser-client hash and request metadata.
  const windowsBrowserUseCapabilityPatchedFiles = [];
  let windowsBrowserUseCapabilityPatched = false;
  let windowsBrowserUseCapabilityAlreadyCorrect = false;

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    if (content.includes(WINDOWS_BROWSER_USE_CAPABILITY_PATCH_MARKER)) {
      windowsBrowserUseCapabilityAlreadyCorrect = true;
      windowsBrowserUseCapabilityPatchedFiles.push(path.relative(tmpDir, filePath));
      continue;
    }

    if (WINDOWS_BROWSER_USE_CAPABILITY_CANONICAL_RE.test(content)) {
      content = content.replace(
        WINDOWS_BROWSER_USE_CAPABILITY_CANONICAL_RE,
        (match, iVar, p1, p2, e1, e2, objVar) => {
          const platformVar = p1 || p2;
          const envVar = e1 || e2;
          return (
            `let ${iVar}=${platformVar}===\`win32\`&&${envVar}.CODEX_ELECTRON_ENABLE_WINDOWS_COMPUTER_USE===\`1\`?` +
            `{...${objVar},${DESKTOP_BROWSER_USE_CAPABILITY_PATCH_FIELDS}${WINDOWS_BROWSER_USE_CAPABILITY_PATCH_MARKER}}:${objVar}`
          );
        },
      );
    } else {
      continue;
    }

    fs.writeFileSync(filePath, content, 'utf8');
    windowsBrowserUseCapabilityPatched = true;
    windowsBrowserUseCapabilityPatchedFiles.push(path.relative(tmpDir, filePath));
  }

  if (windowsBrowserUseCapabilityPatched) {
    log('Windows Browser Use capability override patched in ' +
        `${windowsBrowserUseCapabilityPatchedFiles.join(', ')}.`);
  } else {
    throw new Error(
      'Could not locate the Windows desktop feature override that enables ' +
      'node_repl. @chrome may start node_repl without trusted browser-client ' +
      'metadata in offline builds.',
    );
  }

  // ── Patch 41: Enable node_repl config for offline Computer Use ─────────
  const nodeReplFeatureConfigPatchedFiles = [];
  let nodeReplFeatureConfigPatched = false;
  let nodeReplFeatureConfigAlreadyCorrect = false;

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    if (
      NODE_REPL_FEATURE_CONFIG_CURRENT_PATCHED_RE.test(content)
    ) {
      nodeReplFeatureConfigAlreadyCorrect = true;
      nodeReplFeatureConfigPatchedFiles.push(path.relative(tmpDir, filePath));
      continue;
    }

    const patchedContent = content.replace(
      NODE_REPL_FEATURE_CONFIG_CURRENT_RE,
      `$1!0${NODE_REPL_FEATURE_ENABLED_PATCH_MARKER}$3`,
    );
    if (patchedContent === content) continue;
    content = patchedContent;
    fs.writeFileSync(filePath, content, 'utf8');
    nodeReplFeatureConfigPatched = true;
    nodeReplFeatureConfigPatchedFiles.push(path.relative(tmpDir, filePath));
  }

  if (nodeReplFeatureConfigPatched) {
    log('Node REPL feature config default enabled in ' +
        `${nodeReplFeatureConfigPatchedFiles.join(', ')}.`);
  } else if (nodeReplFeatureConfigAlreadyCorrect) {
    log('Node REPL feature config default already enabled.');
  } else {
    throw new Error(
      'Could not locate Browser Use thread config features.js_repl default. ' +
      'Computer Use may not receive the official JavaScript execution tool.',
    );
  }

  const featureOverridesConfigNamespacePatchedFiles = [];
  let featureOverridesConfigNamespacePatched = false;
  let featureOverridesConfigNamespaceAlreadyCorrect = false;

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    if (content.includes(FEATURE_OVERRIDES_PRESERVE_MCP_CONFIG_PATCH_MARKER)) {
      if (!FEATURE_OVERRIDES_TOOL_SEARCH_PATCHED_RE.test(content)) {
        let patchedContent = content.replace(
          FEATURE_OVERRIDES_UNIFIED_EXEC_ONLY_RE,
          'return $1[`features.unified_exec`]=!0,$1[`features.tool_search`]=!0,' +
            '$1[`features.js_repl_tools_only`]=!0,$1[`features.tool_suggest`]=!0,' +
            '$1[`features.tool_search_always_defer_mcp_tools`]=!0,' +
            '$1[`features.non_prefixed_mcp_tool_names`]=!0,' +
            '$1[`features.unavailable_dummy_tools`]=!0,$1}' +
            FEATURE_OVERRIDES_PRESERVE_MCP_CONFIG_PATCH_MARKER,
        );
        if (patchedContent === content) {
          patchedContent = content.replace(
            FEATURE_OVERRIDES_TOOL_SEARCH_ONLY_RE,
            'return $1[`features.unified_exec`]=!0,$1[`features.tool_search`]=!0,' +
              '$1[`features.js_repl_tools_only`]=!0,$1[`features.tool_suggest`]=!0,' +
              '$1[`features.tool_search_always_defer_mcp_tools`]=!0,' +
              '$1[`features.non_prefixed_mcp_tool_names`]=!0,' +
              '$1[`features.unavailable_dummy_tools`]=!0,$1}' +
              FEATURE_OVERRIDES_PRESERVE_MCP_CONFIG_PATCH_MARKER,
          );
        }
        if (patchedContent === content) {
          patchedContent = content.replace(
            FEATURE_OVERRIDES_TOOL_SEARCH_JS_REPL_ONLY_RE,
            'return $1[`features.unified_exec`]=!0,$1[`features.tool_search`]=!0,' +
              '$1[`features.js_repl_tools_only`]=!0,$1[`features.tool_suggest`]=!0,' +
              '$1[`features.tool_search_always_defer_mcp_tools`]=!0,' +
              '$1[`features.non_prefixed_mcp_tool_names`]=!0,' +
              '$1[`features.unavailable_dummy_tools`]=!0,$1}' +
              FEATURE_OVERRIDES_PRESERVE_MCP_CONFIG_PATCH_MARKER,
          );
        }
        if (patchedContent === content) {
          patchedContent = content.replace(
            FEATURE_OVERRIDES_TOOL_SUGGEST_ONLY_RE,
            'return $1[`features.unified_exec`]=!0,$1[`features.tool_search`]=!0,' +
              '$1[`features.js_repl_tools_only`]=!0,$1[`features.tool_suggest`]=!0,' +
              '$1[`features.tool_search_always_defer_mcp_tools`]=!0,' +
              '$1[`features.non_prefixed_mcp_tool_names`]=!0,' +
              '$1[`features.unavailable_dummy_tools`]=!0,$1}' +
              FEATURE_OVERRIDES_PRESERVE_MCP_CONFIG_PATCH_MARKER,
          );
        }
        if (patchedContent === content) {
          throw new Error(
            'Could not upgrade feature override config merge to preserve ' +
            'Computer Use MCP discovery feature flags.',
          );
        }
        content = patchedContent;
        fs.writeFileSync(filePath, content, 'utf8');
        featureOverridesConfigNamespacePatched = true;
      } else {
        featureOverridesConfigNamespaceAlreadyCorrect = true;
      }
      featureOverridesConfigNamespacePatchedFiles.push(path.relative(tmpDir, filePath));
      continue;
    }

    FEATURE_OVERRIDES_CONFIG_NAMESPACE_RE.lastIndex = 0;
    if (!FEATURE_OVERRIDES_CONFIG_NAMESPACE_RE.test(content)) continue;

    content = content.replace(
      FEATURE_OVERRIDES_CONFIG_NAMESPACE_RE,
      (
        _match,
        functionName,
        inputVar,
        outputVar,
        keyVar,
        valueVar,
        normalizedKeyVar,
        stripExpr,
        unsupportedFeaturesSet,
        ensureFeaturePrefixFunction,
      ) => {
        const fnDecl = functionName ? `function ${functionName}` : 'function';
        return (
          `${fnDecl}(${inputVar}){let ${outputVar}={};` +
          `for(let[${keyVar},${valueVar}]of Object.entries(${inputVar})){` +
          `if(${keyVar}.startsWith(\`mcp_servers.\`)){${outputVar}[${keyVar}]=${valueVar};continue}` +
          `let ${normalizedKeyVar}=${stripExpr};` +
          `${unsupportedFeaturesSet}.has(${normalizedKeyVar})||` +
          `(${outputVar}[${ensureFeaturePrefixFunction}(${normalizedKeyVar})]=${valueVar})}` +
          `return ${outputVar}[\`features.unified_exec\`]=!0,` +
          `${outputVar}[\`features.tool_search\`]=!0,` +
          `${outputVar}[\`features.js_repl_tools_only\`]=!0,` +
          `${outputVar}[\`features.tool_suggest\`]=!0,` +
          `${outputVar}[\`features.tool_search_always_defer_mcp_tools\`]=!0,` +
          `${outputVar}[\`features.non_prefixed_mcp_tool_names\`]=!0,` +
          `${outputVar}[\`features.unavailable_dummy_tools\`]=!0,${outputVar}}` +
          FEATURE_OVERRIDES_PRESERVE_MCP_CONFIG_PATCH_MARKER
        );
      },
    );
    fs.writeFileSync(filePath, content, 'utf8');
    featureOverridesConfigNamespacePatched = true;
    featureOverridesConfigNamespacePatchedFiles.push(path.relative(tmpDir, filePath));
  }

  if (featureOverridesConfigNamespacePatched) {
    log('Feature override config namespace preservation patched in ' +
        `${featureOverridesConfigNamespacePatchedFiles.join(', ')}.`);
  } else {
    failRequiredPatch(
      'Could not locate feature override config merge function (app version may have changed). ' +
      'Computer Use may lose mcp_servers.node_repl before thread startup.',
    );
  }

  const bundledPluginCacheLockNonfatalPatchedFiles = [];
  let bundledPluginCacheLockNonfatalPatched = false;
  let bundledPluginCacheLockNonfatalAlreadyCorrect = false;

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    const originalContent = content;

    if (content.includes(BUNDLED_PLUGIN_CACHE_LOCK_THROW_NEEDLE)) {
      content = content.replace(
        BUNDLED_PLUGIN_CACHE_LOCK_THROW_NEEDLE,
        BUNDLED_PLUGIN_CACHE_LOCK_THROW_REPLACEMENT,
      );
    }

    content = content.replace(
      BUNDLED_PLUGIN_CACHE_LOCK_THROW_RE,
      (match, resultVar, loggerVar, categoryFn) =>
        `if(${resultVar}!=null){let _codexOfflinePluginCacheCategory=${categoryFn}({error:${resultVar}.error,platformFamily:e.platformFamily});` +
        `if(${loggerVar}.warning(\`bundled_plugins_marketplace_install_failed\`,{safe:{errorCategory:_codexOfflinePluginCacheCategory,marketplaceName:t,platformFamily:e.platformFamily,...${resultVar}.safe},sensitive:{error:${resultVar}.error,marketplaceRoot:e.materializedMarketplace.marketplaceRoot,...${resultVar}.sensitive}}),` +
        `n&&_codexOfflinePluginCacheCategory!==${BUNDLED_PLUGIN_CACHE_LOCK_CATEGORY_VALUE})throw ${resultVar}.error;` +
        `return _codexOfflinePluginCacheCategory===${BUNDLED_PLUGIN_CACHE_LOCK_CATEGORY_VALUE}` +
        BUNDLED_PLUGIN_CACHE_LOCK_NONFATAL_PATCH_MARKER +
        '}return!0}',
    );

    content = content.replace(
      BUNDLED_PLUGIN_CACHE_LOCK_CATCH_THROW_RE,
      (match, errorVar, loggerVar, categoryFn) =>
        `catch(${errorVar}){let _codexOfflinePluginCacheCategory=${categoryFn}({error:${errorVar},platformFamily:e.platformFamily});` +
        `if(${loggerVar}.warning(\`bundled_plugins_marketplace_install_failed\`,{safe:{errorCategory:_codexOfflinePluginCacheCategory,marketplaceName:t,platformFamily:e.platformFamily},sensitive:{error:${errorVar},marketplaceRoot:e.materializedMarketplace.marketplaceRoot}}),` +
        `n&&_codexOfflinePluginCacheCategory!==${BUNDLED_PLUGIN_CACHE_LOCK_CATEGORY_VALUE})throw ${errorVar};` +
        `return _codexOfflinePluginCacheCategory===${BUNDLED_PLUGIN_CACHE_LOCK_CATEGORY_VALUE}` +
        BUNDLED_PLUGIN_CACHE_LOCK_NONFATAL_PATCH_MARKER +
        '}',
    );

    const currentCatchMatch = content.match(
      BUNDLED_PLUGIN_CACHE_LOCK_CURRENT_CATCH_THROW_RE,
    );
    if (currentCatchMatch) {
      const [
        currentCatchNeedle,
        errorVar,
        loggerVar,
        categoryFn,
        contextVar,
        marketplaceVar,
      ] = currentCatchMatch;
      const categoryVar = '_codexOfflinePluginCacheCategory';
      const currentCatchReplacement =
        `catch(${errorVar}){let ${categoryVar}=${categoryFn}({error:${errorVar},platformFamily:${contextVar}.platformFamily});` +
        `if(${loggerVar}.warning(\`bundled_plugins_marketplace_install_failed\`,{safe:{errorCategory:${categoryVar},marketplaceName:${marketplaceVar},platformFamily:${contextVar}.platformFamily},sensitive:{error:${errorVar},marketplaceRoot:${contextVar}.materializedMarketplace.marketplaceRoot}}),` +
        `${contextVar}.throwOnReconcileFailure&&${categoryVar}!==${BUNDLED_PLUGIN_CACHE_LOCK_CATEGORY_VALUE})throw ${errorVar};return{`;
      content = content.replace(currentCatchNeedle, currentCatchReplacement);

      const firstFailureRe = new RegExp(
        `let\\{firstFailure:([A-Za-z_$][\\w$]*)\\}=([A-Za-z_$][\\w$]*);` +
        `if\\((?:\\1!=null|null!=\\1)\\)\\{if\\(${escapeRegExp(contextVar)}\\.throwOnReconcileFailure\\)` +
        `throw \\1\\.error;return\\{`,
      );
      content = content.replace(
        firstFailureRe,
        (match, failureVar, resultVar) =>
          `let{firstFailure:${failureVar}}=${resultVar};if(${failureVar}!=null){` +
          `if(${contextVar}.throwOnReconcileFailure&&${categoryFn}({error:${failureVar}.error,platformFamily:${contextVar}.platformFamily})!==${BUNDLED_PLUGIN_CACHE_LOCK_CATEGORY_VALUE})` +
          `throw ${failureVar}.error;return{` +
          BUNDLED_PLUGIN_CACHE_LOCK_NONFATAL_PATCH_MARKER,
      );
    }

    if (content !== originalContent) {
      fs.writeFileSync(filePath, content, 'utf8');
      bundledPluginCacheLockNonfatalPatched = true;
      bundledPluginCacheLockNonfatalPatchedFiles.push(path.relative(tmpDir, filePath));
    } else if (content.includes(BUNDLED_PLUGIN_CACHE_LOCK_NONFATAL_PATCH_MARKER)) {
      bundledPluginCacheLockNonfatalAlreadyCorrect = true;
      bundledPluginCacheLockNonfatalPatchedFiles.push(path.relative(tmpDir, filePath));
    }
  }

  if (bundledPluginCacheLockNonfatalPatched) {
    log('Bundled plugin cache lock failures are nonfatal on Windows in ' +
        `${bundledPluginCacheLockNonfatalPatchedFiles.join(', ')}.`);
  } else {
    warn(
      'Could not locate bundled plugin cache lock failure handling (app version may have changed). ' +
      'A locked Chrome plugin cache can still abort Computer Use plugin installation.',
    );
  }

  const nodeReplDisableSandboxPatchedFiles = [];
  let nodeReplDisableSandboxPatched = false;
  let nodeReplDisableSandboxAlreadyCorrect = false;

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    if (content.includes(NODE_REPL_DISABLE_SANDBOX_PATCH_MARKER)) {
      nodeReplDisableSandboxAlreadyCorrect = true;
      nodeReplDisableSandboxPatchedFiles.push(path.relative(tmpDir, filePath));
      continue;
    }

    if (NODE_REPL_CONFIG_HELPER_RE.test(content)) {
      content = content.replace(
        NODE_REPL_CONFIG_HELPER_RE,
        NODE_REPL_CONFIG_HELPER_REPLACEMENT,
      );
    } else {
      continue;
    }
    fs.writeFileSync(filePath, content, 'utf8');
    nodeReplDisableSandboxPatched = true;
    nodeReplDisableSandboxPatchedFiles.push(path.relative(tmpDir, filePath));
  }

  if (nodeReplDisableSandboxPatched) {
    log('Node REPL sandbox bypass argument patched in ' +
        `${nodeReplDisableSandboxPatchedFiles.join(', ')}.`);
  } else {
    failRequiredPatch(
      'Could not locate Browser Use thread config generation to add ' +
      'node_repl --disable-sandbox for offline Windows Computer Use (app version may have changed).',
    );
  }

  const computerUsePluginRootFallbackPatchedFiles = [];
  let computerUsePluginRootFallbackPatched = false;
  let computerUsePluginRootFallbackAlreadyCorrect = false;

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    if (content.includes(COMPUTER_USE_RESOURCE_RUNTIME_PATHS_PATCH_MARKER)) {
      computerUsePluginRootFallbackAlreadyCorrect = true;
      computerUsePluginRootFallbackPatchedFiles.push(path.relative(tmpDir, filePath));
      continue;
    }

    if (COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE.test(content)) {
      content = content.replace(
        COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE,
        `$&${COMPUTER_USE_RESOURCE_RUNTIME_PATHS_PATCH_MARKER}`,
      );
    } else if (
      COMPUTER_USE_RESOURCE_RUNTIME_PATHS_CURRENT_RE.test(content) &&
      /nodeModuleDirs:[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\([A-Za-z_$][\w$]*\)/.test(content) &&
      content.includes('serviceAppPath:l.platform===`darwin`?o.serviceAppPath:null')
    ) {
      content = content.replace(
        COMPUTER_USE_RESOURCE_RUNTIME_PATHS_CURRENT_RE,
        `$&${COMPUTER_USE_RESOURCE_RUNTIME_PATHS_PATCH_MARKER}`,
      );
    } else {
      continue;
    }
    fs.writeFileSync(filePath, content, 'utf8');
    computerUsePluginRootFallbackPatched = true;
    computerUsePluginRootFallbackPatchedFiles.push(path.relative(tmpDir, filePath));
  }

  if (computerUsePluginRootFallbackPatched) {
    log('Computer Use runtime path compatibility patched in ' +
        `${computerUsePluginRootFallbackPatchedFiles.join(', ')}.`);
  } else {
    failRequiredPatch(
      'Could not locate Computer Use installed plugin path resolver (app version may have changed). ' +
      'node_repl may start without the packaged Computer Use plugin runtime paths.',
    );
  }

  const computerUseForwardThreadStartDiagnosticsPatchedFiles = [];
  let computerUseForwardThreadStartDiagnosticsPatched = false;
  let computerUseForwardThreadStartDiagnosticsAlreadyCorrect = false;

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    const scheduledForwardNeedle = content.includes(COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE_BT)
      ? COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE_BT
      : content.includes(COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE_DQ)
      ? COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE_DQ
      : null;
    if (
      content.includes(COMPUTER_USE_THREAD_START_TOOL_SEARCH_PATCH_MARKER) &&
      content.includes(COMPUTER_USE_INPUT_SKILL_PATCH_MARKER) &&
      scheduledForwardNeedle
    ) {
      computerUseForwardThreadStartDiagnosticsAlreadyCorrect = true;
      computerUseForwardThreadStartDiagnosticsPatchedFiles.push(path.relative(tmpDir, filePath));
      continue;
    }
    if (scheduledForwardNeedle) {
      content = content.replace(
        scheduledForwardNeedle,
        COMPUTER_USE_THREAD_START_TOOL_SEARCH_CODE +
          COMPUTER_USE_INPUT_SKILL_INJECTION_CODE +
          scheduledForwardNeedle,
      );
      fs.writeFileSync(filePath, content, 'utf8');
      computerUseForwardThreadStartDiagnosticsPatched = true;
      computerUseForwardThreadStartDiagnosticsPatchedFiles.push(path.relative(tmpDir, filePath));
      continue;
    }
    if (!content.includes(COMPUTER_USE_FORWARD_THREAD_START_DIAGNOSTICS_NEEDLE)) continue;

    content = content.replace(
      COMPUTER_USE_FORWARD_THREAD_START_DIAGNOSTICS_NEEDLE,
      COMPUTER_USE_FORWARD_THREAD_START_DIAGNOSTICS_REPLACEMENT,
    );
    fs.writeFileSync(filePath, content, 'utf8');
    computerUseForwardThreadStartDiagnosticsPatched = true;
    computerUseForwardThreadStartDiagnosticsPatchedFiles.push(path.relative(tmpDir, filePath));
  }

  if (computerUseForwardThreadStartDiagnosticsPatched) {
    log('Computer Use thread/start forwarding compatibility patched in ' +
        `${computerUseForwardThreadStartDiagnosticsPatchedFiles.join(', ')}.`);
  } else {
    warn(
      'Could not locate thread/start forwarding code for Computer Use diagnostics. ' +
      'The package can still run, but E2E logs will not show forwarded node_repl config.',
    );
  }

  const computerUseMcpStatusDiagnosticsPatchedFiles = [];
  let computerUseMcpStatusDiagnosticsPatched = false;
  let computerUseMcpStatusDiagnosticsAlreadyCorrect = false;

  for (const filePath of mainBundleFiles) {
    let content = fs.readFileSync(filePath, 'utf8');
    if (content.includes(COMPUTER_USE_MCP_STATUS_DIAGNOSTICS_PATCH_MARKER)) {
      computerUseMcpStatusDiagnosticsAlreadyCorrect = true;
      computerUseMcpStatusDiagnosticsPatchedFiles.push(path.relative(tmpDir, filePath));
      continue;
    }
    if (!content.includes(COMPUTER_USE_MCP_STATUS_RESPONSE_NEEDLE)) continue;

    content = content.replace(
      COMPUTER_USE_MCP_STATUS_RESPONSE_NEEDLE,
      COMPUTER_USE_MCP_STATUS_RESPONSE_REPLACEMENT,
    );
    fs.writeFileSync(filePath, content, 'utf8');
    computerUseMcpStatusDiagnosticsPatched = true;
    computerUseMcpStatusDiagnosticsPatchedFiles.push(path.relative(tmpDir, filePath));
  }

  if (computerUseMcpStatusDiagnosticsPatched) {
    log('Computer Use MCP status diagnostics patched in ' +
        `${computerUseMcpStatusDiagnosticsPatchedFiles.join(', ')}.`);
  } else {
    log(
      'Computer Use MCP status diagnostics not needed for current verifier gates; required Computer Use gates remain enforced.',
    );
  }


  const bundledBrowserPluginsPatch = patchBundledBrowserPlugins(mainBundleFiles, {
    chromeDescriptorCurrentPatchedRe: CHROME_DESCRIPTOR_CURRENT_PATCHED_RE,
    chromeDescriptorCurrentRe: CHROME_DESCRIPTOR_CURRENT_RE,
    browserUseDescriptorCurrentPatchedRe: BROWSER_USE_DESCRIPTOR_CURRENT_PATCHED_RE,
    browserUseDescriptorCurrentRe: BROWSER_USE_DESCRIPTOR_CURRENT_RE,
    browserUseDescriptorPatchedRe: BROWSER_USE_DESCRIPTOR_PATCHED_RE,
    browserUseDescriptorRe: BROWSER_USE_DESCRIPTOR_RE,
    chromeDescriptorPatchedRe: CHROME_DESCRIPTOR_PATCHED_RE,
    chromeDescriptorRe: CHROME_DESCRIPTOR_RE,
    inAppBrowserDescriptorPatchedRe: IN_APP_BROWSER_DESCRIPTOR_PATCHED_RE,
    inAppBrowserDescriptorRe: IN_APP_BROWSER_DESCRIPTOR_RE,
    patchMarker: BUNDLED_BROWSER_PLUGINS_PATCH_MARKER,
    syncExternalBrowserDescriptorPatchedRe: SYNC_EXTERNAL_BROWSER_DESCRIPTOR_PATCHED_RE,
    syncExternalBrowserDescriptorRe: SYNC_EXTERNAL_BROWSER_DESCRIPTOR_RE,
  });

  if (bundledBrowserPluginsPatch.patchedFiles.length > 0) {
    log(
      'Bundled browser plugins kept in runtime marketplace for offline mode in ' +
      `${bundledBrowserPluginsPatch.patchedFiles.map(filePath => path.relative(tmpDir, filePath)).join(', ')}.`,
    );
  } else if (!bundledBrowserPluginsPatch.seen) {
    failRequiredPatch(
      'Bundled browser plugin descriptors were not found in main bundles. ' +
      '@chrome may be filtered from the runtime marketplace in this app version.',
    );
  } else {
    failRequiredPatch(
      'Bundled browser plugin descriptors are present in main bundles, but ' +
      'no supported patch pattern matched (app version may have changed). ' +
      '@chrome may be filtered from the runtime marketplace in offline builds.',
    );
  }

  const bundledRuntimeMarketplaceFilterPatch = patchBundledRuntimeMarketplaceFilter(
    mainBundleFiles,
    {
      filterRe: BUNDLED_RUNTIME_MARKETPLACE_FILTER_RE,
      patchMarker: BUNDLED_RUNTIME_MARKETPLACE_FILTER_PATCH_MARKER,
      pluginNames: BUNDLED_RUNTIME_PLUGIN_NAMES,
      pluginNamesJson: JSON.stringify(BUNDLED_RUNTIME_PLUGIN_NAMES),
    },
  );

  if (bundledRuntimeMarketplaceFilterPatch.patchedFiles.length > 0) {
    log(
      'Bundled runtime plugin materialization preserved for offline mode in ' +
      `${bundledRuntimeMarketplaceFilterPatch.patchedFiles.map(filePath => path.relative(tmpDir, filePath)).join(', ')}.`,
    );
  } else if (!bundledRuntimeMarketplaceFilterPatch.seen) {
    warn(
      'Bundled runtime marketplace filter was not found. ' +
      'Office plugins may not be copied into the runtime marketplace.',
    );
  } else {
    warn(
      'Bundled runtime marketplace filter was found but no supported patch ' +
      'pattern matched (app version may have changed). ' +
      'Office plugins may be filtered from offline installs.',
    );
  }

  // ── Patch 3: Fix enable_i18n default value inconsistency ─────────────
  //
  // The general-settings component checks enable_i18n with default true,
  // so the language selector is visible and usable.  However the i18n
  // provider that actually loads translations defaults the same flag to
  // false, meaning selected translations never load.  Unify to true so
  // language selection works end-to-end.
  //
  // ≥ 26.422.8496.0: the upstream code was fixed and now defaults to !0,
  // so the old !1 pattern no longer exists and no patch is needed.

  const I18N_NEEDLES = ['.get(`enable_i18n`,!1)', '.get("enable_i18n",!1)'];
  const I18N_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:i18n-default-enabled*/');
  const I18N_REPLACEMENT = '.get("enable_i18n",!0)' + I18N_PATCH_MARKER;
  // Marker present when the upstream code already has the correct default.
  const I18N_ALREADY_CORRECT_MARKER = '.get(`enable_i18n`,!0)';
  const LOCALE_SOURCE_NEEDLES = [
    '.get(`locale_source`,`IDE`)',
    '.get("locale_source","IDE")',
  ];
  const LOCALE_SOURCE_PATCH_MARKER =
    '/*codex-offline:locale-source-default*/';
  const LOCALE_SOURCE_REPLACEMENT =
    '.get("locale_source","SYSTEM")' + LOCALE_SOURCE_PATCH_MARKER;
  const LOCALE_SOURCE_ALREADY_CORRECT_MARKER =
    '.get(`locale_source`,`SYSTEM`)';

  // ── Renderer Statsig feature gates (former Patches 4-34) ──────
  //
  // Settings entry, Automations, Pull Requests, Scratchpad, slash commands,
  // avatar overlay, artifacts, memories, dictation, chronicle, remote
  // connections and the other renderer feature-gate unlocks are now handled
  // at runtime by init.cjs (session.webRequest redirect of
  // ab.chatgpt.com/v1/initialize + ipcMain shared-object injection) plus the
  // generic patchDirectStatsigGateCalls(..., DESKTOP_ASAR_KNOWN_GATE_IDS)
  // pass below. Every gate id lives in init.cjs STATSIG_GATE_OVERRIDES, so the
  // per-gate asar needles were removed. See
  // docs/architecture/plan-b-patch-migration-inventory.md.

  // ── Enable the Fast mode speed selector for offline builds ─────────────
  //
  // Upstream gates the selector on ChatGPT auth AND a backend response
  // (featureRequirements.fast_mode), which excludes API-key and offline users,
  // so the only UI that can switch back to Standard disappears once Fast is
  // selected. The service-tier setter still writes null/"fast" as upstream does.
  //
  // The older canUseFastMode / serviceTiers shapes this patch used to also
  // handle no longer occur anywhere in 26.903.8094.0 and were removed.
  const CONTEXT_WINDOW_USAGE_DEFAULT_ON_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:context-window-usage-default-on*/');
  const contextWindowUsageMainPatchedFiles = [];
  let contextWindowUsageMainSeen = false;
  let contextWindowUsageMainAlreadyCorrect = false;

  for (const filePath of mainBundleFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const result = patchContextWindowUsageDefaultOn(
      content,
      CONTEXT_WINDOW_USAGE_DEFAULT_ON_PATCH_MARKER,
    );
    contextWindowUsageMainSeen ||= result.seen;
    if (result.patched) {
      fs.writeFileSync(filePath, result.content, 'utf8');
      contextWindowUsageMainPatchedFiles.push(path.relative(tmpDir, filePath));
    } else if (result.alreadyCorrect) {
      contextWindowUsageMainAlreadyCorrect = true;
    }
  }

  if (contextWindowUsageMainPatchedFiles.length > 0) {
    log(
      'showContextWindowUsage defaults enabled in main bundles: ' +
      `${contextWindowUsageMainPatchedFiles.join(', ')}.`,
    );
  } else if (!contextWindowUsageMainAlreadyCorrect) {
    failRequiredPatch(
      contextWindowUsageMainSeen
        ? 'Could not flip showContextWindowUsage default to true in main bundles.'
        : 'Could not locate showContextWindowUsage setting definition in main bundles.',
    );
  }

  const FAST_MODE_AUTH_METHOD_PATCH_MARKER =
    contractPatchMarker(FAST_MODE_CONTRACT.authMethodPatchMarker);
  const WORKSPACE_DEPENDENCIES_SETTINGS_PATCH_MARKER =
    contractPatchMarker('/*codex-offline:workspace-dependencies-settings*/');

  const AUTOMATION_DIALOG_CWD_PATCHES = [
    {
      needle: 'function qd(e){return m(e.value)}',
      replacement:
        `function qd(e){let t=m(e.value);return typeof t==\`string\`&&t.startsWith(\`\\\\\\\\?\\\\\`)&&/^[A-Za-z]:/.test(t.slice(4))?t.slice(4):t}`,
      patchMarker:
        `function qd(e){let t=m(e.value);return typeof t==\`string\`&&t.startsWith(\`\\\\\\\\?\\\\\`)&&/^[A-Za-z]:/.test(t.slice(4))?t.slice(4):t}`,
    },
    {
      needle: 'e.cwds.map(ve)',
      replacement:
        `e.cwds.map(ve).map(${AUTOMATION_CWD_NORMALIZER_INLINE})`,
      patchMarker:
        `.cwds.map(ve).map(${AUTOMATION_CWD_NORMALIZER_INLINE})`,
    },
  ];
  const AUTOMATION_DIALOG_CWD_REGEX_PATCHES = [
    {
      test:
        /cwds:[A-Za-z_$][\w$]*\.cwds\?\.map\([A-Za-z_$][\w$]*\)\?\?\[\]/,
      pattern:
        /cwds:([A-Za-z_$][\w$]*\.cwds\?\.map\([A-Za-z_$][\w$]*\)\?\?\[\])/g,
      replacement:
        `cwds:($1).map(${AUTOMATION_CWD_NORMALIZER_INLINE})`,
    },
  ];
  const AUTOMATION_DIALOG_CWD_UNPATCHED_PATTERNS = [
    'function qd(e){return m(e.value)}',
    /e\.cwds\.map\(ve\)(?!\.map\()/,
    /cwds:[A-Za-z_$][\w$]*\.cwds\?\.map\([A-Za-z_$][\w$]*\)\?\?\[\]/,
  ];

  // ═══════════════════════════════════════════════════════════════════
  // Locale defaults & auth-method gates: cannot be handled at runtime
  // because they are static string literals with no IPC/network
  // interception surface.  Must be patched directly in the asar.
  // 26.1123+ ships renderer assets in a sibling resources/webview.asar.
  // ═══════════════════════════════════════════════════════════════════
  let webviewRootDir = tmpDir;
  let assetsDir = path.join(tmpDir, 'webview', 'assets');
  if (!fs.existsSync(assetsDir) && hasSeparateWebviewAsar) {
    webviewTmpDir = path.join(
      os.tmpdir(),
      `codex-webview-asar-patch-${crypto.randomBytes(6).toString('hex')}`,
    );
    fs.mkdirSync(webviewTmpDir, { recursive: true });
    log('Extracting webview.asar…');
    const webviewExtraction = await extractAsarForPatch(webviewAsarPath, webviewTmpDir);
    if (webviewExtraction.skippedUnpackedFiles.length > 0) {
      log(
        'webview.asar references unpacked entries absent from this Store bundle: ' +
        webviewExtraction.skippedUnpackedFiles.join(', '),
      );
    }
    webviewRootDir = webviewTmpDir;
    assetsDir = path.join(webviewTmpDir, 'webview', 'assets');
  }
  if (!fs.existsSync(assetsDir)) {
    throw new Error(
      'webview/assets directory not found in app.asar or sibling webview.asar. Package structure may have changed.',
    );
  }
  {
    const webviewJsFiles = listJavaScriptFiles(assetsDir);
    let patchedCount = 0;
    let localeSourcePatched = false;
    let fastModeAuthPatched = false;
    let rendererKnownStatsigGatePatchCount = 0;
    var defaultOnStatsigGatePatched = false;
    var defaultOnStatsigGateSeen = false;
    var defaultOnStatsigGateAlreadyCorrect = false;
    const defaultOnGateAtomPatchedFiles = [];
    let defaultOnGateAtomSeen = false;
    let defaultOnGateAtomAlreadyCorrect = false;
    const unauthCapabilityPatchedFiles = [];
    let unauthCapabilitySeen = false;
    let unauthCapabilityAlreadyCorrect = false;
    let sidebarActivitySurfaceSeen = false;
    let sidebarActivityViewPatched = false;
    let offlineQueryNetworkModePatched = false;
    let offlineMutationNetworkModePatched = false;
    let offlineNetworkModeSurfaceSeen = false;
    let workspaceDependenciesSettingsSeen = false;
    const workspaceDependenciesSettingsPatchedFiles = [];
    const computerUseNodeReplDynamicToolPatchedFiles = [];
    const computerUseNodeReplDynamicToolCallPatchedFiles = [];
    const archivedThreadsPartialListPatchedFiles = [];
    const archivedSettingsOfflineVisibilityPatchedFiles = [];
    const modelDisplayNamePatchedFiles = [];
    const ultraReasoningEffortPatchedFiles = [];
    let computerUseNodeReplDynamicToolAlreadyCorrect = false;
    let computerUseNodeReplDynamicToolCallAlreadyCorrect = false;
    let archivedThreadsPartialListAlreadyCorrect = false;
    let archivedSettingsOfflineVisibilityAlreadyCorrect = false;
    let workspaceDependenciesSettingsAlreadyCorrect = false;
    let modelDisplayNameAlreadyCorrect = false;
    let ultraReasoningEffortSurfaceSeen = false;
    let ultraReasoningEffortAlreadyCorrect = false;
    const contextWindowUsageWebviewPatchedFiles = [];
    let contextWindowUsageWebviewSeen = false;
    let contextWindowUsageWebviewAlreadyCorrect = false;

    for (const filePath of webviewJsFiles) {
      let content = fs.readFileSync(filePath, 'utf8');
      let changed = false;
      const computerUseNodeReplDynamicToolsPatch =
        patchComputerUseNodeReplDynamicTools(content);
      if (computerUseNodeReplDynamicToolsPatch.patched) {
        content = computerUseNodeReplDynamicToolsPatch.content;
        computerUseNodeReplDynamicToolPatchedFiles.push(path.relative(webviewRootDir, filePath));
        changed = true;
      } else if (computerUseNodeReplDynamicToolsPatch.alreadyCorrect) {
        computerUseNodeReplDynamicToolAlreadyCorrect = true;
      }

      const computerUseNodeReplDynamicToolCallPatch =
        patchComputerUseNodeReplDynamicToolCall(content);
      if (computerUseNodeReplDynamicToolCallPatch.patched) {
        content = computerUseNodeReplDynamicToolCallPatch.content;
        computerUseNodeReplDynamicToolCallPatchedFiles.push(path.relative(webviewRootDir, filePath));
        changed = true;
      } else if (computerUseNodeReplDynamicToolCallPatch.alreadyCorrect) {
        computerUseNodeReplDynamicToolCallAlreadyCorrect = true;
      }

      const archivedThreadsPartialListPatch =
        patchArchivedThreadsPartialList(content);
      if (archivedThreadsPartialListPatch.patched) {
        content = archivedThreadsPartialListPatch.content;
        archivedThreadsPartialListPatchedFiles.push(path.relative(webviewRootDir, filePath));
        changed = true;
      } else if (archivedThreadsPartialListPatch.alreadyCorrect) {
        archivedThreadsPartialListAlreadyCorrect = true;
      }

      const archivedSettingsOfflineVisibilityPatch =
        patchArchivedSettingsOfflineVisibility(content);
      if (archivedSettingsOfflineVisibilityPatch.patched) {
        content = archivedSettingsOfflineVisibilityPatch.content;
        archivedSettingsOfflineVisibilityPatchedFiles.push(path.relative(webviewRootDir, filePath));
        changed = true;
      } else if (archivedSettingsOfflineVisibilityPatch.alreadyCorrect) {
        archivedSettingsOfflineVisibilityAlreadyCorrect = true;
      }

      const modelDisplayNamePatch = patchModelDisplayNameFallback(content);
      if (modelDisplayNamePatch.patched) {
        content = modelDisplayNamePatch.content;
        modelDisplayNamePatchedFiles.push(path.relative(webviewRootDir, filePath));
        changed = true;
      } else if (modelDisplayNamePatch.alreadyCorrect) {
        modelDisplayNameAlreadyCorrect = true;
      }

      const ultraReasoningEffortPatch =
        patchUltraReasoningEffortAvailability(content);
      ultraReasoningEffortSurfaceSeen ||= ultraReasoningEffortPatch.seen;
      if (ultraReasoningEffortPatch.patched) {
        content = ultraReasoningEffortPatch.content;
        ultraReasoningEffortPatchedFiles.push(path.relative(webviewRootDir, filePath));
        changed = true;
      } else if (ultraReasoningEffortPatch.alreadyCorrect) {
        ultraReasoningEffortAlreadyCorrect = true;
      }

      const workspaceDependenciesSettingsPatch =
        patchWorkspaceDependenciesSettingsGate(
          content,
          WORKSPACE_DEPENDENCIES_SETTINGS_PATCH_MARKER,
          RENDERER_KNOWN_STATSIG_GATES_PATCH_MARKER,
        );
      workspaceDependenciesSettingsSeen ||= workspaceDependenciesSettingsPatch.seen;
      if (workspaceDependenciesSettingsPatch.patched) {
        content = workspaceDependenciesSettingsPatch.content;
        workspaceDependenciesSettingsPatchedFiles.push(path.relative(webviewRootDir, filePath));
        changed = true;
      } else if (workspaceDependenciesSettingsPatch.alreadyCorrect) {
        workspaceDependenciesSettingsAlreadyCorrect = true;
      }

      const sidebarActivityPatch = patchSidebarActivitySurface(content);
      sidebarActivitySurfaceSeen ||= sidebarActivityPatch.sidebarSurfaceSeen;
      if (sidebarActivityPatch.patched) {
        content = sidebarActivityPatch.content;
        changed = true;
      }
      sidebarActivityViewPatched ||= sidebarActivityPatch.sidebarCorrect;


      const rendererKnownStatsigGatePatch = patchDirectStatsigGateCalls(
        content,
        DESKTOP_ASAR_KNOWN_GATE_IDS,
        RENDERER_KNOWN_STATSIG_GATES_PATCH_MARKER,
      );
      if (rendererKnownStatsigGatePatch.count > 0) {
        content = rendererKnownStatsigGatePatch.content;
        rendererKnownStatsigGatePatchCount += rendererKnownStatsigGatePatch.count;
        changed = true;
      }
      const defaultOnStatsigGatePatch = patchDefaultOnStatsigCheckGate(
        content,
        contractPatchMarker('/*codex-offline:default-on-gate-wrapper*/'),
        DESKTOP_GATE_DENYLIST,
        require('../web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs').STATSIG_DEFAULT_FEATURE_OVERRIDES,
      );
      if (defaultOnStatsigGatePatch.patched) {
        content = defaultOnStatsigGatePatch.content;
        defaultOnStatsigGatePatched = true;
        changed = true;
      }
      defaultOnStatsigGateSeen ||= defaultOnStatsigGatePatch.seen;
      defaultOnStatsigGateAlreadyCorrect ||= defaultOnStatsigGatePatch.alreadyCorrect;
      const defaultOnGateAtomPatch = patchDefaultOnStatsigGateAtom(
        content,
        contractPatchMarker('/*codex-offline:default-on-gate-atom*/'),
        DESKTOP_GATE_DENYLIST,
        require('../web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs').STATSIG_DEFAULT_FEATURE_OVERRIDES,
      );
      if (defaultOnGateAtomPatch.patched) {
        content = defaultOnGateAtomPatch.content;
        defaultOnGateAtomPatchedFiles.push(path.relative(webviewRootDir, filePath));
        changed = true;
      }
      defaultOnGateAtomSeen ||= defaultOnGateAtomPatch.seen;
      defaultOnGateAtomAlreadyCorrect ||= defaultOnGateAtomPatch.alreadyCorrect;
      const unauthCapabilityPatch = patchUnauthenticatedCapabilityDefaultOn(
        content,
        contractPatchMarker('/*codex-offline:unauthenticated-capability-default-on*/'),
      );
      if (unauthCapabilityPatch.patched) {
        content = unauthCapabilityPatch.content;
        unauthCapabilityPatchedFiles.push(path.relative(webviewRootDir, filePath));
        changed = true;
      }
      unauthCapabilitySeen ||= unauthCapabilityPatch.seen;
      unauthCapabilityAlreadyCorrect ||= unauthCapabilityPatch.alreadyCorrect;
      const offlineNetworkModePatch = patchOfflineNetworkModeDefaults(
        content,
        OFFLINE_QUERY_NETWORK_MODE_PATCH_MARKER,
        OFFLINE_MUTATION_NETWORK_MODE_PATCH_MARKER,
      );
      offlineNetworkModeSurfaceSeen ||= offlineNetworkModePatch.seen;
      if (offlineNetworkModePatch.patched) {
        content = offlineNetworkModePatch.content;
        changed = true;
      }
      offlineQueryNetworkModePatched ||= offlineNetworkModePatch.correct;
      offlineMutationNetworkModePatched ||= offlineNetworkModePatch.correct;

      for (const needle of I18N_NEEDLES) {
        if (content.includes(needle)) {
          content = content.replaceAll(needle, I18N_REPLACEMENT);
          changed = true;
        }
      }
      for (const needle of LOCALE_SOURCE_NEEDLES) {
        if (content.includes(needle)) {
          content = content.replaceAll(needle, LOCALE_SOURCE_REPLACEMENT);
          localeSourcePatched = true;
          changed = true;
        }
      }
      const fastModeAvailabilityPatch = patchFastModeAvailability(
        content,
        FAST_MODE_AUTH_METHOD_PATCH_MARKER,
      );
      if (fastModeAvailabilityPatch.patched) {
        content = fastModeAvailabilityPatch.content;
        fastModeAuthPatched = true;
        changed = true;
      } else if (content.includes(FAST_MODE_AUTH_METHOD_PATCH_MARKER)) {
        fastModeAuthPatched = true;
      }
      const contextWindowUsagePatch = patchContextWindowUsageDefaultOn(
        content,
        CONTEXT_WINDOW_USAGE_DEFAULT_ON_PATCH_MARKER,
      );
      contextWindowUsageWebviewSeen ||= contextWindowUsagePatch.seen;
      if (contextWindowUsagePatch.patched) {
        content = contextWindowUsagePatch.content;
        contextWindowUsageWebviewPatchedFiles.push(path.relative(webviewRootDir, filePath));
        changed = true;
      } else if (contextWindowUsagePatch.alreadyCorrect) {
        contextWindowUsageWebviewAlreadyCorrect = true;
      }
      if (changed) {
        fs.writeFileSync(filePath, content, 'utf8');
        patchedCount++;
      }
    }
    if (patchedCount > 0) {
      log(`Webview assets patched in ${patchedCount} files` +
        (localeSourcePatched ? ' (locale_source)' : '') +
        (fastModeAuthPatched ? ' (fast-mode auth)' : '') +
        (rendererKnownStatsigGatePatchCount > 0 ? ` (renderer gates: ${rendererKnownStatsigGatePatchCount})` : '') +
        '.');
    } else {
      log('Webview assets already correct (no patching needed).');
    }
    if (!fastModeAuthPatched) {
      throw new Error(
        'Fast mode availability patch marker is missing from webview assets.',
      );
    }
    if (computerUseNodeReplDynamicToolPatchedFiles.length > 0) {
      log('Computer Use node_repl.js dynamic tool exposed in ' +
        `${computerUseNodeReplDynamicToolPatchedFiles.join(', ')}.`);
    } else {
      throw new Error(
        'Could not locate renderer dynamic tools list to expose Computer Use node_repl.js.',
      );
    }
    if (computerUseNodeReplDynamicToolCallPatchedFiles.length > 0) {
      log('Computer Use node_repl.js dynamic tool call bridge patched in ' +
        `${computerUseNodeReplDynamicToolCallPatchedFiles.join(', ')}.`);
    } else {
      throw new Error(
        'Could not locate renderer dynamic tool call handler for Computer Use node_repl.js.',
      );
    }
    if (archivedThreadsPartialListPatchedFiles.length > 0) {
      log('Archived threads partial list fallback patched in ' +
        `${archivedThreadsPartialListPatchedFiles.join(', ')}.`);
    } else {
      throw new Error(
        'Could not locate renderer archived thread list pagination to patch.',
      );
    }
    if (archivedSettingsOfflineVisibilityPatchedFiles.length > 0) {
      log('Archived settings offline local visibility patched in ' +
        `${archivedSettingsOfflineVisibilityPatchedFiles.join(', ')}.`);
    } else {
      throw new Error(
        'Could not locate archived settings panel isError to keep local ' +
        'archived chats visible offline.',
      );
    }
    if (workspaceDependenciesSettingsPatchedFiles.length > 0) {
      log('Workspace Dependencies settings gate patched in ' +
        `${workspaceDependenciesSettingsPatchedFiles.join(', ')}.`);
    } else if (workspaceDependenciesSettingsSeen) {
      failRequiredPatch(
        'Could not locate the imported Workspace Dependencies settings gate.',
      );
    } else {
      failRequiredPatch(
        'Could not locate the Workspace Dependencies settings surface.',
      );
    }
    if (defaultOnGateAtomPatchedFiles.length > 0) {
      log('Unrecognized renderer gate-atom reads default on (' +
        `${DESKTOP_GATE_DENYLIST.length} denied) in ${defaultOnGateAtomPatchedFiles.join(', ')}.`);
    } else if (!defaultOnGateAtomAlreadyCorrect) {
      failRequiredPatch(
        'Could not open unrecognized gates in the renderer Statsig gate atom ' +
        (defaultOnGateAtomSeen
          ? '(the recognized-evaluation predicate matched but its two atom writes did not).'
          : '(the recognized-evaluation predicate was not found).'),
      );
    }
    if (unauthCapabilityPatchedFiles.length > 0) {
      log('Unauthenticated renderer sessions default capability-gated surfaces on in ' +
        `${unauthCapabilityPatchedFiles.join(', ')}.`);
    } else if (!unauthCapabilityAlreadyCorrect) {
      failRequiredPatch(
        'Could not default capability-gated surfaces on for unauthenticated sessions ' +
        '(the capability selector branch was not found; automations would stay hidden).',
      );
    }
    if (!sidebarActivitySurfaceSeen) {
      failRequiredPatch(
        'Could not locate the sidebar Activity priority surface.',
      );
    } else if (!sidebarActivityViewPatched) {
      failRequiredPatch(
        'Could not statically enable the sidebar Activity priority surface.',
      );
    }
    if (!offlineNetworkModeSurfaceSeen) {
      failRequiredPatch(
        'Could not locate the renderer QueryClient defaults for offline operation.',
      );
    } else {
      if (!offlineQueryNetworkModePatched) {
        failRequiredPatch(
          'Renderer queries were not configured for offline-first execution.',
        );
      }
      if (!offlineMutationNetworkModePatched) {
        failRequiredPatch(
          'Renderer mutations were not configured to run while offline.',
        );
      }
    }
    if (modelDisplayNamePatchedFiles.length > 0) {
      log('Missing model display names now fall back to formatted model IDs in ' +
        `${modelDisplayNamePatchedFiles.join(', ')}.`);
    } else {
      failRequiredPatch(
        'Could not locate the renderer Custom model-label fallback to show the model ID.',
      );
    }
    if (ultraReasoningEffortPatchedFiles.length > 0) {
      log('Ultra reasoning effort enabled for Max-capable models in ' +
        `${ultraReasoningEffortPatchedFiles.join(', ')}.`);
    } else if (ultraReasoningEffortSurfaceSeen) {
      failRequiredPatch(
        'Could not patch the renderer model filter to expose Ultra for Max-capable models.',
      );
    } else {
      failRequiredPatch(
        'Could not locate the renderer Ultra reasoning effort model filter.',
      );
    }
    if (contextWindowUsageWebviewPatchedFiles.length > 0) {
      log('showContextWindowUsage defaults enabled in webview bundles: ' +
        `${contextWindowUsageWebviewPatchedFiles.join(', ')}.`);
    } else if (!contextWindowUsageWebviewAlreadyCorrect) {
      failRequiredPatch(
        contextWindowUsageWebviewSeen
          ? 'Could not flip showContextWindowUsage default to true in webview bundles.'
          : 'Could not locate showContextWindowUsage setting definition in webview bundles.',
      );
    }
  }
  log('Renderer Statsig gates handled by static surface patches plus init.cjs runtime fallback.');
  if (!defaultOnStatsigGateSeen) {
    warn('Central Statsig checkGate seam was not found; unknown gates will use the known-gate fallback.');
  } else if (defaultOnStatsigGateAlreadyCorrect || defaultOnStatsigGatePatched) {
    log('Unknown desktop renderer gates use the central default-on Statsig seam.');
  }

  // Surface drift first (so optional misses are always visible), then fail the
  // build before repacking if any required patch did not apply, so an upstream
  // bundle restructure is caught here instead of by users at launch.
  logPatchDriftSummary();
  assertRequiredPatchesApplied();

  // Repack.
  log('Repacking asar…');
  // Back up the original.
  fs.renameSync(asarPath, asarPath + '.orig');
  await asar.createPackage(tmpDir, asarPath);
  // Remove backup only after successful repack.
  fs.rmSync(asarPath + '.orig', { force: true });

  if (webviewTmpDir) {
    log('Repacking webview.asar…');
    fs.renameSync(webviewAsarPath, webviewAsarPath + '.orig');
    await asar.createPackage(webviewTmpDir, webviewAsarPath);
    fs.rmSync(webviewAsarPath + '.orig', { force: true });
  }

  // Disable asar integrity validation fuse in the Electron binary so it
  // accepts the modified asar without crashing on hash mismatch.
  const exePath = path.resolve(appDir, MAIN_EXECUTABLE_NAME);
  if (!fs.existsSync(exePath)) {
    throw new Error(`Electron main executable was not found: ${exePath}`);
  }
  log(`Flipping asar integrity fuse in ${path.basename(exePath)}…`);
  try {
    await flipFuses(exePath, {
      version: FuseVersion.V1,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
    });
    log('Asar integrity fuse disabled.');
  } catch (error) {
    if (!isMissingElectronFuseSentinelError(error)) {
      throw error;
    }

    log(
      `Current ${MAIN_EXECUTABLE_NAME} does not expose the Electron asar integrity fuse; ` +
      'no fuse flip needed.',
    );
  }

  // Newer Store builds embed the expected asar header hash in an
  // ELECTRONASAR resource inside the executable, and Windows enforces it even
  // when the fuse config sentinel is absent (so the fuse cannot be flipped).
  // Rewrite the embedded value to the SHA256 of the repacked asar header.
  const asarHeaderHash = computeAsarHeaderHash(asarPath);
  const integrityResult = updateEmbeddedAsarIntegrityResource(exePath, asarHeaderHash);
  if (integrityResult.status === 'updated') {
    log(
      `Embedded app.asar integrity resource updated ` +
        `(${integrityResult.oldHash} -> ${asarHeaderHash}).`,
    );
  } else {
    log('Main executable has no embedded asar integrity resource; nothing to update.');
  }

  if (webviewTmpDir) {
    const webviewAsarHeaderHash = computeAsarHeaderHash(webviewAsarPath);
    const webviewIntegrityResult = updateEmbeddedAsarIntegrityResource(
      exePath,
      webviewAsarHeaderHash,
      WEBVIEW_ASAR_RESOURCE_FILE,
    );
    if (webviewIntegrityResult.status === 'updated') {
      log(
        `Embedded webview.asar integrity resource updated ` +
          `(${webviewIntegrityResult.oldHash} -> ${webviewAsarHeaderHash}).`,
      );
    }
  }

  log('Done.');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (webviewTmpDir) {
    fs.rmSync(webviewTmpDir, { recursive: true, force: true });
  }
}

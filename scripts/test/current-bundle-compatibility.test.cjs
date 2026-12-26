"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const repoRoot = path.resolve(__dirname, "../..");
const patchScriptSource = fs.readFileSync(
  path.join(repoRoot, "scripts", "patch-app-asar.mjs"),
  "utf8",
);
const capabilityContractPath = path.join(
  repoRoot,
  "web-gateway",
  "gateway",
  "src",
  "ipc",
  "codex",
  "capabilityContractData.cjs",
);
const verifierScriptSource = fs.readFileSync(
  path.join(repoRoot, "scripts", "verify-offline-package.ps1"),
  "utf8",
);
const computerUseSmokeSource = fs.readFileSync(
  path.join(repoRoot, "scripts", "e2e-computer-use-tool-smoke.mjs"),
  "utf8",
);
const buildScriptSource = fs.readFileSync(
  path.join(repoRoot, "scripts", "build-offline-package.ps1"),
  "utf8",
);
const directLaunchSmokeSource = fs.readFileSync(
  path.join(repoRoot, "scripts", "offline-direct-launch-smoke.mjs"),
  "utf8",
);
const setupScriptSource = fs.readFileSync(
  path.join(repoRoot, "scripts", "setup-codex-offline.ps1"),
  "utf8",
);

function sourceSlice(startNeedle, endNeedle) {
  const start = patchScriptSource.indexOf(startNeedle);
  const end = patchScriptSource.indexOf(endNeedle, start);
  assert.notEqual(start, -1, `${startNeedle} is missing`);
  assert.notEqual(end, -1, `${endNeedle} is missing`);
  return patchScriptSource.slice(start, end);
}

function verifierSourceSlice(startNeedle, endNeedle) {
  const start = verifierScriptSource.indexOf(startNeedle);
  const end = verifierScriptSource.indexOf(endNeedle, start);
  assert.notEqual(start, -1, `${startNeedle} is missing`);
  assert.notEqual(end, -1, `${endNeedle} is missing`);
  return verifierScriptSource.slice(start, end);
}

test("portable extraction path budget is the guard against deep dependency paths", () => {
  // The Sky tslib shortening was retired when upstream flattened that layout in
  // 26.908 and the payload fit the budget without it. This check is what catches
  // a future bundle that reintroduces deep paths.
  assert.ok(verifierScriptSource.includes("$portableZipEntryMaxLength = 200"));
  assert.match(
    verifierScriptSource,
    /\$longestPortableZipEntry\.Length -gt \$portableZipEntryMaxLength\)\s*\{\s*throw/,
    "exceeding the extraction budget must fail the build, not warn",
  );
  assert.ok(
    !buildScriptSource.includes("Shorten-SkyTslibDependencyPath"),
    "the retired shortening should not linger in the build script",
  );
});

test("26.1013 settings IPC keeps its native config handler while patching settings routes", () => {
  const needleSource = sourceSlice(
    "  // 26.825: open-config-toml has its own Electron implementation.",
    "  // Helper: reload the renderer at a given settings route.",
  );
  const replacementSource = sourceSlice(
    "  function buildSettingsReplacement(messageVar, electronVar = 'c') {",
    "\n  const AUTOMATION_CWD_NORMALIZER_INLINE =",
  );
  const { needleRe, buildReplacement } = Function(
    "buildSettingsRouteStatement",
    `"use strict";\n${needleSource}\n${replacementSource}\nreturn { needleRe: SETTINGS_NOT_IMPLEMENTED_CASE_BLOCK_RE, buildReplacement: buildSettingsReplacement };`,
  )((urlVariable, messageVariable) =>
    `${urlVariable}.searchParams.set("initialRoute","/settings/"+${messageVariable}.section);`,
  );
  const fixture =
    "case`navigate-in-new-editor-tab`:case`open-vscode-command`:" +
    "case`open-extension-settings`:case`open-keyboard-shortcuts`:" +
    "case`show-settings`:case`install-wsl`:" +
    "throw Error(`\"${n.type}\" is not implemented in Electron.`);" +
    "case`open-config-toml`:{await c.shell.openPath(`config.toml`);break}";

  const patched = fixture.replace(needleRe, (...match) => buildReplacement(match[1]));
  assert.notEqual(patched, fixture);
  assert.match(patched, /case`show-settings`:\{let _win=c\.BrowserWindow\.fromWebContents\(e\)/);
  assert.match(patched, /_url\.searchParams\.set\("initialRoute","\/settings\/"\+n\.section\)/);
  assert.ok(patched.includes("case`open-config-toml`:{await c.shell.openPath(`config.toml`);break}"));

  // The case block text is stable; only the minified message variable drifts.
  const renamedVar = fixture.replaceAll("n.type", "t.type");
  const renamedPatched = renamedVar.replace(needleRe, (...match) => buildReplacement(match[1]));
  assert.match(renamedPatched, /_url\.searchParams\.set\("initialRoute","\/settings\/"\+t\.section\)/);
  assert.ok(renamedPatched.includes('throw Error(`"${t.type}" is not implemented in Electron.`)'));

  // 26.1029: install-wsl removed from throw block, double quotes from minifier
  const fixture261029 =
    'case"navigate-in-new-editor-tab":case"open-vscode-command":' +
    'case"open-extension-settings":case"open-keyboard-shortcuts":' +
    'case"show-settings":' +
    'throw Error(`"${t.type}" is not implemented in Electron.`);' +
    'case"open-config-toml":{let e=1;break}';
  const patched261029 = fixture261029.replace(needleRe, (...match) => buildReplacement(match[1]));
  assert.notEqual(patched261029, fixture261029);
  assert.match(patched261029, /case`show-settings`:\{let _win=c\.BrowserWindow\.fromWebContents\(e\)/);
  assert.match(patched261029, /_url\.searchParams\.set\("initialRoute","\/settings\/"\+t\.section\)/);

  // 26.1027 bundle uses double quotes and minified electron identifier (eo).
  const fixture1027 =
    'case"navigate-in-new-editor-tab":case"open-vscode-command":' +
    'case"open-extension-settings":case"open-keyboard-shortcuts":' +
    'case"show-settings":case"install-wsl":' +
    'throw Error(`"${t.type}" is not implemented in Electron.`);' +
    'case"open-config-toml":{await eo.shell.openPath("config.toml");break}';
  const patched1027 = fixture1027.replace(needleRe, (...match) => buildReplacement(match[1], "eo"));
  assert.notEqual(patched1027, fixture1027);
  assert.match(patched1027, /case`show-settings`:\{let _win=eo\.BrowserWindow\.fromWebContents\(e\)/);
  assert.match(patched1027, /_url\.searchParams\.set\("initialRoute","\/settings\/"\+t\.section\)/);
});

test("26.727 archive verifier accepts the current isError prop layout", () => {
  const verifierBlock = verifierSourceSlice(
    "  archivedSettingsOfflineLocalVisibilityPatched ||=",
    "\n  featureOverridesPreserveMcpConfigPatched ||=",
  );
  const isVerified = Function(
    "content",
    "ARCHIVED_SETTINGS_OFFLINE_LOCAL_VISIBILITY_PATCH_MARKER",
    `"use strict";\nlet archivedSettingsOfflineLocalVisibilityPatched = false;\n${verifierBlock}\nreturn archivedSettingsOfflineLocalVisibilityPatched;`,
  );
  const marker = "/*codex-offline:archived-settings-offline-local-visibility*/";

  assert.equal(
    isVerified(`archivedChats:foo,isError:t&&l${marker},onLoadNextPage:d`, marker),
    true,
  );
  assert.equal(
    isVerified(`archivedChats:H,isError:_e${marker},onLoadNextPage:G`, marker),
    true,
  );
  assert.equal(
    isVerified(
      `archivedChats:se,isError:se.length===0&&d&&v.some(nn)${marker},onLoadNextPage:ue`,
      marker,
    ),
    true,
  );
  assert.equal(
    isVerified(
      `archivedChats:eq,backSlot:y,projects:eT,hostId:I,localChatsAvailable:ee,archiveSources:v.filter(e=>e.source===\`device\`)${marker},hasNextPage:eK`,
      marker,
    ),
    true,
  );
  assert.equal(
    isVerified("archivedChats:foo,isError:t&&l,onLoadNextPage:d", marker),
    false,
  );
  assert.equal(
    isVerified(
      "archivedChats:se,isError:se.length===0&&(d&&v.some(nn)||y==null&&D),onLoadNextPage:ue",
      marker,
    ),
    false,
  );
  assert.equal(
    isVerified(
      "archivedChats:eq,backSlot:y,projects:eT,hostId:I,localChatsAvailable:ee,archiveSources:v,hasNextPage:eK",
      marker,
    ),
    false,
  );
});

test("26.917 Chrome native pipe patch identifies the factory but needles the transport", () => {
  // 26.917 moved the bridge lookup out of the transport class and into a
  // shared async factory, so the `static async create` needle no longer
  // carries the connect flow. The factory is only used to learn the minified
  // names; the needle stays on the transport that browser-use discovery calls.
  const matchSource = sourceSlice(
    "    // 26.1117 wraps the bridge connect",
    "\n\n    if (!content.includes(helperNeedle)",
  );
  const matchTransport = Function(
    "content",
    "nativePipeSymbols",
    "escapeRegExp",
    `"use strict";\n${matchSource}\nreturn { transportFactoryMatch, createNeedleMatch };`,
  );
  const factory =
    "async function yf(t,e,r){let n=AZ();if(n==null)throw new Error(r??EZ());" +
    "return new Yo(await n.createConnection(t),e)}";
  const create = "static async create(e){return await yf(e,{decodeMessage:WM})}";
  const result = matchTransport(
    `var bf=class extends Yo{constructor(e){super(e,{decodeMessage:WM})}${create}};${factory}`,
    { bridgeGetter: "AZ", unavailableMessage: "EZ" },
    value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );

  assert.ok(result.transportFactoryMatch, "the shared transport factory must be located");
  assert.equal(result.transportFactoryMatch[0], factory);
  assert.deepEqual(result.transportFactoryMatch.slice(1), ["yf", "t", "e", "r", "n", "Yo"]);

  assert.ok(result.createNeedleMatch, "the delegating transport create must be located");
  assert.equal(result.createNeedleMatch[0], create);
  assert.deepEqual(result.createNeedleMatch.slice(1), ["e", "{decodeMessage:WM}"]);
});

test("26.1117 Chrome native pipe factory wraps the bridge connect in error translation", () => {
  // 26.1117 wraps n.createConnection in a try/catch that rethrows a
  // `browser_connect_failed` diagnostic, stashing the socket in a temp var
  // before `new <transport>`. The factory names must still be captured so the
  // browser-use transport create can delegate to it off the Windows pipe.
  const matchSource = sourceSlice(
    "    // 26.1117 wraps the bridge connect",
    "\n\n    if (!content.includes(helperNeedle)",
  );
  const matchTransport = Function(
    "content",
    "nativePipeSymbols",
    "escapeRegExp",
    `"use strict";\n${matchSource}\nreturn { transportFactoryMatch, createNeedleMatch };`,
  );
  const factory =
    "async function a5(e,t,r){let n=hAe();if(n==null)throw new Error(r??fAe());" +
    "let o;try{o=await n.createConnection(e)}catch(i){let a;" +
    'try{a=Um(ni.currentCommandId?.())}catch{}' +
    'throw new Wn(vr(i),{reason:"browser_connect_failed",stage:"connect",browser_command_id:a},{cause:i})}' +
    "return new ru(o,t)}";
  const create = "static async create(t){return await a5(t,{decodeMessage:xZ})}";
  const result = matchTransport(
    `var yo=class extends ru{constructor(e){super(e,{decodeMessage:xZ})}${create}};${factory}`,
    { bridgeGetter: "hAe", unavailableMessage: "fAe" },
    value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );

  assert.ok(result.transportFactoryMatch, "the wrapped shared transport factory must be located");
  assert.equal(result.transportFactoryMatch[1], "a5");
  assert.equal(result.transportFactoryMatch[7] ?? result.transportFactoryMatch[6], "ru");
  assert.ok(result.createNeedleMatch, "the delegating transport create must be located");
  assert.equal(result.createNeedleMatch[0], create);
});

test("26.917 Chrome native pipe replacement leaves the shared factory to the auth broker", () => {
  const replacementSource = sourceSlice(
    "    const createReplacement =",
    "\n\n    content = content",
  );
  const buildReplacement = Function(
    "pipeArg",
    "transportClass",
    "transportOptions",
    "transportFactory",
    "nativePipeDirectPatchMarker",
    `"use strict";\n${replacementSource}\nreturn createReplacement;`,
  );
  const replacement = buildReplacement(
    "e",
    "Yo",
    "{decodeMessage:WM}",
    "yf",
    "/*marker*/",
  );

  // Only the browser-use transport takes the direct node:net path. The shared
  // factory is left alone so the auth-broker sockets — which can carry the
  // same `codex-browser-use` pipe prefix — keep using the privileged bridge.
  assert.match(
    replacement,
    /^static async create\(e\)\{if\(_codexOfflineShouldUseNativePipeFallback\(e\)\)\{/,
  );
  assert.match(
    replacement,
    /let _codexOfflineConnection=await _codexOfflineCreateNativePipeConnection\(e\);return new Yo\(_codexOfflineConnection,\{decodeMessage:WM\}\)\}/,
  );
  assert.ok(replacement.endsWith("return await yf(e,{decodeMessage:WM})}/*marker*/"));
});

test("26.803 Chrome native pipe patch accepts additional node:os imports", () => {
  const matchSource = sourceSlice(
    "    const helperNeedleMatch =",
    "\n    if (!helperNeedleMatch",
  );
  const matchSymbols = Function(
    "content",
    `"use strict";\n${matchSource}\nreturn { helperNeedleMatch, unavailableMessageMatch, platformImportMatch, pipePrefixMatch };`,
  );
  const fixture =
    'import{platform as jK,tmpdir as qK}from"node:os";' +
    'var ys=e=>e==="win32"?"pipe-codex-browser-use":"/tmp/codex-browser-use";' +
    'function OM(){let e="privileged native pipe bridge is not available; browser-client is not trusted";' +
    'return ro()==="production"?e:`${e}. Reload bundled plugins.`}' +
    'function tm(){let e=globalThis.nodeRepl?.nativePipe;' +
    'return e==null||typeof e.createConnection!="function"?null:e}';

  const result = matchSymbols(fixture);
  assert.equal(result.helperNeedleMatch?.[1], "tm");
  assert.equal(result.unavailableMessageMatch?.[1], "OM");
  assert.equal(result.platformImportMatch?.[1], "jK");
  assert.equal(result.pipePrefixMatch?.[1], "ys");
});

test("26.924 Chrome native pipe prefix is found inside a lazy module initializer", () => {
  // 26.924 moved the pipe-prefix helper into an esbuild lazy initializer, so
  // its `var` declaration and its assignment are no longer adjacent.
  const matchSource = sourceSlice(
    "    const helperNeedleMatch =",
    "\n    if (!helperNeedleMatch",
  );
  const matchSymbols = Function(
    "content",
    `"use strict";\n${matchSource}\nreturn { pipePrefixMatch };`,
  );
  const fixture =
    'var qa,Pc=le(()=>{"use strict";u();' +
    'qa=t=>t==="win32"?"\\\\\\\\.\\\\pipe\\\\codex-browser-use":"/tmp/codex-browser-use"});';

  assert.equal(matchSymbols(fixture).pipePrefixMatch?.[1], "qa");
});

test("26.814 Chrome patches browser service but hashes browser client", () => {
  const patchSource = sourceSlice(
    "function patchChromePluginScripts",
    "function patchChromeBrowserClient",
  );
  const patchChromePluginScripts = Function(
    "path",
    "fs",
    "crypto",
    "failRequiredPatch",
    "patchChromeBrowserClient",
    "patchChromeNativeHostCheck",
    "patchChromeSkillInstructions",
    `${patchSource}\nreturn patchChromePluginScripts;`,
  )(
    path,
    fs,
    require("node:crypto"),
    () => {},
    filePath => filePath,
    () => {},
    () => {},
  );
  const tempRoot = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "codex-offline-chrome-layout-"));
  const scriptsRoot = path.join(
    tempRoot,
    "resources",
    "plugins",
    "openai-bundled",
    "plugins",
    "chrome",
    "scripts",
  );
  fs.mkdirSync(scriptsRoot, { recursive: true });
  const clientPath = path.join(scriptsRoot, "browser-client.mjs");
  const servicePath = path.join(scriptsRoot, "browser-service.mjs");
  fs.writeFileSync(clientPath, "client", "utf8");
  fs.writeFileSync(servicePath, "service", "utf8");

  try {
    const patchedPath = patchChromePluginScripts(tempRoot);
    assert.equal(patchedPath, require("node:crypto").createHash("sha256").update("client").digest("hex"));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("26.1120 Chrome patches shared browser plugin service and cua_node service core", () => {
  const patchSource = sourceSlice(
    "function patchChromePluginScripts",
    "function patchChromeBrowserClient",
  );
  const browserClientTargets = [];
  const nativeHostTargets = [];
  const patchChromePluginScripts = Function(
    "path",
    "fs",
    "crypto",
    "failRequiredPatch",
    "patchChromeBrowserClient",
    "patchChromeNativeHostCheck",
    "patchChromeSkillInstructions",
    `${patchSource}\nreturn patchChromePluginScripts;`,
  )(
    path,
    fs,
    require("node:crypto"),
    () => {},
    filePath => {
      browserClientTargets.push(filePath);
    },
    filePath => {
      nativeHostTargets.push(filePath);
    },
    () => {},
  );
  const tempRoot = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "codex-offline-261120-chrome-layout-"));
  const bundledPluginsDir = path.join(
    tempRoot,
    "resources",
    "plugins",
    "openai-bundled",
    "plugins",
  );
  const chromeScriptsDir = path.join(bundledPluginsDir, "chrome", "scripts");
  const browserScriptsDir = path.join(bundledPluginsDir, "browser", "scripts");
  const cuaScriptsDir = path.join(
    tempRoot,
    "resources",
    "cua_node",
    "bin",
    "node_modules",
    "@oai",
    "browser-desktop",
    "scripts",
  );
  fs.mkdirSync(chromeScriptsDir, { recursive: true });
  fs.mkdirSync(browserScriptsDir, { recursive: true });
  fs.mkdirSync(cuaScriptsDir, { recursive: true });

  const chromeClientPath = path.join(chromeScriptsDir, "browser-client.mjs");
  const chromeNativeHostPath = path.join(chromeScriptsDir, "check-native-host-manifest.js");
  const browserServicePath = path.join(browserScriptsDir, "browser-service.mjs");
  const browserNativeHostPath = path.join(browserScriptsDir, "check-native-host-manifest.js");
  const cuaServiceCorePath = path.join(cuaScriptsDir, "browser-service-core.mjs");
  fs.writeFileSync(chromeClientPath, "client-261120", "utf8");
  fs.writeFileSync(chromeNativeHostPath, "chrome-host", "utf8");
  fs.writeFileSync(browserServicePath, "browser-service", "utf8");
  fs.writeFileSync(browserNativeHostPath, "browser-host", "utf8");
  fs.writeFileSync(cuaServiceCorePath, "cua-service-core", "utf8");

  try {
    const clientHash = patchChromePluginScripts(tempRoot);
    assert.equal(
      clientHash,
      require("node:crypto").createHash("sha256").update("client-261120").digest("hex"),
    );
    assert.deepEqual(browserClientTargets, [browserServicePath, cuaServiceCorePath]);
    assert.deepEqual(nativeHostTargets, [chromeNativeHostPath, browserNativeHostPath]);

    // If neither bundled plugin ships browser-service.mjs, cua_node alone must
    // not mask the missing service: chrome/browser-client.mjs stays in targets
    // so patchChromeBrowserClient still fails closed.
    fs.rmSync(browserServicePath, { force: true });
    browserClientTargets.length = 0;
    nativeHostTargets.length = 0;
    patchChromePluginScripts(tempRoot);
    assert.deepEqual(browserClientTargets, [chromeClientPath, cuaServiceCorePath]);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("26.814 package verification checks browser service markers when present", () => {
  assert.match(
    verifierScriptSource,
    /\$browserPluginServicePath = Join-Path \$browserPluginRoot 'scripts\\browser-service\.mjs'/,
  );
  assert.match(
    verifierScriptSource,
    /\$chromeBrowserServicePath = Join-Path \$chromePluginRoot 'scripts\\browser-service\.mjs'/,
  );
  assert.match(
    verifierScriptSource,
    /\$cuaBrowserServiceCorePath = Join-Path \$portableRoot '_internal\\app\\resources\\cua_node\\bin\\node_modules\\@oai\\browser-desktop\\scripts\\browser-service-core\.mjs'/,
  );
  assert.match(
    verifierScriptSource,
    /\[string\[\]\]\$chromeBrowserRuntimePaths = @\(/,
  );
  const runtimeVerificationSlice = verifierSourceSlice(
    "    [string[]]$chromeBrowserRuntimePaths = @(",
    "    $chromeNativeHostCheckPath =",
  );
  assert.match(
    runtimeVerificationSlice,
    /foreach \(\$chromeBrowserRuntimePath in \$chromeBrowserRuntimePaths\)/,
  );
  assert.match(
    runtimeVerificationSlice,
    /\$chromeBrowserRuntimeContent\.Contains\('\/\*codex-offline:browser-use-native-pipe-fallback\*\/'\)/,
  );
  assert.match(
    runtimeVerificationSlice,
    /\$chromeBrowserRuntimeContent\.Contains\('\/\*codex-offline:browser-use-disable-ambient-network-default\*\/'\)/,
  );
  assert.match(
    verifierScriptSource,
    /\$browserNativeHostCheckPath = Join-Path \$browserPluginRoot 'scripts\\check-native-host-manifest\.js'/,
  );
});

test("26.814 Computer Use path resolver accepts the canonical bundled runtime", () => {
  const regexSource = sourceSlice(
    "  const COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE =",
    "  const COMPUTER_USE_RESOURCE_RUNTIME_PATHS_CURRENT_RE =",
  );
  const currentResolverRe = Function(
    `"use strict";\n${regexSource}\nreturn COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE;`,
  )();
  const fixture =
    "function ete({codexHome:e,env:t=process.env,marketplaceName:r=n.js(a.a.resolve())," +
    "marketplaces:i,pathExists:o=_.existsSync}){for(let n of Br({marketplaceName:r,marketplaces:i}))" +
    "if(n.plugins.find(e=>e.name===`computer-use`&&e.installed&&e.enabled&&e.source.type===`local`)" +
    "?.source.type===`local`)return Xr({codexHome:e,env:t,pathExists:o});" +
    "return Xr({env:t,pathExists:o})}";

  assert.match(fixture, currentResolverRe);

  const fixture1027 =
    'function rK({codexHome:e,env:t=process.env,marketplaceName:r=(0,rF.rx)(e$.x.resolve()),' +
    'marketplaces:n,pathExists:i=eb.existsSync}){for(let s of rj({marketplaceName:r,marketplaces:n})){' +
    'let r=s.plugins.find(e=>e.name===rF.t_&&e.installed&&e.enabled&&"local"===e.source.type);' +
    'if(r?.source.type==="local")return rz({codexHome:e,env:t,pathExists:i})}' +
    'return rz({env:t,pathExists:i})}';
  assert.match(fixture1027, currentResolverRe);

  const fixture1111 =
    'async function n2({codexHome:e,env:t=process.env,marketplaceName:r=(0,nO.rx)(tC.x.resolve()),' +
    'marketplaces:n,pathExists:i=rt.existsSync}){let s=nF({marketplaceName:r,marketplaces:n})' +
    '.some(e=>e.plugins.some(e=>e.name===nO.t_&&e.installed&&e.enabled&&"local"===e.source.type));' +
    'return s&&!t[nY]?.trim()&&await nQ(e),n0({codexHome:s?e:null,env:t,pathExists:i})}';
  assert.match(fixture1111, currentResolverRe);

  const fixture1215 =
    'L:async function({codexHome:e,marketplaceName:t=a.r(s.x.resolve()),marketplaces:r}){' +
    'let n=process.env,i=o.R({marketplaceName:t,marketplaces:r}).some(e=>e.plugins.some(e=>e.name===a.t&&e.installed&&e.enabled&&"local"===e.source.type));' +
    'return i&&!n[u]?.trim()&&await l.H(e),p(i?e:null,n)}';
  assert.match(fixture1215, currentResolverRe);
});

test("26.814 package verification accepts the canonical Computer Use runtime marker", () => {
  const verifierRegexSource = verifierSourceSlice(
    "const COMPUTER_USE_CANONICAL_RUNTIME_PATHS_PATCHED_RE =",
    "const COMPUTER_USE_INPUT_SKILL_PATCH_MARKER =",
  );
  const currentResolverRe = Function(
    `"use strict";\n${verifierRegexSource}\nreturn COMPUTER_USE_CANONICAL_RUNTIME_PATHS_PATCHED_RE;`,
  )();
  const fixture =
    "function ete({codexHome:e,env:t=process.env,marketplaceName:r=n.js(a.a.resolve())," +
    "marketplaces:i,pathExists:o=_.existsSync}){for(let n of Br({marketplaceName:r,marketplaces:i}))" +
    "if(n.plugins.find(e=>e.name===`computer-use`&&e.installed&&e.enabled&&e.source.type===`local`)" +
    "?.source.type===`local`)return Xr({codexHome:e,env:t,pathExists:o});" +
    "return Xr({env:t,pathExists:o})}/*codex-offline:computer-use-resource-runtime-paths*/";

  assert.match(fixture, currentResolverRe);

  const fixture1027Patched =
    'function rK({codexHome:e,env:t=process.env,marketplaceName:r=(0,rF.rx)(e$.x.resolve()),' +
    'marketplaces:n,pathExists:i=eb.existsSync}){for(let s of rj({marketplaceName:r,marketplaces:n})){' +
    'let r=s.plugins.find(e=>e.name===rF.t_&&e.installed&&e.enabled&&"local"===e.source.type);' +
    'if(r?.source.type==="local")return rz({codexHome:e,env:t,pathExists:i})}' +
    'return rz({env:t,pathExists:i})}/*codex-offline:computer-use-resource-runtime-paths*/';
  assert.match(fixture1027Patched, currentResolverRe);

  const fixture1111Patched =
    'async function n2({codexHome:e,env:t=process.env,marketplaceName:r=(0,nO.rx)(tC.x.resolve()),' +
    'marketplaces:n,pathExists:i=rt.existsSync}){let s=nF({marketplaceName:r,marketplaces:n})' +
    '.some(e=>e.plugins.some(e=>e.name===nO.t_&&e.installed&&e.enabled&&"local"===e.source.type));' +
    'return s&&!t[nY]?.trim()&&await nQ(e),n0({codexHome:s?e:null,env:t,pathExists:i})}' +
    '/*codex-offline:computer-use-resource-runtime-paths*/';
  assert.match(fixture1111Patched, currentResolverRe);
  assert.doesNotMatch(
    fixture1111Patched.replace('/*codex-offline:computer-use-resource-runtime-paths*/', ''),
    currentResolverRe,
  );

  const fixture1215Patched =
    'L:async function({codexHome:e,marketplaceName:t=a.r(s.x.resolve()),marketplaces:r}){' +
    'let n=process.env,i=o.R({marketplaceName:t,marketplaces:r}).some(e=>e.plugins.some(e=>e.name===a.t&&e.installed&&e.enabled&&"local"===e.source.type));' +
    'return i&&!n[u]?.trim()&&await l.H(e),p(i?e:null,n)}' +
    '/*codex-offline:computer-use-resource-runtime-paths*/';
  assert.match(fixture1215Patched, currentResolverRe);
  assert.doesNotMatch(
    fixture1215Patched.replace('/*codex-offline:computer-use-resource-runtime-paths*/', ''),
    currentResolverRe,
  );
});

test("26.814 browser descriptors patch shared plugin descriptor spreads", () => {
  const patchSource = sourceSlice(
    "function patchBundledBrowserPlugins",
    "function patchBundledRuntimeMarketplaceFilter",
  );
  const regexSource = sourceSlice(
    "  const CHROME_DESCRIPTOR_CURRENT_RE =",
    "  const CHROME_DESCRIPTOR_PATCHED_RE =",
  );
  const browserUseRegexSource = sourceSlice(
    "  const BROWSER_USE_DESCRIPTOR_CURRENT_RE =",
    "  const BROWSER_USE_DESCRIPTOR_CURRENT_PATCHED_RE =",
  );
  const patchBundledBrowserPlugins = Function(
    "fs",
    "chromeDescriptorCurrentRe",
    "patchMarker",
    `"use strict";\n${patchSource}\nreturn patchBundledBrowserPlugins;`,
  )(fs, Function(`"use strict";\n${regexSource}\nreturn CHROME_DESCRIPTOR_CURRENT_RE;`)(),
    "/*codex-offline:bundled-browser-plugins-no-force-reload*/");
  const tempRoot = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "codex-offline-browser-descriptor-"),
  );
  const filePath = path.join(tempRoot, "main.js");
  const fixture =
    "{...n.Ds.chrome,syncInstallStateWithChromeExtension:!0," +
    "isAvailable:({buildFlavor:e,features:t})=>t.externalBrowserUseAllowed&&s.l(e)}\n" +
    "{...n.Ds.browser,autoInstallOptOutKey:n.As(n.Ds.browser.name)," +
    "isAvailable:({features:e})=>e.inAppBrowserUseAllowed||e.externalBrowserUseAllowed,migrate:Ms}";
  fs.writeFileSync(filePath, fixture, "utf8");

  try {
    const result = patchBundledBrowserPlugins([filePath], {
      browserUseDescriptorPatchedRe: /never/,
      browserUseDescriptorRe: /never/,
      browserUseDescriptorCurrentPatchedRe: /never/,
      browserUseDescriptorCurrentRe: Function(
        `"use strict";\n${browserUseRegexSource}\nreturn BROWSER_USE_DESCRIPTOR_CURRENT_RE;`,
      )(),
      chromeDescriptorCurrentPatchedRe: /never/,
      chromeDescriptorCurrentRe: Function(
        `"use strict";\n${regexSource}\nreturn CHROME_DESCRIPTOR_CURRENT_RE;`,
      )(),
      chromeDescriptorPatchedRe: /never/,
      chromeDescriptorRe: /never/,
      inAppBrowserDescriptorPatchedRe: /never/,
      inAppBrowserDescriptorRe: /never/,
      patchMarker: "/*codex-offline:bundled-browser-plugins-no-force-reload*/",
      syncExternalBrowserDescriptorPatchedRe: /never/,
      syncExternalBrowserDescriptorRe: /never/g,
    });
    assert.deepEqual(result.patchedFiles, [filePath]);
    const patchedSource = fs.readFileSync(filePath, "utf8");
    assert.ok(patchedSource.includes(
      "...n.Ds.chrome,installWhenMissing:!0,syncInstallStateWithChromeExtension:!0," +
      "isAvailable:({buildFlavor:e,features:t})=>/*codex-offline:bundled-browser-plugins-no-force-reload*/!0",
    ));
    assert.ok(patchedSource.includes(
      "...n.Ds.browser,autoInstallOptOutKey:n.As(n.Ds.browser.name)," +
      "installWhenMissing:!0,isAvailable:({features:e})=>" +
      "/*codex-offline:bundled-browser-plugins-no-force-reload*/!0,migrate:Ms",
    ));

    // 26.1027 bundle with indirect function calls (0, ...)
    const fixture1027 =
      "{...ec.iRL.chrome,syncInstallStateWithChromeExtension:!0," +
      "isAvailable:({buildFlavor:e,features:t})=>t.externalBrowserUseAllowed&&(0,r6.Tg)(e)}\n" +
      "{...ec.iRL.browser,autoInstallOptOutKey:(0,ec.kTr)(ec.iRL.browser.name)," +
      "isAvailable:({features:e})=>e.inAppBrowserUseAllowed||e.externalBrowserUseAllowed,migrate:ln}";
    fs.writeFileSync(filePath, fixture1027, "utf8");
    const result1027 = patchBundledBrowserPlugins([filePath], {
      browserUseDescriptorPatchedRe: /never/,
      browserUseDescriptorRe: /never/,
      browserUseDescriptorCurrentPatchedRe: /never/,
      browserUseDescriptorCurrentRe: Function(
        `"use strict";\n${browserUseRegexSource}\nreturn BROWSER_USE_DESCRIPTOR_CURRENT_RE;`,
      )(),
      chromeDescriptorCurrentPatchedRe: /never/,
      chromeDescriptorCurrentRe: Function(
        `"use strict";\n${regexSource}\nreturn CHROME_DESCRIPTOR_CURRENT_RE;`,
      )(),
      chromeDescriptorPatchedRe: /never/,
      chromeDescriptorRe: /never/,
      inAppBrowserDescriptorPatchedRe: /never/,
      inAppBrowserDescriptorRe: /never/,
      patchMarker: "/*codex-offline:bundled-browser-plugins-no-force-reload*/",
      syncExternalBrowserDescriptorPatchedRe: /never/,
      syncExternalBrowserDescriptorRe: /never/g,
    });
    assert.deepEqual(result1027.patchedFiles, [filePath]);
    const patched1027 = fs.readFileSync(filePath, "utf8");
    assert.ok(patched1027.includes(
      "...ec.iRL.chrome,installWhenMissing:!0,syncInstallStateWithChromeExtension:!0," +
      "isAvailable:({buildFlavor:e,features:t})=>/*codex-offline:bundled-browser-plugins-no-force-reload*/!0",
    ));
    assert.ok(patched1027.includes(
      "...ec.iRL.browser,autoInstallOptOutKey:(0,ec.kTr)(ec.iRL.browser.name)," +
      "installWhenMissing:!0,isAvailable:({features:e})=>" +
      "/*codex-offline:bundled-browser-plugins-no-force-reload*/!0,migrate:ln",
    ));

    // 26.1103 bundle with inlined async function migrate handler
    const fixture1103 =
      "{...es.iRL.chrome,syncInstallStateWithChromeExtension:!0," +
      "isAvailable:({buildFlavor:e,features:t})=>t.externalBrowserUseAllowed&&(0,rO.mq)(e)}\n" +
      "{...es.iRL.browser,autoInstallOptOutKey:(0,es.kTr)(es.iRL.browser.name)," +
      "isAvailable:({features:e})=>e.inAppBrowserUseAllowed||e.externalBrowserUseAllowed,migrate:async function(e){/*noop*/}}";
    fs.writeFileSync(filePath, fixture1103, "utf8");
    const result1103 = patchBundledBrowserPlugins([filePath], {
      browserUseDescriptorPatchedRe: /never/,
      browserUseDescriptorRe: /never/,
      browserUseDescriptorCurrentPatchedRe: /never/,
      browserUseDescriptorCurrentRe: Function(
        `"use strict";\n${browserUseRegexSource}\nreturn BROWSER_USE_DESCRIPTOR_CURRENT_RE;`,
      )(),
      chromeDescriptorCurrentPatchedRe: /never/,
      chromeDescriptorCurrentRe: Function(
        `"use strict";\n${regexSource}\nreturn CHROME_DESCRIPTOR_CURRENT_RE;`,
      )(),
      chromeDescriptorPatchedRe: /never/,
      chromeDescriptorRe: /never/,
      inAppBrowserDescriptorPatchedRe: /never/,
      inAppBrowserDescriptorRe: /never/,
      patchMarker: "/*codex-offline:bundled-browser-plugins-no-force-reload*/",
      syncExternalBrowserDescriptorPatchedRe: /never/,
      syncExternalBrowserDescriptorRe: /never/g,
    });
    assert.deepEqual(result1103.patchedFiles, [filePath]);
    const patched1103 = fs.readFileSync(filePath, "utf8");
    assert.ok(patched1103.includes(
      "...es.iRL.chrome,installWhenMissing:!0,syncInstallStateWithChromeExtension:!0," +
      "isAvailable:({buildFlavor:e,features:t})=>/*codex-offline:bundled-browser-plugins-no-force-reload*/!0",
    ));
    assert.ok(patched1103.includes(
      "...es.iRL.browser,autoInstallOptOutKey:(0,es.kTr)(es.iRL.browser.name)," +
      "installWhenMissing:!0,isAvailable:({features:e})=>" +
      "/*codex-offline:bundled-browser-plugins-no-force-reload*/!0,migrate:async function(e){/*noop*/}",
    ));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

// 26.1002 retired the `AppServerManager RPC is not connected` bus; the
// handler's chunk resolves the host through this function instead and its
// native callers chain `.sendRequest` on the result.
const APP_SERVER_HOST_RESOLVER_26_1002 =
  "function jI(e,t){try{var n=AI();let r=e.get(DI,t),i=e.get(MI);" +
  "if(i!=null&&r.status!==`disconnected`&&(r.status!==`unavailable`||!e.get(TI).includes(t)))" +
  "try{return i.forHost(t)}catch{}let{client:a}=r;if(a!=null)return a.rpc;" +
  "let o=e.get(NI,t);if(o!=null)return o;let s=aN(),c=n.u(new aIt(()=>s.promise)),l=n.u(c()).dup();" +
  "l.onRpcBroken(()=>{}),e.set(NI,t,()=>l);let u=null,d=i!=null,f=!1,p=!1,m,h=()=>{p=!0,m?.()}," +
  "g=()=>{p||u!=null||(h(),e.set(NI,t,null),s.reject(Error(`AppServerManager RPC is unavailable for hostId: ${t}`)))};" +
  "return l}catch(e){n.e=e}finally{n.d()}}";
const RETIRED_APP_SERVER_BUS =
  "function qU(e,t){let n=e.get(JU);if(n==null)throw Error(`AppServerManager RPC is not connected`);return n.forHost(t)}";
const DYNAMIC_TOOL_HANDLER_26_1002 =
  "async function noi(e){let{scope:t,serverRequest:n,hostId:r,signal:i,transport:a}=e,{id:o,params:s}=n," +
  "{threadId:c,tool:l}=s,u={callId:s.callId,isRemoteHost:r!==yI,tool:l,turnId:s.turnId};" +
  "if(zd.info(`dynamic_app_tool_renderer_execution_started`,{safe:u,sensitive:{}}),!c)" +
  "return zd.error(`Missing threadId for dynamic tool call request`,{safe:{},sensitive:{id:o,params:s}}),!1;" +
  "let d=Z(c),f=new J3(t).getForHostId(r),p=f?.getConversation(d),m=QQ(p,s.turnId);" +
  "let g=f?.getStreamRole?.(d);" +
  "if(i?.aborted||(a!==`mcp`||s.namespace!==`codex_app`||l!==`record_private_review`)&&$3.dynamicToolCalls!=null" +
  "&&!await $3.dynamicToolCalls.tryClaimExecution({callId:s.callId,hostId:r,threadId:c,turnId:s.turnId})||i?.aborted)return!1;" +
  "let _=()=>{if(i?.aborted)return!0;if(a!==`dynamic`)return!1;return!1};" +
  "return toi({metrics:Qai(t),tool:void 0,isCancelled:_},async t=>{let i;" +
  "try{({executeDynamicToolCallRequest:i}=await Wd(()=>import(`./execution-aee12740d69c.js`),__vite__mapDeps([23,1]),import.meta.url))}" +
  "catch(e){return!_()&&(zd.warning(`dynamic_app_tool_dispatcher_load_failed`,{safe:u,sensitive:{error:e}})," +
  "t({success:!1}),K_n({dispatchMessageFromView:(e,t)=>Hd.dispatchMessage(e,t),hostId:r,method:n.method,threadId:c," +
  "response:{id:XA(o),result:Yq(`The app could not load this tool. Please try again.`)}}),!0)}" +
  "return!_()&&i(e,{onToolResult:t,appServerManager:f,conversation:p,conversationId:d,isBackgroundAeonTurn:!1,streamRole:g,turn:m})})}";

function loadDynamicToolCallPatch() {
  const patchSource = sourceSlice(
    "  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_CANONICAL_RE =",
    "  const ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE =",
  );
  return Function(
    "COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_PATCH_MARKER",
    "escapeRegExp",
    `"use strict";\n${patchSource}\nreturn patchComputerUseNodeReplDynamicToolCall;`,
  )(
    "/*codex-offline:computer-use-node-repl-dynamic-tool-call*/",
    value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
}

test("26.1002 dynamic tool handler bridges node_repl through the app-server host resolver", () => {
  // The response helper names are minified per build, so the bridge must
  // reuse the ones the handler itself calls — `qzn`/`Up`/`zl` still exist in
  // the fixture but belong to unrelated code. 26.1002 also passes the thread
  // to that call.
  const patchComputerUseNodeReplDynamicToolCall = loadDynamicToolCallPatch();
  const fixture =
    "function qzn(){}var Up={},zl=1;" +
    APP_SERVER_HOST_RESOLVER_26_1002 +
    DYNAMIC_TOOL_HANDLER_26_1002;
  const patched = patchComputerUseNodeReplDynamicToolCall(fixture);

  assert.equal(patched.patched, true);
  assert.match(
    patched.content,
    /await jI\(t,r\)\.sendRequest\(`mcpServer\/tool\/call`,\{threadId:c,server:`node_repl`,tool:`js`,arguments:s\.arguments\}\)/,
  );
  assert.match(
    patched.content,
    /return K_n\(\{dispatchMessageFromView:\(e,t\)=>Hd\.dispatchMessage\(e,t\),hostId:r,method:n\.method,threadId:c,response:\{id:XA\(o\),result:_codexOfflineNodeReplResponse\}\}\),!0\}/,
  );
  assert.doesNotMatch(patched.content, /return qzn\(|Up\.dispatchMessage|zl\(o\)/);
  assert.match(patched.content, /codex-offline:computer-use-node-repl-dynamic-tool-call/);
  assert.match(
    patched.content,
    /\|\|s\.namespace!==`codex_app`\|\|l!==`record_private_review`\)&&\$3\.dynamicToolCalls!=null/,
  );
});

test("26.1002 dynamic tool bridge fails closed on the retired app-server bus", () => {
  const patchComputerUseNodeReplDynamicToolCall = loadDynamicToolCallPatch();

  assert.throws(
    () => patchComputerUseNodeReplDynamicToolCall(RETIRED_APP_SERVER_BUS + DYNAMIC_TOOL_HANDLER_26_1002),
    /app-server request bus for Computer Use node_repl\.js bridge/,
  );
});

test("26.1002 dynamic tool bridge fails closed without the handler's own responder", () => {
  const patchComputerUseNodeReplDynamicToolCall = loadDynamicToolCallPatch();
  const handlerHead = DYNAMIC_TOOL_HANDLER_26_1002.slice(
    0,
    DYNAMIC_TOOL_HANDLER_26_1002.indexOf("let _=()=>"),
  );

  assert.throws(
    () => patchComputerUseNodeReplDynamicToolCall(APP_SERVER_HOST_RESOLVER_26_1002 + handlerHead + "return!0}"),
    /response helpers for Computer Use node_repl\.js bridge/,
  );
  // A responder that drops the thread is not the current native call.
  assert.throws(
    () => patchComputerUseNodeReplDynamicToolCall(
      APP_SERVER_HOST_RESOLVER_26_1002 + DYNAMIC_TOOL_HANDLER_26_1002.replace("method:n.method,threadId:c,", "method:n.method,"),
    ),
    /response helpers for Computer Use node_repl\.js bridge/,
  );
});

test("26.1002 package verification accepts the app-server host resolver bridge", () => {
  const verifierBridgeSource = verifierSourceSlice(
    "function findAppServerRequestBusName",
    "const PLUGINS_API_KEY_NAV_PATCH_MARKER =",
  );
  const verifierBridge = Function(
    `"use strict";\n${verifierBridgeSource}\nreturn { findAppServerRequestBusName, hasComputerUseNodeReplDynamicToolCallBridge };`,
  )();
  const bridgeCall =
    "jI(t,r).sendRequest(`mcpServer/tool/call`,{threadId:c,server:`node_repl`," +
    "tool:`js`,arguments:s.arguments})";
  const fixture = APP_SERVER_HOST_RESOLVER_26_1002 + bridgeCall;

  assert.equal(verifierBridge.findAppServerRequestBusName(fixture), "jI");
  assert.equal(verifierBridge.hasComputerUseNodeReplDynamicToolCallBridge(fixture), true);
  assert.equal(verifierBridge.findAppServerRequestBusName(RETIRED_APP_SERVER_BUS + bridgeCall), null);
  assert.equal(
    verifierBridge.hasComputerUseNodeReplDynamicToolCallBridge(RETIRED_APP_SERVER_BUS + bridgeCall),
    false,
  );
});

const DYNAMIC_TOOL_HANDLER_26_1021 =
  "async function Lk(e){try{var t=j();let{scope:n,serverRequest:r,hostId:i,signal:a,transport:o}=e,{id:s,params:c}=r," +
  "{threadId:l,tool:u}=c,d={callId:c.callId,isRemoteHost:i!==ke,tool:u,turnId:c.turnId};" +
  "if(Y.info(`dynamic_app_tool_renderer_execution_started`,{safe:d,sensitive:{}}),!l)" +
  "return Y.error(`Missing threadId for dynamic tool call request`,{safe:{},sensitive:{id:s,params:c}}),!1;" +
  "let f=X(l),p=jd(n,i),m=e.callerSource!==`chatgpt`&&!qc(l);" +
  "if(a?.aborted||H.dynamicToolCalls!=null&&!await H.dynamicToolCalls.tryClaimExecution({callId:c.callId,hostId:i,threadId:l,turnId:c.turnId})||a?.aborted)return!1;" +
  "let b=async()=>{return!1};" +
  "return await Ik({metrics:Oo(n),tool:void 0,isCancelled:b},async t=>{" +
  "try{({executeDynamicToolCallRequest:n}=await _r(()=>import(`./execution-839e368507d8.js`),import.meta.url))}" +
  "catch(e){return!await b()&&(Y.warning(`dynamic_app_tool_dispatcher_load_failed`,{safe:d,sensitive:{error:e}})," +
  "t({success:!1}),Pc({dispatchMessageFromView:(e,t)=>tt.dispatchMessage(e,t),hostId:i,method:r.method,threadId:l," +
  "response:{id:Tn(s),result:$a(`The app could not load this tool. Please try again.`)}}),!0)}" +
  "return!await b()&&n(e,{onToolResult:t})})}";

test("26.1021 dynamic tool handler bridges node_repl through the imported host resolver", () => {
  const patchComputerUseNodeReplDynamicToolCall = loadDynamicToolCallPatch();
  const patched = patchComputerUseNodeReplDynamicToolCall(DYNAMIC_TOOL_HANDLER_26_1021);

  assert.equal(patched.patched, true);
  assert.match(
    patched.content,
    /await jd\(n,i\)\.sendRequest\(`mcpServer\/tool\/call`,\{threadId:l,server:`node_repl`,tool:`js`,arguments:c\.arguments\}\)/,
  );
  assert.match(
    patched.content,
    /return Pc\(\{dispatchMessageFromView:\(e,t\)=>tt\.dispatchMessage\(e,t\),hostId:i,method:r\.method,threadId:l,response:\{id:Tn\(s\),result:_codexOfflineNodeReplResponse\}\}\),!0\}/,
  );
  assert.match(patched.content, /codex-offline:computer-use-node-repl-dynamic-tool-call/);
});

test("26.1021 package verification accepts the imported app-server host resolver bridge", () => {
  const verifierBridgeSource = verifierSourceSlice(
    "function findAppServerRequestBusName",
    "const PLUGINS_API_KEY_NAV_PATCH_MARKER =",
  );
  const verifierBridge = Function(
    `"use strict";\n${verifierBridgeSource}\nreturn { findAppServerRequestBusName, hasComputerUseNodeReplDynamicToolCallBridge };`,
  )();
  const bridgeCall =
    "jd(n,i).sendRequest(`mcpServer/tool/call`,{threadId:l,server:`node_repl`," +
    "tool:`js`,arguments:c.arguments})";
  const fixture = DYNAMIC_TOOL_HANDLER_26_1021 + bridgeCall;

  assert.equal(verifierBridge.findAppServerRequestBusName(fixture), "jd");
  assert.equal(verifierBridge.hasComputerUseNodeReplDynamicToolCallBridge(fixture), true);
});

// 26.1209.2770.0 (ysE7.t): callTool() passes params directly (no serverRequest),
// the handler returns the tool result (or null) and the caller responds.
const DYNAMIC_TOOL_HANDLER_26_1209 =
  "async function f(e){let t={stack:[],error:void 0,hasError:!1};try{" +
  "let{scope:f,params:m,hostId:g,signal:_,transport:v}=e,{threadId:y,tool:I}=m," +
  "E={callId:m.callId,isRemoteHost:\"local\"!==g,tool:I,turnId:m.turnId};" +
  "if(c.v.info(\"dynamic_app_tool_renderer_execution_started\",{safe:E,sensitive:{}}),!y)" +
  "return c.v.error(\"Missing threadId for dynamic tool call request\",{safe:{},sensitive:{params:m}}),null;" +
  "let A=(0,a.JXB)(y),T=(0,o.V)(f,g),C=\"chatgpt\"!==e.callerSource;" +
  "if(\"dynamic\"===v&&w?.matchesOriginatingClient===!1)return null;" +
  "if(_?.aborted||null!=d.appServices.dynamicToolCalls&&!await d.appServices.dynamicToolCalls.tryClaimExecution(" +
  "{callId:m.callId,hostId:g,threadId:y,turnId:m.turnId})||_?.aborted)return null;" +
  "let P=async()=>!1;return await run({scope:f,hostId:g,tool:(null==m.namespace||m.namespace===s.PD)?I:void 0,isCancelled:P})" +
  "}catch(e){t.error=e,t.hasError=!0}finally{(0,i._)(t)}}";

test("26.1209 returning dynamic tool handler bridges node_repl and returns the tool result", async () => {
  const patchComputerUseNodeReplDynamicToolCall = loadDynamicToolCallPatch();
  const patched = patchComputerUseNodeReplDynamicToolCall(DYNAMIC_TOOL_HANDLER_26_1209);

  assert.equal(patched.patched, true);
  assert.match(
    patched.content,
    /return null;if\(m\.namespace===`node_repl`&&I===`js`\)\{[\s\S]*await \(0,o\.V\)\(f,g\)\.sendRequest\(`mcpServer\/tool\/call`,\{threadId:y,server:`node_repl`,tool:`js`,arguments:m\.arguments\}\)/,
  );
  assert.match(
    patched.content,
    /\/\*codex-offline:computer-use-node-repl-dynamic-tool-call\*\/return _codexOfflineNodeReplResponse\}let P=/,
  );
  assert.doesNotMatch(patched.content, /dispatchMessageFromView/);

  // Execute the patched handler: node_repl/js returns the bridged result.
  const sent = [];
  const handler = Function(
    "c", "a", "o", "d", "i", "s", "w", "run",
    `"use strict";${patched.content};return f;`,
  )(
    { v: { info() {}, error() {} } },
    { JXB: (id) => id },
    { V: () => ({ sendRequest: async (method, params) => { sent.push({ method, params }); return { content: [{ type: "text", text: "42" }] }; } }) },
    { appServices: { dynamicToolCalls: null } },
    { _: () => {} },
    { PD: "codex_app" },
    undefined,
    async () => "native",
  );
  const result = await handler({
    scope: {},
    hostId: "local",
    signal: undefined,
    transport: "mcp",
    params: { threadId: "th", tool: "js", namespace: "node_repl", callId: "c1", turnId: "t1", arguments: { code: "1" } },
  });
  assert.deepEqual(result, { contentItems: [{ type: "inputText", text: "42" }], success: true });
  assert.deepEqual(sent, [{ method: "mcpServer/tool/call", params: { threadId: "th", server: "node_repl", tool: "js", arguments: { code: "1" } } }]);
  const other = await handler({
    scope: {}, hostId: "local", transport: "mcp",
    params: { threadId: "th", tool: "other", namespace: "codex_app", callId: "c2", turnId: "t1" },
  });
  assert.equal(other, "native");

  // The verifier recognises the bridge in the patched chunk.
  const verifierBridge = Function(
    `"use strict";\n${verifierSourceSlice("function findAppServerRequestBusName", "const PLUGINS_API_KEY_NAV_PATCH_MARKER =")}\nreturn { hasComputerUseNodeReplDynamicToolCallBridge };`,
  )();
  assert.equal(verifierBridge.hasComputerUseNodeReplDynamicToolCallBridge(patched.content), true);

  // A claim guard that no longer returns null is a different contract: fail closed.
  const drifted = DYNAMIC_TOOL_HANDLER_26_1209.replace("||_?.aborted)return null;", "||_?.aborted)return!1;");
  assert.equal(patchComputerUseNodeReplDynamicToolCall(drifted).patched, false);
});

test("26.803 Chrome pipe filter accepts platform-aware listing functions", () => {
  const matchSource = sourceSlice(
    "    const legacyPipeListMatch =",
    "\n    if (!pipeListMatch",
  );
  const matchPipeList = Function(
    "content",
    `"use strict";\n${matchSource}\nreturn pipeListMatch;`,
  );
  const fixture =
    't4=async e=>{let t=ys(e.platform),r="\\\\\\\\.\\\\pipe\\\\";' +
    'return(await BE(r)).map(i=>NE.resolve(r,i)).filter(i=>i.startsWith(t))}';

  const result = matchPipeList(fixture);
  assert.ok(result);
  assert.equal(result[0], fixture);
});

test("26.924 Chrome direct setup recognizes the platform dispatcher", () => {
  // 26.924 folded the dispatcher into an async function that first honours
  // BROWSER_USE_BACKEND_PATHS, then returns the platform ternary.
  const matchSource = sourceSlice(
    "    const directSetupGuardMatch =",
    "\n    if (!directSetupGuardMatch && !platformAwareSetupMatch)",
  );
  const matchDirectSetup = Function(
    "content",
    `"use strict";\n${matchSource}\nreturn { directSetupGuardMatch, platformAwareSetupMatch };`,
  );
  const fixture =
    "var Gee=async t=>{let e=t.env.BROWSER_USE_BACKEND_PATHS;if(e!=null){return[...new Set(e.split(\";\"))]}" +
    "return t.platform===\"win32\"?Xee(t):Kee(t)},Kee=async t=>[]";

  const result = matchDirectSetup(fixture);
  assert.equal(result.directSetupGuardMatch, null);
  assert.ok(result.platformAwareSetupMatch);
});

test("26.803 Chrome ambient network default accepts runtime-scoped env readers", () => {
  const matchSource = sourceSlice(
    "      const ambientEnvVarMatch =",
    "\n      if (scopedEnvGuardMatch &&",
  );
  const matchAmbientNetwork = Function(
    "content",
    "escapeRegExp",
    `"use strict";\n${matchSource}\nreturn { ambientEnvVarMatch, scopedEnvGuardMatch, scopedRawReaderMatch };`,
  );
  const fixture =
    'var Jy="BROWSER_USE_DISABLE_AMBIENT_NETWORK";' +
    'function $r(e,t){return _s(e,t)==="1"}' +
    'function qn(e){return $r(e,Jy)}';

  const result = matchAmbientNetwork(
    fixture,
    value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  assert.equal(result.ambientEnvVarMatch?.[1], "Jy");
  assert.equal(result.scopedEnvGuardMatch?.[1], "qn");
  assert.equal(result.scopedRawReaderMatch?.[3], "_s");
});

test("26.810 Chrome ambient network patch avoids minified parameter collisions", () => {
  const patchSource = sourceSlice(
    "    const requestMetaAmbientNetworkMatch =",
    "\n    if (!ambientNetworkNeedle || !ambientNetworkReplacement)",
  );
  const patchAmbientNetwork = Function(
    "content",
    "escapeRegExp",
    "ambientNetworkPatchMarker",
    `"use strict";\n${patchSource}\nreturn { ambientNetworkNeedle, ambientNetworkReplacement };`,
  );
  const fixture =
    'var fw="BROWSER_USE_DISABLE_AMBIENT_NETWORK";' +
    'function $r(e,t){return Ts(e,t)==="1"}' +
    'function zn(t){return $r(t,fw)}';

  const result = patchAmbientNetwork(
    fixture,
    value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    "/*codex-offline:browser-use-disable-ambient-network-default*/",
  );
  const patchedFixture = fixture.replace(
    result.ambientNetworkNeedle,
    result.ambientNetworkReplacement,
  );

  assert.doesNotThrow(() => Function(patchedFixture));
  assert.match(patchedFixture, /function zn\(t\)\{let _codexOfflineAmbientNetworkValue=/);
});


test("26.721 Computer Use accepts resource-based Windows runtime paths", () => {
  const regexSource = sourceSlice(
    "  const COMPUTER_USE_RESOURCE_RUNTIME_PATHS_CURRENT_RE =",
    "\n  const COMPUTER_USE_FORWARD_THREAD_START_DIAGNOSTICS_NEEDLE =",
  );
  const currentRegex = Function(
    `"use strict";\n${regexSource}\nreturn COMPUTER_USE_RESOURCE_RUNTIME_PATHS_CURRENT_RE;`,
  )();
  const resolver =
    "function see({codexHome:e,env:t=process.env,marketplaceName:r=n.xc(i.a.resolve())," +
    "marketplaces:a,pathExists:o=_.existsSync}){for(let n of xn({marketplaceName:r,marketplaces:a}))" +
    "if(n.plugins.find(e=>e.name===`computer-use`&&e.installed&&e.enabled&&e.source.type===`local`)" +
    "?.source.type===`local`)return Pn({codexHome:e,env:t,pathExists:o});return Pn({env:t,pathExists:o})}";
  const fixture =
    `${resolver}return{nodeModuleDirs:n.cr(d)}` +
    "serviceAppPath:l.platform===`darwin`?o.serviceAppPath:null";

  assert.match(resolver, currentRegex);
  assert.match(fixture, /nodeModuleDirs:[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\([A-Za-z_$][\w$]*\)/);
  assert.ok(fixture.includes("serviceAppPath:l.platform===`darwin`?o.serviceAppPath:null"));
});


test("26.721 scheduled forwarding receives Computer Use thread context", () => {
  const injectionSource = sourceSlice(
    "  const COMPUTER_USE_INPUT_SKILL_INJECTION_CODE =",
    "\n  const COMPUTER_USE_THREAD_START_TOOL_SEARCH_CODE =",
  );
  const injection = Function(
    "COMPUTER_USE_INPUT_SKILL_PATCH_MARKER",
    `"use strict";\n${injectionSource}\nreturn { COMPUTER_USE_INPUT_SKILL_INJECTION_CODE, COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE };`,
  )("/*codex-offline:computer-use-input-skill*/");
  const fixture =
    "let c=s?.sender??e;" +
    "this.options.logger.debug(`bridge_forwarded_to_transport`,{safe:{method:t.method}});";
  const patched = fixture.replace(
    injection.COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE,
    injection.COMPUTER_USE_INPUT_SKILL_INJECTION_CODE +
      injection.COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE,
  );

  assert.ok(patched.includes("t.method===`thread/start`"));
  assert.ok(patched.includes("t.method===`turn/start`"));
  assert.ok(patched.includes("type:`skill`,name:`computer-use`"));
  assert.ok(patched.includes("/*codex-offline:computer-use-input-skill*/"));
});

test("26.721 automation runtime normalizes cwd before creating legacy targets", () => {
  const regexSource = sourceSlice(
    "  const AUTOMATION_RUNTIME_TARGET_CWD_RE =",
    "\n  const AUTOMATION_RUNTIME_CWD_PATCH_MARKER =",
  );
  const patch = Function(
    "AUTOMATION_CWD_NORMALIZER_INLINE",
    `"use strict";\n${regexSource}\nreturn { re: AUTOMATION_RUNTIME_TARGET_CWD_RE, replacement: AUTOMATION_RUNTIME_TARGET_CWD_REPLACEMENT };`,
  )("e=>typeof e==`string`?e:e");
  const fixture =
    "if(t.target==null)h=t.cwds.map(e=>({type:`legacy`,cwd:e}));else";
  const patched = fixture.replace(patch.re, patch.replacement);

  assert.notEqual(patched, fixture);
  assert.ok(patched.includes("t.cwds.map(e=>typeof e==`string`?e:e).map(e=>"));
  assert.ok(patched.includes("type:`legacy`,cwd:e"));

  // 26.1027 bundle with null==n.target and double quotes
  const fixture1027 = 'if(null==n.target)b=n.cwds.map(e=>({type:"legacy",cwd:e}));else';
  const patched1027 = fixture1027.replace(patch.re, patch.replacement);
  assert.notEqual(patched1027, fixture1027);
  assert.ok(patched1027.includes("n.cwds.map(e=>typeof e==`string`?e:e).map(e=>"));
  assert.ok(patched1027.includes("type:`legacy`,cwd:e"));
});

test("26.721 plugin cache lock failures remain nonfatal in both reconcile branches", () => {
  const constantsSource = sourceSlice(
    "  const BUNDLED_PLUGIN_CACHE_LOCK_NONFATAL_PATCH_MARKER =",
    "\n  const NODE_REPL_CONFIG_HELPER_RE =",
  );
  const constants = Function(
    "contractPatchMarker",
    `"use strict";\n${constantsSource}\nreturn { re: BUNDLED_PLUGIN_CACHE_LOCK_CURRENT_CATCH_THROW_RE, category: BUNDLED_PLUGIN_CACHE_LOCK_CATEGORY_VALUE, marker: BUNDLED_PLUGIN_CACHE_LOCK_NONFATAL_PATCH_MARKER };`,
  )(value => value);
  const fixture =
    "catch(n){if(Gs.warning(`bundled_plugins_marketplace_install_failed`," +
    "{safe:{errorCategory:tc({error:n,platformFamily:e.platformFamily}),marketplaceName:t,platformFamily:e.platformFamily}," +
    "sensitive:{error:n,marketplaceRoot:e.materializedMarketplace.marketplaceRoot}}),e.throwOnReconcileFailure)throw n;" +
    "return{hadReconcileFailure:!0}}let{firstFailure:a}=i;if(a!=null){if(e.throwOnReconcileFailure)throw a.error;return{failed:!0}}";
  const match = fixture.match(constants.re);

  assert.ok(match);
  const [, errorVar, loggerVar, categoryFn, contextVar, marketplaceVar] = match;
  assert.deepEqual(
    [errorVar, loggerVar, categoryFn, contextVar, marketplaceVar],
    ["n", "Gs", "tc", "e", "t"],
  );
  assert.ok(fixture.includes("if(e.throwOnReconcileFailure)throw a.error"));
  assert.equal(constants.category, "`plugin_cache_windows_file_lock`");
  assert.equal(constants.marker, "/*codex-offline:bundled-plugin-cache-lock-nonfatal*/");

  // 26.1029: double quotes and inverted operands (null!=s)
  const fixture261029 =
    'catch(r){if(nZ.warning("bundled_plugins_marketplace_install_failed",' +
    '{safe:{errorCategory:n9({error:r,platformFamily:e.platformFamily}),marketplaceName:t,platformFamily:e.platformFamily},' +
    'sensitive:{error:r,marketplaceRoot:e.materializedMarketplace.marketplaceRoot}}),e.throwOnReconcileFailure)throw r;' +
    'return{hadReconcileFailure:!0}}let{firstFailure:s}=r;if(null!=s){if(e.throwOnReconcileFailure)throw s.error;return{failed:!0}}';
  const match261029 = fixture261029.match(constants.re);
  assert.ok(match261029);
  assert.deepEqual(
    [match261029[1], match261029[2], match261029[3], match261029[4], match261029[5]],
    ["r", "nZ", "n9", "e", "t"],
  );
});

test("26.721 Chrome skill bootstrap accepts upstream single-line guidance", () => {
  const needleSource = sourceSlice(
    "  const needle =\n    /The `browser-client` module",
    "\n  const matched = content.match(needle)?.[0];",
  );
  const needle = Function(
    `"use strict";\n${needleSource}\nreturn needle;`,
  )();
  const fixture =
    "The `browser-client` module is the core entry point for browser use, and is available under " +
    "`scripts/browser-client.mjs` in this plugin's root directory. ALWAYS import it using an absolute path. " +
    "IMPORTANT: If this path cannot be found, stop and report that this plugin is missing " +
    "`scripts/browser-client.mjs`. NEVER use the built in `browser-client` library.";

  assert.match(fixture, needle);
});

test("26.727 Chrome descriptors accept dotted availability helpers", () => {
  const regexSource = sourceSlice(
    "  const SYNC_EXTERNAL_BROWSER_DESCRIPTOR_RE =",
    "\n  const SYNC_EXTERNAL_BROWSER_DESCRIPTOR_PATCHED_RE =",
  );
  const currentRegex = Function(
    `"use strict";\n${regexSource}\nreturn SYNC_EXTERNAL_BROWSER_DESCRIPTOR_RE;`,
  )();
  const fixture =
    "{name:s.c,syncInstallStateWithChromeExtension:!0," +
    "isAvailable:({buildFlavor:e,env:t,features:n})=>s.a(e,t)&&n.externalBrowserUseAllowed}";

  assert.match(fixture, currentRegex);
});

test("26.727 browser-use descriptor accepts external browser availability", () => {
  const regexSource = sourceSlice(
    "  const BROWSER_USE_DESCRIPTOR_RE =",
    "\n  const BROWSER_USE_DESCRIPTOR_PATCHED_RE =",
  );
  const currentRegex = Function(
    `"use strict";\n${regexSource}\nreturn BROWSER_USE_DESCRIPTOR_RE;`,
  )();
  const fixture =
    "{autoInstallOptOutKey:n.hs(n.rs),installWhenMissing:!0," +
    "name:n.rs,isAvailable:({features:e})=>e.inAppBrowserUseAllowed||" +
    "e.externalBrowserUseAllowed,migrate:Ds}";

  assert.match(fixture, currentRegex);
});




test("26.908 dynamic tools keep node_repl at the top-level namespace boundary", () => {
  const regexSource = sourceSlice(
    "  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOLS_TOP_LEVEL_RE =",
    "\n  // 26.924 destructures the handler options inside the body",
  );
  const currentRegex = Function(
    `"use strict";\n${regexSource}\nreturn COMPUTER_USE_NODE_REPL_DYNAMIC_TOOLS_TOP_LEVEL_RE;`,
  )();
  const replacementSource = sourceSlice(
    "  function computerUseNodeReplDynamicToolsTopLevelReplacement(",
    "\n  function patchComputerUseNodeReplDynamicTools(",
  );
  const replacement = Function(
    "COMPUTER_USE_NODE_REPL_NAMESPACE_GROUP_SPEC",
    "COMPUTER_USE_NODE_REPL_NAMESPACE_TOOL_SPEC",
    "COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_PATCH_MARKER",
    `"use strict";\n${replacementSource}\nreturn computerUseNodeReplDynamicToolsTopLevelReplacement;`,
  )(
    "{type:\`namespace\`,name:\`node_repl\`,description:\`Node REPL tools for Computer Use.\`,tools:[{type:\`function\`,name:\`js\`}]}",
    "{type:\`function\`,name:\`js\`}",
    "/*codex-offline:computer-use-node-repl-dynamic-tool*/",
  );
  // 26.908 builds the function tools from a destructured `tools` parameter, so
  // the collection is a binding rather than an inline array literal, and the
  // app-namespace description comes from a shared binding.
  const fixture =
    "e.map(e=>({type:\`function\`,...e,...r&&(!t.has(e.name)||n.includes(e.name))?{deferLoading:!0}:{}}));" +
    "return r?[{type:\`namespace\`,name:A5n,description:bre,tools:a},...i]:a";

  const patched = fixture.replace(currentRegex, replacement);
  assert.notEqual(patched, fixture);
  assert.ok(patched.includes("/*codex-offline:computer-use-node-repl-dynamic-tool*/"));
  assert.match(patched, /description:bre,tools:a/);
  assert.match(patched, /\.\.\.i,\{type:`namespace`,name:`node_repl`/);
  assert.match(patched, /:a\.concat\(\[\{type:`function`,name:`js`/);
});

test("26.1201 dynamic tools expose node_repl in unconditional namespace return and pass verifier top-level check", () => {
  const dynamicToolsBlock = sourceSlice(
    "  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_SPEC =",
    "\n  function patchComputerUseNodeReplDynamicToolCall(",
  );
  const patchComputerUseNodeReplDynamicTools = Function(
    "COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_PATCH_MARKER",
    `"use strict";\n${dynamicToolsBlock}\nreturn patchComputerUseNodeReplDynamicTools;`,
  )("/*codex-offline:computer-use-node-repl-dynamic-tool*/");

  const verifierBlock = verifierSourceSlice(
    "  computerUseNodeReplDynamicToolPatched ||=",
    "\n  computerUseNodeReplDynamicToolCallPatched ||=",
  );
  const evaluateVerifier = Function(
    "content",
    `"use strict";
     const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_PATCH_MARKER = "/*codex-offline:computer-use-node-repl-dynamic-tool*/";
     let computerUseNodeReplDynamicToolPatched = false;
     let computerUseNodeReplNamespaceGroupSeen = false;
     let computerUseNodeReplNamespaceGroupTopLevel = false;
     ${verifierBlock}
     return {
       computerUseNodeReplDynamicToolPatched,
       computerUseNodeReplNamespaceGroupSeen,
       computerUseNodeReplNamespaceGroupTopLevel,
     };`,
  );

  const fixture1201 =
    'Nz:function({tools:e,eagerToolNames:t,deferredToolNames:n,additionalNamespaces:i}){' +
    'let a=e.map(e=>({type:"function",...e,...!t.has(e.name)||n.includes(e.name)?{deferLoading:!0}:{}}));' +
    'return[{type:"namespace",name:s,description:r.l2,tools:a},...i]},PD:s';

  const patched = patchComputerUseNodeReplDynamicTools(fixture1201);
  assert.equal(patched.patched, true);
  assert.equal(patched.alreadyCorrect, false);
  assert.ok(patched.content.includes("/*codex-offline:computer-use-node-repl-dynamic-tool*/"));

  const mod = Function("r", "s", `"use strict";return({${patched.content}});`)(
    { l2: "Tools provided by the Codex app." },
    "codex_app",
  );
  const built = mod.Nz({
    tools: [{ name: "sample_tool" }],
    eagerToolNames: new Set(["sample_tool"]),
    deferredToolNames: [],
    additionalNamespaces: [{ type: "namespace", name: "plugin_ns", description: "p", tools: [] }],
  });
  assert.deepEqual(
    built.map((entry) => entry.name),
    ["codex_app", "plugin_ns", "node_repl"],
  );
  assert.equal(built[0].tools[0].deferLoading, undefined);
  assert.equal(built[2].type, "namespace");
  assert.equal(built[2].tools[0].name, "js");

  const secondPass = patchComputerUseNodeReplDynamicTools(patched.content);
  assert.equal(secondPass.alreadyCorrect, true);
  assert.equal(secondPass.patched, false);

  const verified = evaluateVerifier(patched.content);
  assert.equal(verified.computerUseNodeReplDynamicToolPatched, true);
  assert.equal(verified.computerUseNodeReplNamespaceGroupSeen, true);
  assert.equal(verified.computerUseNodeReplNamespaceGroupTopLevel, true);

  const nestedBroken =
    'return[{type:`namespace`,name:s,description:r.l2,tools:[...a,{type:`namespace`,name:`node_repl`,' +
    'description:`Node REPL tools for Computer Use.`,tools:[{type:`function`,name:`js`,description:`persistent Node REPL`}]}]},...i]' +
    '/*codex-offline:computer-use-node-repl-dynamic-tool*/';
  const nestedVerified = evaluateVerifier(nestedBroken);
  assert.equal(nestedVerified.computerUseNodeReplNamespaceGroupSeen, true);
  assert.equal(nestedVerified.computerUseNodeReplNamespaceGroupTopLevel, false);

  const drifted =
    'Nz:function({tools:e,eagerToolNames:t,deferredToolNames:n,additionalNamespaces:i,mode:m}){' +
    'let a=e.map(e=>({type:"function",...e,...!t.has(e.name)||n.includes(e.name)?{deferLoading:!0}:{}}));' +
    'return m?[{type:"namespace",name:s,description:r.l2,tools:a},...i]:[]}';
  assert.equal(patchComputerUseNodeReplDynamicTools(drifted).patched, false);
});

test("26.1209 dynamic tools expose node_repl through the app-context tools validator", () => {
  const dynamicToolsBlock = sourceSlice(
    "  const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_SPEC =",
    "\n  function patchComputerUseNodeReplDynamicToolCall(",
  );
  const patchComputerUseNodeReplDynamicTools = Function(
    "COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_PATCH_MARKER",
    `"use strict";\n${dynamicToolsBlock}\nreturn patchComputerUseNodeReplDynamicTools;`,
  )("/*codex-offline:computer-use-node-repl-dynamic-tool*/");
  const verifierBlock = verifierSourceSlice(
    "  computerUseNodeReplDynamicToolPatched ||=",
    "\n  computerUseNodeReplDynamicToolCallPatched ||=",
  );
  const evaluateVerifier = Function(
    "content",
    `"use strict";
     const COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_PATCH_MARKER = "/*codex-offline:computer-use-node-repl-dynamic-tool*/";
     let computerUseNodeReplDynamicToolPatched = false;
     let computerUseNodeReplNamespaceGroupSeen = false;
     let computerUseNodeReplNamespaceGroupTopLevel = false;
     ${verifierBlock}
     return { computerUseNodeReplDynamicToolPatched, computerUseNodeReplNamespaceGroupTopLevel };`,
  );

  // 26.1209.2770.0 (DNqo.Nz): the namespace array is validated by the
  // app-context helper `(0,r.p)({channel:"tools",tools:[...]})`.
  const fixture1209 =
    'Nz:function({tools:e,eagerToolNames:t,deferredToolNames:n,additionalNamespaces:i}){' +
    'let a=e.map(e=>({type:"function",...e,...!t.has(e.name)||n.includes(e.name)?{deferLoading:!0}:{}}));' +
    'return(0,r.p)({channel:"tools",tools:[{type:"namespace",name:s.PD,description:s.l2,tools:a},...i]})},PD:s';

  const patched = patchComputerUseNodeReplDynamicTools(fixture1209);
  assert.equal(patched.patched, true);
  assert.match(patched.content, /return\(0,r\.p\)\(\{channel:"tools",tools:\[\{type:`namespace`/);
  assert.match(patched.content, /name:`node_repl`[\s\S]*\]\}\)\/\*codex-offline:computer-use-node-repl-dynamic-tool\*\/\}/);

  const seenChannels = [];
  const mod = Function("r", "s", `"use strict";return({${patched.content}});`)(
    { p: (input) => { seenChannels.push(input.channel); return input.tools; } },
    { PD: "codex_app", l2: "Tools provided by the Codex app." },
  );
  const built = mod.Nz({
    tools: [{ name: "sample_tool" }],
    eagerToolNames: new Set(["sample_tool"]),
    deferredToolNames: [],
    additionalNamespaces: [{ type: "namespace", name: "plugin_ns", description: "p", tools: [] }],
  });
  assert.deepEqual(seenChannels, ["tools"]);
  assert.deepEqual(built.map((entry) => entry.name), ["codex_app", "plugin_ns", "node_repl"]);
  assert.equal(built[2].tools[0].name, "js");

  assert.equal(patchComputerUseNodeReplDynamicTools(patched.content).alreadyCorrect, true);
  const verified = evaluateVerifier(patched.content);
  assert.equal(verified.computerUseNodeReplDynamicToolPatched, true);
  assert.equal(verified.computerUseNodeReplNamespaceGroupTopLevel, true);

  // An unclosed or differently-shaped wrapper must fail closed.
  const unclosed = fixture1209.replace("...i]})}", "...i],extra:1})}");
  assert.equal(patchComputerUseNodeReplDynamicTools(unclosed).patched, false);

  // 26.1212.4238.0: Rspack emits direct member call `return r.p({channel:"tools",tools:[...]})`.
  const fixture1212 =
    'function o({tools:e,eagerToolNames:t,deferredToolNames:n,additionalNamespaces:i}){' +
    'let a=e.map(e=>({type:"function",...e,...!t.has(e.name)||n.includes(e.name)?{deferLoading:!0}:{}}));' +
    'return r.p({channel:"tools",tools:[{type:"namespace",name:s.P,description:s.l,tools:a},...i]})}n.d(t,{N:()=>o})';
  const patched1212 = patchComputerUseNodeReplDynamicTools(fixture1212);
  assert.equal(patched1212.patched, true);
  assert.match(patched1212.content, /return r\.p\(\{channel:"tools",tools:\[\{type:`namespace`/);
  const seenChannels1212 = [];
  const built1212 = Function(
    "r",
    "s",
    `"use strict";let exported;const n={d:(_t,m)=>{exported=m.N()}};const t={};${patched1212.content};return exported;`,
  )(
    { p: (input) => { seenChannels1212.push(input.channel); return input.tools; } },
    { P: "codex_app", l: "Tools provided by the Codex app." },
  )({
    tools: [{ name: "sample_tool" }],
    eagerToolNames: new Set(["sample_tool"]),
    deferredToolNames: [],
    additionalNamespaces: [{ type: "namespace", name: "plugin_ns", description: "p", tools: [] }],
  });
  assert.deepEqual(seenChannels1212, ["tools"]);
  assert.deepEqual(built1212.map((entry) => entry.name), ["codex_app", "plugin_ns", "node_repl"]);
  assert.equal(built1212[2].tools[0].name, "js");
  const verified1212 = evaluateVerifier(patched1212.content);
  assert.equal(verified1212.computerUseNodeReplDynamicToolPatched, true);
  assert.equal(verified1212.computerUseNodeReplNamespaceGroupTopLevel, true);
});

test("26.1209 show-settings native upstream implementation satisfies the settings handler check", () => {
  const regexSource = sourceSlice(
    "  const SETTINGS_NATIVE_SHOW_SETTINGS_RE =",
    "\n\n  // Helper: reload the renderer at a given settings route.",
  );
  const nativeRe = Function(
    `"use strict";\n${regexSource}\nreturn SETTINGS_NATIVE_SHOW_SETTINGS_RE;`,
  )();
  const fixture1209 =
    'openInMainWindow:e=>A(e),showSettings:async e=>{let t=await u();' +
    't&&(t.isMinimized()&&t.restore(),t.show(),t.focus(),v(t,`/settings/${e.section}`,e.state))},quit:t=>{}';
  assert.match(fixture1209, nativeRe);
  // A different variable for the section, or a missing settings route, is not native support.
  assert.doesNotMatch(fixture1209.replace("${e.section}", "${t.section}"), nativeRe);
  assert.doesNotMatch(fixture1209.replace("/settings/", "/other/"), nativeRe);
  assert.match(patchScriptSource, /SETTINGS_NATIVE_SHOW_SETTINGS_RE\.test\(content\)/);
});

test("26.825 worktree resolver rejects the retired pre-HEAD shape", () => {
  const patchSource = sourceSlice(
    "function patchWorktreeHeadRefResolver(content, patchMarker) {",
    "\n\nfunction listJavaScriptFiles",
  );
  const patchWorktreeHeadRefResolver = Function(
    `"use strict";\n${patchSource}\nreturn patchWorktreeHeadRefResolver;`,
  )();
  const marker = "/*codex-offline:worktree-head-ref*/";
  const fixture =
    "async function a4(e,t,n){let r=_le(t),i=await r4(e,t,n);" +
    "if(i!=null){let a=`refs/remotes/${i}`,o=await n4(e,`${a}^{commit}`,n)==null?i4(i):a;" +
    "return(await $2(e,r??t,o,n))?.state===`right-ahead`?{ref:o}:{ref:r??t}}";

  const patched = patchWorktreeHeadRefResolver(fixture, marker);
  assert.equal(patched.patched, false);
  assert.equal(patched.alreadyCorrect, false);
  assert.equal(patched.count, 0);

  const contract = require(path.join(
    repoRoot,
    "web-gateway",
    "gateway",
    "src",
    "ipc",
    "codex",
    "capabilityContractData.cjs",
  ));
  assert.ok(contract.DESKTOP_ASAR_PATCH_MARKERS.includes(marker));
  assert.ok(verifierScriptSource.includes(`patchMarker('${marker}')`));
});

test("26.825 worktree resolver keeps the upstream HEAD fast-path explicit", () => {
  const patchSource = sourceSlice(
    "function patchWorktreeHeadRefResolver(content, patchMarker) {",
    "\n\nfunction listJavaScriptFiles",
  );
  const patchWorktreeHeadRefResolver = Function(
    `"use strict";\n${patchSource}\nreturn patchWorktreeHeadRefResolver;`,
  )();
  const marker = "/*codex-offline:worktree-head-ref*/";
  const fixture =
    "async function Q2(e,t,n){if(t===`HEAD`||t===`@`)return await Y2(e,`${t}^{commit}`,n)==null?null:{ref:t};" +
    "let r=Jle(t),i=await X2(e,t,n);if(i!=null){let a=`refs/remotes/${i}`,o=await Y2(e,`${a}^{commit}`,n)==null?Z2(i):a;" +
    "return(await K2(e,r??t,o,n))?.state===`right-ahead`?{ref:o}:{ref:r??t}}" +
    "if(r!=null&&await Y2(e,`${r}^{commit}`,n)!=null)return{ref:r};";
  const unknownFixture =
    "async function z1(e,t,n){if(t===`HEAD`||t===`@`)return await Y2(e,`${t}^{commit}`,n)==null?null:{ref:t};" +
    "let r=Jle(t),i=await X2(e,t,n);return i!=null?{ref:i}:null}";

  const patched = patchWorktreeHeadRefResolver(fixture, marker);
  assert.equal(patched.patched, true);
  assert.equal(patched.count, 1);
  assert.match(
    patched.content,
    /async function Q2\(e,t,n\)\{if\(t===`HEAD`\)return\{ref:`HEAD`\}\/\*codex-offline:worktree-head-ref\*\/;if\(t===`HEAD`\|\|t===`@`\)/,
  );

  const secondPass = patchWorktreeHeadRefResolver(patched.content, marker);
  assert.equal(secondPass.alreadyCorrect, true);
  assert.equal(secondPass.patched, false);
  assert.equal(secondPass.content, patched.content);

  // 26.1027 bundle with var declaration and double quotes
  const fixture1027 =
    'async function _o(e,t,r){var n;if("HEAD"===t||"@"===t)return await _r(e,`${t}^{commit}`,r)==null?null:{ref:t};' +
    'let i=(n=t).startsWith("refs/heads/")?n:n.startsWith("refs/")?null:_i(n),a=await _n(e,t,r);if(null!=a){let n=`refs/remotes/${a}`,' +
    'o=await _r(e,`${n}^{commit}`,r)!=null?n:_i(a),s=await g7(e,i??t,o,r);return s?.state==="right-ahead"?{ref:o}:{ref:i??t}}';
  const patched1027 = patchWorktreeHeadRefResolver(fixture1027, marker);
  assert.equal(patched1027.patched, true);
  assert.equal(patched1027.count, 1);
  assert.match(
    patched1027.content,
    /async function _o\(e,t,r\)\{if\(t===`HEAD`\)return\{ref:`HEAD`\}\/\*codex-offline:worktree-head-ref\*\/;var n;if\("HEAD"===t\|\|"@"===t\)/,
  );

  // 26.1111 bundle adds a non-string branch guard before HEAD/@
  const fixture1111 =
    'async function Sz(e,t,r){var n;if("string"!=typeof t){let n=await SF(e);return null!=n?{ref:await SK(e,n.remote,n.branch,r)}:(await Sj(e)).length>0?null:Sz(e,t.fetchRemoteDefault,r)}' +
    'if("HEAD"===t||"@"===t)return await SV(e,`${t}^{commit}`,r)==null?null:{ref:t};' +
    'let i=(n=t).startsWith("refs/heads/")?n:n.startsWith("refs/")?null:SW(n),a=await SH(e,t,r);if(null!=a){let n=`refs/remotes/${a}`,' +
    'o=await SV(e,`${n}^{commit}`,r)!=null?n:SW(a),s=await Sq(e,i??t,o,r);return s?.state==="right-ahead"?{ref:o}:{ref:i??t}}';
  const patched1111 = patchWorktreeHeadRefResolver(fixture1111, marker);
  assert.equal(patched1111.patched, true);
  assert.equal(patched1111.count, 1);
  assert.match(
    patched1111.content,
    /async function Sz\(e,t,r\)\{if\(t===`HEAD`\)return\{ref:`HEAD`\}\/\*codex-offline:worktree-head-ref\*\/;var n;if\("string"!=typeof t\)/,
  );
  const secondPass1111 = patchWorktreeHeadRefResolver(patched1111.content, marker);
  assert.equal(secondPass1111.alreadyCorrect, true);
  assert.equal(secondPass1111.patched, false);
  assert.equal(secondPass1111.content, patched1111.content);

  // 26.1201 bundle passes "full" to upstream-ref lookup and compares against the returned full ref directly
  const fixture1201 =
    'async function sd(e,t,r){var n;if("string"!=typeof t){let n=await si(e);return null!=n?{ref:await sc(e,n.remote,n.branch,r)}:(await sr(e)).length>0?null:sd(e,t.fetchRemoteDefault,r)}' +
    'if("HEAD"===t||"@"===t)return await so(e,`${t}^{commit}`,r)==null?null:{ref:t};' +
    'let i=(n=t).startsWith("refs/heads/")?n:n.startsWith("refs/")?null:su(n),s=await sl(e,t,r,"full");' +
    'if(null!=s){let n=i??t,a=await ss(e,n,s,r);return{ref:a?.state==="right-ahead"?s:n}}}';
  const patched1201 = patchWorktreeHeadRefResolver(fixture1201, marker);
  assert.equal(patched1201.patched, true);
  assert.equal(patched1201.count, 1);
  assert.match(
    patched1201.content,
    /async function sd\(e,t,r\)\{if\(t===`HEAD`\)return\{ref:`HEAD`\}\/\*codex-offline:worktree-head-ref\*\/;var n;if\("string"!=typeof t\)/,
  );
  const secondPass1201 = patchWorktreeHeadRefResolver(patched1201.content, marker);
  assert.equal(secondPass1201.alreadyCorrect, true);
  assert.equal(secondPass1201.patched, false);
  assert.equal(secondPass1201.content, patched1201.content);

  // 26.1215 bundle destructures {commit} in non-string guard and retries on watchScopedGitReadGeneration drift
  const fixture1215 =
    'async function sI(e,t,r){if("string"!=typeof t){let n=await so(e);if(null!=n){let{commit:t}=await sP(e,n.remote,`refs/remotes/${n.remote}/${n.branch}`,r,n.source);return{ref:t}}return(await si(e)).length>0?null:sI(e,t.fetchRemoteDefault,r)}' +
    'if("HEAD"===t||"@"===t)return await su(e,`${t}^{commit}`,r)==null?null:{ref:t};' +
    'let n=e.watchScopedGitReadGeneration,i=st(t),s=await sc(e,t,r,"full");' +
    'if(null!=s){let o=await sa(e,i,s,r);return n!==e.watchScopedGitReadGeneration?(r?.throwIfAborted(),sI(e,t,r)):{ref:o?.state==="right-ahead"?s:i}}}';
  const patched1215 = patchWorktreeHeadRefResolver(fixture1215, marker);
  assert.equal(patched1215.patched, true);
  assert.equal(patched1215.count, 1);
  assert.match(
    patched1215.content,
    /async function sI\(e,t,r\)\{if\(t===`HEAD`\)return\{ref:`HEAD`\}\/\*codex-offline:worktree-head-ref\*\/;if\("string"!=typeof t\)/,
  );
  const secondPass1215 = patchWorktreeHeadRefResolver(patched1215.content, marker);
  assert.equal(secondPass1215.alreadyCorrect, true);
  assert.equal(secondPass1215.patched, false);
  assert.equal(secondPass1215.content, patched1215.content);

  const unknown1201 =
    'async function sd(e,t,r){var n;if("HEAD"===t||"@"===t)return await so(e,`${t}^{commit}`,r)==null?null:{ref:t};' +
    'let i=(n=t).startsWith("refs/heads/")?n:null,s=await sl(e,t,r,"full");if(null!=s)return{ref:s}}';
  assert.equal(patchWorktreeHeadRefResolver(unknown1201, marker).patched, false);

  const unknown = patchWorktreeHeadRefResolver(unknownFixture, marker);
  assert.equal(unknown.patched, false);
  assert.equal(unknown.alreadyCorrect, false);
  assert.equal(unknown.count, 0);
});

test("26.825 node_repl config enables quoted features.js_repl without touching js_repl_tools_only", () => {
  const nodeReplFeatureConfigSource = sourceSlice(
    "  const NODE_REPL_FEATURE_CONFIG_CURRENT_RE =",
    "  const NODE_REPL_DISABLE_SANDBOX_PATCH_MARKER =",
  );
  const [currentRe, currentPatchedRe] = Function(
    `"use strict";\n${nodeReplFeatureConfigSource}\nreturn [NODE_REPL_FEATURE_CONFIG_CURRENT_RE, NODE_REPL_FEATURE_CONFIG_CURRENT_PATCHED_RE];`,
  )();
  const marker = "/*codex-offline:node-repl-feature-enabled*/";
  const fixture =
    'let defaults={include_permissions_instructions:!1,"features.apps":!1,' +
    '"features.js_repl":!1,"features.js_repl_tools_only":!1,web_search:`disabled`};';
  const unknownFixture =
    'let defaults={include_permissions_instructions:!1,"features.apps":!1,' +
    '"features.js_repl":!1,"features.js_repl_tools_only":!1,web_search:`enabled`};';

  const patched = fixture.replace(currentRe, `$1!0${marker}$3`);
  assert.notEqual(patched, fixture);
  assert.match(patched, currentPatchedRe);
  assert.ok(patched.includes('"features.js_repl":!0'));
  assert.ok(patched.includes('"features.js_repl_tools_only":!1'));

  const alreadyPatched = patched.replace(currentRe, `$1!0${marker}$3`);
  assert.equal(alreadyPatched, patched);
  assert.doesNotMatch(unknownFixture, currentRe);

  // 26.1027 bundle with double-quoted web_search:"disabled"
  const fixture1027 =
    'let defaults={include_permissions_instructions:!1,"features.apps":!1,' +
    '"features.js_repl":!1,"features.js_repl_tools_only":!1,web_search:"disabled"};';
  const patched1027 = fixture1027.replace(currentRe, `$1!0${marker}$3`);
  assert.notEqual(patched1027, fixture1027);
  assert.match(patched1027, currentPatchedRe);

  // 26.1215 splits include_permissions_instructions into a spread sibling object
  const fixture1215 =
    'let aH={apps:{_default:{enabled:!1,destructive_enabled:!1,open_world_enabled:!1}},' +
    '"features.apps":!1,"features.js_repl":!1,"features.js_repl_tools_only":!1,' +
    '"features.multi_agent":!1,"tools.update_plan.enabled":!1,web_search:"disabled"},' +
    'aV={...aH,include_permissions_instructions:!1,include_apps_instructions:!1};';
  const patched1215 = fixture1215.replace(currentRe, `$1!0${marker}$3`);
  assert.notEqual(patched1215, fixture1215);
  assert.match(patched1215, currentPatchedRe);
  assert.ok(patched1215.includes('"features.js_repl":!0'));
  assert.ok(patched1215.includes('"features.js_repl_tools_only":!1'));
  assert.equal(patched1215.replace(currentRe, `$1!0${marker}$3`), patched1215);

  const retiredFixture = 'let defaults={"features.js_repl":!1};';
  assert.doesNotMatch(retiredFixture, currentRe);
});

// 26.1007 turned the archived loader into an async generator that yields each
// page to a React Query streamed query (one per host).
const ARCHIVED_THREADS_GENERATOR_FIXTURE =
  "async function*Sn(e,t,n){let r=Xe(e,t),i=new Set,a=null;do{n.throwIfAborted();" +
  "let e=await r.sendRequest(`thread/list`,{archived:!0,cursor:a,limit:100,modelProviders:null," +
  "sortKey:`updated_at`,sourceKinds:xe,useStateDbOnly:!0},{priority:`background`,source:`thread_list`});" +
  "if(n.throwIfAborted(),yield e.data,a=e.nextCursor,a!=null&&i.has(a))throw Error(" +
  "`App Server repeated an archived thread list cursor`);a!=null&&i.add(a)}while(a!=null)}";

function loadArchivedThreadsPartialListPatch() {
  const patchSource = sourceSlice(
    "  const ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE =",
    "  // The archived settings panel (Settings → Data controls → Archived) combines",
  );
  return Function(
    "ARCHIVED_THREADS_PARTIAL_LIST_PATCH_MARKER",
    "ARCHIVED_THREADS_CACHE_FALLBACK_PATCH_MARKER",
    `"use strict";\n${patchSource}\nreturn patchArchivedThreadsPartialList;`,
  )(
    "/*codex-offline:archived-threads-partial-list*/",
    "/*codex-offline:archived-threads-cache-fallback*/",
  );
}

// Evaluates the patched generator against a scripted app-server; each entry of
// `pages` is either a page object or an Error to throw for that request.
async function collectArchivedThreadPages(patchedSource, pages, signal = new AbortController().signal) {
  let request = 0;
  const Xe = () => ({
    sendRequest: async () => {
      const next = pages[request++];
      if (next instanceof Error) throw next;
      return next;
    },
  });
  const Sn = Function("Xe", "xe", `"use strict";${patchedSource};return Sn;`)(Xe, []);
  const yielded = [];
  for await (const chunk of Sn(null, "local", signal)) yielded.push(chunk);
  return yielded;
}

test("26.1007 archived thread generator keeps streamed pages and replays the last full list offline", async (t) => {
  const patchArchivedThreadsPartialList = loadArchivedThreadsPartialListPatch();
  const result = patchArchivedThreadsPartialList(ARCHIVED_THREADS_GENERATOR_FIXTURE);
  assert.equal(result.patched, true);
  assert.match(result.content, /\/\*codex-offline:archived-threads-partial-list\*\/\/\*codex-offline:archived-threads-cache-fallback\*\/$/);
  assert.ok(result.content.includes("useStateDbOnly:!0"));
  t.after(() => { delete globalThis.__codexOfflineArchivedThreadsCache; });
  delete globalThis.__codexOfflineArchivedThreadsCache;

  // A complete list is yielded page by page and remembered for this host.
  assert.deepEqual(
    await collectArchivedThreadPages(result.content, [
      { data: [{ id: "a" }], nextCursor: "c1" },
      { data: [{ id: "b" }], nextCursor: null },
    ]),
    [[{ id: "a" }], [{ id: "b" }]],
  );
  // A failure before any page replays the remembered list instead of erroring.
  assert.deepEqual(
    await collectArchivedThreadPages(result.content, [new Error("app-server down")]),
    [[{ id: "a" }, { id: "b" }]],
  );
  // A failure after some pages keeps what already streamed.
  assert.deepEqual(
    await collectArchivedThreadPages(result.content, [
      { data: [{ id: "c" }], nextCursor: "c1" },
      new Error("app-server down"),
    ]),
    [[{ id: "c" }]],
  );
  // Aborts still propagate so React Query can cancel the stream.
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(collectArchivedThreadPages(result.content, [], controller.signal));
});

test("26.1103 archived thread generator accepts anonymous generator expression", async () => {
  const patchArchivedThreadsPartialList = loadArchivedThreadsPartialListPatch();
  const anonFixture =
    "return async function*(e,t,a){let r=Xe(e,t),i=new Set,s=null;do{a.throwIfAborted();" +
    "let e=await r.sendRequest(`thread/list`,{archived:!0,cursor:s,limit:100,modelProviders:null," +
    "sortKey:`updated_at`,sourceKinds:xe,useStateDbOnly:!0},{priority:`background`,source:`thread_list`});" +
    "if(a.throwIfAborted(),yield e.data,null!=(s=e.nextCursor)&&i.has(s))throw Error(" +
    "`App Server repeated an archived thread list cursor`);null!=s&&i.add(s)}while(null!=s)}";
  const result = patchArchivedThreadsPartialList(anonFixture);
  assert.equal(result.patched, true);
  assert.match(result.content, /\/\*codex-offline:archived-threads-partial-list\*\/\/\*codex-offline:archived-threads-cache-fallback\*\/$/);
});

test("26.1123 archived thread generator preserves async formattedTitle IIFE and replays formatted cache offline", async (t) => {
  const patchArchivedThreadsPartialList = loadArchivedThreadsPartialListPatch();
  const fixture261123 =
    'async function*Sn(e,t,r){let s=(0,w.V)(e,t),i=new Set,a=null;do{r.throwIfAborted();' +
    'let e=await s.sendRequest("thread/list",{archived:!0,cursor:a,limit:100,modelProviders:null,' +
    'sortKey:"updated_at",sourceKinds:j.muO,useStateDbOnly:!0},{priority:"background",source:"thread_list"});' +
    'if(r.throwIfAborted(),yield async function(e,t){let r=await (0,e_.k)(e.map(eF),t);' +
    'return e.map((e,t)=>({...e,formattedTitle:r[t]}))}(e.data,r),null!=(a=e.nextCursor)&&i.has(a))' +
    'throw Error("App Server repeated an archived thread list cursor");null!=a&&i.add(a)}while(null!=a)}';
  const result = patchArchivedThreadsPartialList(fixture261123);
  assert.equal(result.patched, true);
  assert.match(result.content, /\/\*codex-offline:archived-threads-partial-list\*\/\/\*codex-offline:archived-threads-cache-fallback\*\/$/);
  t.after(() => { delete globalThis.__codexOfflineArchivedThreadsCache; });
  delete globalThis.__codexOfflineArchivedThreadsCache;

  const runGenerator = async (pages, signal = new AbortController().signal) => {
    let request = 0;
    const w = {
      V: () => ({
        sendRequest: async () => {
          const next = pages[request++];
          if (next instanceof Error) throw next;
          return next;
        },
      }),
    };
    const e_ = { k: async (titles) => titles.map((title) => `FMT:${title}`) };
    const eF = (item) => item.title;
    const j = { muO: [] };
    const Sn = Function("w", "j", "e_", "eF", `"use strict";${result.content};return Sn;`)(w, j, e_, eF);
    const yielded = [];
    for await (const chunk of Sn(null, "local", signal)) yielded.push(chunk);
    return yielded;
  };

  assert.deepEqual(
    await runGenerator([
      { data: [{ id: "a", title: "Alpha" }], nextCursor: "c1" },
      { data: [{ id: "b", title: "Beta" }], nextCursor: null },
    ]),
    [
      [{ id: "a", title: "Alpha", formattedTitle: "FMT:Alpha" }],
      [{ id: "b", title: "Beta", formattedTitle: "FMT:Beta" }],
    ],
  );
  assert.deepEqual(
    await runGenerator([new Error("app-server down")]),
    [[
      { id: "a", title: "Alpha", formattedTitle: "FMT:Alpha" },
      { id: "b", title: "Beta", formattedTitle: "FMT:Beta" },
    ]],
  );
});

test("26.1212 archived thread generator accepts coalesce:!1 request options and direct member calls", async (t) => {
  const patchArchivedThreadsPartialList = loadArchivedThreadsPartialListPatch();
  const fixture261212 =
    'return async function*(e,t,r){let s=S.V(e,t),n=new Set,a=null;do{r.throwIfAborted();' +
    'let e=await s.sendRequest("thread/list",{archived:!0,cursor:a,limit:100,modelProviders:null,' +
    'sortKey:"updated_at",sourceKinds:j.vy,useStateDbOnly:!0},{priority:"background",source:"thread_list",coalesce:!1});' +
    'if(r.throwIfAborted(),yield async function(e,t){let r=await eF.k(e.map(eI),t);' +
    'return e.map((e,t)=>({...e,formattedTitle:r[t]}))}(e.data,r),null!=(a=e.nextCursor)&&n.has(a))' +
    'throw Error("App Server repeated an archived thread list cursor");null!=a&&n.add(a)}while(null!=a)}';
  const result = patchArchivedThreadsPartialList(fixture261212);
  assert.equal(result.patched, true);
  assert.ok(result.content.includes('{priority:"background",source:"thread_list",coalesce:!1}'));
  assert.match(result.content, /\/\*codex-offline:archived-threads-partial-list\*\/\/\*codex-offline:archived-threads-cache-fallback\*\/$/);
  t.after(() => { delete globalThis.__codexOfflineArchivedThreadsCache; });
  delete globalThis.__codexOfflineArchivedThreadsCache;

  const seenOptions = [];
  const runGenerator = async (pages) => {
    let request = 0;
    const S = {
      V: () => ({
        sendRequest: async (_method, _params, opts) => {
          seenOptions.push(opts);
          const next = pages[request++];
          if (next instanceof Error) throw next;
          return next;
        },
      }),
    };
    const eF = { k: async (titles) => titles.map((title) => `FMT:${title}`) };
    const eI = (item) => item.title;
    const j = { vy: [] };
    const genFn = Function("S", "j", "eF", "eI", `"use strict";${result.content}`)(S, j, eF, eI);
    const yielded = [];
    for await (const chunk of genFn(null, "local", new AbortController().signal)) yielded.push(chunk);
    return yielded;
  };
  assert.deepEqual(
    await runGenerator([{ data: [{ id: "a", title: "Alpha" }], nextCursor: null }]),
    [[{ id: "a", title: "Alpha", formattedTitle: "FMT:Alpha" }]],
  );
  assert.deepEqual(seenOptions, [{ priority: "background", source: "thread_list", coalesce: false }]);
  assert.deepEqual(
    await runGenerator([new Error("app-server down")]),
    [[{ id: "a", title: "Alpha", formattedTitle: "FMT:Alpha" }]],
  );
});

test("26.1215 archived thread generator accepts timeoutMs and extracted async formatter helper", async (t) => {
  const patchArchivedThreadsPartialList = loadArchivedThreadsPartialListPatch();
  const fixture261215 =
    'return async function*(e,t,r){let s=D.V(e,t),i=new Set,n=null;do{r.throwIfAborted();' +
    'let e=await s.sendRequest("thread/list",{archived:!0,cursor:n,limit:100,modelProviders:null,' +
    'sortKey:"updated_at",sourceKinds:F.vy,useStateDbOnly:!0},{priority:"background",source:"thread_list",coalesce:!1,timeoutMs:3e4});' +
    'if(r.throwIfAborted(),yield eT.p(e.data,r),null!=(n=e.nextCursor)&&i.has(n))' +
    'throw Error("App Server repeated an archived thread list cursor");null!=n&&i.add(n)}while(null!=n)}';
  const result = patchArchivedThreadsPartialList(fixture261215);
  assert.equal(result.patched, true);
  assert.ok(result.content.includes('{priority:"background",source:"thread_list",coalesce:!1,timeoutMs:3e4}'));
  assert.match(result.content, /\/\*codex-offline:archived-threads-partial-list\*\/\/\*codex-offline:archived-threads-cache-fallback\*\/$/);
  t.after(() => { delete globalThis.__codexOfflineArchivedThreadsCache; });
  delete globalThis.__codexOfflineArchivedThreadsCache;

  const seenOptions = [];
  const runGenerator = async (pages) => {
    let request = 0;
    const D = {
      V: () => ({
        sendRequest: async (_method, _params, opts) => {
          seenOptions.push(opts);
          const next = pages[request++];
          if (next instanceof Error) throw next;
          return next;
        },
      }),
    };
    const eT = {
      p: async (items) => items.map((item) => ({ ...item, formattedTitle: `FMT:${item.title}` })),
    };
    const F = { vy: [] };
    const genFn = Function("D", "F", "eT", `"use strict";${result.content}`)(D, F, eT);
    const yielded = [];
    for await (const chunk of genFn(null, "local", new AbortController().signal)) yielded.push(chunk);
    return yielded;
  };
  assert.deepEqual(
    await runGenerator([{ data: [{ id: "a", title: "Alpha" }], nextCursor: null }]),
    [[{ id: "a", title: "Alpha", formattedTitle: "FMT:Alpha" }]],
  );
  assert.deepEqual(seenOptions, [{ priority: "background", source: "thread_list", coalesce: false, timeoutMs: 30000 }]);
  assert.deepEqual(
    await runGenerator([new Error("app-server down")]),
    [[{ id: "a", title: "Alpha", formattedTitle: "FMT:Alpha" }]],
  );
});

test("26.1218 archived thread generator accepts owl directive prologue", async (t) => {
  const patchArchivedThreadsPartialList = loadArchivedThreadsPartialListPatch();
  const fixture261218 =
    'return async function*(e,t,r){"use owl ic1:1s2";let s=E.V(e,t),n=new Set,a=null;do{r.throwIfAborted();' +
    'let e=await s.sendRequest("thread/list",{archived:!0,cursor:a,limit:100,modelProviders:null,' +
    'sortKey:"updated_at",sourceKinds:_.vy,useStateDbOnly:!0},{priority:"background",source:"thread_list",coalesce:!1,timeoutMs:3e4});' +
    'if(r.throwIfAborted(),yield e$.p(e.data,r),null!=(a=e.nextCursor)&&n.has(a))' +
    'throw Error("App Server repeated an archived thread list cursor");null!=a&&n.add(a)}while(null!=a)}';
  const result = patchArchivedThreadsPartialList(fixture261218);
  assert.equal(result.patched, true);
  assert.ok(result.content.includes('{"use owl ic1:1s2";let s='));
  assert.match(result.content, /\/\*codex-offline:archived-threads-partial-list\*\/\/\*codex-offline:archived-threads-cache-fallback\*\/$/);
  t.after(() => { delete globalThis.__codexOfflineArchivedThreadsCache; });
  delete globalThis.__codexOfflineArchivedThreadsCache;

  const E = {
    V: () => ({
      sendRequest: async () => ({ data: [{ id: "z", title: "Zeta" }], nextCursor: null }),
    }),
  };
  const e$ = {
    p: async (items) => items.map((item) => ({ ...item, formattedTitle: `FMT:${item.title}` })),
  };
  const _ = { vy: [] };
  const genFn = Function("E", "_", "e$", `"use strict";${result.content}`)(E, _, e$);
  const yielded = [];
  for await (const chunk of genFn(null, "local", new AbortController().signal)) yielded.push(chunk);
  assert.deepEqual(yielded, [[{ id: "z", title: "Zeta", formattedTitle: "FMT:Zeta" }]]);
});

test("26.1218 Chrome native host check accepts upstream localized parser and fails closed on drift", () => {
  const patchSource = sourceSlice(
    "function patchChromeNativeHostCheck(",
    "function findChromeSkillInstructions(",
  );
  const logs = [];
  const patchChromeNativeHostCheck = Function(
    "fs",
    "path",
    "log",
    `"use strict";\n${patchSource}\nreturn patchChromeNativeHostCheck;`,
  )(fs, path, (msg) => logs.push(msg));

  const tempDir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "codex-offline-261218-hostcheck-"));
  const checkPath = path.join(tempDir, "check-native-host-manifest.js");
  const diagPath = path.join(tempDir, "chromium-browser-diagnostics.mjs");
  const upstreamCheck =
    'function readWindowsRegistryDefaultValue(registryKey) {\n' +
    '  return parseWindowsNativeHostRegistryPath(output, registryKey);\n' +
    '}\n';
  const upstreamDiag =
    'export function parseWindowsNativeHostRegistryPath(output, registryKey) {\n' +
    '  const row = lines[1].trim().match(/^.+?\\s+(REG_\\w+)\\s+(.+)$/);\n' +
    '  return row?.[2] ?? null;\n' +
    '}\n';

  try {
    fs.writeFileSync(checkPath, upstreamCheck, "utf8");
    // Fail closed when sibling diagnostics helper is missing.
    assert.throws(() => patchChromeNativeHostCheck(checkPath), /chromium-browser-diagnostics\.mjs/);

    // Fail closed when diagnostics helper lacks the label-agnostic REG_ parser.
    fs.writeFileSync(diagPath, 'export function parseWindowsNativeHostRegistryPath() { return null; }\n', "utf8");
    assert.throws(() => patchChromeNativeHostCheck(checkPath), /expected localized \/ve parser/);

    // Succeed without mutating upstream script when helper matches.
    fs.writeFileSync(diagPath, upstreamDiag, "utf8");
    patchChromeNativeHostCheck(checkPath);
    assert.equal(fs.readFileSync(checkPath, "utf8"), upstreamCheck);
    assert.ok(logs.some((line) => line.includes("already handles localized Windows output upstream")));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  assert.match(verifierScriptSource, /function Assert-LocalizedNativeHostRegistryParser/);
  assert.match(verifierScriptSource, /chromium-browser-diagnostics\.mjs/);
});

test("26.1007 archived thread generator patch fails closed on the 26.1002 queryFn shape", () => {
  const patchArchivedThreadsPartialList = loadArchivedThreadsPartialListPatch();
  const retired =
    "queryFn:async t=>{let{signal:n}=t,r=Te(a,e),i=[],o=new Set,s=null;do{n.throwIfAborted();" +
    "let e=await r.sendRequest(`thread/list`,{archived:!0,cursor:s,limit:100,modelProviders:null," +
    "sortKey:`updated_at`,sourceKinds:Ne,useStateDbOnly:!0},{priority:`background`,source:`thread_list`});" +
    "if(n.throwIfAborted(),i.push(...e.data),s=e.nextCursor,s!=null&&o.has(s))throw Error(" +
    "`App Server repeated an archived thread list cursor`);s!=null&&o.add(s)}while(s!=null);return i}";
  assert.equal(patchArchivedThreadsPartialList(retired).patched, false);
});

test("26.1013 patcher keeps only current Settings and Worktree resolver shapes", () => {
  assert.match(patchScriptSource, /const SETTINGS_NOT_IMPLEMENTED_CASE_BLOCK_RE =/);
  assert.doesNotMatch(patchScriptSource, /NOT_IMPLEMENTED_NEEDLE/);
  assert.doesNotMatch(patchScriptSource, /SETTINGS_REPLACEMENT_V5/);
  assert.doesNotMatch(patchScriptSource, /NOT_IMPLEMENTED_NEEDLE_V[1-4]/);
  assert.doesNotMatch(patchScriptSource, /SETTINGS_REPLACEMENT_V[1-4]/);
  assert.doesNotMatch(patchScriptSource, /resolverLegacyRe/);
  assert.doesNotMatch(patchScriptSource, /NODE_REPL_FEATURE_CONFIG_RE =/);
  assert.doesNotMatch(
    verifierScriptSource,
    /features\.js_repl":!1\}/,
  );
});

test("rg_adguard app-source cache requires the current resolver target", {
  skip: process.platform !== "win32",
}, (t) => {
  const helperStart = buildScriptSource.indexOf("function Get-OptionalProperty {");
  const helperEnd = buildScriptSource.indexOf("\n\n$scriptRoot =", helperStart);
  assert.notEqual(helperStart, -1, "Get-OptionalProperty is missing");
  assert.notEqual(helperEnd, -1, "build helper terminator is missing");
  const helperSource = buildScriptSource.slice(helperStart, helperEnd);
  const packageFamilyName = "OpenAI.Codex_2p2nqsd0c76g0";
  const config = {
    appSource: { mode: "rg_adguard", packageFamilyName },
  };
  const resolved = {
    packageFamilyName,
    version: "26.825.3734.0",
    selected: {
      fileName: "OpenAI.Codex_26.825.3734.0_x64__2p2nqsd0c76g0.msix",
      sha1: "abc123",
    },
  };
  const cached = {
    packageFamilyName,
    sourceMode: "rg_adguard",
    version: "26.825.3734.0",
    sourceFileName: resolved.selected.fileName,
    sourceSha1: resolved.selected.sha1,
  };
  const encode = (value) =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64");
  const command = [
    "$ErrorActionPreference='Stop'",
    helperSource,
    `$config = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(config)}')) | ConvertFrom-Json`,
    `$resolved = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(resolved)}')) | ConvertFrom-Json`,
    `$cached = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(cached)}')) | ConvertFrom-Json`,
    `$staleVersion = $cached | ConvertTo-Json | ConvertFrom-Json; $staleVersion.version = '26.820.7780.0'`,
    `$wrongSha1 = $cached | ConvertTo-Json | ConvertFrom-Json; $wrongSha1.sourceSha1 = 'def456'`,
    `$missingSha1 = $cached | ConvertTo-Json | ConvertFrom-Json; $missingSha1.sourceSha1 = $null`,
    `$wrongMode = $cached | ConvertTo-Json | ConvertFrom-Json; $wrongMode.sourceMode = 'installed_store'`,
    `$wrongFamily = $cached | ConvertTo-Json | ConvertFrom-Json; $wrongFamily.packageFamilyName = 'OpenAI.Other_2p2nqsd0c76g0'`,
    "function Get-AppxPackage { param([string]$Name) [pscustomobject]@{PackageFamilyName='OpenAI.Codex_2p2nqsd0c76g0';Version=[version]'26.825.4187.0';InstallLocation='C:\\Program Files\\WindowsApps\\OpenAI.Codex_2p2nqsd0c76g0_26.825.4187.0_x64__2p2nqsd0c76g0'} }",
    `$installedConfig = @{packageId='OpenAI.Codex';appSource=@{mode='installed_store';packageFamilyName='OpenAI.Codex_2p2nqsd0c76g0'}} | ConvertTo-Json -Depth 5 | ConvertFrom-Json`,
    `$installedTarget = Resolve-AppSourceTarget -Config $installedConfig -ScriptRoot '.'`,
    `$installedCached = @{packageFamilyName='OpenAI.Codex_2p2nqsd0c76g0';sourceMode='installed_store';version='26.825.4187.0'} | ConvertTo-Json -Depth 5 | ConvertFrom-Json`,
    `$installedStale = $installedCached | ConvertTo-Json | ConvertFrom-Json; $installedStale.version = '26.820.7780.0'`,
    "[ordered]@{matching=(Test-AppSourceCacheCompatible -SourceMetadata $cached -Config $config -ResolvedSource $resolved);versionMismatch=(Test-AppSourceCacheCompatible -SourceMetadata $staleVersion -Config $config -ResolvedSource $resolved);shaMismatch=(Test-AppSourceCacheCompatible -SourceMetadata $wrongSha1 -Config $config -ResolvedSource $resolved);missingSha1=(Test-AppSourceCacheCompatible -SourceMetadata $missingSha1 -Config $config -ResolvedSource $resolved);sourceModeMismatch=(Test-AppSourceCacheCompatible -SourceMetadata $wrongMode -Config $config -ResolvedSource $resolved);packageFamilyMismatch=(Test-AppSourceCacheCompatible -SourceMetadata $wrongFamily -Config $config -ResolvedSource $resolved);installedMatching=(Test-AppSourceCacheCompatible -SourceMetadata $installedCached -Config $installedConfig -ResolvedSource $installedTarget);installedVersionMismatch=(Test-AppSourceCacheCompatible -SourceMetadata $installedStale -Config $installedConfig -ResolvedSource $installedTarget)} | ConvertTo-Json -Compress",
  ].join("\n");
  // The helper block is far past the Windows command-line limit, so -Command cannot carry it.
  const scriptRoot = fs.mkdtempSync(path.join(os.tmpdir(), "codex-app-source-cache-"));
  const scriptPath = path.join(scriptRoot, "app-source-cache.ps1");
  fs.writeFileSync(scriptPath, command, "utf8");
  t.after(() => fs.rmSync(scriptRoot, { recursive: true, force: true }));

  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
    { encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    result.error ? result.error.message : result.stderr || result.stdout,
  );
  const values = JSON.parse(result.stdout.trim());
  assert.deepEqual(values, {
    matching: true,
    versionMismatch: false,
    shaMismatch: false,
    missingSha1: false,
    sourceModeMismatch: false,
    packageFamilyMismatch: false,
    installedMatching: true,
    installedVersionMismatch: false,
  });
});

test("official_cdn app-source cache requires the current resolver target", {
  skip: process.platform !== "win32",
}, (t) => {
  const helperStart = buildScriptSource.indexOf("function Get-OptionalProperty {");
  const helperEnd = buildScriptSource.indexOf("\n\n$scriptRoot =", helperStart);
  assert.notEqual(helperStart, -1, "Get-OptionalProperty is missing");
  assert.notEqual(helperEnd, -1, "build helper terminator is missing");
  const helperSource = buildScriptSource.slice(helperStart, helperEnd);
  const packageFamilyName = "OpenAI.Codex_2p2nqsd0c76g0";
  const config = {
    appSource: { mode: "official_cdn", packageFamilyName },
  };
  const resolved = {
    packageFamilyName,
    version: "26.1007.2314.0",
    selected: {
      fileName: "ChatGPT-x64.msix",
      etag: '"0x8DF265427C674A5"',
    },
  };
  const cached = {
    packageFamilyName,
    sourceMode: "official_cdn",
    version: "26.1007.2314.0",
    sourceFileName: resolved.selected.fileName,
    sourceEtag: resolved.selected.etag,
  };
  const encode = (value) =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64");
  const command = [
    "$ErrorActionPreference='Stop'",
    helperSource,
    `$config = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(config)}')) | ConvertFrom-Json`,
    `$resolved = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(resolved)}')) | ConvertFrom-Json`,
    `$cached = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(cached)}')) | ConvertFrom-Json`,
    `$staleVersion = $cached | ConvertTo-Json | ConvertFrom-Json; $staleVersion.version = '26.930.3930.0'`,
    `$wrongEtag = $cached | ConvertTo-Json | ConvertFrom-Json; $wrongEtag.sourceEtag = '"0xDEADBEEF"'`,
    `$missingEtag = $cached | ConvertTo-Json | ConvertFrom-Json; $missingEtag.sourceEtag = $null`,
    `$wrongMode = $cached | ConvertTo-Json | ConvertFrom-Json; $wrongMode.sourceMode = 'rg_adguard'`,
    "[ordered]@{matching=(Test-AppSourceCacheCompatible -SourceMetadata $cached -Config $config -ResolvedSource $resolved);versionMismatch=(Test-AppSourceCacheCompatible -SourceMetadata $staleVersion -Config $config -ResolvedSource $resolved);etagMismatch=(Test-AppSourceCacheCompatible -SourceMetadata $wrongEtag -Config $config -ResolvedSource $resolved);missingEtag=(Test-AppSourceCacheCompatible -SourceMetadata $missingEtag -Config $config -ResolvedSource $resolved);sourceModeMismatch=(Test-AppSourceCacheCompatible -SourceMetadata $wrongMode -Config $config -ResolvedSource $resolved)} | ConvertTo-Json -Compress",
  ].join("\n");
  // The helper block is far past the Windows command-line limit, so -Command cannot carry it.
  const scriptRoot = fs.mkdtempSync(path.join(os.tmpdir(), "codex-official-cdn-cache-"));
  const scriptPath = path.join(scriptRoot, "official-cdn-cache.ps1");
  fs.writeFileSync(scriptPath, command, "utf8");
  t.after(() => fs.rmSync(scriptRoot, { recursive: true, force: true }));

  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
    { encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    result.error ? result.error.message : result.stderr || result.stdout,
  );
  const values = JSON.parse(result.stdout.trim());
  assert.deepEqual(values, {
    matching: true,
    versionMismatch: false,
    etagMismatch: false,
    missingEtag: false,
    sourceModeMismatch: false,
  });
});

test("26.825 verifier rejects a disabled quoted shared node_repl config", () => {
  const verifierBlock = verifierSourceSlice(
    "const NODE_REPL_FEATURE_CONFIG_CURRENT_DISABLED_RE =",
    "const NODE_REPL_DISABLE_SANDBOX_PATCH_MARKER =",
  );
  const currentDisabledRe = Function(
    `"use strict";\n${verifierBlock}\nreturn NODE_REPL_FEATURE_CONFIG_CURRENT_DISABLED_RE;`,
  )();
  const disabledFixture =
    'let defaults={include_permissions_instructions:!1,"features.apps":!1,' +
    '"features.js_repl":!1,"features.js_repl_tools_only":!1,web_search:`disabled`};';
  const enabledFixture = disabledFixture.replace('"features.js_repl":!1', '"features.js_repl":!0');

  assert.match(disabledFixture, currentDisabledRe);
  assert.doesNotMatch(enabledFixture, currentDisabledRe);

  const disabledFixture1215 =
    'let aH={apps:{_default:{enabled:!1,destructive_enabled:!1,open_world_enabled:!1}},' +
    '"features.apps":!1,"features.js_repl":!1,"features.js_repl_tools_only":!1,web_search:"disabled"},' +
    'aV={...aH,include_permissions_instructions:!1};';
  const enabledFixture1215 = disabledFixture1215.replace('"features.js_repl":!1', '"features.js_repl":!0');
  assert.match(disabledFixture1215, currentDisabledRe);
  assert.doesNotMatch(enabledFixture1215, currentDisabledRe);
});

test("26.1007 archived settings keeps only the local archive error in isError", () => {
  const patchSource = sourceSlice(
    "  function patchArchivedSettingsOfflineVisibility(content) {",
    "\n  const BUNDLED_BROWSER_PLUGINS_PATCH_MARKER =",
  );
  const patchArchivedSettingsOfflineVisibility = Function(
    "ARCHIVED_SETTINGS_OFFLINE_LOCAL_VISIBILITY_PATCH_MARKER",
    `"use strict";\n${patchSource}\nreturn patchArchivedSettingsOfflineVisibility;`,
  )("/*codex-offline:archived-settings-offline-local-visibility*/");
  // 26.1007 moved the local and durable-host archive errors into their own
  // props, leaving only the cloud-task and ChatGPT-conversation terms in
  // the combined isError.
  const fixture =
    "(0,Q.jsx)(wn,{archivedChats:G,backSlot:n,projects:U,hostId:i,localChatsAvailable:f," +
    "isLocalArchiveFetching:f&&me,isLocalArchiveError:f&&he," +
    "isDurableArchiveFetching:f&&S[1]!=null&&(S[1].isFetching||y===`connecting`||y===`restarting`)," +
    "isDurableArchiveError:f&&S[1]!=null&&(S[1].isError||y===`disconnected`||y===`error`)," +
    "onRetryLocalArchive:K,onRetryDurableArchive:be,hasNextPage:_e||ye," +
    "isLoading:G.length===0&&(E||M&&re||i===`local`&&fe),isFetchingNextPage:O||M&&ae," +
    "isError:G.length===0&&(C==null&&A||M&&L==null&&oe)," +
    "chatGptArchiveError:M&&oe?z:null,onRetryChatGptArchive:xe,onLoadNextPage:Se},`${i}:${f}:${o??``}`)}" +
    "function wn(e){let n=(0,Ln.c)(136),{archivedChats:r,isLocalArchiveError:u,isError:C,chatGptArchiveError:w}=e}";

  const result = patchArchivedSettingsOfflineVisibility(fixture);
  assert.equal(result.patched, true);
  assert.match(
    result.content,
    /isError:G\.length===0&&f&&he\/\*codex-offline:archived-settings-offline-local-visibility\*\/,chatGptArchiveError:M&&oe\?z:null,/,
  );
  assert.ok(!result.content.includes("C==null&&A"));
  assert.ok(!result.content.includes("M&&L==null&&oe"));
  // The per-source error props, loading state and destructured props stay untouched.
  assert.ok(result.content.includes("isLocalArchiveError:f&&he,"));
  assert.ok(result.content.includes("S[1].isError||y===`disconnected`||y===`error`"));
  assert.ok(result.content.includes("isLoading:G.length===0&&(E||M&&re||i===`local`&&fe)"));
  assert.ok(result.content.includes("isError:C,chatGptArchiveError:w"));
  assert.equal(patchArchivedSettingsOfflineVisibility(result.content).alreadyCorrect, true);
});

test("26.1111 archived settings filters archiveSources to device offline", () => {
  const patchSource = sourceSlice(
    "  function patchArchivedSettingsOfflineVisibility(content) {",
    "\n  const BUNDLED_BROWSER_PLUGINS_PATCH_MARKER =",
  );
  const patchArchivedSettingsOfflineVisibility = Function(
    "ARCHIVED_SETTINGS_OFFLINE_LOCAL_VISIBILITY_PATCH_MARKER",
    `"use strict";\n${patchSource}\nreturn patchArchivedSettingsOfflineVisibility;`,
  )("/*codex-offline:archived-settings-offline-local-visibility*/");
  const fixture1111 =
    'return x[75]!==eK||x[76]!==en?(j=()=>eK?en():Promise.resolve(),x[75]=eK,x[76]=en,x[77]=j):j=x[77],' +
    '(0,r.jsx)(eB,{archivedChats:eq,backSlot:y,projects:eT,hostId:I,localChatsAvailable:ee,archiveSources:v,' +
    'hasNextPage:eK,isAutomationHistoryLoading:I===eg.fI&&ey,isFetchingNextPage:es&&eu,onLoadNextPage:j},`${I}:${B}:${E??""}`)}';

  const result = patchArchivedSettingsOfflineVisibility(fixture1111);
  assert.equal(result.patched, true);
  assert.equal(result.alreadyCorrect, false);
  assert.ok(
    result.content.includes(
      "archiveSources:v.filter(e=>e.source===`device`)/*codex-offline:archived-settings-offline-local-visibility*/,hasNextPage:eK",
    ),
  );
  // 幂等性
  const secondPass = patchArchivedSettingsOfflineVisibility(result.content);
  assert.equal(secondPass.alreadyCorrect, true);
  assert.equal(secondPass.patched, false);
  assert.equal(secondPass.content, result.content);
  // 缺失或重复时失败关闭
  assert.equal(patchArchivedSettingsOfflineVisibility("archivedChats:eq,archiveSources:v").patched, false);
  assert.throws(
    () => patchArchivedSettingsOfflineVisibility(`${fixture1111}${fixture1111}`),
    /Expected exactly one archived settings panel archiveSources prop/,
  );
});

test("26.810 archived settings ignores both cloud archive errors offline", () => {
  const patchSource = sourceSlice(
    "  function patchArchivedSettingsOfflineVisibility(content) {",
    "\n  const BUNDLED_BROWSER_PLUGINS_PATCH_MARKER =",
  );
  const patchArchivedSettingsOfflineVisibility = Function(
    "ARCHIVED_SETTINGS_OFFLINE_LOCAL_VISIBILITY_PATCH_MARKER",
    `"use strict";\n${patchSource}\nreturn patchArchivedSettingsOfflineVisibility;`,
  )("/*codex-offline:archived-settings-offline-local-visibility*/");
  const fixture =
    "let H=V,U=D&&!k,pe=N&&ee&&!ne," +
    "_e=H.length===0&&(c&&w||T==null&&M||N&&L==null&&ae),G;" +
    "return jsx(dn,{archivedChats:H,projects:B,isError:_e,onLoadNextPage:G});";

  const result = patchArchivedSettingsOfflineVisibility(fixture);
  assert.equal(result.patched, true);
  assert.match(result.content, /_e=H\.length===0&&c&&w,G/);
  assert.match(
    result.content,
    /isError:_e\/\*codex-offline:archived-settings-offline-local-visibility\*\/,onLoadNextPage:G/,
  );
  assert.ok(!result.content.includes("T==null&&M"));
  assert.ok(!result.content.includes("N&&L==null&&ae"));
});

test("26.727 Workspace Dependencies enables the current adjacent gate layout", () => {
  const patchSource = sourceSlice(
    "function patchWorkspaceDependenciesSettingsGate(",
    "// end patchWorkspaceDependenciesSettingsGate",
  );
  const patchWorkspaceDependenciesSettingsGate = Function(
    "escapeRegExp",
    `"use strict";\n${patchSource}\nreturn patchWorkspaceDependenciesSettingsGate;`,
  )((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const fixture =
    "settings.agent.dependencies.enabled.description;" +
    "a=ge(we),o=ge(`2106641128`),s=ge(`3693343337`);";

  const result = patchWorkspaceDependenciesSettingsGate(
    fixture,
    "/*codex-offline:workspace-dependencies-settings*/",
    "/*codex-offline:renderer-known-statsig-gates*/",
  );
  assert.equal(result.patched, true);
  assert.ok(
    result.content.includes(
      "a=!0/*codex-offline:workspace-dependencies-settings*/,o=ge(`2106641128`)",
    ),
  );
});

test("26.1027 Workspace Dependencies enables the gate layout without adjacent gate 3693343337", () => {
  const patchSource = sourceSlice(
    "function patchWorkspaceDependenciesSettingsGate(",
    "// end patchWorkspaceDependenciesSettingsGate",
  );
  const patchWorkspaceDependenciesSettingsGate = Function(
    "escapeRegExp",
    `"use strict";\n${patchSource}\nreturn patchWorkspaceDependenciesSettingsGate;`,
  )((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const fixture =
    "settings.agent.dependencies.enabled.description;" +
    "s=je(hn),c=je(`2106641128`),l;";

  const result = patchWorkspaceDependenciesSettingsGate(
    fixture,
    "/*codex-offline:workspace-dependencies-settings*/",
    "/*codex-offline:renderer-known-statsig-gates*/",
  );
  assert.equal(result.patched, true);
  assert.ok(
    result.content.includes(
      "s=!0/*codex-offline:workspace-dependencies-settings*/,c=je(`2106641128`),l;",
    ),
  );
});

test("26.1117 Workspace Dependencies forces the in-component gate hook call", () => {
  // 26.1117 moved the gate evaluation into the settings panel component: the
  // gate-id module export (this file maps it to `3026692602`) is read through
  // a hook call `(0,<hook>)(<alias>.D)` and combined with the host afterwards.
  const patchSource = sourceSlice(
    "function patchWorkspaceDependenciesSettingsGate(",
    "// end patchWorkspaceDependenciesSettingsGate",
  );
  const patchWorkspaceDependenciesSettingsGate = Function(
    "escapeRegExp",
    `"use strict";\n${patchSource}\nreturn patchWorkspaceDependenciesSettingsGate;`,
  )((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const fixture =
    'settings.agent.dependencies.enabled.description;' +
    'eXbv(e,t,n){n.d(t,{},{D:"3026692602"})},' +
    'uTDl(e,t,n){var S=n("eXbv"),M=n("Z0Sb");' +
    'function eR(e){let w=(0,eP.Zj)(S.D);' +
    't=(0,et.wi)(h,w)}}';

  const result = patchWorkspaceDependenciesSettingsGate(
    fixture,
    "/*codex-offline:workspace-dependencies-settings*/",
    "/*codex-offline:renderer-known-statsig-gates*/",
  );
  assert.equal(result.patched, true);
  assert.ok(
    result.content.includes(
      "w=!0/*codex-offline:workspace-dependencies-settings*/;",
    ),
  );

  // 26.1212: non-`n` require param (`t("eXbv")`) and direct member hook call (`ez.Z(A.D)`).
  const fixture1212 =
    'settings.agent.dependencies.enabled.description;' +
    'eXbv(e,n,t){t.d(n,{},{D:"3026692602"})},' +
    'uTDl(e,n,t){var A=t("eXbv"),S=t("Z0Sb");' +
    'function eV(e){let k=ez.Z(A.D);' +
    'n=ea.w(w,k)}}';
  const result1212 = patchWorkspaceDependenciesSettingsGate(
    fixture1212,
    "/*codex-offline:workspace-dependencies-settings*/",
    "/*codex-offline:renderer-known-statsig-gates*/",
  );
  assert.equal(result1212.patched, true);
  assert.ok(
    result1212.content.includes(
      "k=!0/*codex-offline:workspace-dependencies-settings*/;",
    ),
  );

  // 26.1218: Rspack rehashed the gate-id module from `eXbv` to `BLDy`; derive
  // both the module id and export key from the `3026692602` definition.
  const fixture1218 =
    'settings.agent.dependencies.enabled.description;' +
    'BLDy(e,n,t){t.d(n,{},{D:"3026692602"})},' +
    'uTDl(e,n,t){var M=t("BLDy"),P=t("ZtQQ");' +
    'function nn(e){let S=e7.Z(M.D);m[0]!==_||m[1]!==S?(n=ei.w(_,S),m[0]=_,m[1]=S,m[2]=n):n=m[2]}}';
  const result1218 = patchWorkspaceDependenciesSettingsGate(
    fixture1218,
    "/*codex-offline:workspace-dependencies-settings*/",
    "/*codex-offline:renderer-known-statsig-gates*/",
  );
  assert.equal(result1218.patched, true);
  assert.ok(
    result1218.content.includes(
      "S=!0/*codex-offline:workspace-dependencies-settings*/;",
    ),
  );
});

test("26.1117 Workspace Dependencies stays fail-closed without the gate id mapping", () => {
  // Without the `{D:"3026692602"}` export mapping, a bare `(0,x)(y.D)` call
  // must not be forced on: `D` could be anything the minified module exports.
  const patchSource = sourceSlice(
    "function patchWorkspaceDependenciesSettingsGate(",
    "// end patchWorkspaceDependenciesSettingsGate",
  );
  const patchWorkspaceDependenciesSettingsGate = Function(
    "escapeRegExp",
    `"use strict";\n${patchSource}\nreturn patchWorkspaceDependenciesSettingsGate;`,
  )((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const fixture =
    'settings.agent.dependencies.enabled.description;' +
    'uTDl(e,t,n){var S=n("eXbv");' +
    'function eR(e){let w=(0,eP.Zj)(S.D);t=(0,et.wi)(h,w)}}';

  const result = patchWorkspaceDependenciesSettingsGate(
    fixture,
    "/*codex-offline:workspace-dependencies-settings*/",
    "/*codex-offline:renderer-known-statsig-gates*/",
  );
  assert.equal(result.patched, false);
  assert.ok(result.content.includes("(0,eP.Zj)(S.D)"));
});

test("26.727 verifier recognizes the current agent settings surface", () => {
  const helperSource = verifierSourceSlice(
    "function hasWorkspaceDependenciesSettingsSurface(",
    "function directStatsigGateCallRe(",
  );
  const hasWorkspaceDependenciesSettingsSurface = Function(
    `"use strict";\n${helperSource}\nreturn hasWorkspaceDependenciesSettingsSurface;`,
  )();

  assert.equal(
    hasWorkspaceDependenciesSettingsSurface(
      "settings.agent.dependencies.enabled.description",
    ),
    true,
  );
  assert.equal(
    hasWorkspaceDependenciesSettingsSurface(
      "defaultMessage:`Workspace Dependencies`",
    ),
    true,
  );
  assert.equal(hasWorkspaceDependenciesSettingsSurface("other surface"), false);
});


test("26.730 node_repl config keeps env_vars when adding the sandbox bypass", () => {
  const helperSource = sourceSlice(
    "  const NODE_REPL_CONFIG_HELPER_RE =",
    "\n  const COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE =",
  );
  const [configHelperRe, replacement] = Function(
    "NODE_REPL_TOOL_SEARCH_FEATURE_PATCH_MARKER",
    "NODE_REPL_DISABLE_SANDBOX_PATCH_MARKER",
    `"use strict";\n${helperSource}\nreturn [NODE_REPL_CONFIG_HELPER_RE, NODE_REPL_CONFIG_HELPER_REPLACEMENT];`,
  )(
    "/*codex-offline:node-repl-tool-search-feature*/",
    "/*codex-offline:node-repl-disable-sandbox*/",
  );
  const fixture =
    "{[`mcp_servers.${ze}`]:{args:[],command:o,env:m," +
    "...n.length===0?{}:{env_vars:Array.from(n)},startup_timeout_sec:120}}";

  const patched = fixture.replace(configHelperRe, replacement);

  assert.notEqual(patched, fixture);
  assert.match(patched, /args:\[`--disable-sandbox`\],command:o,env:m,/);
  assert.ok(patched.includes("...n.length===0?{}:{env_vars:Array.from(n)}"));
  assert.ok(patched.includes("/*codex-offline:node-repl-disable-sandbox*/"));
  assert.doesNotMatch(
    "{[`mcp_servers.${ze}`]:{args:[],command:o,env:m,startup_timeout_sec:120}}",
    configHelperRe,
  );
});

test("26.730 verifier requires the direct @oai/sky Computer Use runtime", () => {
  const verifierBlock = verifierSourceSlice(
    "        if ($offlineRuntimePluginName -eq 'computer-use') {",
    "    if (-not (Test-Path (Join-Path $browserPluginRoot",
  );

  assert.ok(verifierBlock.includes('await import("@oai/sky")'));
  assert.ok(verifierBlock.includes("globalThis.sky = sky"));
  assert.ok(!verifierBlock.includes("computerUseClientPath"));
  assert.ok(!verifierBlock.includes("setupComputerUseRuntime"));
});

test("26.730 Computer Use smoke prompt initializes the direct sky runtime", () => {
  assert.ok(
    computerUseSmokeSource.includes('const { sky } = await import("@oai/sky")'),
  );
  assert.ok(computerUseSmokeSource.includes('import("node:fs/promises")'));
  assert.ok(computerUseSmokeSource.includes("readRuntimeProof(runtimeProofPath, marker)"));
  assert.ok(!computerUseSmokeSource.includes("inspectBridgeEvidence(stdout)"));
  assert.ok(!computerUseSmokeSource.includes("computer_use_node_repl_js_call"));
  assert.ok(!computerUseSmokeSource.includes("setupComputerUseRuntime"));
  assert.ok(
    computerUseSmokeSource.includes(
      '`"E2E_COMPUTER_USE_MARKER" + "_" + ${JSON.stringify(markerSuffix)}`',
    ),
  );
});

test("26.730 Computer Use smoke reuses caller state and clears the composer", () => {
  assert.ok(computerUseSmokeSource.includes("process.env.CODEX_HOME"));
  assert.ok(!computerUseSmokeSource.includes("seedCodexHome"));
  assert.ok(!computerUseSmokeSource.includes("auth.json"));
  assert.ok(computerUseSmokeSource.includes("await composer.fill('')"));
});

test("26.730 packaging does not carry the legacy Computer Use client repair", () => {
  assert.ok(!buildScriptSource.includes("Repair-ComputerUseClientNativePipeFallback"));
  assert.ok(!setupScriptSource.includes("Repair-ComputerUseClientNativePipeFallback"));
  assert.ok(!patchScriptSource.includes("setupComputerUseRuntime"));
});

test("26.730 packaging repairs the encoded Statsig global module filenames", () => {
  assert.ok(buildScriptSource.includes("function Repair-EncodedNodeModuleEntries"));
  assert.ok(buildScriptSource.includes("%24_StatsigGlobal.*"));
  assert.ok(buildScriptSource.includes(".Replace('%24', '$')"));
  assert.ok(
    buildScriptSource.includes(
      "Repair-EncodedNodeModuleEntries -RootPath (Join-Path $internalRoot 'app/resources/cua_node')",
    ),
  );
  assert.ok(verifierScriptSource.includes("'$_StatsigGlobal.js'"));
  assert.ok(verifierScriptSource.includes("'$_StatsigGlobal.d.ts'"));
  assert.ok(verifierScriptSource.includes("'%24_StatsigGlobal.*'"));
});



test("portable ZIP keeps entries relative to the package root", () => {
  assert.match(
    buildScriptSource,
    /New-ZipWithUnixExecutable -SourceRoot \$packageRoot -DestinationPath \$portableZip/,
  );
  assert.doesNotMatch(buildScriptSource, /Compress-Archive -Path \$packageRoot/);
  assert.match(verifierScriptSource, /\$portableZipEntryMaxLength = 200/);
  assert.match(
    verifierScriptSource,
    /Portable zip entry exceeds the extraction path budget/,
  );
});

test("26.730 patcher does not carry pre-helper node_repl migrations", () => {
  assert.ok(!patchScriptSource.includes("NODE_REPL_DISABLE_SANDBOX_NEEDLE ="));
  assert.ok(
    !patchScriptSource.includes("NODE_REPL_DISABLE_SANDBOX_LEGACY_DIAGNOSTICS_NEEDLE"),
  );
  assert.ok(!patchScriptSource.includes("NODE_REPL_TOOL_SEARCH_FEATURE_UPGRADE_RE"));
  assert.ok(
    !patchScriptSource.includes("NODE_REPL_TOOL_SEARCH_FEATURE_MISSING_SEPARATOR_RE"),
  );
});

test("26.730 runtime marketplace manifest is written without a UTF-8 BOM", () => {
  assert.ok(
    buildScriptSource.includes(
      "[System.IO.File]::WriteAllText($manifestPath, $marketplaceJson, $utf8WithoutBom)",
    ),
  );
  assert.ok(
    buildScriptSource.includes(
      "$utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)",
    ),
  );
  assert.ok(
    !buildScriptSource.includes(
      "$marketplace | ConvertTo-Json -Depth 8 | Set-Content -Path $manifestPath -Encoding UTF8",
    ),
  );
});

test("26.730 verifier rejects a UTF-8 BOM in the bundled marketplace manifest", () => {
  assert.ok(
    verifierScriptSource.includes("function Assert-FileHasNoUtf8Bom {"),
  );
  assert.ok(
    verifierScriptSource.includes(
      "Assert-FileHasNoUtf8Bom -Path $bundledMarketplaceManifestPath -Context 'Bundled OpenAI plugin marketplace manifest'",
    ),
  );
  assert.match(
    verifierScriptSource,
    /\$bytes = \[System\.IO\.File\]::ReadAllBytes\(\$Path\)[\s\S]*\$bytes\[0\] -eq 0xEF[\s\S]*\$bytes\[1\] -eq 0xBB[\s\S]*\$bytes\[2\] -eq 0xBF/,
  );
});

test("26.917 Windows Browser Use capability override matches the reduced upstream object", () => {
  // Upstream dropped `computerUseNodeRepl` from the availability object (the
  // key is gone from the whole bundle) and folded the win32 branch back into
  // the opening `let` of the resolver, so the override only has `computerUse`
  // to widen and must re-emit a statement rather than a continued binding.
  const regexSource = sourceSlice(
    "  const WINDOWS_BROWSER_USE_CAPABILITY_CANONICAL_RE =",
    "\n  const NODE_REPL_FEATURE_ENABLED_PATCH_MARKER =",
  );
  const applySource = sourceSlice(
    "    if (WINDOWS_BROWSER_USE_CAPABILITY_CANONICAL_RE.test(content)) {",
    "\n    } else {",
  );
  const capabilityKeys = require(
    path.join(repoRoot, "web-gateway", "gateway", "src", "ipc", "codex", "capabilityContractData.cjs"),
  ).DESKTOP_BROWSER_USE_CAPABILITY_KEYS;
  const marker = "/*codex-offline:windows-browser-use-capability*/";
  const apply = Function(
    "content",
    "DESKTOP_BROWSER_USE_CAPABILITY_PATCH_FIELDS",
    "WINDOWS_BROWSER_USE_CAPABILITY_PATCH_MARKER",
    `"use strict";\n${regexSource}\n${applySource}\n}\nreturn content;`,
  );

  const fixture =
    "function Ar(e,{buildFlavor:t=a.in.resolve(),env:n=w.default.env,platform:r=w.default.platform}={})" +
    "{let i=r===`win32`&&n.CODEX_ELECTRON_ENABLE_WINDOWS_COMPUTER_USE===`1`?{...e,computerUse:!0}:e," +
    "o=t===a.in.Dev?Mte(n):null;return o==null?{...i}:{...i,...o}}";
  const patched = apply(
    fixture,
    capabilityKeys.map(key => `${key}:!0`).join(","),
    marker,
  );

  assert.notEqual(patched, fixture, "the 26.917 capability override must match");
  assert.match(
    patched,
    /\{let i=r===`win32`&&n\.CODEX_ELECTRON_ENABLE_WINDOWS_COMPUTER_USE===`1`\?\{\.\.\.e,/,
    "the override must stay a `let` statement, not a dangling comma binding",
  );
  for (const key of capabilityKeys) {
    assert.ok(patched.includes(`${key}:!0`), `${key} must be forced on`);
  }
  assert.ok(patched.includes(marker));
  assert.ok(patched.endsWith("}:e,o=t===a.in.Dev?Mte(n):null;return o==null?{...i}:{...i,...o}}"));

  // 26.1027 bundle with reversed operands and double quotes
  const fixture1027 =
    'function Ar(e,{buildFlavor:t=a.in.resolve(),env:r=w.default.env,platform:n=w.default.platform}={})' +
    '{let i="win32"===n&&"1"===r.CODEX_ELECTRON_ENABLE_WINDOWS_COMPUTER_USE?{...e,computerUse:!0}:e,' +
    'o=t===a.in.Dev?Mte(r):null;return o==null?{...i}:{...i,...o}}';
  const patched1027 = apply(
    fixture1027,
    capabilityKeys.map(key => `${key}:!0`).join(","),
    marker,
  );
  assert.notEqual(patched1027, fixture1027);
  assert.ok(patched1027.includes(marker));
  for (const key of capabilityKeys) {
    assert.ok(patched1027.includes(`${key}:!0`));
  }
});

test("26.928 unauthenticated capability default-on splits the selector loading branch", () => {
  // The renderer capability selector (app-shared) used to return
  // isLoading forever while unauthenticated (authLoading && authMethod==null),
  // hiding every capability-gated surface — most visibly the /scheduled
  // automations nav entry and route. The patch gives a null-auth principal
  // the same treatment as the selector's own apiKey branch (isCapable: true)
  // and leaves the chatgpt-account-loading branch untouched.
  const fnSource = sourceSlice(
    "function patchUnauthenticatedCapabilityDefaultOn(content, patchMarker) {",
    "// end patchUnauthenticatedCapabilityDefaultOn",
  );
  const patch = Function(
    '"use strict";\n' + fnSource + "\nreturn patchUnauthenticatedCapabilityDefaultOn;",
  )();
  const marker = "/*codex-offline:unauthenticated-capability-default-on*/";

  // Exact 26.928.2636.0 app-shared selector shape (Gbn).
  const real = "function Gbn({getAccount:e,getAccountInfoError:t,permissions:n,getWorkspaceSettings:r})" +
    "{if(n.length===0)return{isLoading:!1,isError:!1,isCapable:!0};let i=e();" +
    "if(i.authLoading&&i.authMethod==null||i.authMethod===`chatgpt`&&i.accountLoading)" +
    "return{isLoading:!0,isError:!1,isCapable:!1};" +
    "if(i.authMethod!==`chatgpt`)return{isLoading:!1,isError:!1,isCapable:!0};" +
    "if(t())return{isLoading:!1,isError:!0,isCapable:!1}}";
  const patched = patch(real, marker);
  assert.equal(patched.patched, true);
  assert.equal(patched.alreadyCorrect, false);
  assert.ok(patched.content.includes(marker));
  assert.match(
    patched.content,
    /if\(i\.authLoading&&i\.authMethod==null\)return\{isLoading:!1,isError:!1,isCapable:!0\/\*codex-offline:unauthenticated-capability-default-on\*\/\};/,
  );
  // ChatGPT 账号加载中的分支必须原样保留。
  assert.match(
    patched.content,
    /if\(i\.authMethod===`chatgpt`&&i\.accountLoading\)return\{isLoading:!0,isError:!1,isCapable:!1\};/,
  );
  // apiKey 分支不受影响。
  assert.ok(
    patched.content.includes(
      "if(i.authMethod!==`chatgpt`)return{isLoading:!1,isError:!1,isCapable:!0};",
    ),
  );

  const secondPass = patch(patched.content, marker);
  assert.equal(secondPass.alreadyCorrect, true);
  assert.equal(secondPass.patched, false);
  assert.equal(secondPass.content, patched.content);
});

test("26.928 unauthenticated capability default-on fails closed on drift", () => {
  const fnSource = sourceSlice(
    "function patchUnauthenticatedCapabilityDefaultOn(content, patchMarker) {",
    "// end patchUnauthenticatedCapabilityDefaultOn",
  );
  const patch = Function(
    '"use strict";\n' + fnSource + "\nreturn patchUnauthenticatedCapabilityDefaultOn;",
  )();
  const marker = "/*codex-offline:unauthenticated-capability-default-on*/";

  // 属性名漂移：authState 取代 authLoading，补丁器不得猜测。
  const drifted = "function Gbn({getAccount:e}){let i=e();" +
    "if(i.authState&&i.authMethod==null||i.authMethod===`chatgpt`&&i.accountLoading)" +
    "return{isLoading:!0,isError:!1,isCapable:!1};}";
  const driftResult = patch(drifted, marker);
  assert.equal(driftResult.seen, false);
  assert.equal(driftResult.patched, false);
  assert.equal(driftResult.content, drifted);

  // 分支形态不唯一：出现两处同类分支时失败关闭。
  const duplicated = "if(a.authLoading&&a.authMethod==null||a.authMethod===`chatgpt`&&a.accountLoading)" +
    "return{isLoading:!0,isError:!1,isCapable:!1};" +
    "if(b.authLoading&&b.authMethod==null||b.authMethod===`chatgpt`&&b.accountLoading)" +
    "return{isLoading:!0,isError:!1,isCapable:!1};";
  const dupResult = patch(duplicated, marker);
  assert.equal(dupResult.seen, false);
  assert.equal(dupResult.patched, false);
  assert.equal(dupResult.content, duplicated);
});

test("package verification requires the unauthenticated capability patch", () => {
  const contract = require(capabilityContractPath);
  const verifier = verifierScriptSource;

  assert.ok(
    contract.DESKTOP_ASAR_PATCH_MARKERS.includes(
      "/*codex-offline:unauthenticated-capability-default-on*/",
    ),
  );
  assert.match(
    verifier,
    /patchMarker\('\/\*codex-offline:unauthenticated-capability-default-on\*\/'\)/,
  );
  assert.match(verifier, /unauthCapabilityUnpatchedBranchRe/);
  assert.match(verifier, /unauthCapabilityResiduals/);
});

test("26.928 durable sign-in failure stops the reconnect loop instead of retrying forever", () => {
  // 26.928 renderer always adds the durable host manager and lists its recent
  // threads. Without a ChatGPT sign-in the main process durable transport throws
  // "Sign in to ChatGPT to start a durable thread." and AppServerConnection
  // reschedules a reconnect forever (one attempt every ~15-30s offline). Both
  // failure paths consult shouldStopRetryingRemoteConnection, so the patch makes
  // that method stop the timer for this one durable sign-in error only.
  const fnSource = sourceSlice(
    "function patchDurableSignInRetryStop(content, patchMarker) {",
    "// end patchDurableSignInRetryStop",
  );
  const patch = Function(
    '"use strict";\n' + fnSource + "\nreturn patchDurableSignInRetryStop;",
  )();
  const marker = "/*codex-offline:durable-sign-in-retry-stop*/";

  // Exact 26.928.3736.0 bootstrap shape.
  const real = "}shouldStopRetryingRemoteConnection(e){if(!r.Rn(this.options.hostConfig))return!1;" +
    "if(wA(e))return this.stopReconnectTimer(),!0;if(!(e instanceof tM))return!1;}" +
    "f(){this.shouldStopRetryingRemoteConnection(t)?a():b()}";
  const result = patch(real, marker);
  assert.equal(result.patched, true);
  assert.equal(result.alreadyCorrect, false);
  assert.ok(result.content.includes(
    "}shouldStopRetryingRemoteConnection(e){if(e instanceof Error&&(e.message.includes(`codex-app-server-version-unsupported`)||" +
    "(this.options.hostId===`durable`&&e.message===`Sign in to ChatGPT to start a durable thread.`)))return this.stopReconnectTimer(),!0" +
    marker + ";if(!r.Rn(this.options.hostConfig))return!1;",
  ));
  // 调用点不能被当成定义改写。
  assert.ok(result.content.endsWith("f(){this.shouldStopRetryingRemoteConnection(t)?a():b()}"));

  // 行为验证：版本不支持或 durable 未登录均停止定时器并返回 true；其它错误继续走原有逻辑
  const methodFn = new Function(
    "r", "wA", "tM",
    "return { " + result.content.slice(1, result.content.indexOf("f(){")) + " };",
  )({ Rn: () => false }, () => false, class {});

  let stoppedCount = 0;
  const ctx = {
    options: { hostId: "durable", hostConfig: {} },
    stopReconnectTimer() { stoppedCount++; },
  };

  // 1. 版本不支持错误（如 WSL / 远程 codex-app-server 0.130.0 vs 0.141.0）
  const versionError = new Error("AppServerTransportConnectError: codex-app-server-version-unsupported:0.130.0 (minRequiredVersion: 0.141.0)");
  assert.equal(methodFn.shouldStopRetryingRemoteConnection.call(ctx, versionError), true);
  assert.equal(stoppedCount, 1);

  // 2. Durable ChatGPT 未登录错误
  const durableError = new Error("Sign in to ChatGPT to start a durable thread.");
  assert.equal(methodFn.shouldStopRetryingRemoteConnection.call(ctx, durableError), true);
  assert.equal(stoppedCount, 2);

  // 3. 其它普通错误：不提前退出，回退到原有逻辑（!Rn 返回 false）
  const otherError = new Error("Connection reset by peer");
  assert.equal(methodFn.shouldStopRetryingRemoteConnection.call(ctx, otherError), false);
  assert.equal(stoppedCount, 2);

  const secondPass = patch(result.content, marker);
  assert.equal(secondPass.alreadyCorrect, true);
  assert.equal(secondPass.patched, false);
  assert.equal(secondPass.content, result.content);
});

test("26.928 durable sign-in retry stop fails closed on drift", () => {
  const fnSource = sourceSlice(
    "function patchDurableSignInRetryStop(content, patchMarker) {",
    "// end patchDurableSignInRetryStop",
  );
  const patch = Function(
    '"use strict";\n' + fnSource + "\nreturn patchDurableSignInRetryStop;",
  )();
  const marker = "/*codex-offline:durable-sign-in-retry-stop*/";

  // 方法改名：不得猜测。
  const renamed = "}shouldStopRetrying(e){if(!r.Rn(this.options.hostConfig))return!1;}";
  const renamedResult = patch(renamed, marker);
  assert.equal(renamedResult.seen, false);
  assert.equal(renamedResult.content, renamed);

  // 两处定义：失败关闭。
  const duplicated = "}shouldStopRetryingRemoteConnection(e){return!1}" +
    "}shouldStopRetryingRemoteConnection(t){return!1}";
  const dupResult = patch(duplicated, marker);
  assert.equal(dupResult.seen, false);
  assert.equal(dupResult.content, duplicated);
});

test("package verification requires the durable sign-in retry stop patch", () => {
  const contract = require(capabilityContractPath);
  assert.ok(
    contract.DESKTOP_ASAR_PATCH_MARKERS.includes("/*codex-offline:durable-sign-in-retry-stop*/"),
  );
  assert.match(
    verifierScriptSource,
    /patchMarker\('\/\*codex-offline:durable-sign-in-retry-stop\*\/'\)/,
  );
  assert.match(verifierScriptSource, /durableSignInRetryStopPatched/);
  // 守卫比较的错误文案必须仍存在于主进程 durable transport 中，否则守卫是死代码。
  assert.match(patchScriptSource, /DURABLE_SIGN_IN_ERROR_MESSAGE/);
});

test("26.1117 direct-launch smoke accepts the renderer-side readiness signal", () => {
  // 26.1117 stopped forwarding main-process logs (including "Codex CLI
  // initialized") to the captured stdout. The smoke must keep the legacy
  // marker for older bundles and also accept the renderer-side
  // "Loading local plugin inventory" line, which only fires once the local
  // app-server connection is initialized.
  const markersMatch = directLaunchSmokeSource.match(
    /const APP_SERVER_READY_MARKERS = \[([\s\S]*?)\];/,
  );
  assert.ok(markersMatch, "APP_SERVER_READY_MARKERS declaration is missing");
  const markers = Function(
    `"use strict"; const APP_SERVER_READY_MARKERS = [${markersMatch[1]}]; return APP_SERVER_READY_MARKERS;`,
  )();
  assert.ok(markers.includes("Codex CLI initialized"), "legacy readiness marker is missing");
  assert.ok(
    markers.includes("Loading local plugin inventory"),
    "26.1117 renderer-side readiness marker is missing",
  );
  assert.ok(markers.length >= 2, "both readiness markers must stay registered");
  assert.match(
    directLaunchSmokeSource,
    /sawAppServerReadyIn = \(text\) =>\s*APP_SERVER_READY_MARKERS\.some\(\(marker\) => text\.includes\(marker\)\)/,
    "readiness must accept any registered marker",
  );
  assert.match(
    verifierScriptSource,
    /--timeout-ms 90000/,
    "verifier smoke window must cover slow runners on the 26.1117 readiness path",
  );
});

test("bundled runtime marketplace filter preserves Chrome-only extension-sync subsets", () => {
  const patchSource = sourceSlice(
    "function patchBundledRuntimeMarketplaceFilter",
    "function countOccurrences",
  );
  const filterReSource = sourceSlice(
    "  const BUNDLED_RUNTIME_MARKETPLACE_FILTER_RE =",
    "  const mainBuildDir =",
  );
  const filterRe = Function(
    `"use strict";\n${filterReSource}\nreturn BUNDLED_RUNTIME_MARKETPLACE_FILTER_RE;`,
  )();
  const patchBundledRuntimeMarketplaceFilter = Function(
    "fs",
    `"use strict";\n${patchSource}\nreturn patchBundledRuntimeMarketplaceFilter;`,
  )(fs);

  const pluginNames = ["computer-use", "documents", "spreadsheets", "presentations"];
  const patchMarker = "/*codex-offline:bundled-runtime-plugins*/";
  const tempRoot = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "codex-offline-runtime-filter-"),
  );
  const filePath = path.join(tempRoot, "early-bootstrap.js");
  const fixture =
    "function em(e){let t=new Set(e.marketplacePluginNames);" +
    "return{...e.marketplace,plugins:e.marketplace.plugins.filter(e=>t.has(e.name))}}";
  fs.writeFileSync(filePath, fixture, "utf8");

  try {
    const result = patchBundledRuntimeMarketplaceFilter([filePath], {
      filterRe,
      patchMarker,
      pluginNames,
      pluginNamesJson: JSON.stringify(pluginNames),
    });
    assert.deepEqual(result.patchedFiles, [filePath]);
    const patchedCode = fs.readFileSync(filePath, "utf8");
    const em = Function(`"use strict";\n${patchedCode}\nreturn em;`)();
    const marketplace = {
      name: "openai-bundled",
      plugins: [
        { name: "codex-app-tools" },
        { name: "browser" },
        { name: "chrome" },
        { name: "chrome-internal" },
        { name: "computer-use" },
        { name: "documents" },
        { name: "spreadsheets" },
        { name: "presentations" },
        { name: "plan" },
      ],
    };

    // Chrome extension sync checks pass only chrome / chrome-* plugin names and
    // read scripts/extension-ids.json from every returned plugin. Adding
    // computer-use here causes ENOENT on computer-use/scripts/extension-ids.json.
    const chromeOnly = em({
      marketplacePluginNames: ["chrome"],
      marketplace,
    });
    assert.deepEqual(
      chromeOnly.plugins.map((p) => p.name),
      ["chrome"],
    );

    const chromeVariantsOnly = em({
      marketplacePluginNames: ["chrome-internal", "chrome"],
      marketplace,
    });
    assert.deepEqual(
      chromeVariantsOnly.plugins.map((p) => p.name),
      ["chrome", "chrome-internal"],
    );

    // Full marketplace materialization keeps all offline runtime plugins.
    const fullMarketplace = em({
      marketplacePluginNames: ["codex-app-tools", "browser", "chrome"],
      marketplace,
    });
    assert.deepEqual(
      fullMarketplace.plugins.map((p) => p.name),
      [
        "codex-app-tools",
        "browser",
        "chrome",
        "computer-use",
        "documents",
        "spreadsheets",
        "presentations",
      ],
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("repair-chrome-host.ps1 registers and validates all configured extension origins", () => {
  const { execFileSync } = require("node:child_process");
  const repairScriptPath = path.join(repoRoot, "scripts", "repair-chrome-host.ps1");
  const psProbe = `
    $ErrorActionPreference = 'Stop'
    $tokens = $null
    $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile('${repairScriptPath.replace(/'/g, "''")}', [ref]$tokens, [ref]$errors)
    if ($errors.Count -gt 0) { throw "Parse errors: $($errors -join '; ')" }
    foreach ($fn in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
      Invoke-Expression $fn.Extent.Text
    }
    $config = [pscustomobject]@{
      extensionHostName = 'com.openai.codexextension'
      extensionIds = @('hehggadaopoacecdllhhajmbjkdcmajg', 'odlomjlbamekndcpllcnffbgeohgkmjh')
      browserExtensions = @(
        [pscustomobject]@{ browserFamily = 'chrome'; extensionIds = @('hehggadaopoacecdllhhajmbjkdcmajg', 'odlomjlbamekndcpllcnffbgeohgkmjh') }
      )
    }
    $ids = @(Get-ChromeExtensionIds -ExtensionConfig $config)
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("repair-chrome-host-test-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
      $manifestPath = Join-Path $tmp 'com.openai.codexextension.json'
      $hostPath = 'C:\\Codex\\extension-host.exe'
      function Read-RegistryDefaultValue { return $manifestPath }

      # Incomplete manifest with only the first origin must fail validation.
      (@{
        name = 'com.openai.codexextension'
        description = 'Codex chrome native messaging host'
        type = 'stdio'
        path = $hostPath
        allowed_origins = @('chrome-extension://hehggadaopoacecdllhhajmbjkdcmajg/')
      } | ConvertTo-Json -Depth 4) | Set-Content -Path $manifestPath -Encoding UTF8
      $incomplete = Test-NativeHostRegistration -ManifestPath $manifestPath -ExtensionHostPath $hostPath -ExtensionIds $ids -ExtensionHostName 'com.openai.codexextension'

      # Complete manifest with every configured origin must pass validation.
      (@{
        name = 'com.openai.codexextension'
        description = 'Codex chrome native messaging host'
        type = 'stdio'
        path = $hostPath
        allowed_origins = @($ids | ForEach-Object { "chrome-extension://$_/" })
      } | ConvertTo-Json -Depth 4) | Set-Content -Path $manifestPath -Encoding UTF8
      $complete = Test-NativeHostRegistration -ManifestPath $manifestPath -ExtensionHostPath $hostPath -ExtensionIds $ids -ExtensionHostName 'com.openai.codexextension'

      [pscustomobject]@{
        ids = $ids
        incompleteCorrect = $incomplete.Correct
        incompleteProblem = $incomplete.Problem
        completeCorrect = $complete.Correct
      } | ConvertTo-Json -Compress
    } finally {
      Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
  `;
  const raw = execFileSync("powershell.exe", ["-NoProfile", "-Command", psProbe], {
    encoding: "utf8",
    windowsHide: true,
  });
  const parsed = JSON.parse(raw.trim());
  assert.deepEqual(parsed.ids, [
    "hehggadaopoacecdllhhajmbjkdcmajg",
    "odlomjlbamekndcpllcnffbgeohgkmjh",
  ]);
  assert.equal(parsed.incompleteCorrect, false);
  assert.match(parsed.incompleteProblem, /odlomjlbamekndcpllcnffbgeohgkmjh/);
  assert.equal(parsed.completeCorrect, true);
});

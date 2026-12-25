"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const repoRoot = path.resolve(__dirname, "../..");
const contract = require(path.join(
  repoRoot,
  "web-gateway",
  "gateway",
  "src",
  "ipc",
  "codex",
  "capabilityContractData.cjs",
));
const initSource = fs.readFileSync(
  path.join(repoRoot, "scripts", "desktop-patches", "init.cjs"),
  "utf8",
);
const patchScriptSource = fs.readFileSync(
  path.join(repoRoot, "scripts", "patch-app-asar.mjs"),
  "utf8",
);
const verifyScriptSource = fs.readFileSync(
  path.join(repoRoot, "scripts", "verify-offline-package.ps1"),
  "utf8",
);
const buildScriptSource = fs.readFileSync(
  path.join(repoRoot, "scripts", "build-offline-package.ps1"),
  "utf8",
);
const installerTemplateSource = fs.readFileSync(
  path.join(repoRoot, "installer", "CodexOffline.iss.tpl"),
  "utf8",
);
const webShellBridgeSource = fs.readFileSync(
  path.join(repoRoot, "web-gateway", "web-shell", "codex-bridge-polyfill.js"),
  "utf8",
);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const requiredOfflineUiGates = {
  "2106641128": "experimental features settings",
  "3693343337": "model features settings",
  "3026692602": "workspace dependencies settings",
  "4039078146": "sidebar activity view",
  "717035860": "sidebar customization and destination discovery",
  "3278809559": "current import settings page",
  "1042620455": "remote connections",
  "4114442250": "remote connections feature flag",
};

test("offline builds force the supported product and navigation UI gates", () => {
  for (const [gateId, label] of Object.entries(requiredOfflineUiGates)) {
    assert.equal(
      contract.STATSIG_DEFAULT_FEATURE_OVERRIDES[gateId],
      true,
      `${label}: runtime contract`,
    );
    assert.ok(
      contract.DESKTOP_ASAR_KNOWN_GATE_IDS.includes(gateId),
      `${label}: asar gate list`,
    );
    assert.ok(
      contract.REQUIRED_STATSIG_FEATURE_MARKERS.includes(gateId),
      `${label}: package verifier markers`,
    );
    assert.match(initSource, /require\('\.\/capabilityContractData\.cjs'\)/, `${label}: shared desktop contract`);
  }

  const workspaceMarker = "/*codex-offline:workspace-dependencies-settings*/";
  assert.ok(contract.DESKTOP_ASAR_PATCH_MARKERS.includes(workspaceMarker));
  assert.match(
    verifyScriptSource,
    /patchMarker\('\/\*codex-offline:workspace-dependencies-settings\*\/'\)/,
  );
});

test("package verification tracks the current import settings gate chunk", () => {
  assert.match(verifyScriptSource, /import-settings-gate-/);
  assert.match(verifyScriptSource, /currentImportSettingsGateIds/);
});

test("package verification fails closed when the current import settings gate chunk is missing", () => {
  const importSettingsBlockStart = verifyScriptSource.indexOf(
    "const importSettingsGateEntries = entries.filter(entry =>",
  );
  const importSettingsBlockEnd = verifyScriptSource.indexOf(
    "\n\nif (!entryMap.has('package.json')) {",
    importSettingsBlockStart,
  );
  assert.notEqual(importSettingsBlockStart, -1, "import settings gate verification block is missing");
  assert.notEqual(importSettingsBlockEnd, -1, "import settings gate verification block terminator is missing");

  const importSettingsBlock = verifyScriptSource.slice(
    importSettingsBlockStart,
    importSettingsBlockEnd,
  );
  assert.match(importSettingsBlock, /importSettingsGateEntries\.length/);
  assert.match(
    importSettingsBlock,
    /importSettingsGateEntries\.length\s*===\s*0[\s\S]*throw new Error\(/,
    "missing import settings gate chunk must stop package verification",
  );
});

test("26.1201 package verification accepts graduated import settings only when kill-switch stays denied", () => {
  const importSettingsBlockStart = verifyScriptSource.indexOf(
    "const importSettingsGateEntries = entries.filter(entry =>",
  );
  const importSettingsBlockEnd = verifyScriptSource.indexOf(
    "\n\nif (!entryMap.has('package.json')) {",
    importSettingsBlockStart,
  );
  const importSettingsBlock = verifyScriptSource.slice(
    importSettingsBlockStart,
    importSettingsBlockEnd,
  );

  function runImportSettingsVerifier({
    files,
    denylist = contract.DESKTOP_GATE_DENYLIST,
    overrides = contract.STATSIG_DEFAULT_FEATURE_OVERRIDES,
  }) {
    const entries = Object.keys(files);
    const fn = Function(
      "entries",
      "statArchiveEntry",
      "readArchiveEntryText",
      "STATSIG_DEFAULT_FEATURE_OVERRIDES",
      "DESKTOP_ASAR_KNOWN_GATE_IDS",
      "REQUIRED_STATSIG_FEATURE_MARKERS",
      "DESKTOP_GATE_DENYLIST",
      `"use strict";\n${importSettingsBlock}`,
    );
    fn(
      entries,
      (entry) => ({ size: Math.max(files[entry].length, 150000) }),
      (entry) => files[entry],
      overrides,
      contract.DESKTOP_ASAR_KNOWN_GATE_IDS,
      contract.REQUIRED_STATSIG_FEATURE_MARKERS,
      denylist,
    );
  }

  const validFiles = {
    "webview/assets/async/461830.29660f2c9f.js":
      'switch(e.slug){case"import":return{visible:!tJ&&!tl,pending:tJ};}',
    "webview/assets/async/710843.f4148803f3.js":
      'Igx9:(function(e,t,n){n.d(t,{},{EF:["external-agent-import-status"]})}),' +
      'N34f:(function(e,t,n){let a=(0,r.vP)(i.u,()=>null);n.d(t,{},{I:a,o:function(e,t){null==e.get(a)&&e.set(a,t.checkGate("2373428540"))}})})',
  };

  assert.doesNotThrow(() => runImportSettingsVerifier({ files: validFiles }));

  // 26.1218: extracted `{pending, showGateways, showImport}` helper object and
  // wider module distance between external-agent-import-status and the kill-switch atom.
  const validFiles261218 = {
    "webview/assets/async/302358.1ae3a74ac3.js":
      'nS=(em=!ne,{pending:ne,showGateways:em&&td,showImport:em&&!th});' +
      'switch(e.slug){case"import":return{visible:nS.showImport,pending:nS.pending};}',
    "webview/assets/async/509236.0fcf2baf94.js":
      'fKdk:(function(e,t,n){n.d(t,{},{E:["external-agent-import-status"]})}),' +
      "x".repeat(4000) +
      'HPOv:(function(e,t,n){let a=r.L(i.u,()=>null);n.d(t,{},{I:a,o:function(e,t){null==e.get(a)&&e.set(a,t.checkGate("2373428540"))}})})',
  };
  assert.doesNotThrow(() => runImportSettingsVerifier({ files: validFiles261218 }));

  // Reintroducing a positive gate on the 26.1218 showImport helper must fail closed
  assert.throws(
    () =>
      runImportSettingsVerifier({
        files: {
          ...validFiles261218,
          "webview/assets/async/302358.1ae3a74ac3.js":
            'nS=(em=!ne,{pending:ne,showGateways:em&&td,showImport:em&&tNew&&!th});' +
            'switch(e.slug){case"import":return{visible:nS.showImport,pending:nS.pending};}',
        },
      }),
    /Current import settings gate chunk was not found/,
  );

  // Reintroducing a positive gate on Settings -> Import must fail closed
  assert.throws(
    () =>
      runImportSettingsVerifier({
        files: {
          ...validFiles,
          "webview/assets/async/461830.29660f2c9f.js":
            'switch(e.slug){case"import":return{visible:!tJ&&tNew&&!tl,pending:tJ};}',
        },
      }),
    /Current import settings gate chunk was not found/,
  );

  // Removing the kill-switch from DESKTOP_GATE_DENYLIST must fail closed
  assert.throws(
    () =>
      runImportSettingsVerifier({
        files: validFiles,
        denylist: contract.DESKTOP_GATE_DENYLIST.filter((id) => id !== "2373428540"),
      }),
    /kill-switch gate/,
  );
});

test("runtime gate fallback patches custom sessions and asynchronous IPC results", () => {
  assert.match(
    initSource,
    /function setupWebRequestInterceptor\(targetSession\)[\s\S]*targetSession \|\| session\.defaultSession/,
  );
  assert.match(
    initSource,
    /app\.on\('session-created', function \(createdSession\)[\s\S]*setupWebRequestInterceptor\(createdSession\)/,
  );
  assert.match(
    initSource,
    /function patchMaybeAsync\(result, patcher\)[\s\S]*result\.then\(function \(resolved\)/,
  );
  assert.match(
    initSource,
    /statsigConfig\.value\[gateKeys\[j\]\] !== configGateValue/,
    "runtime fallback must overwrite a stale false gate instead of only filling missing keys",
  );
});

test("desktop renderer defaults unknown gates on while preserving explicit false gates", () => {
  assert.match(patchScriptSource, /function patchDefaultOnStatsigCheckGate\(/);
  assert.match(patchScriptSource, /DESKTOP_GATE_DENYLIST/);
  assert.match(
    patchScriptSource,
    /filter\(\(\[, value\]\) => value === false\)/,
    "explicit false contract entries must remain authoritative",
  );
  assert.match(
    patchScriptSource,
    /default-on-gate-wrapper/,
    "the central wrapper must have a verifiable marker",
  );
});

test("web shell verifier requires only markers owned by the bridge", () => {
  for (const marker of contract.REQUIRED_WEB_SHELL_FEATURE_MARKERS) {
    assert.ok(webShellBridgeSource.includes(marker), `web shell marker: ${marker}`);
    assert.equal(
      contract.REQUIRED_STATSIG_FEATURE_MARKERS.includes(marker),
      false,
      `Statsig marker is injected through cfg.capabilities: ${marker}`,
    );
  }
});

test("workspace dependencies settings gate handles imported and prepatched siblings", () => {
  const functionStart = patchScriptSource.indexOf(
    "function patchWorkspaceDependenciesSettingsGate",
  );
  const functionEnd = patchScriptSource.indexOf(
    "\n// end patchWorkspaceDependenciesSettingsGate",
    functionStart,
  );
  assert.notEqual(functionStart, -1, "workspace dependencies patch helper is missing");
  assert.notEqual(functionEnd, -1, "workspace dependencies helper terminator is missing");

  const helperSource = patchScriptSource.slice(functionStart, functionEnd);
  const patchWorkspaceDependenciesSettingsGate = Function(
    "escapeRegExp",
    `"use strict";\n${helperSource}\nreturn patchWorkspaceDependenciesSettingsGate;`,
  )(escapeRegExp);
  const patchMarker = "/*codex-offline:workspace-dependencies-settings*/";
  const rendererMarker = "/*codex-offline:renderer-known-statsig-gates*/";
  const settingsSurface =
    ",x={defaultMessage:`Workspace Dependencies`,id:`settings.agent.dependencies.sectionTitle`}";

  const raw =
    "function wn(){let i=I(Tt),a=I(`2106641128`),o=I(`3693343337`),s}" +
    settingsSurface;
  const rawResult = patchWorkspaceDependenciesSettingsGate(
    raw,
    patchMarker,
    rendererMarker,
  );
  assert.equal(rawResult.seen, true);
  assert.equal(rawResult.patched, true);
  assert.match(rawResult.content, new RegExp(`i=!0${escapeRegExp(patchMarker)}`));

  const siblingsPrepatched =
    `function wn(){let i=I(Tt),a=!0${rendererMarker},o=!0${rendererMarker},s}` +
    settingsSurface;
  const prepatchedResult = patchWorkspaceDependenciesSettingsGate(
    siblingsPrepatched,
    patchMarker,
    rendererMarker,
  );
  assert.equal(prepatchedResult.patched, true);
  assert.match(prepatchedResult.content, new RegExp(`i=!0${escapeRegExp(patchMarker)}`));

  const secondPass = patchWorkspaceDependenciesSettingsGate(
    prepatchedResult.content,
    patchMarker,
    rendererMarker,
  );
  assert.equal(secondPass.alreadyCorrect, true);
  assert.equal(secondPass.content, prepatchedResult.content);

  const unrelated = patchWorkspaceDependenciesSettingsGate(
    "function x(){let i=I(Tt),a=I(`2106641128`),o=I(`3693343337`)}",
    patchMarker,
    rendererMarker,
  );
  assert.equal(unrelated.seen, false);
  assert.equal(unrelated.content.includes(patchMarker), false);
});

test("renderer known gate patch handles direct and second-argument gate calls", () => {
  const functionStart = patchScriptSource.indexOf("function patchDirectStatsigGateCalls");
  const functionEnd = patchScriptSource.indexOf(
    "\nfunction patchOfflineNetworkModeDefaults",
    functionStart,
  );
  assert.notEqual(functionStart, -1, "renderer gate patch helper is missing");
  assert.notEqual(functionEnd, -1, "renderer gate helper terminator is missing");

  const helperSource = patchScriptSource.slice(functionStart, functionEnd);
  const patchDirectStatsigGateCalls = Function(
    "escapeRegExp",
    `"use strict";\n${helperSource}\nreturn patchDirectStatsigGateCalls;`,
  )(escapeRegExp);

  const patched = patchDirectStatsigGateCalls(
    "u&&e.get(Mg,`533078438`)&&x();v&&Fg(`717035860`)&&y();",
    ["533078438", "717035860"],
    "/*codex-offline:renderer-known-statsig-gates*/",
  );
  assert.equal(patched.count, 2);
  assert.ok(
    patched.content.includes("u&&!0/*codex-offline:renderer-known-statsig-gates*/&&x()"),
  );
  assert.ok(
    patched.content.includes("v&&!0/*codex-offline:renderer-known-statsig-gates*/&&y()"),
  );
});

test("renderer gate atom opens unrecognized gates unless denied", () => {
  const functionStart = patchScriptSource.indexOf("function patchDefaultOnStatsigGateAtom");
  const functionEnd = patchScriptSource.indexOf("\nfunction patchOfflineNetworkModeDefaults", functionStart);
  assert.notEqual(functionStart, -1, "gate atom patch helper is missing");
  assert.notEqual(functionEnd, -1, "gate atom helper terminator is missing");
  const patchDefaultOnStatsigGateAtom = Function(
    "escapeRegExp",
    `"use strict";\n${patchScriptSource.slice(functionStart, functionEnd)}\nreturn patchDefaultOnStatsigGateAtom;`,
  )(escapeRegExp);
  const marker = "/*codex-offline:default-on-gate-atom*/";
  // 26.924 shapes: the values_updated refresh, the recognized predicate, and the atom onMount.
  const fixture =
    "function refresh(e,t,n){let r=t.getFeatureGate(n);e.set(EK,n,r.value),e.set(TK,n,zun(r))}" +
    "function zun(e){return e.details.reason===`LocalOverride`||e.details.reason?.endsWith(`:Recognized`)===!0}" +
    "function mount(e,t,n,r){let i=r.getFeatureGate(n);e(i.value),t.set(TK,n,zun(i))}";

  const result = patchDefaultOnStatsigGateAtom(fixture, marker, ["111"], { "222": false, "333": true });
  assert.equal(result.seen, true);
  assert.equal(result.patched, true);
  assert.equal(result.content.split(marker).length - 1, 2, "both atom writes must be patched");

  const { refresh, mount } = Function(
    "EK",
    "TK",
    `"use strict";${result.content}return {refresh,mount};`,
  )("EK", "TK");
  const gates = {
    unknown: { value: false, details: { reason: "Network:Unrecognized" } },
    111: { value: false, details: { reason: "Network:Unrecognized" } },
    222: { value: false, details: { reason: "Network:Recognized" } },
    222.5: { value: false, details: { reason: "Loading" } },
    333: { value: true, details: { reason: "Network:Recognized" } },
    local: { value: false, details: { reason: "LocalOverride" } },
  };
  const client = { getFeatureGate: (key) => gates[key] ?? gates.unknown };
  function readRefresh(key) {
    const writes = {};
    refresh({ set: (atom, k, value) => { writes[atom] = value; } }, client, key);
    return writes;
  }
  function readMount(key) {
    let value;
    mount((v) => { value = v; }, { set() {} }, key, client);
    return value;
  }
  assert.deepEqual(readRefresh("4000000001"), { EK: true, TK: false }, "unrecognized gate opens");
  assert.equal(readMount("4000000001"), true);
  assert.equal(readRefresh("111").EK, false, "denylisted gate keeps upstream value");
  assert.equal(readMount("111"), false);
  assert.equal(readRefresh("222").EK, false, "recognized explicit false stays false");
  assert.equal(
    patchDefaultOnStatsigGateAtom(fixture, marker, [], { "222": false }).content.includes('["222"]'),
    true,
    "explicit false overrides are denied while Statsig is still loading",
  );
  assert.equal(readRefresh("333").EK, true);
  assert.equal(readRefresh("local").EK, false, "local overrides stay authoritative");

  const secondPass = patchDefaultOnStatsigGateAtom(result.content, marker, ["111"], {});
  assert.equal(secondPass.alreadyCorrect, true);
  assert.equal(secondPass.content, result.content);

  const drifted = patchDefaultOnStatsigGateAtom(
    fixture.replace("e.set(EK,n,r.value)", "e.set(EK,n,!!r.value)"),
    marker,
    [],
    {},
  );
  assert.equal(drifted.seen, true);
  assert.equal(drifted.patched, false, "a drifted atom write must fail closed");
  assert.equal(drifted.content.includes(marker), false);

  const unrelated = patchDefaultOnStatsigGateAtom("function x(){return 1}", marker, [], {});
  assert.equal(unrelated.seen, false);
});

test("renderer gate atom patch is wired to the shared denylist and fails closed", () => {
  assert.match(
    patchScriptSource,
    /patchDefaultOnStatsigGateAtom\(\s*content,\s*contractPatchMarker\('\/\*codex-offline:default-on-gate-atom\*\/'\),\s*DESKTOP_GATE_DENYLIST,/,
  );
  assert.match(patchScriptSource, /failRequiredPatch\(\s*'Could not open unrecognized gates in the renderer Statsig gate atom/);
  assert.match(verifyScriptSource, /patchMarker\('\/\*codex-offline:default-on-gate-atom\*\/'\)/);
});

test("renderer defaults run local queries and mutations while the OS is offline", () => {
  const functionStart = patchScriptSource.indexOf(
    "function patchOfflineNetworkModeDefaults",
  );
  const functionEnd = patchScriptSource.indexOf(
    "\n// end patchOfflineNetworkModeDefaults",
    functionStart,
  );
  assert.notEqual(functionStart, -1, "offline network-mode helper is missing");
  assert.notEqual(functionEnd, -1, "offline network-mode helper terminator is missing");

  const helperSource = patchScriptSource.slice(functionStart, functionEnd);
  const patchOfflineNetworkModeDefaults = Function(
    "escapeRegExp",
    `"use strict";\n${helperSource}\nreturn patchOfflineNetworkModeDefaults;`,
  )(escapeRegExp);
  const queryMarker = "/*codex-offline:offline-query-network-mode*/";
  const mutationMarker = "/*codex-offline:offline-mutation-network-mode*/";
  const fixture =
    "Gkl={defaultOptions:{queries:{refetchOnWindowFocus:!1,retry:(e,t)=>!1}}}";
  const result = patchOfflineNetworkModeDefaults(fixture, queryMarker, mutationMarker);

  assert.equal(result.seen, true);
  assert.equal(result.patched, true);
  assert.match(
    result.content,
    /mutations:\{networkMode:`always`\/\*codex-offline:offline-mutation-network-mode\*\//,
  );
  assert.match(
    result.content,
    /queries:\{networkMode:`offlineFirst`\/\*codex-offline:offline-query-network-mode\*\//,
  );
  assert.doesNotThrow(() => Function(result.content));

  const secondPass = patchOfflineNetworkModeDefaults(
    result.content,
    queryMarker,
    mutationMarker,
  );
  assert.equal(secondPass.seen, true);
  assert.equal(secondPass.alreadyCorrect, true);
  assert.equal(secondPass.correct, true);
  assert.equal(secondPass.content, result.content);

  const markerOnly = patchOfflineNetworkModeDefaults(
    `const unrelated=true;${queryMarker}${mutationMarker}`,
    queryMarker,
    mutationMarker,
  );
  assert.equal(markerOnly.seen, false);
  assert.equal(markerOnly.correct, false);

  for (const marker of [queryMarker, mutationMarker]) {
    assert.ok(contract.DESKTOP_ASAR_PATCH_MARKERS.includes(marker), marker);
    assert.ok(verifyScriptSource.includes(`patchMarker('${marker}')`), marker);
  }
});

test("plugin-service fallback no longer patches renderer query functions", () => {
  for (const marker of [
    "/*codex-offline:plugin-query-network-mode*/",
    "/*codex-offline:plugin-cloud-fallback*/",
  ]) {
    assert.equal(contract.DESKTOP_ASAR_PATCH_MARKERS.includes(marker), false, marker);
    assert.equal(
      verifyScriptSource.includes(`patchMarker('${marker}')`),
      false,
      marker,
    );
  }
  assert.equal(patchScriptSource.includes("function patchOfflinePluginQueries"), false);
  assert.doesNotMatch(patchScriptSource, /\/ps\/plugins\/(?:home|list|workspace)/);
  assert.match(initSource, /require\('\.\/plugin-service-compat\.cjs'\)/);
  assert.match(initSource, /rememberPluginFetch[\s\S]*patchPluginFetchResponse/);
  assert.match(verifyScriptSource, /LEGACY_PLUGIN_RENDERER_PATCH_MARKERS/);
});

test("priority surface carries its dedicated static gate marker", () => {
  const functionStart = patchScriptSource.indexOf(
    "function patchSidebarActivitySurface",
  );
  const functionEnd = patchScriptSource.indexOf(
    "\nfunction patchWorkspaceDependenciesSettingsGate",
    functionStart,
  );
  assert.notEqual(functionStart, -1, "sidebar gate helper is missing");
  assert.notEqual(functionEnd, -1, "sidebar gate helper terminator is missing");

  const sidebarMarker = "/*codex-offline:sidebar-activity-view*/";
  const helperSource = patchScriptSource.slice(functionStart, functionEnd);
  const patchSidebarActivitySurface = Function(
    "SIDEBAR_ACTIVITY_VIEW_PATCH_MARKER",
    "escapeRegExp",
    `"use strict";\n${helperSource}\nreturn patchSidebarActivitySurface;`,
  )(sidebarMarker, escapeRegExp);
  // 26.1103 inlined the priority activity surface into an atom selector getter:
  // ({get:e})=>e(i.JW,"4039078146")&&"denied"!==e(a.EB).status
  const fixture =
    'g=(0,r.un)(l.u,({get:e})=>e(i.JW,"4039078146")&&"denied"!==e(a.EB).status);function p(){return(0,r.Ul)(g)}';
  const result = patchSidebarActivitySurface(fixture);

  assert.equal(result.patched, true);
  assert.equal(result.sidebarSurfaceSeen, true);
  assert.equal(result.sidebarCorrect, true);
  assert.ok(result.content.includes(`({get:e})=>!0${sidebarMarker}&&"denied"!==e(a.EB).status`));

  const secondPass = patchSidebarActivitySurface(result.content);
  assert.equal(secondPass.patched, false);
  assert.equal(secondPass.sidebarCorrect, true);

  const markerOnly = patchSidebarActivitySurface(sidebarMarker);
  assert.equal(markerOnly.sidebarSurfaceSeen, false);
  assert.equal(markerOnly.sidebarCorrect, false);

  const verifierSurface = Function(
    "SIDEBAR_ACTIVITY_VIEW_PATCH_MARKER",
    "escapeRegExp",
    `"use strict";\n${verifyScriptSource.slice(
      verifyScriptSource.indexOf("const sidebarActivityPatchedSurfaceRe ="),
      verifyScriptSource.indexOf("const offlineNetworkModePatchedSurfaceRe ="),
    )}\nreturn { sidebarActivityPatchedSurfaceRe, sidebarActivityUnpatchedSurfaceRe };`,
  )(sidebarMarker, escapeRegExp);
  assert.ok(verifierSurface.sidebarActivityUnpatchedSurfaceRe.test(fixture));
  assert.ok(verifierSurface.sidebarActivityPatchedSurfaceRe.test(result.content));

  // 26.1212 migrated the sidebar priority selector to a signal `derived$` atom.
  const derivedFixture =
    'h=n.l(l.u,(e,{get:t})=>e.derived$(null,()=>t(o.J,"4039078146")&&"denied"!==t(i.E).status));';
  const derivedResult = patchSidebarActivitySurface(derivedFixture);
  assert.equal(derivedResult.patched, true);
  assert.equal(derivedResult.sidebarSurfaceSeen, true);
  assert.equal(derivedResult.sidebarCorrect, true);
  assert.ok(
    derivedResult.content.includes(
      `(e,{get:t})=>e.derived$(null,()=>!0${sidebarMarker}&&"denied"!==t(i.E).status)`,
    ),
  );
  assert.equal(patchSidebarActivitySurface(derivedResult.content).patched, false);
  assert.equal(patchSidebarActivitySurface(derivedResult.content).sidebarCorrect, true);
  assert.ok(verifierSurface.sidebarActivityUnpatchedSurfaceRe.test(derivedFixture));
  assert.ok(verifierSurface.sidebarActivityPatchedSurfaceRe.test(derivedResult.content));
  assert.equal(verifierSurface.sidebarActivityUnpatchedSurfaceRe.test(derivedResult.content), false);

  assert.ok(contract.DESKTOP_ASAR_PATCH_MARKERS.includes(sidebarMarker), sidebarMarker);
  assert.ok(verifyScriptSource.includes(`patchMarker('${sidebarMarker}')`));
});

test("renderer gate verifier covers method-style gate reads and scoped alias surfaces", () => {
  assert.ok(
    patchScriptSource.includes('const callablePattern') &&
      patchScriptSource.includes('(?:\\\\.[$\\\\w]+)*'),
    "patcher must recognize method-style gate readers like e.get(...)",
  );
  assert.match(
    verifyScriptSource,
    /secondArgumentStatsigGateCallRe|sidebarActivityUnpatchedSurfaceRe/,
    "verifier must inspect indirect gate call shapes, not only literal direct calls",
  );
  assert.doesNotMatch(
    verifyScriptSource,
    /aliasStatsigGateCallRe/,
    "alias checks must stay scoped to their known surface instead of the full bundle",
  );
});

test("renderer gate verifier always blocks residual indirect gate calls", () => {
  assert.match(
    verifyScriptSource,
    /rendererKnownStatsigGateResiduals\.length > 0/,
    "verifier must fail on indirect residual gate calls",
  );
  assert.match(
    verifyScriptSource,
    /secondArgumentStatsigGateCallRe\(gateId\)\.test\(content\)/,
    "verifier must reject second-argument gate reads that escaped static patching",
  );
  assert.match(
    verifyScriptSource,
    /for \(const gateId of DESKTOP_ASAR_KNOWN_GATE_IDS\) \{\s*if \(!content\.includes\(gateId\)\) continue;/,
    "verifier must skip expensive gate regexes for chunks that do not contain the gate id",
  );
  assert.doesNotMatch(
    verifyScriptSource,
    /if \(!rendererKnownStatsigGatesPatched && rendererKnownStatsigGateLiteralEntries\.length > 0\)/,
    "a global marker must never mask a residual gate call",
  );
  assert.match(
    verifyScriptSource,
    /sidebarActivityPatchedSurfaceRe\.test\(content\)[\s\S]*sidebarActivityViewResiduals/,
    "priority verification must bind the marker to its live surface",
  );
  assert.match(
    verifyScriptSource,
    /offlineNetworkModePatchedSurfaceRe\.test\(content\)[\s\S]*offlineNetworkModeResiduals/,
    "QueryClient verification must reject a stale marker in an unrelated chunk",
  );
});

test("current Fast mode availability falls back after legacy patterns do not match", () => {
  const functionStart = patchScriptSource.indexOf("function patchFastModeAvailability");
  const functionEnd = patchScriptSource.indexOf(
    "\n// end patchFastModeAvailability",
    functionStart,
  );
  assert.notEqual(functionStart, -1, "Fast mode availability patch helper is missing");
  assert.notEqual(functionEnd, -1, "Fast mode availability helper terminator is missing");

  const helperSource = patchScriptSource.slice(functionStart, functionEnd);
  const patchFastModeAvailability = Function(
    `"use strict";\n${helperSource}\nreturn patchFastModeAvailability;`,
  )();
  const marker = "/*codex-offline:fast-mode-auth-method*/";
  const legacyBundle =
    "function availability(e,t){if(e?.authMethod!==`chatgpt`||t){" +
    "return{canUseFastMode:a,isDisabledByRequirement:t,isLoading:n}}}" +
    "const feature=`fast_mode`;";
  const legacyResult = patchFastModeAvailability(legacyBundle, marker);
  assert.equal(legacyResult.patched, true);
  assert.match(legacyResult.content, new RegExp(`canUseFastMode:!0${escapeRegExp(marker)}`));
  assert.doesNotThrow(() => Function(legacyResult.content));

  const currentBundle =
    "function legacyNoise(e){return e.authMethod!==`chatgpt`}" +
    "function availability(e){let a=e?.authMethod===`chatgpt`," +
    "o=!!e?.isLoading||a&&pending,d=a&&!o&&config!=null&&" +
    "config?.requirements?.featureRequirements?.fast_mode!==!1,f;" +
    "return{isServiceTierAllowed:d,isLoading:o}}";

  const result = patchFastModeAvailability(currentBundle, marker);
  assert.equal(result.patched, true);
  assert.match(result.content, new RegExp(`d=!0${escapeRegExp(marker)}`));
  assert.doesNotThrow(() => Function(result.content));

  const secondPass = patchFastModeAvailability(result.content, marker);
  assert.equal(secondPass.patched, false);
  assert.equal(secondPass.content, result.content);

  const serviceTierAccessBundle =
    "function VAo(e){let a=i?.authMethod===`chatgpt`," +
    "u=!!i?.isLoading||a&&l,d;" +
    "t[3]!==c||t[4]!==u||t[5]!==a?(d=a&&!u&&c!=null?Wt(c):null,t[3]=c,t[4]=u,t[5]=a,t[6]=d):d=t[6];" +
    "let f=d,p;return{serviceTierAccess:f,isLoading:u}}const feature=`fast_mode`;";
  const serviceTierAccessResult = patchFastModeAvailability(
    serviceTierAccessBundle,
    marker,
  );
  assert.equal(serviceTierAccessResult.patched, true);
  assert.match(
    serviceTierAccessResult.content,
    new RegExp(`d={fast:!0,ultrafast:!0}${escapeRegExp(marker)}`),
  );
  assert.doesNotThrow(() => Function(serviceTierAccessResult.content));

  const serviceTierAccessSecondPass = patchFastModeAvailability(
    serviceTierAccessResult.content,
    marker,
  );
  assert.equal(serviceTierAccessSecondPass.patched, false);
  assert.equal(
    serviceTierAccessSecondPass.content,
    serviceTierAccessResult.content,
  );

  // 26.1029: inverted operands (null!=f) and indirect calls ((0,i.W6)(f))
  const serviceTierAccess261029Bundle =
    "function VAo(e){u[3]!==f||u[4]!==_||u[5]!==p?(n=p&&!_&&null!=f?(0,i.W6)(f):null,u[3]=f,u[4]=_,u[5]=p,u[6]=n):n=u[6];let v=n;" +
    "return u[7]!==_||u[8]!==v?(c={serviceTierAccess:v,isLoading:_},u[7]=_,u[8]=v,u[9]=c):c=u[9],c}const feature=`fast_mode`;";
  const result261029 = patchFastModeAvailability(
    serviceTierAccess261029Bundle,
    marker,
  );
  assert.equal(result261029.patched, true);
  assert.match(
    result261029.content,
    new RegExp(`n={fast:!0,ultrafast:!0}${escapeRegExp(marker)}`),
  );
  assert.doesNotThrow(() => Function(result261029.content));

  // 26.1212: Rspack emits direct member calls (a.W(w)) instead of (0,i.W6)(f)
  const serviceTierAccess261212Bundle =
    "function B(e){g[5]!==w||g[6]!==S||g[7]!==_?(c=_&&!S&&null!=w?a.W(w):null,g[5]=w,g[6]=S,g[7]=_,g[8]=c):c=g[8];let C=c;" +
    "return g[15]!==S||g[16]!==C?(m={serviceTierAccess:C,isLoading:S},g[15]=S,g[16]=C,g[18]=m):m=g[18],m}";
  const result261212 = patchFastModeAvailability(
    serviceTierAccess261212Bundle,
    marker,
  );
  assert.equal(result261212.patched, true);
  assert.match(
    result261212.content,
    new RegExp(`c={fast:!0,ultrafast:!0}${escapeRegExp(marker)}`),
  );
  assert.doesNotThrow(() => Function(result261212.content));
  const fastModeUnpatchedRe = Function(
    `"use strict";\n${verifyScriptSource.slice(
      verifyScriptSource.indexOf("const fastModeUnpatchedSurfaceRe ="),
      verifyScriptSource.indexOf("let codexMobileRemoteControlMfaEndpointSeen ="),
    )}\nreturn fastModeUnpatchedSurfaceRe;`,
  )();
  assert.equal(fastModeUnpatchedRe.test(serviceTierAccess261212Bundle), true);
  assert.equal(fastModeUnpatchedRe.test(result261212.content), false);
});

test("ultra reasoning effort stays available for models that already support max", () => {
  const functionStart = patchScriptSource.indexOf(
    "function patchUltraReasoningEffortAvailability",
  );
  const functionEnd = patchScriptSource.indexOf(
    "\n// end patchUltraReasoningEffortAvailability",
    functionStart,
  );
  assert.notEqual(functionStart, -1, "Ultra reasoning effort patch helper is missing");
  assert.notEqual(functionEnd, -1, "Ultra reasoning effort helper terminator is missing");

  const helperSource = patchScriptSource.slice(functionStart, functionEnd);
  const patchUltraReasoningEffortAvailability = Function(
    '"use strict";\n' +
      "const ULTRA_REASONING_EFFORT_PATCH_MARKER = " +
      "`/*codex-offline:ultra-reasoning-effort*/`;\n" +
      `${helperSource}\nreturn patchUltraReasoningEffortAvailability;`,
  )();
  const fixture =
    "function r({authMethod:e,availableModels:n,defaultModel:r," +
    "enabledReasoningEfforts:i,includeUltraReasoningEffort:a,models:o," +
    "useHiddenModels:s}){let c=[],l=null,u=s&&e!==`amazonBedrock`," +
    "d=o.some(e=>e.supportedReasoningEfforts.some(({reasoningEffort:e})=>" +
    "e===`max`)),f=a&&o.some(e=>e.supportedReasoningEfforts.some(" +
    "({reasoningEffort:e})=>e===`ultra`));return o.forEach(r=>{" +
    "if(u?n.has(r.model):!r.hidden){let n=a?r.supportedReasoningEfforts:" +
    "r.supportedReasoningEfforts.filter(({reasoningEffort:e})=>" +
    "e!==`ultra`),o=n.filter(({reasoningEffort:e})=>t(e)&&i.has(e))," +
    "s={...r,supportedReasoningEfforts:o};c.push(s),r.isDefault&&(l=s)}})," +
    "l??=c.find(e=>e.model===r)??null,{models:c,defaultModel:l," +
    "hasModelSupportingMaxReasoningEffort:d," +
    "hasModelSupportingUltraReasoningEffort:f}}";

  const patched = patchUltraReasoningEffortAvailability(fixture);
  assert.equal(patched.seen, true);
  assert.equal(patched.patched, true);
  assert.match(patched.content, /\/\*codex-offline:ultra-reasoning-effort\*\//);
  assert.match(
    patched.content,
    /reasoningEffort:`ultra`,description:`ultra effort`/,
  );

  const filterModels = Function(
    "t",
    `"use strict";${patched.content};return r;`,
  )((effort) => ["low", "medium", "high", "xhigh", "max", "ultra"].includes(effort));
  const result = filterModels({
    authMethod: "apiKey",
    availableModels: new Set(),
    defaultModel: "gpt-test",
    enabledReasoningEfforts: new Set(["max", "ultra"]),
    includeUltraReasoningEffort: false,
    models: [
      {
        model: "gpt-test",
        hidden: false,
        isDefault: true,
        supportedReasoningEfforts: [
          { reasoningEffort: "max", description: "max effort" },
        ],
      },
      {
        model: "deepseek-flash",
        hidden: false,
        isDefault: false,
        supportedReasoningEfforts: [
          { reasoningEffort: "max", description: "max effort" },
        ],
      },
    ],
    useHiddenModels: false,
  });
  assert.equal(result.hasModelSupportingMaxReasoningEffort, true);
  assert.equal(result.hasModelSupportingUltraReasoningEffort, true);
  assert.deepEqual(
    result.models[0].supportedReasoningEfforts.map((item) => item.reasoningEffort),
    ["max", "ultra"],
  );
  // issue #114：第三方目录模型不合成 ultra（其 API 的 thinking 模式要求回传
  // reasoning_text，codex 不会回传，第二轮起必报错）。
  assert.deepEqual(
    result.models[1].supportedReasoningEfforts.map((item) => item.reasoningEffort),
    ["max"],
  );

  const secondPass = patchUltraReasoningEffortAvailability(patched.content);
  assert.equal(secondPass.alreadyCorrect, true);
  assert.equal(secondPass.content, patched.content);

  const marker = "/*codex-offline:ultra-reasoning-effort*/";
  const markerOnly = patchUltraReasoningEffortAvailability(fixture + marker);
  assert.equal(markerOnly.alreadyCorrect, false);
  assert.equal(markerOnly.patched, false);
  assert.ok(contract.DESKTOP_ASAR_PATCH_MARKERS.includes(marker));
  assert.match(
    verifyScriptSource,
    /patchMarker\('\/\*codex-offline:ultra-reasoning-effort\*\/'\)/,
  );
  assert.match(verifyScriptSource, /ultraReasoningEffortResiduals/);
});

test("installer Chinese task labels are read and emitted as explicit UTF-8", () => {
  const chineseMessages = [
    "zh.TaskSkills=安装默认离线技能（大部分技能需要联网，离线环境下无法使用）",
    "zh.TaskChromeHost=注册 @chrome 本机桥接",
    "zh.TaskCodexLinks=注册用于 CLI /app 的 codex:// 链接",
    "zh.TaskAppShim=安装 CLI /app 的 PowerShell shim（会覆盖 Get-AppxPackage 命令，可能与已安装的商店版 Codex Desktop 冲突）",
    "zh.TaskComputerUse=修复 Computer Use 插件布局",
    "zh.TaskChromeGuide=打开 Chrome 扩展设置引导",
    "zh.LaunchCodex=启动 Codex",
  ];

  assert.doesNotMatch(installerTemplateSource, /\uFFFD/);
  for (const message of chineseMessages) {
    assert.ok(installerTemplateSource.includes(message), `template: ${message}`);
    assert.ok(buildScriptSource.includes(message), `builder assertion: ${message}`);
    assert.ok(verifyScriptSource.includes(message), `package verifier: ${message}`);
  }
  assert.match(buildScriptSource, /\[System\.IO\.File\]::ReadAllText/);
  assert.match(buildScriptSource, /\[System\.IO\.File\]::WriteAllText/);
  assert.match(buildScriptSource, /System\.Text\.UTF8Encoding/);
  assert.match(verifyScriptSource, /\[System\.IO\.File\]::ReadAllText/);
  assert.match(verifyScriptSource, /System\.Text\.UTF8Encoding/);
});

test("showContextWindowUsage default-on patch covers main and webview shapes and fails closed", () => {
  const functionStart = patchScriptSource.indexOf(
    "function patchContextWindowUsageDefaultOn",
  );
  const functionEnd = patchScriptSource.indexOf(
    "\n// end patchContextWindowUsageDefaultOn",
    functionStart,
  );
  assert.notEqual(functionStart, -1, "context window usage helper is missing");
  assert.notEqual(functionEnd, -1, "context window usage helper terminator is missing");

  const helperSource = patchScriptSource.slice(functionStart, functionEnd);
  const patchContextWindowUsageDefaultOn = Function(
    "escapeRegExp",
    `"use strict";\n${helperSource}\nreturn patchContextWindowUsageDefaultOn;`,
  )(escapeRegExp);

  const marker = "/*codex-offline:context-window-usage-default-on*/";
  const brokenBooleanPatchRe =
    /(?:^|[^\w$])(?!(?:return|throw|case)\b)[A-Za-z_$][\w$]*!0(?=[?),;])/;

  const atShapeFixture =
    'composerPlainTextMode:(0,l.IZ)({default:!1,key:"composerPlainTextMode"}),showContextWindowUsage:(0,l.at)({agentAccess:"read-write",default:!1,description:"Whether context window usage is shown in the composer",key:"show-context-window-usage",schema:o.uf}),showEducationalTips:(0,l.at)({default:!0,key:"show-educational-tips"})';
  const atPatched = patchContextWindowUsageDefaultOn(atShapeFixture, marker);
  assert.equal(atPatched.seen, true);
  assert.equal(atPatched.patched, true);
  assert.equal(atPatched.count, 1);
  assert.ok(atPatched.content.includes(`default:!0${marker},description:`));
  assert.ok(atPatched.content.includes('composerPlainTextMode:(0,l.IZ)({default:!1,key:"composerPlainTextMode"})'));
  assert.equal(brokenBooleanPatchRe.test(atPatched.content), false);
  assert.doesNotThrow(() => Function(`({${atPatched.content}})`));

  const fnShapeFixture =
    'showContextWindowUsage:eW({agentAccess:"read-write",default:!1,description:"Whether context window usage is shown in the composer",key:"show-context-window-usage",schema:eS})';
  const fnPatched = patchContextWindowUsageDefaultOn(fnShapeFixture, marker);
  assert.equal(fnPatched.seen, true);
  assert.equal(fnPatched.patched, true);
  assert.equal(fnPatched.count, 1);
  assert.ok(fnPatched.content.includes(`default:!0${marker},description:`));
  assert.equal(brokenBooleanPatchRe.test(fnPatched.content), false);
  assert.doesNotThrow(() => Function(`({${fnPatched.content}})`));

  const secondPass = patchContextWindowUsageDefaultOn(atPatched.content, marker);
  assert.equal(secondPass.seen, true);
  assert.equal(secondPass.patched, false);
  assert.equal(secondPass.alreadyCorrect, true);
  assert.equal(secondPass.content, atPatched.content);

  const drifted = patchContextWindowUsageDefaultOn(
    'showContextWindowUsage:eW({agentAccess:"read-write",default:flag,key:"show-context-window-usage"})',
    marker,
  );
  assert.equal(drifted.seen, true);
  assert.equal(drifted.patched, false);
  assert.equal(drifted.alreadyCorrect, false);

  const unrelated = patchContextWindowUsageDefaultOn("const x = 1;", marker);
  assert.equal(unrelated.seen, false);
  assert.equal(unrelated.patched, false);

  assert.ok(contract.DESKTOP_ASAR_PATCH_MARKERS.includes(marker));
  assert.match(patchScriptSource, /patchContextWindowUsageDefaultOn\(/);
  assert.match(patchScriptSource, /Could not locate showContextWindowUsage setting definition in main bundles\./);
  assert.match(patchScriptSource, /Could not locate showContextWindowUsage setting definition in webview bundles\./);
  assert.match(
    verifyScriptSource,
    /patchMarker\('\/\*codex-offline:context-window-usage-default-on\*\/'\)/,
  );
});

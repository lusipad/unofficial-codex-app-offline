"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

const repoRoot = path.resolve(__dirname, "../..");
const initPath = path.join(repoRoot, "scripts", "desktop-patches", "init.cjs");
const patchScriptPath = path.join(repoRoot, "scripts", "patch-app-asar.mjs");
const buildScriptPath = path.join(repoRoot, "scripts", "build-offline-package.ps1");
const modelCatalogBuilderPath = path.join(repoRoot, "scripts", "build-api-model-catalog.mjs");
const modelCatalogCompatPath = path.join(
  repoRoot,
  "scripts",
  "desktop-patches",
  "model-catalog-compat.cjs",
);
const verifyScriptPath = path.join(repoRoot, "scripts", "verify-offline-package.ps1");
const modelCatalogDocPath = path.join(repoRoot, "docs", "models-api.md");
const readmePath = path.join(repoRoot, "README.md");
const capabilityContractPath = path.join(
  repoRoot,
  "web-gateway",
  "gateway",
  "src",
  "ipc",
  "codex",
  "capabilityContractData.cjs",
);
const modelConfigId = "107580212";
const clearedModelConfig = {
  available_models: [],
  use_hidden_models: false,
};

test("Statsig interception clears cached model allowlists in every response shape", () => {
  const registeredHandlers = new Map();
  let webRequestHandler;
  const electron = {
    app: { on() {} },
    ipcMain: {
      handle(channel, handler) {
        registeredHandlers.set(channel, handler);
      },
      on() {},
    },
    session: {
      defaultSession: {
        webRequest: {
          onBeforeRequest(_filter, handler) {
            webRequestHandler = handler;
          },
        },
      },
    },
    webContents: { getAllWebContents: () => [] },
  };

  const originalLoad = Module._load;
  const originalActiveMarker = process.env.CODEX_OFFLINE_PATCH_ACTIVE;
  try {
    Module._load = function (request, parent, isMain) {
      if (request === "electron") return electron;
      return originalLoad.call(this, request, parent, isMain);
    };
    delete require.cache[require.resolve(initPath)];
    require(initPath);

    electron.ipcMain.handle("shared-object-get", (_event, payload) => payload);
    const handle = registeredHandlers.get("shared-object-get");
    assert.equal(typeof handle, "function");

    const oldEntry = () => ({
      name: modelConfigId,
      rule_id: "old-rule",
      value: { available_models: ["gpt-old"], use_hidden_models: true },
    });
    const snapshot = {
      dynamic_configs: { [modelConfigId]: oldEntry() },
      dynamicConfigs: { [modelConfigId]: oldEntry() },
      configs: { [modelConfigId]: oldEntry() },
    };
    handle({}, snapshot);
    for (const key of ["dynamic_configs", "dynamicConfigs", "configs"]) {
      assert.deepEqual(snapshot[key][modelConfigId].value, clearedModelConfig);
    }

    const raw = { key: modelConfigId, value: oldEntry().value };
    handle({}, raw);
    assert.deepEqual(raw.value, clearedModelConfig);

    const wrapped = { key: modelConfigId, value: oldEntry() };
    handle({}, wrapped);
    assert.deepEqual(wrapped.value.value, clearedModelConfig);

    let redirect;
    webRequestHandler({}, (response) => {
      redirect = response.redirectURL;
    });
    const fakeResponse = JSON.parse(
      decodeURIComponent(redirect.slice(redirect.indexOf(",") + 1)),
    );
    assert.deepEqual(
      fakeResponse.dynamic_configs[modelConfigId].value,
      clearedModelConfig,
    );
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve(initPath)];
    if (originalActiveMarker === undefined) {
      delete process.env.CODEX_OFFLINE_PATCH_ACTIVE;
    } else {
      process.env.CODEX_OFFLINE_PATCH_ACTIVE = originalActiveMarker;
    }
  }
});

test("asar model-label patch replaces Custom with the existing ID formatter", () => {
  const source = fs.readFileSync(patchScriptPath, "utf8");
  const functionStart = source.indexOf("function patchModelDisplayNameFallback");
  const functionEnd = source.indexOf("\n// end patchModelDisplayNameFallback", functionStart);
  assert.notEqual(functionStart, -1, "model display-name patch helper is missing");
  assert.notEqual(functionEnd, -1, "model display-name patch helper terminator is missing");

  const helperSource = source.slice(functionStart, functionEnd);
  const patchModelDisplayNameFallback = Function(
    '"use strict";\n' +
      'const MODEL_DISPLAY_NAME_FALLBACK_PATCH_MARKER = ' +
      '`/*codex-offline:model-id-display-name-fallback*/`;\n' +
      `${helperSource}\nreturn patchModelDisplayNameFallback;`,
  )();
  const fixtures = [
    {
      source:
        "function x(e){let t=(0,C.c)(14),{model:n,displayName:r}=e,l;" +
        "if(r!=null){let a=F(r);l=a}else if(n){let a;" +
        "t[3]===Symbol.for(`react.memo_cache_sentinel`)?" +
        "(a=(0,J.jsx)(I,{id:`composer.mode.local.model.custom`," +
        "defaultMessage:`Custom`,description:`Custom model from config`})," +
        "t[3]=a):a=t[3],l=a}else l=n;return l}function y(){}",
      expected: "else if(n)l=F(n)/*codex-offline:model-id-display-name-fallback*/",
    },
    {
      source:
        "function P4(e){let t=(0,Gar.c)(16),{model:n,displayName:r," +
        "labelClassName:i}=e,u;" +
        "if(r!=null){let e=c&&!l,n;t[0]!==r||t[1]!==e?" +
        "(n=jW(r,{stripGptPrefix:e}),t[0]=r,t[1]=e,t[2]=n):n=t[2],u=n" +
        "}else if(n){let e;t[3]===Symbol.for(`react.memo_cache_sentinel`)?" +
        "(e=(0,F4.jsx)($,{id:`composer.mode.local.model.custom`," +
        "defaultMessage:`Custom`,description:`Custom model from config`})," +
        "t[3]=e):e=t[3],u=e}else u=n;return u}function y(){}",
      expected: "else if(n)u=jW(n)/*codex-offline:model-id-display-name-fallback*/",
    },
    {
      // 26.1117 dropped the descriptor's `description` field and memo-izes the
      // displayName formatter branch the same way as the Custom label branch.
      source:
        "function u(e){let t,n,r,i,u,m=(0,a.c)(14)," +
        "{model:p,displayName:f,labelClassName:h,serviceTierIconKind:g," +
        "stripGptPrefix:v}=e,_=void 0===g?null:g,w=void 0!==v&&v;" +
        "if(null!=f){let e;m[0]!==f||m[1]!==w?" +
        "(e=(0,d.K)(f,{stripGptPrefix:w}),m[0]=f,m[1]=w,m[2]=e):e=m[2],t=e}" +
        "else if(p){let e;m[3]===Symbol.for(`react.memo_cache_sentinel`)?" +
        "(e=(0,o.jsx)(s.A,{id:`composer.mode.local.model.custom`," +
        "defaultMessage:`Custom`}),m[3]=e):e=m[3],t=e}else t=p;return t}" +
        "function y(){}",
      expected: "else if(p)t=(0,d.K)(p)/*codex-offline:model-id-display-name-fallback*/",
    },
    {
      // 26.1212: Rspack emits direct member formatter call `d.K(p,{stripGptPrefix:w})`.
      source:
        "function u(e){let a,t,r,n,i,g=(0,l.c)(14)," +
        "{model:m,displayName:p,labelClassName:f,serviceTierIconKind:y," +
        "stripGptPrefix:b}=e,h=void 0===y?null:y,w=void 0!==b&&b;" +
        "if(null!=p){let e;g[0]!==p||g[1]!==w?" +
        "(e=d.K(p,{stripGptPrefix:w}),g[0]=p,g[1]=w,g[2]=e):e=g[2],a=e}" +
        'else if(m){let e;g[3]===Symbol.for("react.memo_cache_sentinel")?' +
        '(e=(0,o.jsx)(c.A,{id:"composer.mode.local.model.custom",' +
        'defaultMessage:"Custom"}),g[3]=e):e=g[3],a=e}else a=m;return a}' +
        "function y(){}",
      expected: "else if(m)a=d.K(m)/*codex-offline:model-id-display-name-fallback*/",
    },
  ];

  for (const fixture of fixtures) {
    const patched = patchModelDisplayNameFallback(fixture.source);
    assert.equal(patched.patched, true);
    assert.ok(patched.content.includes(fixture.expected));
    assert.doesNotMatch(patched.content, /defaultMessage:`Custom`/);

    const secondPass = patchModelDisplayNameFallback(patched.content);
    assert.equal(secondPass.alreadyCorrect, true);
    assert.equal(secondPass.content, patched.content);
  }

  assert.match(source, /failRequiredPatch\([\s\S]*Custom model-label fallback/);
});

test("package verification requires both model availability patches", () => {
  const marker = "/*codex-offline:model-id-display-name-fallback*/";
  const contract = require(capabilityContractPath);
  const verifier = fs.readFileSync(verifyScriptPath, "utf8");

  assert.ok(contract.DESKTOP_ASAR_PATCH_MARKERS.includes(marker));
  assert.match(verifier, /patchMarker\('\/\*codex-offline:model-id-display-name-fallback\*\/'\)/);
  assert.match(verifier, /desktopModelAvailabilityMarkers/);
  assert.match(verifier, /STATSIG_MODEL_AVAILABILITY_CONFIG = '107580212'/);
  assert.match(verifier, /result\.key === STATSIG_MODEL_AVAILABILITY_CONFIG/);
  assert.match(verifier, /patchModelListResponsePayload/);
  assert.match(verifier, /patchWireModelListResult/);
  assert.match(verifier, /STATSIG_DEFAULT_DYNAMIC_CONFIGS/);
});

test("shared model compatibility exposes Astra without exposing other hidden models", () => {
  const { ASTRA_MODEL_SLUG, patchModelListResult } = require(modelCatalogCompatPath);
  const original = {
    data: [
      { model: "gpt-hidden-other", hidden: true },
      { model: "gpt-5.6-sol", hidden: false },
    ],
    nextCursor: null,
  };

  const patched = patchModelListResult(original);
  assert.equal(patched.data[0].model, ASTRA_MODEL_SLUG);
  assert.equal(patched.data[0].displayName, "GPT-6-Astra");
  assert.equal(patched.data[0].hidden, false);
  assert.equal(
    patched.data.find((model) => model.model === "gpt-hidden-other").hidden,
    true,
  );
  assert.deepEqual(original.data.map((model) => model.model), [
    "gpt-hidden-other",
    "gpt-5.6-sol",
  ]);

  const existing = patchModelListResult({
    data: [{ model: ASTRA_MODEL_SLUG, displayName: "GPT-6-Astra", hidden: true }],
  });
  assert.equal(existing.data.length, 1);
  assert.equal(existing.data[0].hidden, false);
});

test("shared model list patch unhides gpt-6.1-sol but never synthesizes it", () => {
  const { ASTRA_MODEL_SLUG, GPT_6_1_SOL_SLUG, patchModelListResult } = require(
    modelCatalogCompatPath,
  );
  const original = {
    data: [
      { model: GPT_6_1_SOL_SLUG, displayName: "GPT-6.1 Sol", hidden: true },
      { model: "gpt-hidden-other", hidden: true },
    ],
    nextCursor: null,
  };

  const patched = patchModelListResult(original);
  assert.equal(
    patched.data.find((model) => model.model === GPT_6_1_SOL_SLUG).hidden,
    false,
  );
  assert.equal(
    patched.data.find((model) => model.model === "gpt-hidden-other").hidden,
    true,
  );
  // Gateway Astra 合成语义保持不变。
  assert.ok(patched.data.some((model) => model.model === ASTRA_MODEL_SLUG));

  // 本地目录没有 6.1 时不得向 API-key 用户合成一个后端不存在的模型。
  const without61 = patchModelListResult({ data: [{ model: "gpt-5.6-sol", hidden: false }] });
  assert.equal(
    without61.data.some((model) => model.model === GPT_6_1_SOL_SLUG),
    false,
  );
});

test("wire model list patch unhides only listed slugs and never synthesizes entries", () => {
  const { GPT_6_1_SOL_SLUG, patchWireModelListResult } = require(modelCatalogCompatPath);
  const otherHidden = { model: "gpt-hidden-other", hidden: true };
  const out = patchWireModelListResult({
    data: [{ model: GPT_6_1_SOL_SLUG, displayName: "GPT-6.1 Sol", hidden: true }, otherHidden],
    nextCursor: null,
  });
  assert.equal(out.data[0].hidden, false);
  assert.equal(out.data[1].hidden, true);
  // 桌面 wire 路径不做任何目录合成（包括 Astra）。
  assert.equal(out.data.length, 2);

  const absent = patchWireModelListResult({ data: [otherHidden] });
  assert.equal(absent.data.length, 1);

  const unchanged = patchWireModelListResult({
    data: [{ model: "gpt-5.6-sol", hidden: false }],
  });
  assert.equal(unchanged.data[0].hidden, false);

  const asArray = patchWireModelListResult([{ model: GPT_6_1_SOL_SLUG, hidden: true }]);
  assert.equal(asArray[0].hidden, false);
  assert.ok(Array.isArray(asArray));
});

function loadInitWithMockElectron(electron) {
  const originalLoad = Module._load;
  const originalActiveMarker = process.env.CODEX_OFFLINE_PATCH_ACTIVE;
  let webRequestHandler;
  const mockElectron = Object.assign(
    {
      app: { on() {} },
      ipcMain: { handle() {}, on() {} },
      session: {
        defaultSession: {
          webRequest: {
            onBeforeRequest(_filter, handler) {
              webRequestHandler = handler;
            },
          },
        },
      },
      webContents: { getAllWebContents: () => [] },
    },
    electron,
  );
  try {
    Module._load = function (request, parent, isMain) {
      if (request === "electron") return mockElectron;
      // 构建期才把 gateway 的共享契约拷到 patches/ 旁；测试直接喂真实契约，
      // 与打包后 init.cjs 看到的导出保持一致。
      if (request === "./capabilityContractData.cjs") return require(capabilityContractPath);
      return originalLoad.call(this, request, parent, isMain);
    };
    delete require.cache[require.resolve(initPath)];
    require(initPath);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve(initPath)];
    if (originalActiveMarker === undefined) {
      delete process.env.CODEX_OFFLINE_PATCH_ACTIVE;
    } else {
      process.env.CODEX_OFFLINE_PATCH_ACTIVE = originalActiveMarker;
    }
  }
  return { mockElectron, getWebRequestHandler: () => webRequestHandler };
}

test("desktop init.cjs seeds the appshots dynamic config into the fake Statsig initialize", () => {
  const { getWebRequestHandler } = loadInitWithMockElectron({});
  const handler = getWebRequestHandler();
  assert.equal(typeof handler, "function");
  let redirect;
  handler({}, (response) => {
    redirect = response.redirectURL;
  });
  const fakeResponse = JSON.parse(
    decodeURIComponent(redirect.slice(redirect.indexOf(",") + 1)),
  );
  const appshotsConfig = fakeResponse.dynamic_configs["1193530394"];
  assert.ok(appshotsConfig, "1193530394 dynamic config must be seeded");
  assert.equal(appshotsConfig.value.appshots_enabled, true);
  const i18nConfig = fakeResponse.dynamic_configs["72216192"];
  assert.ok(i18nConfig, "72216192 dynamic config must be seeded");
  assert.equal(i18nConfig.value.enable_i18n, true);
  assert.equal(i18nConfig.value.locale_source, "SYSTEM");
  // 既有 model availability 清空与默认 gate 注入不受影响。
  assert.deepEqual(fakeResponse.dynamic_configs["107580212"].value, clearedModelConfig);
  const defaults = fakeResponse.dynamic_configs["statsig_default_enable_features"];
  assert.ok(defaults && Object.keys(defaults.value).length > 0);
});

test("desktop init.cjs cancels Statsig POST initialize to achieve 0ms fail-fast offline", () => {
  const { getWebRequestHandler } = loadInitWithMockElectron({});
  const handler = getWebRequestHandler();
  assert.equal(typeof handler, "function");
  let result;
  handler({ method: "POST", url: "https://ab.chatgpt.com/v1/initialize" }, (response) => {
    result = response;
  });
  assert.deepEqual(result, { cancel: true });
});

test("desktop init.cjs cancels outbound telemetry, datadog, sentry, and updates to achieve 0ms fail-fast offline", () => {
  const { getWebRequestHandler } = loadInitWithMockElectron({});
  const handler = getWebRequestHandler();
  assert.equal(typeof handler, "function");

  const blockedUrls = [
    "https://api.oaistatsig.com/v1/initialize",
    "https://statsigcdn.openai.com/v1/download",
    "https://statsigapi.net/v1/sdk_exception",
    "https://updates.oaistatic.com/codex/app/appcast",
    "https://persistent.oaistatic.com/codex-app-prod/windows-store-update.json",
    "https://www.datadoghq-browser-agent.com/datadog-rum-v4.js",
    "https://browser-intake-datadoghq.com/api/v2/rum",
    "https://cdn.segment.com/analytics.js/v1/xxx",
    "https://api.segment.io/v1/t",
    "https://oai.ingest.sentry.io/api/123/envelope/",
  ];

  for (const url of blockedUrls) {
    let result;
    handler({ method: "POST", url }, (response) => {
      result = response;
    });
    assert.deepEqual(result, { cancel: true }, `URL should be cancelled: ${url}`);
  }
});

test("desktop init.cjs appends GPU performance switches and disables spellchecking to eliminate typing/scrolling lag", () => {
  const appendedSwitches = [];
  let spellCheckerEnabled = null;
  const mockElectron = {
    app: {
      commandLine: {
        appendSwitch(sw) {
          appendedSwitches.push(sw);
        },
      },
      on() {},
    },
    session: {
      defaultSession: {
        setSpellCheckerEnabled(val) {
          spellCheckerEnabled = val;
        },
        webRequest: {
          onBeforeRequest() {},
        },
      },
    },
  };

  loadInitWithMockElectron(mockElectron);

  assert.deepEqual(appendedSwitches, [
    "ignore-gpu-blocklist",
    "enable-gpu-rasterization",
    "enable-zero-copy",
  ]);
  assert.equal(spellCheckerEnabled, false);
});

test("desktop init.cjs forces autoConnect to false for remote WSL connections", async () => {
  const registeredHandlers = new Map();
  const mockIpc = {
    handle(channel, handler) {
      registeredHandlers.set(channel, handler);
    },
    on() {},
  };
  const { mockElectron } = loadInitWithMockElectron({ ipcMain: mockIpc });

  // 模拟主进程注册 set-remote-wsl-connections-enabled 处理器
  mockElectron.ipcMain.handle("set-remote-wsl-connections-enabled", async () => ({
    remoteWslConnections: [
      { hostId: "remote-wsl:Ubuntu-24.04", distro: "Ubuntu-24.04", autoConnect: true },
      { hostId: "remote-wsl:docker-desktop", distro: "docker-desktop", autoConnect: false },
    ],
  }));

  const wrappedHandler = registeredHandlers.get("set-remote-wsl-connections-enabled");
  assert.equal(typeof wrappedHandler, "function");
  const result = await wrappedHandler({}, {});
  assert.deepEqual(result.remoteWslConnections.map((c) => c.autoConnect), [false, false]);
});

test("desktop init.cjs unhides gpt-6.1-sol on wire model/list responses only", () => {
  let windowCreatedHandler;
  const { mockElectron } = loadInitWithMockElectron({
    app: {
      on(event, handler) {
        if (event === "browser-window-created") windowCreatedHandler = handler;
      },
    },
  });
  assert.equal(typeof windowCreatedHandler, "function");

  const sent = [];
  const fakeWc = {
    id: 1,
    send(...args) {
      sent.push(args);
    },
  };
  windowCreatedHandler({}, { webContents: fakeWc });

  const modelListPayload = {
    type: "mcp-response",
    hostId: "local",
    requestMethod: "model/list",
    message: {
      id: 7,
      result: {
        data: [
          { model: "gpt-6.1-sol", displayName: "GPT-6.1 Sol", hidden: true },
          { model: "gpt-5.6-sol", hidden: false },
        ],
        nextCursor: null,
      },
    },
  };
  fakeWc.send("codex_desktop:message-for-view", modelListPayload);
  assert.equal(modelListPayload.message.result.data[0].hidden, false);
  assert.equal(modelListPayload.message.result.data[1].hidden, false);
  assert.equal(modelListPayload.message.id, 7);

  // 其它 requestMethod 的负载不得改写（即使内容长得像模型列表）。
  const otherPayload = {
    type: "mcp-response",
    hostId: "local",
    requestMethod: "thread/list",
    message: {
      id: 8,
      result: { data: [{ model: "gpt-6.1-sol", hidden: true }] },
    },
  };
  fakeWc.send("codex_desktop:message-for-view", otherPayload);
  assert.equal(otherPayload.message.result.data[0].hidden, true);

  // 非 message-for-view 通道不动。
  const arrayPayload = [{ model: "gpt-6.1-sol", hidden: true }];
  fakeWc.send("codex_desktop:worker:git:for-view", arrayPayload);
  assert.equal(arrayPayload[0].hidden, true);
  assert.equal(sent.length, 3);
});

test("desktop init.cjs intercepts message-from-view to sanitize codex_app mcp configurations on thread/fork and prewarm", async () => {
  const registeredHandlers = new Map();
  const registeredListeners = new Map();
  const mockIpcMain = {
    handle(channel, fn) {
      registeredHandlers.set(channel, fn);
    },
    on(channel, fn) {
      registeredListeners.set(channel, fn);
    },
  };

  loadInitWithMockElectron({ ipcMain: mockIpcMain });

  // init.cjs wrapped mockIpcMain.handle and mockIpcMain.on.
  // Simulate official desktop registering its handler:
  let receivedPayloadInHandler;
  mockIpcMain.handle("codex_desktop:message-from-view", async (event, payload) => {
    receivedPayloadInHandler = payload;
    return { ok: true };
  });

  const wrappedHandle = registeredHandlers.get("codex_desktop:message-from-view");
  assert.equal(typeof wrappedHandle, "function");

  // 1. thread/fork with flat mcp_servers.codex_app without transport
  const forkPayload = {
    type: "mcp-request",
    hostId: "local",
    request: {
      id: 42,
      method: "thread/fork",
      params: {
        threadId: "parent-123",
        cwd: "C:\\Workspace",
        config: {
          model: "gpt-6-astra",
          "mcp_servers.codex_app": {
            enabled_tools: ["create_thread", "send_message_to_thread", "handoff_thread", "fork_thread"],
          },
          mcp_servers: {
            codex_app: { enabled_tools: ["fork_thread"] },
            other: { command: "tool.exe" },
          },
        },
      },
    },
  };

  await wrappedHandle({}, forkPayload);
  assert.ok(receivedPayloadInHandler);
  const cfg = receivedPayloadInHandler.request.params.config;
  assert.equal("mcp_servers.codex_app" in cfg, false, "flat mcp_servers.codex_app must be stripped");
  assert.equal("codex_app" in cfg.mcp_servers, false, "nested codex_app without transport must be stripped");
  assert.deepEqual(cfg.mcp_servers.other, { command: "tool.exe" });
  assert.equal(cfg.model, "gpt-6-astra");

  // 2. thread-prewarm-start on ipcMain.on
  let receivedPayloadInListener;
  mockIpcMain.on("codex_desktop:message-from-view", (event, payload) => {
    receivedPayloadInListener = payload;
  });

  const wrappedOn = registeredListeners.get("codex_desktop:message-from-view");
  assert.equal(typeof wrappedOn, "function");

  const prewarmPayload = {
    type: "thread-prewarm-start",
    hostId: "local",
    request: {
      id: 43,
      params: {
        config: {
          "mcp_servers.codex_app": { enabled_tools: ["fork_thread"] },
        },
      },
    },
  };

  await wrappedOn({}, prewarmPayload);
  assert.ok(receivedPayloadInListener);
  assert.equal("mcp_servers.codex_app" in receivedPayloadInListener.request.params.config, false);
});

test("desktop init.cjs intercepts child_process.spawn to sanitize codex app-server stdin on thread/fork and config overrides", async () => {
  const cp = require("child_process");
  const origSpawn = cp.spawn;

  try {
    // Mock child_process.spawn to return a fake child with a capture stdin
    let capturedWrites = [];
    let fakeChild = {
      pid: 12345,
      stdin: {
        write(chunk, encoding, callback) {
          capturedWrites.push(chunk);
          if (typeof encoding === "function") encoding();
          else if (typeof callback === "function") callback();
          return true;
        },
        end(chunk, encoding, callback) {
          if (chunk) capturedWrites.push(chunk);
          if (typeof encoding === "function") encoding();
          else if (typeof callback === "function") callback();
        },
      },
      stdout: { on() {} },
      stderr: { on() {} },
      on() {},
    };

    cp.spawn = function (cmd, args, opts) {
      return fakeChild;
    };

    // Load init.cjs which wraps cp.spawn
    loadInitWithMockElectron({});

    // Spawn app-server process
    const child = cp.spawn("codex.exe", ["-c", "features.code_mode_host=true", "app-server", "--analytics-default-enabled"]);
    assert.equal(child.pid, 12345);

    // 1. Send thread/fork request containing flat and nested invalid codex_app config
    const forkReq = {
      id: "thread/fork:01a1c2b3-59fc",
      method: "thread/fork",
      params: {
        threadId: "parent-thread-1",
        config: {
          model: "gpt-6.1-sol",
          "mcp_servers.codex_app": {
            enabled_tools: ["create_thread", "send_message_to_thread", "handoff_thread", "fork_thread"],
          },
          mcp_servers: {
            codex_app: { enabled_tools: ["fork_thread"] },
            other_tool: { command: "tool.exe" },
          },
        },
      },
    };

    child.stdin.write(JSON.stringify(forkReq) + "\n");
    assert.equal(capturedWrites.length, 1);
    const parsedFork = JSON.parse(capturedWrites[0].trim());
    assert.equal("mcp_servers.codex_app" in parsedFork.params.config, false, "flat codex_app must be stripped");
    assert.equal("codex_app" in parsedFork.params.config.mcp_servers, false, "nested codex_app without transport must be stripped");
    assert.deepEqual(parsedFork.params.config.mcp_servers.other_tool, { command: "tool.exe" });
    assert.equal(parsedFork.params.config.model, "gpt-6.1-sol");

    // 2. Pass-through non-config requests untouched
    capturedWrites.length = 0;
    const listReq = JSON.stringify({ id: 1, method: "model/list", params: {} }) + "\n";
    child.stdin.write(listReq);
    assert.equal(capturedWrites[0], listReq);

    // 3. Partial chunk writes across multiple calls
    capturedWrites.length = 0;
    const startReq = JSON.stringify({
      id: "thread/start:2",
      method: "thread/start",
      params: {
        config: {
          "mcp_servers.codex_app": { enabled_tools: ["create_thread"] },
        },
      },
    }) + "\n";
    const half = Math.floor(startReq.length / 2);
    child.stdin.write(startReq.slice(0, half));
    assert.equal(capturedWrites.length, 0, "incomplete line must be buffered");
    child.stdin.write(startReq.slice(half));
    assert.equal(capturedWrites.length, 1, "completed line must be flushed");
    const parsedStart = JSON.parse(capturedWrites[0].trim());
    assert.equal("mcp_servers.codex_app" in parsedStart.params.config, false);
  } finally {
    cp.spawn = origSpawn;
  }
});

test("models-api.json is generated as a single release artifact with Astra, GPT-5.6 and DeepSeek compatibility fields", () => {
  const buildSource = fs.readFileSync(buildScriptPath, "utf8");
  const builderSource = fs.readFileSync(modelCatalogBuilderPath, "utf8");
  const compatSource = fs.readFileSync(modelCatalogCompatPath, "utf8");
  const verifierSource = fs.readFileSync(verifyScriptPath, "utf8");
  const docSource = fs.readFileSync(modelCatalogDocPath, "utf8");
  const readmeSource = fs.readFileSync(readmePath, "utf8");

  assert.match(buildSource, /build-api-model-catalog\.mjs/);
  assert.match(buildSource, /models-api\.json/);
  assert.match(buildSource, /latestCatalogCommit/);
  assert.match(builderSource, /OPENAI_CATALOG_URL/);
  assert.match(builderSource, /OPENAI_COMMIT_CATALOG_URL/);
  assert.match(compatSource, /gpt-6-astra/);
  assert.match(builderSource, /DEEPSEEK_SETUP_URL/);
  assert.match(builderSource, /GPT_56_SLUGS/);
  assert.match(builderSource, /GPT_6_SLUGS = \["gpt-6-sol", "gpt-6-luna"\]/);
  assert.match(builderSource, /OPENAI_CUSTOM_PROVIDER_PATCH/);
  assert.match(builderSource, /deepseek-flash/);
  assert.match(builderSource, /deepseek-v4-pro/);
  assert.match(builderSource, /tool_mode: null/);
  // Capabilities are asserted per model, so a later upstream flip on one model
  // cannot be averaged away by a blanket expectation.
  assert.match(builderSource, /DEEPSEEK_EXPECTED_CAPABILITIES/);
  assert.match(builderSource, /supports_search_tool !== expected.supports_search_tool/);
  assert.match(builderSource, /web_search_tool_type !== expected.web_search_tool_type/);

  assert.match(verifierSource, /Expected exactly one models-api\.json asset/);
  assert.match(verifierSource, /API model catalog does not contain any models/);
  assert.match(verifierSource, /API model catalog has unexpected custom-provider fields for/);
  assert.match(verifierSource, /API model catalog has unexpected DeepSeek fields for/);
  assert.match(verifierSource, /gpt-6-astra/);
  // GPT-6 Sol / Luna carry the same custom-provider override as GPT-5.6.
  assert.match(verifierSource, /'gpt-5\.6-luna', 'gpt-6-sol', 'gpt-6-luna'\)\) \{/);

  assert.match(readmeSource, /models-api\.json/);
  assert.match(readmeSource, /docs\/models-api\.md/);
  assert.match(docSource, /codex\.exe --version/);
  assert.match(docSource, /deepseek-v4-flash/);
  assert.match(docSource, /退出条件/);
});

test("desktop init.cjs defaults BROWSER_USE_DISABLE_AMBIENT_NETWORK=1 without overriding explicit values", () => {
  const prev = process.env.BROWSER_USE_DISABLE_AMBIENT_NETWORK;
  try {
    delete process.env.BROWSER_USE_DISABLE_AMBIENT_NETWORK;
    loadInitWithMockElectron({});
    assert.equal(process.env.BROWSER_USE_DISABLE_AMBIENT_NETWORK, "1");

    process.env.BROWSER_USE_DISABLE_AMBIENT_NETWORK = "0";
    loadInitWithMockElectron({});
    assert.equal(process.env.BROWSER_USE_DISABLE_AMBIENT_NETWORK, "0");
  } finally {
    if (prev === undefined) {
      delete process.env.BROWSER_USE_DISABLE_AMBIENT_NETWORK;
    } else {
      process.env.BROWSER_USE_DISABLE_AMBIENT_NETWORK = prev;
    }
  }
});

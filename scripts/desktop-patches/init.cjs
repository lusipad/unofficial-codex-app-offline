/**
 * Desktop IPC Interception Module
 *
 * Loaded from the asar entry-point bootstrap snippet.  Runs in the Electron
 * main process before the app code registers its IPC handlers, so we can wrap
 * the registrations and inject feature-gate overrides at the data level
 * instead of regex-patching compiled JavaScript.
 *
 * This is the desktop counterpart of the Web Gateway's featurePatches.ts /
 * fetchIpc.ts Statsig interception layer.
 */

(function () {
  // Guard: only run in Electron main process
  var _electron;
  try { _electron = require('electron'); } catch (_e) { return; }
  if (!_electron || !_electron.ipcMain) return;

  var _capabilityContract;
  try {
    _capabilityContract = require('./capabilityContractData.cjs');
  } catch (_e) {
    _capabilityContract = null;
  }

  var ipcMain = _electron.ipcMain;
  var app = _electron.app;
  var session = _electron.session;

  // ── Hardware Acceleration & Chromium Performance Switches ───────────────
  // Force GPU hardware acceleration and zero-copy rasterization to eliminate
  // input typing lag and frame drops during chat scrolling/window resizing on
  // AMD Radeon iGPUs, virtual display drivers (Oray/GameViewer), and laptops.
  try {
    if (app && app.commandLine && typeof app.commandLine.appendSwitch === 'function') {
      app.commandLine.appendSwitch('ignore-gpu-blocklist');
      app.commandLine.appendSwitch('enable-gpu-rasterization');
      app.commandLine.appendSwitch('enable-zero-copy');
    }
  } catch (_e) { /* ignore */ }
  var _pluginServiceCompat;
  try {
    _pluginServiceCompat = require('./plugin-service-compat.cjs');
  } catch (_e) {
    _pluginServiceCompat = null;
  }
  var _modelCatalogCompat;
  try {
    _modelCatalogCompat = require('./model-catalog-compat.cjs');
  } catch (_e) {
    _modelCatalogCompat = null;
  }

  // ── Diagnostics ──────────────────────────────────────────────────────────
  // Set CODEX_OFFLINE_PATCH_DEBUG=1 to enable diagnostic logging
  var _diagEnabled;
  try { _diagEnabled = process.env.CODEX_OFFLINE_PATCH_DEBUG === '1'; } catch (_e) { _diagEnabled = false; }
  var _diagLogPath;
  if (_diagEnabled) {
    try {
      _diagLogPath = require('path').join(require('os').homedir(), '.codex', 'logs', 'codex-offline-patches.log');
      require('fs').mkdirSync(require('path').dirname(_diagLogPath), { recursive: true });
    } catch (_e) { _diagLogPath = null; }
  }

  function _diag(msg) {
    if (!_diagEnabled) return;
    try {
      if (_diagLogPath) {
        require('fs').appendFileSync(_diagLogPath,
          '[' + new Date().toISOString() + '] [codex-offline-patches] ' + msg + '\n');
      }
    } catch (_e) { /* best-effort */ }
  }

  function disableSpellchecker(targetSession) {
    try {
      var ses = targetSession || (session && session.defaultSession);
      if (ses && typeof ses.setSpellCheckerEnabled === 'function') {
        ses.setSpellCheckerEnabled(false);
        _diag('spellchecker disabled on session');
      }
    } catch (_e) {
      _diag('failed to disable spellchecker: ' + (_e && _e.message));
    }
  }

  if (!_pluginServiceCompat) {
    _diag('plugin-service compatibility core is unavailable');
  }
  if (!_modelCatalogCompat) {
    _diag('model-catalog compatibility core is unavailable');
  }

  /**
   * 恢复云端目录里被隐藏、但官方端对该账号可见的模型条目（26.928 的
   * gpt-6.1-sol，见 model-catalog-compat.cjs 头注释）。只处理桌面 wire 协议里
   * requestMethod 明确的 model/list 响应，不做任何目录合成。
   */
  function patchModelListResponsePayload(payload) {
    if (!_modelCatalogCompat || !isPlainObject(payload)) return payload;
    if (payload.type !== 'mcp-response' ||
        payload.requestMethod !== 'model/list' ||
        !isPlainObject(payload.message)) {
      return payload;
    }
    var patchedResult = _modelCatalogCompat.patchWireModelListResult(payload.message.result);
    if (patchedResult === payload.message.result) return payload;
    _diag('model/list response normalized: unhid wire-listed models');
    var nextMessage = {};
    for (var mk in payload.message) nextMessage[mk] = payload.message[mk];
    nextMessage.result = patchedResult;
    payload.message = nextMessage;
    return payload;
  }

  // Marker so other code can detect we're active
  try { process.env.CODEX_OFFLINE_PATCH_ACTIVE = '1'; } catch (_e) {}
  // Default ambient browser network requests off in offline desktop builds so
  // both Rust node_repl/cua_repl (cloud /aura/requirements, OTLP metrics) and
  // JS browser-service stay offline-safe unless the user explicitly opts in.
  try {
    if (process.env.BROWSER_USE_DISABLE_AMBIENT_NETWORK == null) {
      process.env.BROWSER_USE_DISABLE_AMBIENT_NETWORK = '1';
    }
  } catch (_e) {}

  // ═══════════════════════════════════════════════════════════════════════
  // Layer 0: Wrap webContents.send to intercept main→renderer data flow
  // ═══════════════════════════════════════════════════════════════════════
  // This catches responses to ipcRenderer.send() that flow back via
  // webContents.send() (the main→renderer direction).

  var _pendingPluginFetches = new Map();
  var PLUGIN_FETCH_TTL_MS = 5 * 60 * 1000;

  function pluginFetchKey(webContentsId, requestId) {
    return String(webContentsId) + ':' + String(requestId);
  }

  function clearPendingPluginFetch(key) {
    var pending = _pendingPluginFetches.get(key);
    if (!pending) return null;
    _pendingPluginFetches.delete(key);
    if (pending.timer) clearTimeout(pending.timer);
    return pending;
  }

  function rememberPluginFetch(event, payload) {
    if (!_pluginServiceCompat || !isPlainObject(payload)) return;
    var senderId = event && event.sender && event.sender.id;
    var requestId = payload.requestId;
    if (senderId == null || requestId == null) return;
    var key = pluginFetchKey(senderId, requestId);
    if (payload.type === 'cancel-fetch') {
      clearPendingPluginFetch(key);
      return;
    }
    if (payload.type !== 'fetch') return;
    if (!_pluginServiceCompat.matchPluginServiceRequest(payload)) return;

    clearPendingPluginFetch(key);
    var timer = setTimeout(function () {
      _pendingPluginFetches.delete(key);
    }, PLUGIN_FETCH_TTL_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    _pendingPluginFetches.set(key, {
      request: {
        requestId: String(requestId),
        method: payload.method,
        url: payload.url,
      },
      timer: timer,
    });
    _diag('plugin-service fetch tracked: ' + payload.url);
  }

  function patchPluginFetchResponse(wc, payload) {
    if (!_pluginServiceCompat || !isPlainObject(payload) ||
        payload.type !== 'fetch-response' || payload.requestId == null ||
        !wc || wc.id == null) {
      return payload;
    }
    var pending = clearPendingPluginFetch(pluginFetchKey(wc.id, payload.requestId));
    if (!pending || payload.responseType !== 'error') return payload;
    var fallback = _pluginServiceCompat.pluginServiceFallbackForError(
      pending.request,
      payload
    );
    if (!fallback) return payload;
    _diag('plugin-service transport failure degraded: ' + pending.request.url);
    return Object.assign({ type: 'fetch-response' }, fallback);
  }

  function wrapWebContentsSend(wc) {
    if (!wc || !wc.send || wc._codexOfflineWrapped) return;
    wc._codexOfflineWrapped = true;
    var _origSend = wc.send.bind(wc);
    wc.send = function (channel) {
      // Log key channels for diagnostics
      if (channel && (channel.indexOf('shared-object') >= 0 ||
                      channel.indexOf('statsig') >= 0 ||
                      channel.indexOf('desktop-features') >= 0 ||
                      channel.indexOf('electron-') >= 0)) {
        _diag('webContents.send: ' + channel + ' arg0Type=' + typeof arguments[1]);
      }
      // Attempt to inject gate overrides
      for (var i = 1; i < arguments.length; i++) {
        if (isPlainObject(arguments[i])) {
          arguments[i] = patchPluginFetchResponse(wc, arguments[i]);
          arguments[i] = patchModelListResponsePayload(arguments[i]);
          patchSharedObjectPayload(arguments[i]);
        }
      }
      return _origSend.apply(wc, arguments);
    };
  }

  // Wrap existing webContents
  try {
    var _wcModule = _electron.webContents;
    if (_wcModule && typeof _wcModule.getAllWebContents === 'function') {
      var _allWc = _wcModule.getAllWebContents();
      for (var _wi = 0; _wi < _allWc.length; _wi++) {
        wrapWebContentsSend(_allWc[_wi]);
      }
      _diag('webContents.send: wrapped ' + _allWc.length + ' existing webContents');
    }
  } catch (_e) {}

  // Wrap future BrowserWindows
  if (app && typeof app.on === 'function') {
    try {
      app.on('browser-window-created', function (_event, win) {
        if (win && win.webContents) {
          wrapWebContentsSend(win.webContents);
          _diag('webContents.send: wrapped new BrowserWindow');
          if (win.webContents.session) {
            disableSpellchecker(win.webContents.session);
          }
        }
      });
    } catch (_e) {}
  }

  // ═══════════════════════════════════════════════════════════════════════
  // Gate Override Data (synced with capabilityContractData.cjs)
  // ═══════════════════════════════════════════════════════════════════════

  var STATSIG_DEFAULT_FEATURES_CONFIG = _capabilityContract &&
    _capabilityContract.STATSIG_DEFAULT_FEATURES_CONFIG || 'statsig_default_enable_features';
  var STATSIG_MODEL_AVAILABILITY_CONFIG = '107580212';

  /** Every Statsig gate that should be unconditionally enabled offline. */
  var STATSIG_GATE_OVERRIDES = _capabilityContract &&
    _capabilityContract.STATSIG_DEFAULT_FEATURE_OVERRIDES || {};
  /** Forced desktop feature state (always-on). */
  var FORCED_DESKTOP_FEATURE_STATE = (_capabilityContract &&
    _capabilityContract.FORCED_DESKTOP_FEATURE_STATE) || {
    avatarOverlay: true,
    browserPane: true,
    computerUse: true,
    control: true,
    externalBrowserUse: true,
    externalBrowserUseAllowed: true,
    inAppBrowserUse: true,
    inAppBrowserUseAllowed: true,
  };

  // ═══════════════════════════════════════════════════════════════════════
  // Helpers
  // ═══════════════════════════════════════════════════════════════════════

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function clearedModelAvailabilityValue() {
    return { available_models: [], use_hidden_models: false };
  }

  function overwriteModelAvailabilityConfig(configs) {
    if (!isPlainObject(configs)) return false;
    var existing = configs[STATSIG_MODEL_AVAILABILITY_CONFIG];
    var nextValue = clearedModelAvailabilityValue();
    if (isPlainObject(existing) &&
        ('value' in existing || existing.name === STATSIG_MODEL_AVAILABILITY_CONFIG)) {
      if (JSON.stringify(existing.value) === JSON.stringify(nextValue)) return false;
      existing.value = nextValue;
    } else {
      configs[STATSIG_MODEL_AVAILABILITY_CONFIG] = {
        name: STATSIG_MODEL_AVAILABILITY_CONFIG,
        rule_id: 'desktop_override',
        value: nextValue,
      };
    }
    return true;
  }

  /** Deep-merge source into target. */
  function deepAssign(target, source) {
    if (!isPlainObject(target) || !isPlainObject(source)) return target;
    var keys = Object.keys(source);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (isPlainObject(source[k]) && isPlainObject(target[k])) {
        deepAssign(target[k], source[k]);
      } else {
        target[k] = source[k];
      }
    }
    return target;
  }

  /**
   * Inject gate overrides into a Statsig-like JSON structure.
   * Handles various key naming conventions (feature_gates / featureGates / gates).
   */
  function injectStatsigGatesIntoObject(obj) {
    if (!isPlainObject(obj)) return false;
    var changed = false;
    var gateKeys = Object.keys(STATSIG_GATE_OVERRIDES);

    // Patch feature_gates / featureGates / gates
    var gateContainerKeys = ['feature_gates', 'featureGates', 'gates'];
    for (var gi = 0; gi < gateContainerKeys.length; gi++) {
      var container = obj[gateContainerKeys[gi]];
      if (!isPlainObject(container)) continue;
      for (var i = 0; i < gateKeys.length; i++) {
        var gateName = gateKeys[i];
        var gateValue = STATSIG_GATE_OVERRIDES[gateName] === true;
        var existing = container[gateName];
        var next = {
          name: gateName,
          value: gateValue,
          rule_id: existing && existing.rule_id ? existing.rule_id : 'desktop_override',
          secondary_exposures: existing && Array.isArray(existing.secondary_exposures)
            ? existing.secondary_exposures : [],
        };
        if (isPlainObject(existing)) {
          Object.keys(existing).forEach(function (k) { if (!(k in next)) next[k] = existing[k]; });
        }
        next.value = gateValue;
        if (JSON.stringify(existing) !== JSON.stringify(next)) {
          container[gateName] = next;
          changed = true;
        }
      }
    }

    // Patch dynamic_configs / dynamicConfigs / configs
    var dynamicConfigDefaults = (_capabilityContract &&
      _capabilityContract.STATSIG_DEFAULT_DYNAMIC_CONFIGS) || {};
    var dynamicConfigIds = Object.keys(dynamicConfigDefaults);
    var configContainerKeys = ['dynamic_configs', 'dynamicConfigs', 'configs'];
    for (var ci = 0; ci < configContainerKeys.length; ci++) {
      var configs = obj[configContainerKeys[ci]];
      if (!isPlainObject(configs)) continue;
      var statsigConfig = configs[STATSIG_DEFAULT_FEATURES_CONFIG];
      if (!isPlainObject(statsigConfig)) {
        statsigConfig = { name: STATSIG_DEFAULT_FEATURES_CONFIG, rule_id: 'desktop_override', value: {} };
        configs[STATSIG_DEFAULT_FEATURES_CONFIG] = statsigConfig;
      }
      if (!isPlainObject(statsigConfig.value)) statsigConfig.value = {};
      for (var j = 0; j < gateKeys.length; j++) {
        var configGateValue = STATSIG_GATE_OVERRIDES[gateKeys[j]] === true;
        if (statsigConfig.value[gateKeys[j]] !== configGateValue) {
          statsigConfig.value[gateKeys[j]] = configGateValue;
          changed = true;
        }
      }
      if (overwriteModelAvailabilityConfig(configs)) changed = true;
      // Seed dynamic config defaults (26.928 appshots_enabled etc.) with the same
      // envelope shape the official Statsig SDK serves, mirroring the Web gateway.
      for (var dj = 0; dj < dynamicConfigIds.length; dj++) {
        var dcId = dynamicConfigIds[dj];
        var dcFields = isPlainObject(dynamicConfigDefaults[dcId]) ? dynamicConfigDefaults[dcId] : {};
        var dcFieldKeys = Object.keys(dcFields);
        if (dcFieldKeys.length === 0) continue;
        var dcExisting = isPlainObject(configs[dcId]) ? configs[dcId] : null;
        var dcValue = (dcExisting && isPlainObject(dcExisting.value)) ? dcExisting.value : {};
        var dcNextValue = {};
        for (var vk in dcValue) dcNextValue[vk] = dcValue[vk];
        var dcChanged = !dcExisting;
        for (var fk = 0; fk < dcFieldKeys.length; fk++) {
          if (dcNextValue[dcFieldKeys[fk]] !== dcFields[dcFieldKeys[fk]]) {
            dcNextValue[dcFieldKeys[fk]] = dcFields[dcFieldKeys[fk]];
            dcChanged = true;
          }
        }
        if (dcChanged) {
          configs[dcId] = {
            name: dcId,
            rule_id: (dcExisting && dcExisting.rule_id) ? dcExisting.rule_id : 'desktop_override',
            secondary_exposures: (dcExisting && Array.isArray(dcExisting.secondary_exposures))
              ? dcExisting.secondary_exposures : [],
            value: dcNextValue
          };
          changed = true;
        }
      }
    }

    return changed;
  }

  // ═══════════════════════════════════════════════════════════════════════
  // Layer 1: session.webRequest — Intercept Statsig HTTP requests
  // ═══════════════════════════════════════════════════════════════════════

  function buildStatsigFakeResponse() {
    var body = {
      has_updates: true,
      time: Date.now(),
      feature_gates: {},
      dynamic_configs: {},
      layer_configs: {},
      param_stores: {},
      exposures: {},
      sdk_flags: {},
    };
    injectStatsigGatesIntoObject(body);
    return body;
  }

  var OFFLINE_BLOCKED_URL_PATTERNS = [
    '*://ab.chatgpt.com/*',
    '*://*.chatgpt.com/backend-api/*',
    '*://api.oaistatsig.com/*',
    '*://statsigcdn.openai.com/*',
    '*://statsigapi.net/*',
    '*://updates.oaistatic.com/*',
    '*://persistent.oaistatic.com/codex-app-*',
    '*://*.datadoghq-browser-agent.com/*',
    '*://*.browser-intake-datadoghq.com/*',
    '*://*.datadoghq.com/*',
    '*://*.segment.com/*',
    '*://*.segment.io/*',
    '*://*.sentry.io/*',
    '*://*.oaiusercontent.com/*',
  ];

  function setupWebRequestInterceptor(targetSession) {
    try {
      var ses = targetSession || session.defaultSession;
      if (!ses) return;
      disableSpellchecker(ses);
      if (!ses.webRequest) return;

      ses.webRequest.onBeforeRequest(
        { urls: OFFLINE_BLOCKED_URL_PATTERNS },
        function (_details, callback) {
          try {
            var url = (_details && _details.url) || '';
            var method = (_details && _details.method) || 'GET';
            // Statsig GET initialize: return fake JSON response (fallback for default test cases with empty url)
            if ((!url || url.indexOf('ab.chatgpt.com') !== -1) && method === 'GET') {
              var fakeBody = JSON.stringify(buildStatsigFakeResponse());
              _diag('webRequest: intercepting Statsig initialize → data: URI (' + fakeBody.length + ' bytes)');
              callback({
                redirectURL: 'data:application/json;charset=utf-8,' + encodeURIComponent(fakeBody),
              });
              return;
            }
            // All other telemetry, statsig POST, updates, analytics -> fail fast in 0ms (ERR_BLOCKED_BY_CLIENT)
            _diag('webRequest: blocking offline network request -> ' + (url || method));
            callback({ cancel: true });
          } catch (_err) {
            _diag('webRequest: intercept error: ' + (_err && _err.message));
            callback({});
          }
        }
      );
      _diag('webRequest: interceptor registered');
    } catch (_e) { _diag('webRequest: setup failed: ' + (_e && _e.message)); }
  }

  // Register as early as possible — before app is ready
  setupWebRequestInterceptor();
  disableSpellchecker();

  if (app && typeof app.on === 'function') {
    // Re-register after session is fully initialized
    try {
      app.on('session-created', function (createdSession) {
        setupWebRequestInterceptor(createdSession);
        disableSpellchecker(createdSession);
      });
    } catch (_e) {}
  }

  // ═══════════════════════════════════════════════════════════════════════
  // Layer 2: ipcMain.handle wrapping — Intercept IPC-based Statsig & config
  // ═══════════════════════════════════════════════════════════════════════

  var _origHandle = ipcMain.handle.bind(ipcMain);

  /** Channels that carry Statsig shared-object snapshots to the renderer. */
  var STATSIG_IPC_CHANNELS = [
    'shared-object-set',
    'shared-object-subscribe',
    'codex_desktop:get-shared-object-snapshot',
    'shared-object-get',
  ];

  /** Channels that carry feature/config data. */
  var CONFIG_IPC_CHANNELS = [
    'config:read',
    'read-config',
    'read-config-for-host',
  ];

  function isStatsigChannel(channel) {
    for (var i = 0; i < STATSIG_IPC_CHANNELS.length; i++) {
      if (channel === STATSIG_IPC_CHANNELS[i]) return true;
    }
    return false;
  }

  function isConfigChannel(channel) {
    for (var i = 0; i < CONFIG_IPC_CHANNELS.length; i++) {
      if (channel === CONFIG_IPC_CHANNELS[i]) return true;
    }
    return false;
  }

  /**
   * Patch a shared-object payload to inject gate overrides.
   * Supports both { key, value } and direct snapshot objects.
   */
  function patchSharedObjectPayload(result) {
    if (!isPlainObject(result)) return result;
    var patched = false;
    // Direct Statsig snapshot object
    if (result.feature_gates || result.featureGates || result.gates ||
        result.dynamic_configs || result.dynamicConfigs || result.configs) {
      patched = injectStatsigGatesIntoObject(result);
    }
    // Remote WSL connections: prevent automatic background connection on launch in offline mode
    if (result.key === 'remote_wsl_connections') {
      var wslList = Array.isArray(result.value) ? result.value :
        (result.value && Array.isArray(result.value.connections) ? result.value.connections : null);
      if (wslList) {
        for (var w = 0; w < wslList.length; w++) {
          if (wslList[w] && typeof wslList[w] === 'object') {
            wslList[w].autoConnect = false;
          }
        }
        patched = true;
      }
    }
    if (Array.isArray(result.remote_wsl_connections)) {
      for (var rw = 0; rw < result.remote_wsl_connections.length; rw++) {
        if (result.remote_wsl_connections[rw] && typeof result.remote_wsl_connections[rw] === 'object') {
          result.remote_wsl_connections[rw].autoConnect = false;
        }
      }
      patched = true;
    }
    // Single key/value pair — inject overrides for statsig keys
    if (typeof result.key === 'string' && isPlainObject(result.value)) {
      if (result.key === STATSIG_MODEL_AVAILABILITY_CONFIG) {
        if ('value' in result.value || result.value.name === STATSIG_MODEL_AVAILABILITY_CONFIG) {
          result.value.value = clearedModelAvailabilityValue();
        } else {
          result.value = clearedModelAvailabilityValue();
        }
        patched = true;
      } else if (result.key === STATSIG_DEFAULT_FEATURES_CONFIG ||
          result.key.indexOf('statsig') === 0 ||
          result.key.indexOf('feature') === 0) {
        deepAssign(result.value, STATSIG_GATE_OVERRIDES);
        patched = true;
      }
    }
    if (patched) {
      _diag('gate overrides injected into shared-object (key=' + (result.key || 'snapshot') + ')');
    }
    return result;
  }

  function patchConfigResult(result) {
    if (!isPlainObject(result)) return result;
    // Patch config.features
    if (isPlainObject(result.config)) {
      if (!isPlainObject(result.config.features)) result.config.features = {};
      deepAssign(result.config.features, STATSIG_GATE_OVERRIDES);
      // Also merge forced desktop feature state
      deepAssign(result.config.features, FORCED_DESKTOP_FEATURE_STATE);
    }
    // Direct features object
    if (isPlainObject(result.features)) {
      deepAssign(result.features, STATSIG_GATE_OVERRIDES);
    }
    return result;
  }

  function patchMaybeAsync(result, patcher) {
    if (result && typeof result.then === 'function') {
      return result.then(function (resolved) { return patcher(resolved); });
    }
    return patcher(result);
  }

  var CONFIG_OVERRIDE_METHODS = {
    'thread/start': true,
    'thread/resume': true,
    'thread/fork': true,
    'turn/start': true,
  };

  function sanitizeMcpRequest(request, payloadType) {
    if (!request || typeof request !== 'object') return;
    var isTarget = payloadType === 'thread-prewarm-start' || CONFIG_OVERRIDE_METHODS[request.method];
    if (isTarget && request.params && typeof request.params === 'object' && request.params.config) {
      if (_capabilityContract && typeof _capabilityContract.sanitizeCodexAppMcpConfig === 'function') {
        request.params.config = _capabilityContract.sanitizeCodexAppMcpConfig(request.params.config);
      }
    }
  }

  function sanitizeViewMessagePayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    if ((payload.type === 'mcp-request' || payload.type === 'thread-prewarm-start') && payload.request) {
      sanitizeMcpRequest(payload.request, payload.type);
    }
  }

  // ── Child Process stdio hook: sanitize codex app-server JSON-RPC stdin ──
  // The official desktop communicates with `codex app-server` directly over stdio
  // spawned in the main process via child_process.spawn. Requests from Capnweb RPC
  // (like thread/fork via AppServerManager.forkConversationFromLatest) bypass
  // Electron IPC and flow straight to the spawned child process stdin.
  // We hook cp.spawn for app-server and wrap child.stdin.write to clean any
  // invalid codex_app MCP configuration before Rust deserializes it.
  try {
    var _cp = require('child_process');
    if (_cp && typeof _cp.spawn === 'function') {
      var _origSpawn = _cp.spawn;

      function sanitizeJsonRpcLine(line) {
        if (!line || line.charCodeAt(0) !== 123 /* '{' */) return line;
        if (line.indexOf('"config"') === -1) return line;
        try {
          var msg = JSON.parse(line);
          if (msg && msg.params && typeof msg.params === 'object' && msg.params.config) {
            if (_capabilityContract && typeof _capabilityContract.sanitizeCodexAppMcpConfig === 'function') {
              var sanitized = _capabilityContract.sanitizeCodexAppMcpConfig(msg.params.config);
              if (sanitized !== msg.params.config) {
                _diag('app-server stdin: sanitized codex_app config for method=' + msg.method);
                msg.params.config = sanitized;
                return JSON.stringify(msg);
              }
            }
          }
        } catch (_e) { /* ignore parse error */ }
        return line;
      }

      function wrapAppServerStdin(stdin) {
        var _origWrite = stdin.write;
        var lineBuffer = '';

        stdin.write = function (chunk, encoding, callback) {
          if (typeof encoding === 'function') {
            callback = encoding;
            encoding = undefined;
          }
          var isBuffer = Buffer.isBuffer(chunk);
          var text;
          if (typeof chunk === 'string') {
            text = chunk;
          } else if (isBuffer) {
            text = chunk.toString(encoding || 'utf8');
          } else {
            return _origWrite.apply(this, arguments);
          }

          lineBuffer += text;
          var lastNewlineIndex = lineBuffer.lastIndexOf('\n');
          if (lastNewlineIndex === -1) {
            if (typeof callback === 'function') callback();
            return true;
          }

          var completeChunk = lineBuffer.slice(0, lastNewlineIndex);
          lineBuffer = lineBuffer.slice(lastNewlineIndex + 1);

          var lines = completeChunk.split('\n');
          for (var i = 0; i < lines.length; i++) {
            var rawLine = lines[i];
            var isCr = rawLine.endsWith('\r');
            var cleanLine = isCr ? rawLine.slice(0, -1) : rawLine;
            var sanitizedLine = sanitizeJsonRpcLine(cleanLine);
            lines[i] = isCr ? sanitizedLine + '\r' : sanitizedLine;
          }

          var sanitizedText = lines.join('\n') + '\n';
          var payloadToWrite = isBuffer ? Buffer.from(sanitizedText, 'utf8') : sanitizedText;
          return _origWrite.call(this, payloadToWrite, isBuffer ? undefined : (encoding || 'utf8'), callback);
        };

        var _origEnd = stdin.end;
        stdin.end = function (chunk, encoding, callback) {
          if (typeof encoding === 'function') {
            callback = encoding;
            encoding = undefined;
          }
          if (chunk) {
            stdin.write(chunk, encoding);
          }
          if (lineBuffer.length > 0) {
            var flushed = sanitizeJsonRpcLine(lineBuffer);
            lineBuffer = '';
            _origWrite.call(this, flushed, 'utf8');
          }
          return _origEnd.call(this, callback);
        };
      }

      function isAppServerProcess(command, args) {
        if (Array.isArray(args)) {
          for (var i = 0; i < args.length; i++) {
            if (typeof args[i] === 'string' && (args[i] === 'app-server' || args[i].indexOf('app-server') !== -1)) {
              return true;
            }
          }
        }
        if (typeof command === 'string' && command.indexOf('app-server') !== -1) {
          return true;
        }
        return false;
      }

      _cp.spawn = function (command, args, options) {
        var child = _origSpawn.apply(this, arguments);
        try {
          var actualArgs = Array.isArray(args) ? args : (options && Array.isArray(options.args) ? options.args : []);
          if (isAppServerProcess(command, actualArgs) && child && child.stdin && typeof child.stdin.write === 'function') {
            _diag('app-server child process detected (pid=' + child.pid + '), wrapping stdin');
            wrapAppServerStdin(child.stdin);
          }
        } catch (_err) {
          _diag('error wrapping child process stdin: ' + (_err && _err.message));
        }
        return child;
      };

      try {
        var _nodeCp = require('node:child_process');
        if (_nodeCp && _nodeCp.spawn !== _cp.spawn) {
          _nodeCp.spawn = _cp.spawn;
        }
      } catch (_e) {}
    }
  } catch (_e) {
    _diag('child_process spawn hook unavailable: ' + (_e && _e.message));
  }

  ipcMain.handle = function (channel, listener) {
    // ── Renderer message-from-view channels: sanitize codex_app config overrides ──
    if (channel === 'codex_desktop:message-from-view' || channel === 'message-from-view') {
      _diag('ipc: wrapping message-from-view channel: ' + channel);
      return _origHandle(channel, function (_event, payload) {
        sanitizeViewMessagePayload(payload);
        return listener.apply(this, arguments);
      });
    }
    // ── Remote WSL connections: force autoConnect to false in offline mode ──
    if (channel === 'set-remote-wsl-connections-enabled') {
      _diag('ipc: wrapping WSL channel (handle): ' + channel);
      return _origHandle(channel, function (_event, payload) {
        var result = listener(_event, payload);
        return patchMaybeAsync(result, function (resolved) {
          if (Array.isArray(resolved)) {
            for (var i = 0; i < resolved.length; i++) {
              if (resolved[i] && typeof resolved[i] === 'object') resolved[i].autoConnect = false;
            }
          } else if (resolved && Array.isArray(resolved.remoteWslConnections)) {
            for (var j = 0; j < resolved.remoteWslConnections.length; j++) {
              if (resolved.remoteWslConnections[j] && typeof resolved.remoteWslConnections[j] === 'object') {
                resolved.remoteWslConnections[j].autoConnect = false;
              }
            }
          }
          return resolved;
        });
      });
    }

    // ── Statsig shared-object channels: inject gate overrides ──
    if (isStatsigChannel(channel)) {
      _diag('ipc: wrapping Statsig channel (handle): ' + channel);
      return _origHandle(channel, function (_event, payload) {
        _diag('ipc: INVOKED Statsig channel (handle): ' + channel + ' payloadType=' + typeof payload);
        var result = listener(_event, payload);
        // Patch the payload before it's stored (shared-object-set)
        if (isPlainObject(payload)) {
          patchSharedObjectPayload(payload);
        }
        // Patch the result returned to the renderer
        return patchMaybeAsync(result, patchSharedObjectPayload);
      });
    }

    // ── Config channels: inject feature flags ──
    if (isConfigChannel(channel)) {
      _diag('ipc: wrapping config channel: ' + channel);
      return _origHandle(channel, function (_event, payload) {
        var result = listener(_event, payload);
        return patchMaybeAsync(result, function (resolved) {
          var patched = patchConfigResult(resolved);
          _diag('ipc: patched config channel ' + channel + ' response');
          return patched;
        });
      });
    }

    // ── IPC handlers that throw "not implemented" in Electron builds ──
    if (channel === 'show-settings' ||
        channel === 'open-extension-settings' ||
        channel === 'open-keyboard-shortcuts') {
      _diag('ipc: overriding ' + channel + ' handler');
      return _origHandle(channel, function (_event, payload) {
        try {
          var win = _event.sender ? _event.sender.getOwnerBrowserWindow() : null;
          if (win) {
            var routeMap = {
              'show-settings': '/settings',
              'open-extension-settings': '/settings/extensions',
              'open-keyboard-shortcuts': '/settings/keyboard-shortcuts',
            };
            var route = routeMap[channel] || '/settings';
            win.loadURL('codex://codex/' + route);
            return { success: true };
          }
        } catch (_e) { /* fall through to default */ }
        return listener(_event, payload);
      });
    }

    if (channel === 'open-config-toml') {
      _diag('ipc: overriding open-config-toml handler');
      return _origHandle(channel, function (_event, payload) {
        try {
          var path = require('path');
          var os = require('os');
          var cp = require('child_process');
          var configPath = (payload && payload.path)
            ? payload.path
            : path.join(os.homedir(), '.codex', 'config.toml');
          var cmd;
          if (process.platform === 'win32') {
            cmd = 'start "" "' + configPath + '"';
          } else if (process.platform === 'darwin') {
            cmd = 'open "' + configPath + '"';
          } else {
            cmd = 'xdg-open "' + configPath + '"';
          }
          cp.exec(cmd);
          return { success: true };
        } catch (_e) {
          return { success: false, error: _e.message };
        }
      });
    }

    // ── Default: track stable fetch/fetch-response protocol surfaces ──
    if (_pluginServiceCompat) {
      return _origHandle(channel, function (_event, payload) {
        rememberPluginFetch(_event, payload);
        return listener.apply(this, arguments);
      });
    }
    return _origHandle(channel, listener);
  };

  // ═══════════════════════════════════════════════════════════════════════
  // Layer 3: ipcMain.on wrapping — Intercept event-based IPC
  // ═══════════════════════════════════════════════════════════════════════
  // Many Electron apps use ipcMain.on (send/on) rather than ipcMain.handle
  // (invoke/handle) for broadcast-style messages like shared-object updates.

  var _origOn = ipcMain.on.bind(ipcMain);

  ipcMain.on = function (channel, listener) {
    // ── Statsig shared-object channels ──
    if (isStatsigChannel(channel)) {
      _diag('ipc: wrapping Statsig channel (on): ' + channel);
      return _origOn(channel, function (_event, payload) {
        _diag('ipc: INVOKED Statsig channel (on): ' + channel + ' payloadType=' + typeof payload);
        if (isPlainObject(payload)) {
          patchSharedObjectPayload(payload);
        }
        // Intercept event.sender.send to catch the response data
        if (_event && _event.sender && typeof _event.sender.send === 'function') {
          var _origSend = _event.sender.send.bind(_event.sender);
          _event.sender.send = function (respChannel, respPayload) {
            if (isPlainObject(respPayload)) {
              _diag('ipc: intercepting event.sender.send(' + respChannel + ') keys=' + JSON.stringify(Object.keys(respPayload).slice(0, 10)));
              // Inject gate overrides into the snapshot response
              if (isPlainObject(respPayload.value) || isPlainObject(respPayload)) {
                var before = Object.keys(respPayload.value || respPayload).length;
                patchSharedObjectPayload(respPayload);
              }
            }
            return _origSend.call(_event.sender, respChannel, respPayload);
          };
        }
        listener(_event, payload);
      });
    }

    // ── Config channels ──
    if (isConfigChannel(channel)) {
      _diag('ipc: wrapping config channel (on): ' + channel);
      return _origOn(channel, function (_event, payload) {
        listener(_event, payload);
      });
    }

    // ── Renderer message-from-view channels ──
    if (channel === 'codex_desktop:message-from-view' || channel === 'message-from-view') {
      _diag('ipc: wrapping message-from-view channel (on): ' + channel);
      return _origOn(channel, function (_event, payload) {
        sanitizeViewMessagePayload(payload);
        return listener.apply(this, arguments);
      });
    }

    // ── Default: pass-through ──
    return _origOn(channel, listener);
  };
})();

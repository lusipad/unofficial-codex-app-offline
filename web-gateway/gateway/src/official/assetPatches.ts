// @ts-nocheck
export {};

/**
 * 官方 renderer chunk 的响应期运行时补丁（不落盘改官方构建产物）。
 * 所有补丁必须锚定稳定语义（协议常量、消息类型、配置键），失配时 warn 并保持原样（fail-closed），
 * 禁止放宽为跨版本宽泛替换。
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const {
  DESKTOP_GATE_DENYLIST,
  STATSIG_DEFAULT_FEATURE_OVERRIDES,
} = require("../ipc/codex/capabilityContract");

const EXPLICIT_FALSE_GATE_OVERRIDES = Object.entries(STATSIG_DEFAULT_FEATURE_OVERRIDES || {})
  .filter(([, value]) => value === false)
  .map(([key]) => String(key));
const DENIED_GATE_IDS_JSON = JSON.stringify(
  Array.from(new Set([...EXPLICIT_FALSE_GATE_OVERRIDES, ...Array.from(DESKTOP_GATE_DENYLIST || []).map(String)]))
);

/**
 * 官方资源按 immutable 缓存一年，query 是让浏览器丢弃旧 gateway 补丁版本的唯一手段；
 * 由本模块内容哈希得出，补丁一改 query 就变，不依赖人工递增。
 */
const OFFICIAL_ASSET_PATCH_QUERY =
  "codex-web-patch=" + crypto.createHash("sha256").update(fs.readFileSync(__filename)).digest("hex").slice(0, 12);

function officialAssetPatchQuery() {
  return OFFICIAL_ASSET_PATCH_QUERY;
}

/** 所有官方 JS（含 Rspack async 子目录 chunk）都可能包含相对 import，需要统一加 query，避免新旧模块图混用。 */
function shouldPatchOfficialAsset(reqPath) {
  return /^\/official\/assets\/(?:[^/]+\/)*[^/]+\.js$/.test(reqPath);
}

/** Web 环境下没有 Electron 宿主，这些宿主 services 由 gateway 侧 mock。 */
const MOCK_APP_SERVICES_OBJECT =
  "{" +
  // 26.924 起 renderer 的 HTTP 请求走宿主 httpFetch service，由 web-shell polyfill 转发到 gateway。
  "httpFetch:window.__codexWebHttpFetch," +
  "hotkeyWindowHotkeys:{" +
  "dismiss:function(){},transitionDone:function(){},setEnabled:function(){},open:function(){}" +
  "}," +
  "notifications:{" +
  "dispatchMessage:function(){},show:function(){},hide:function(){}," +
  "registerVisibleConversation:function(){return{[Symbol.dispose]:function(){}}}," +
  "importSound:function(){return Promise.resolve(null)}" +
  "}," +
  "primaryRuntime:{ensurePrimaryRuntimeInstalled:function(){return Promise.resolve()}," +
  "  getPrimaryRuntimeInstallState:function(){return Promise.resolve({state:'installed'})}}," +
  // 26.928 的 codex-micro-bridge 在首屏路由渲染后立即调用 getState/ownsPrimaryWindow/
  // updateLighting/updateAgentThreadKeys；缺任何一个都会在 AppRoutes error boundary 里
  // 炸掉整个 Web UI。getState 返回 detached（无 Micro 设备）跳过设备分支；updateLighting
  // 被调用方用 .then 链接，必须返回 Promise。
  "codexMicro:{getMicroStatus:function(){return Promise.resolve({available:false})}," +
  "getState:function(){return Promise.resolve({status:'detached'})}," +
  "ownsPrimaryWindow:function(){return Promise.resolve(!1)}," +
  "updateLighting:function(){return Promise.resolve()}," +
  "updateAgentThreadKeys:function(){return Promise.resolve()}}," +
  "projectWritableRoots:{clearRoots:function(){return Promise.resolve()}," +
  "  getWritableRoots:function(){return Promise.resolve([])}," +
  "  setWritableRoots:function(){return Promise.resolve()}," +
  "  roots:[]}," +
  "requestUserInputAutoResolution:{recordConversationActivity:function(){}," +
  "  setConversationPresented:function(){},snooze:function(){}}," +
  // 26.908 会话创建会调用宿主 threadProjectAssignments 写项目归属；Web 端经 fetch 桥读写
  // gateway global-state（read-modify-write，与桌面端共享同一份持久化状态，不整体覆盖）。
  "threadProjectAssignments:(function(){" +
  "function hostFetch(url,params){return new Promise(function(resolve){" +
  "var bridge=window.electronBridge;var id=crypto.randomUUID();" +
  "function onMsg(ev){var d=ev.data;" +
  "if(d&&d.type==='fetch-response'&&d.requestId===id){" +
  "window.removeEventListener('message',onMsg);" +
  "try{resolve(JSON.parse(d.bodyJsonString==null?'null':d.bodyJsonString));}catch(e){resolve(null);}}}" +
  "window.addEventListener('message',onMsg);" +
  "bridge.sendMessageFromView({type:'fetch',requestId:id,method:'POST',url:url,body:JSON.stringify(params)});" +
  "});}" +
  "function readValue(key){return hostFetch('vscode://codex/get-global-state',{key:key})" +
  ".then(function(r){return r&&r.value!=null?r.value:null;});}" +
  "function writeValue(key,value){return hostFetch('vscode://codex/set-global-state',{key:key,value:value});}" +
  "return{" +
  "setAssignment:function(req){" +
  "if(!req||!req.threadId)return Promise.resolve();" +
  "return readValue('thread-project-assignments').then(function(map){" +
  "if(!map||typeof map!=='object'||Array.isArray(map))map={};" +
  "map[req.threadId]=req.assignment;" +
  "return writeValue('thread-project-assignments',map);" +
  "}).catch(function(){});}," +
  "setProjectless:function(req){" +
  "if(!req||!req.threadId)return Promise.resolve();" +
  "return readValue('projectless-thread-ids').then(function(ids){" +
  "if(!Array.isArray(ids))ids=[];" +
  "var next=ids.filter(function(x){return x!==req.threadId;});" +
  "if(req.projectless)next.push(req.threadId);" +
  "return writeValue('projectless-thread-ids',next);" +
  "}).catch(function(){});}," +
  "setMembership:function(){return Promise.resolve();}," +
  "restoreMemberships:function(){return Promise.resolve();}" +
  "};})()" +
  "}";

const MOCK_APP_SERVICES = `(window.__codexWebWrapAppServices?window.__codexWebWrapAppServices(${MOCK_APP_SERVICES_OBJECT}):${MOCK_APP_SERVICES_OBJECT})`;

/** JS module graph 内的相对 import 也要带同一个 query，否则会出现同一 chunk 两份实例。 */
function patchOfficialJsModuleSpecifiers(source) {
  return source
    .replace(
      /((?:from|import)\s*(?:\(\s*)?)(["'`])(\.\.?\/[^"'`?#]+\.js)\2/g,
      (_match, prefix, quote, specifier) => `${prefix}${quote}${specifier}?${OFFICIAL_ASSET_PATCH_QUERY}${quote}`
    )
    .replace(
      /((?:from|import)\s*\(\s*)(["'`])\/assets\/([^"'`?#]+\.js)\2/g,
      (_match, prefix, quote, assetPath) => `${prefix}${quote}/official/assets/${assetPath}?${OFFICIAL_ASSET_PATCH_QUERY}${quote}`
    );
}

/** Rspack runtime 把资源 publicPath 设为 "/"；Web 端全部托管在 "/official/" 下，且动态 async JS 必须携带补丁 query。 */
function patchRspackRuntimeChunk(source) {
  if (!source.includes('.p="/"') && !source.includes(".p='/'")) return source;
  if (!source.includes(".f.miniCss") && !source.includes(".u=") && !source.includes('.j="')) {
    return source;
  }
  return source
    .replace(/(\b[A-Za-z_$][\w$]*)\.p=(["'])\/\2/g, "$1.p=$2/official/$2")
    .replace(
      /import\((["'])\.\.\/\1\+([A-Za-z_$][\w$]*)\.u\(([A-Za-z_$][\w$]*)\)\)/g,
      (_match, quote, runtimeVar, chunkVar) =>
        `import(${quote}../${quote}+${runtimeVar}.u(${chunkVar})+${quote}?${OFFICIAL_ASSET_PATCH_QUERY}${quote})`
    );
}

let hasWarnedWorkedForPatchMiss = false;

/** 恢复历史 turn 时旧 renderer 转换漏了 firstTurnWorkItemStartedAtMs，导致折叠摘要退回“上 x 条消息”。 */
function patchAppServerManagerSignalsChunk(source) {
  const alreadyPatched =
    /turnStartedAtMs:([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*)\.startedAt\),firstTurnWorkItemStartedAtMs:\1\(\2\.firstTurnWorkItemStartedAt\?\?\2\.startedAt\),finalAssistantStartedAtMs:\1\(\2\.completedAt\)/;
  if (alreadyPatched.test(source)) return source;
  const historyTurnShape =
    /(turnStartedAtMs:([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*)\.startedAt\),)(?:durationMs:[^,]+,)?(finalAssistantStartedAtMs:\2\(\3\.completedAt\),status:\3\.status)/;
  if (!historyTurnShape.test(source)) {
    if (!hasWarnedWorkedForPatchMiss) {
      hasWarnedWorkedForPatchMiss = true;
      console.warn("[gateway] app-server-manager worked-for patch skipped: current bundle shape did not match");
    }
    return source;
  }
  return source.replace(historyTurnShape, (_match, prefix, secondsToMs, turnVar, suffix) =>
    `${prefix}firstTurnWorkItemStartedAtMs:${secondsToMs}(${turnVar}.firstTurnWorkItemStartedAt??${turnVar}.startedAt),${suffix}`
  );
}

/** Settings 里能选语言不代表 i18n provider 会加载语言包；Web 端默认按系统语言启用。 */
function patchI18nDefaultsChunk(source) {
  return source
    .replaceAll(".get(`enable_i18n`,!1)", ".get(`enable_i18n`,!0)")
    .replaceAll('.get("enable_i18n",!1)', '.get("enable_i18n",!0)')
    .replaceAll(".get(`locale_source`,`IDE`)", ".get(`locale_source`,`SYSTEM`)")
    .replaceAll('.get("locale_source","IDE")', '.get("locale_source","SYSTEM")');
}

const CHECK_GATE_WRAPPER_RE =
  /checkGate\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{return this\.getFeatureGate\(\1,\2\)\.value\}/;
const CHECK_GATE_MARKER = "/*codex-offline:default-on-gate-wrapper*/";

/** 对齐桌面端：未知 renderer gate 在 Statsig checkGate 接缝默认开启，同时尊重共享 denylist 与显式 false 覆写。 */
function patchDefaultOnStatsigCheckGateChunk(source) {
  if (source.includes(CHECK_GATE_MARKER)) return source;
  const match = CHECK_GATE_WRAPPER_RE.exec(source);
  if (!match) return source;
  return source.replace(
    CHECK_GATE_WRAPPER_RE,
    `checkGate(${match[1]},${match[2]}){return ${DENIED_GATE_IDS_JSON}.includes(String(${match[1]}))?this.getFeatureGate(${match[1]},${match[2]}).value:!0${CHECK_GATE_MARKER}}`
  );
}

const GATE_ATOM_MARKER = "/*codex-offline:default-on-gate-atom*/";
const GATE_ATOM_PREDICATE_RE =
  /function ([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*)\)\{return\s*(?:\2\.details\.reason===[`"']LocalOverride[`"']|[`"']LocalOverride[`"']===\2\.details\.reason)\|\|\2\.details\.reason\?\.endsWith\([`"']:Recognized[`"']\)===!0\}/;

/** 对齐桌面端：jotai gate atom 路径对未识别的 gate 默认开启，仅放行共享 denylist 之外的本地能力。 */
function patchDefaultOnStatsigGateAtomChunk(source) {
  if (source.includes(GATE_ATOM_MARKER)) return source;
  const predicate = GATE_ATOM_PREDICATE_RE.exec(source);
  if (!predicate) return source;
  const recognized = predicate[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const id = "[A-Za-z_$][\\w$]*";
  const mountWrite = new RegExp(
    `let (${id})=(${id})\\.getFeatureGate\\((${id})\\);(${id})\\(\\1\\.value\\),(${id})\\.set\\((${id}),\\3,${recognized}\\(\\1\\)\\)`
  );
  const refreshWrite = new RegExp(
    `let (${id})=(${id})\\.getFeatureGate\\((${id})\\);(${id})\\.set\\((${id}),\\3,\\1\\.value\\),\\4\\.set\\((${id}),\\3,${recognized}\\(\\1\\)\\)`
  );
  if (!mountWrite.test(source) || !refreshWrite.test(source)) return source;
  const openValue = (gate, key) =>
    `(${gate}.value||!${predicate[1]}(${gate})&&!${DENIED_GATE_IDS_JSON}.includes(String(${key}))${GATE_ATOM_MARKER})`;
  return source
    .replace(
      mountWrite,
      (_m, gate, client, key, setValue, store, recognizedAtom) =>
        `let ${gate}=${client}.getFeatureGate(${key});${setValue}(${openValue(gate, key)}),${store}.set(${recognizedAtom},${key},${predicate[1]}(${gate}))`
    )
    .replace(
      refreshWrite,
      (_m, gate, client, key, store, valueAtom, recognizedAtom) =>
        `let ${gate}=${client}.getFeatureGate(${key});${store}.set(${valueAtom},${key},${openValue(gate, key)}),${store}.set(${recognizedAtom},${key},${predicate[1]}(${gate}))`
    );
}

let hasWarnedRpcInitPatchMiss = false;

/** 26.901 及更早版本：Web 环境下 RPC 初始化使用的 Electron MessagePort 不可用，替换为 mock services。 */
const RPC_INIT_PATTERN = /async function de\(\)\{Q=ue\(\),\$=await Q\.services\}/;
const RPC_INIT_REPLACEMENT =
  "async function de(){Q={services:Promise.resolve(" + MOCK_APP_SERVICES + ")},$=await Q.services}";

function patchRpcInitChunk(source) {
  if (RPC_INIT_PATTERN.test(source)) return source.replace(RPC_INIT_PATTERN, RPC_INIT_REPLACEMENT);
  // 26.908 起 RPC 初始化迁移到 connect-app-host chunk，rpc chunk 只剩 re-export；
  // 若这里仍出现未 mock 的 .services await，说明官方 bundle 再次漂移，需要新增匹配。
  if (/await\s+[A-Za-z_$][\w$]*\.services/.test(source) && !hasWarnedRpcInitPatchMiss) {
    hasWarnedRpcInitPatchMiss = true;
    console.warn("[gateway] rpc-init patch skipped: current bundle shape did not match");
  }
  return source;
}

let hasWarnedConnectAppHostPatchMiss = false;

/**
 * 26.908 起 renderer 通过 window.postMessage({type:`connect-app-host`}) 向 Electron 宿主换取
 * MessagePort 再 await services；Web 端无人应答会让 initializeAppHostServices 永久挂起，
 * 页面停在官方启动屏（issue #112）。26.1120 Rspack 下改用双引号和匿名函数导出，锚定协议常量
 * connect-app-host 统一替换为 mock。
 */
const CONNECT_APP_HOST_PATTERN =
  /function(?:\s+([A-Za-z_$][\w$]*))?\(([A-Za-z_$][\w$]*)?\)\{(?:if\((?:null==[A-Za-z_$][\w$.]*|[A-Za-z_$][\w$.]*==null)\)throw Error\([`"']Incompatible desktop RPC level[`"']\);)?let\{port1:([A-Za-z_$][\w$]*),port2:([A-Za-z_$][\w$]*)\}=new MessageChannel;return window\.postMessage\(\{type:[`"']connect-app-host[`"'],port:\4\},window\.location\.origin,\[\4\]\),(?:\(0,[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\)|[A-Za-z_$][\w$]*)\(\3(?:,[^)]*)?\)\}/g;

function patchConnectAppHostChunk(source) {
  const replaced = source.replace(
    CONNECT_APP_HOST_PATTERN,
    (_match, name, param) =>
      `function${name ? " " + name : ""}(${param || ""}){return{services:Promise.resolve(${MOCK_APP_SERVICES}),telemetry:Promise.resolve(void 0),onRpcBroken:function(){},dup:function(){return this},[Symbol.dispose]:function(){}}}`
  );
  if (replaced !== source) return replaced;
  if (!hasWarnedConnectAppHostPatchMiss) {
    hasWarnedConnectAppHostPatchMiss = true;
    console.warn("[gateway] connect-app-host patch skipped: current bundle shape did not match");
  }
  return source;
}

const FAST_MODE_SERVICE_TIER_ACCESS_PATTERN =
  /([A-Za-z_$][\w$]*)=([A-Za-z_$][\w$]*)&&!([A-Za-z_$][\w$]*)&&(?:([A-Za-z_$][\w$]*)!=null|null!=([A-Za-z_$][\w$]*))\?(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?|\(0,[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*\))\((?:\4|\5)\):null(?=,)/;

function patchFastModeChunk(source) {
  if (FAST_MODE_SERVICE_TIER_ACCESS_PATTERN.test(source)) {
    return source.replace(
      FAST_MODE_SERVICE_TIER_ACCESS_PATTERN,
      (_match, target) => `${target}={fast:!0,ultrafast:!0}`
    );
  }
  return source;
}

/** 对官方 chunk 做响应期 patch，不落盘改 vendor/官方构建产物。 */
function patchOfficialAsset(reqPath, data) {
  if (!shouldPatchOfficialAsset(reqPath)) return data;
  const source = data.toString("utf-8");
  const withPatchedImports = patchOfficialJsModuleSpecifiers(source);
  const withRspackRuntime = patchRspackRuntimeChunk(withPatchedImports);
  const withI18nDefaults = patchI18nDefaultsChunk(withRspackRuntime);
  const withAppServerPatch = /\/app-server-manager-signals-[^/]+\.js$/.test(reqPath)
    ? patchAppServerManagerSignalsChunk(withI18nDefaults)
    : withI18nDefaults;
  const withRpcMock = /\/rpc-[^/]+\.js$/.test(reqPath)
    ? patchRpcInitChunk(withAppServerPatch)
    : withAppServerPatch;
  // 26.917 起握手被并进 app-shared，26.1120 起拆进 Rspack async chunk，均按协议常量分派。
  const withConnectMock = withRpcMock.includes("connect-app-host")
    ? patchConnectAppHostChunk(withRpcMock)
    : withRpcMock;
  const withCheckGate = withConnectMock.includes("checkGate(")
    ? patchDefaultOnStatsigCheckGateChunk(withConnectMock)
    : withConnectMock;
  const withGateAtom = withCheckGate.includes(":Recognized")
    ? patchDefaultOnStatsigGateAtomChunk(withCheckGate)
    : withCheckGate;
  const withFastMode = patchFastModeChunk(withGateAtom);
  return Buffer.from(withFastMode, "utf-8");
}

module.exports = {
  OFFICIAL_ASSET_PATCH_QUERY,
  officialAssetPatchQuery,
  shouldPatchOfficialAsset,
  patchOfficialJsModuleSpecifiers,
  patchRspackRuntimeChunk,
  patchConnectAppHostChunk,
  patchDefaultOnStatsigCheckGateChunk,
  patchDefaultOnStatsigGateAtomChunk,
  patchRpcInitChunk,
  patchFastModeChunk,
  patchOfficialAsset,
};

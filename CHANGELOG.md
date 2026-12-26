# Changelog

## 2026-12-26

### 中文

- 修复 Chrome 浏览器扩展控制相关离线兼容与桥接问题（Issue #154）：
  1. **根因**：
     - `scripts/repair-chrome-host.ps1` 读取 `chrome/scripts/extension-ids.json` 时仅取首个 `extensionIds[0]` 写入 `allowed_origins`，遗漏其余受支持扩展 ID（如 `odlomjlbamekndcpllcnffbgeohgkmjh`），导致上游 `chrome/scripts/check-native-host-manifest.js` 校验失败（`missingExpectedOrigins`）并阻止其他扩展 ID 通道连接。
     - `scripts/patch-app-asar.mjs` 的 `patchBundledRuntimeMarketplaceFilter`（`/*codex-offline:bundled-runtime-plugins*/`）向所有 marketplace 过滤调用无条件追加 `computer-use` / `documents` / `spreadsheets` / `presentations`；当上游 Chrome 扩展状态同步检测器仅传入 `["chrome"]` 时，会误把 `computer-use` 混入，导致读取 `plugins/computer-use/scripts/extension-ids.json` 触发 `ENOENT`（`bundled_plugins_chrome_extension_sync_state_read_failed`），使扩展安装/重连状态监听失效。
     - 桌面运行时仅在 JS 侧 `browser-service*.mjs` 修补了离线默认行为，未在主进程环境默认设置 `BROWSER_USE_DISABLE_AMBIENT_NETWORK=1`，导致 Rust 侧 `node_repl` / `cua_repl` 子进程缺失该环境变量。
  2. **改动落点**：
     - `scripts/repair-chrome-host.ps1`：新增 `Get-ChromeExtensionIds` 收集去重后的全部配置扩展 ID（兼容 `extensionId`、`extensionIds` 与 `browserExtensions[].extensionIds`），将全部 `chrome-extension://<id>/` 写入 `allowed_origins` 并在 `-Check` 中完整校验，同时输出已注册扩展 ID 与当前活跃 `\\.\pipe\codex-browser-use\*` 管道诊断。
     - `scripts/patch-app-asar.mjs`：`patchBundledRuntimeMarketplaceFilter` 仅在非纯 Chrome 扩展同步子集（非全员 `chrome` / `chrome-*`）时追加离线 runtime 插件，避免污染扩展状态同步检查。
     - `scripts/desktop-patches/init.cjs`：未显式配置时默认设置 `process.env.BROWSER_USE_DISABLE_AMBIENT_NETWORK = '1'`，由上游环境透传自动进入 `node_repl` 与 `cua_repl`（允许用户显式设为 `0` 覆盖）。
     - `scripts/verify-offline-package.ps1`、`scripts/test/current-bundle-compatibility.test.cjs`、`scripts/test/model-availability-patches.test.cjs`：补充对应包校验与单元测试。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：322 项全部通过；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller` + `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1218.6710.0\build-metadata.json -RequireInstallerAsset`：全量通过（`21/52` 设置分区可见）；
     - 安装包路径：`dist/offline/codex-offline-26.1218.6710.0/codex-offline-26.1218.6710.0-setup.exe`（SHA256：`C5C98A1BB09CECD2B10BE6C1CFA2EF5EA9DFAC9FCD04703AB830741BCFDFB421`）。
  4. **未覆盖风险**：未在真实带扩展的本机 Chrome GUI 上执行交互式 `@Chrome` 会话点击路径验证；离线/API-Key 模式下若用户切换为 Work 摘要模式（`conversationDetailMode=STEPS_PROSE`），上游 `readLocalWorkBrowserAccess` 仍会拒绝本地浏览器访问（需保持默认模式）。

### English

- Fixed Chrome browser extension native-host registration, extension-sync filtering, and offline ambient-network propagation (Issue #154):
  1. **Root cause**:
     - `scripts/repair-chrome-host.ps1` only wrote `extensionIds[0]` to `allowed_origins`, omitting additional configured extension IDs (such as `odlomjlbamekndcpllcnffbgeohgkmjh`) and causing upstream `check-native-host-manifest.js` to fail with `missingExpectedOrigins`.
     - `patchBundledRuntimeMarketplaceFilter` (`/*codex-offline:bundled-runtime-plugins*/`) appended `computer-use` and Office plugins even when upstream's Chrome extension sync watcher filtered for Chrome-only subsets (`["chrome"]`), triggering `ENOENT` on `plugins/computer-use/scripts/extension-ids.json` (`bundled_plugins_chrome_extension_sync_state_read_failed`).
     - `BROWSER_USE_DISABLE_AMBIENT_NETWORK=1` was only patched in JS `browser-service*.mjs`, not defaulted in the main-process env forwarded to Rust `node_repl` / `cua_repl`.
  2. **Changes**: updated `scripts/repair-chrome-host.ps1`, `scripts/patch-app-asar.mjs`, `scripts/desktop-patches/init.cjs`, `scripts/verify-offline-package.ps1`, and added regression tests in `scripts/test/current-bundle-compatibility.test.cjs` and `scripts/test/model-availability-patches.test.cjs`.
  3. **Verification**: all 322 unit tests pass, Web Gateway builds cleanly, and `build-offline-package.ps1 -RequireInstaller` + `verify-offline-package.ps1 -RequireInstallerAsset` pass on `26.1218.6710.0` (`21/52` visible). Installer: `dist/offline/codex-offline-26.1218.6710.0/codex-offline-26.1218.6710.0-setup.exe` (SHA256: `C5C98A1BB09CECD2B10BE6C1CFA2EF5EA9DFAC9FCD04703AB830741BCFDFB421`).
  4. **Residual risk**: interactive GUI `@Chrome` session against a live Chrome profile was not executed; upstream `readLocalWorkBrowserAccess` still denies local browser access in API-key mode when `conversationDetailMode` is switched to `STEPS_PROSE`.

## 2026-12-25

### 中文

- 修复 `26.1218.6710.0` 官方包离线构建与校验失败问题（CI Run `51648812887`）：
  1. **根因**：
     - Chrome / Browser 插件的 `scripts/check-native-host-manifest.js` 移除了旧的 `readRegistryValue(output, "(Default)")` 解析路径，改为委托给同目录 `chromium-browser-diagnostics.mjs` 的 `parseWindowsNativeHostRegistryPath(output, registryKey)`，且上游已原生采用不依赖本地化显示名的 `/^.+?\s+(REG_\w+)\s+(.+)$/` 解析 `reg query /ve` 输出，导致 `patchChromeNativeHostCheck` 与包验证器失配。
     - 归档会话分页异步生成器（`webview.asar`）函数体开头新增了 `"use owl ic1:1s2";` 指令前缀，导致 `ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE` 失配。
     - Workspace Dependencies 设置门控补丁（`patchWorkspaceDependenciesSettingsGate`）写死了 Rspack 模块 ID `"eXbv"`，而 `26.1218` 将导出 `{D:"3026692602"}` 的模块 ID 哈希变更为 `BLDy`，导致组件内 gate hook 补丁失配。
     - `verify-offline-package.ps1` 的 Settings → Import 校验失配：上游将无正向 gate 的可见性判定抽为辅助对象 `nS=(em=!ne,{pending:ne,showGateways:em&&td,showImport:em&&!th})` 与 `case"import":return{visible:nS.showImport,pending:nS.pending}`，且 `external-agent-import-status` 到 kill-switch atom（`2373428540`）的字节距离从 `<600` 扩大到约 `3.7KB`。
     - 上游在 `case"voice"` 增加了 `isChatGptAuth`（`"chatgpt"` / `"chatgptAuthTokens"`）守卫，使「语音 (`voice`)」设置分区在 API Key 离线模式下改为隐藏，触发 `offline-feature-probe` 金标准断言失败。
     - 模型目录构建脚本 `scripts/build-api-model-catalog.mjs` 的 `fetchText` 缺少对 `raw.githubusercontent.com` 边缘节点间歇性 `HTTP 503 Backend.max_conn reached` 的瞬时重试。
  2. **改动落点**：
     - `scripts/patch-app-asar.mjs`：`patchChromeNativeHostCheck` 识别并严格校验上游 `parseWindowsNativeHostRegistryPath` + 同目录 `chromium-browser-diagnostics.mjs` 实现（未知结构保持 fail-closed）；`ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE` 兼容并保留可选 `"use ...";` 指令前缀；`patchWorkspaceDependenciesSettingsGate` 改为从同文件内 `3026692602` 模块导出定义动态推导 Rspack 模块 ID 与导出键，不再写死 `"eXbv"`。
     - `scripts/verify-offline-package.ps1`：新增 `Assert-LocalizedNativeHostRegistryParser` 同时接受旧版补丁 marker 与 `26.1218+` 原生 `chromium-browser-diagnostics.mjs` 解析器；同步扩展 Settings → Import 辅助对象可见性校验（仍拒绝重新引入正向 gate）并将 kill-switch 扫描窗口扩展至 `8000` 字节。
     - `scripts/repair-chrome-host.ps1`：同步插件脚本时一并复制 `scripts\chromium-browser-diagnostics.mjs`（若存在）。
     - `scripts/build-api-model-catalog.mjs`：为 `fetchText` 增加针对瞬时 `429/502/503/504` 的指数退避重试（最多 4 次，非瞬时错误立即抛出）。
     - `scripts/offline-feature-expectations.json`、`docs/baselines/offline-features.json`、`docs/offline-features.md`：移除 `voice` 的 `expectVisible` 并补充不可见原因说明，将离线功能基线 promote 至 `26.1218.6710.0`（`21/52` 设置分区可见）。
     - `scripts/test/current-bundle-compatibility.test.cjs`、`scripts/test/offline-ui-gates.test.cjs`：补充 `26.1218` 全部回归与 fail-closed 负例测试。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：319 项全部通过（含 `appServerHostRunner.test.cjs` 在真实 `26.1218.6710.0` `app-server-host.js` 上的启动与 Cap'n Web 往返）；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过，且 `patchOfficialAsset` 扫描 `26.1218.6710.0` 全部 `9449` 个 `webview.asar` chunk 零告警；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1218.6710.0` 完整离线包与安装器构建通过（0 required miss，双 `ELECTRONASAR` 哈希已更新，`models-api.json` 包含 17 个模型）；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1218.6710.0\build-metadata.json -RequireInstallerAsset`：ASAR 补丁校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）与离线功能探针（`21/52` 设置分区可见，无告警）全量通过；
     - 安装包路径：`dist/offline/codex-offline-26.1218.6710.0/codex-offline-26.1218.6710.0-setup.exe`（SHA256：`79A38E0B5F6E6E02A8B7078A364FECA1DC07DE304192010FE6303877E59C45FC`）。
  4. **未覆盖风险**：gate 报告相对 `26.1201.5006.0` 有 `71 new / 137 gone / 103 changed`，尚未按 `docs/maintenance/gate-report.md` 逐一审阅，`docs/baselines/gate-baseline.json` 未更新；可选补丁 `automation runtime cwd` 在 `26.1218` 跳过（与之前版本一致）；未在真实 GUI 中手工点击归档会话翻页、Workspace Tools 设置、Chrome Native Host 诊断或安装器升级/卸载全流程。

### English

- Fixed the offline package build and verification failures on official build `26.1218.6710.0` (CI Run `51648812887`):
  1. **Root cause**:
     - Chrome / Browser plugin `scripts/check-native-host-manifest.js` delegated `/ve` registry parsing to `chromium-browser-diagnostics.mjs`'s `parseWindowsNativeHostRegistryPath(output, registryKey)`, which already handles localized default-value labels via `/^.+?\s+(REG_\w+)\s+(.+)$/`.
     - The archived threads pagination async generator in `webview.asar` emitted an `"use owl ic1:1s2";` directive prologue at the start of the function body.
     - `patchWorkspaceDependenciesSettingsGate` hardcoded the Rspack module id `"eXbv"`, which rehashed to `"BLDy"` in `26.1218` for the `{D:"3026692602"}` export module.
     - Settings → Import extracted its graduated visibility object to `nS=(em=!ne,{pending:ne,showGateways:em&&td,showImport:em&&!th})` with `case"import":return{visible:nS.showImport,pending:nS.pending}`, and widened the gap between `external-agent-import-status` and the `2373428540` kill-switch atom to ~3.7KB.
     - Upstream added an `isChatGptAuth` guard on `case"voice"`, hiding the Voice settings section in API-key offline mode.
     - `scripts/build-api-model-catalog.mjs` lacked transient retry handling when `raw.githubusercontent.com` returned `HTTP 503 Backend.max_conn reached`.
  2. **Changes**: updated `scripts/patch-app-asar.mjs`, `scripts/verify-offline-package.ps1`, `scripts/repair-chrome-host.ps1`, and `scripts/build-api-model-catalog.mjs`; updated `scripts/offline-feature-expectations.json` and promoted `docs/baselines/offline-features.json` / `docs/offline-features.md` to `26.1218.6710.0` (`21/52` visible); added regression and fail-closed tests in `scripts/test/current-bundle-compatibility.test.cjs` and `scripts/test/offline-ui-gates.test.cjs`.
  3. **Verification**: all 319 unit tests pass, Web Gateway builds cleanly with zero `patchOfficialAsset` warnings across all `9449` chunks in `26.1218.6710.0`, and `build-offline-package.ps1 -RequireInstaller` + `verify-offline-package.ps1 -RequireInstallerAsset` pass with 0 required patch misses and zero probe warnings (`21/52` settings sections visible). Installer: `dist/offline/codex-offline-26.1218.6710.0/codex-offline-26.1218.6710.0-setup.exe` (SHA256: `79A38E0B5F6E6E02A8B7078A364FECA1DC07DE304192010FE6303877E59C45FC`).
  4. **Residual risk**: gate report shows `71 new / 137 gone / 103 changed` vs `26.1201.5006.0` (not yet audited; `docs/baselines/gate-baseline.json` unchanged); optional `automation runtime cwd` patch was skipped; manual GUI click-through for archived pagination, Workspace Tools settings, Chrome Native Host check, and installer upgrade/uninstall was not performed.

## 2026-12-19

### 中文

- 修复 `26.1215.2850.0` 官方包离线构建失败与 Web Gateway 兼容问题（CI Run `50366693406`）：
  1. **根因**：
     - 永久 Worktree 起始 ref 解析器（`worker.js`）在非字符串分支守卫中改为解构 `{commit}`（`if(null!=n){let{commit:t}=await sP(...);return{ref:t}}`），并在 `right-ahead` 比较前加入 `watchScopedGitReadGeneration` 竞态重试，导致 `patchWorktreeHeadRefResolver` 失配。
     - Browser Use 信任路径（`early-bootstrap-134`）移除了 `browserServicePath` 标识符，改为直接内联拼接 `` `${...}/scripts/browser-service.mjs` `` 并通过 `NODE_REPL_TRUSTED_CODE_PATHS` 信任，导致 `patchTrustedBrowserClientHashes` 无法识别信任路径而报错。
     - `features.js_repl` 默认配置对象被拆分为 `aH={apps:{_default:...},"features.js_repl":!1,...,web_search:"disabled"}` 与展开对象 `aV={...aH,include_permissions_instructions:!1,...}`（且 `"features.js_repl"` 到 `web_search` 超过 500 字符），导致 `NODE_REPL_FEATURE_CONFIG_CURRENT_RE` 与验证器失配。
     - Computer Use 已安装插件路径解析器在 Rspack 导出对象中改为匿名 `L:async function({codexHome:e,marketplaceName:...,marketplaces:r}){let n=process.env,...;return ...,p(i?e:null,n)}`（移除了 `env`/`pathExists` 形参），导致 `COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE` 与验证器失配。
     - 归档会话分页生成器（`webview.asar`）在 `thread/list` 请求选项中新增 `timeoutMs:3e4`，并将内联的异步 `formattedTitle` 格式化器抽离为导入辅助调用 `eT.p(e.data,r)`，导致 `ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE` 失配。
     - Web Gateway 侧：`26.1215` 的 `app-server-host.js` 在 `openRemoteManagerKernel` 初始化时新增 `E.images.register(...)` 调用，且 `readQueuedFollowUps` 要求 `StorageTarget.snapshot.queue` 为 `{revision, value}` 对象而非 `null`；官方 `webview.asar` 的 `connect-app-host` 握手新增 `Incompatible desktop RPC level` 守卫并在返回对象上调用 `telemetry.then(...)` 与 `DisposableStack`，导致 `appServerHostRunner.test.cjs` 失败与 `assetPatches.ts` 失配。
     - 上游在「设置 → 账号」中新增了 `phone` 与 `benefits` 两个需登录 ChatGPT 账号的分区，离线功能探针提示缺少说明。
  2. **改动落点**：
     - `scripts/patch-app-asar.mjs`：更新 `patchWorktreeHeadRefResolver`、`patchTrustedBrowserClientHashes`（识别 `/scripts/browser-service.mjs` + `NODE_REPL_TRUSTED_CODE_PATHS`）、`NODE_REPL_FEATURE_CONFIG_CURRENT_RE`/`PATCHED_RE`、`COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE` 与 `ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE`，保持未知结构 fail-closed。
     - `scripts/verify-offline-package.ps1`：同步更新 `NODE_REPL_FEATURE_CONFIG_CURRENT_DISABLED_RE` 与 `COMPUTER_USE_CANONICAL_RUNTIME_PATHS_PATCHED_RE`。
     - `web-gateway/gateway/src/official/appServerHostRunner.ts`：新增 `ImagesTarget`（`register()` 返回 `DisposableLease`）并挂载至 `AdmitHostTarget`；将 `StorageTarget.queue` 初始化为 `{ revision: 0, value: {} }` 并在 `commitQueue` 递增 revision。
     - `web-gateway/gateway/src/official/assetPatches.ts`：`CONNECT_APP_HOST_PATTERN` 兼容可选 `Incompatible desktop RPC level` 守卫，mock 返回值补齐 `telemetry:Promise.resolve(void 0)` 与 `[Symbol.dispose]`，验证对 `26.1215.2850.0` 全部 `webview.asar` chunk 零告警。
     - `scripts/offline-feature-expectations.json`、`docs/baselines/offline-features.json`、`docs/offline-features.md`：补充 `phone` 与 `benefits` 说明并将基线 promote 至 `26.1215.2850.0`（`22/52` 设置分区可见）。
     - `scripts/test/current-bundle-compatibility.test.cjs`、`scripts/test/trusted-browser-client-hashes.test.cjs`、`web-gateway/gateway/test/officialAssetPatches.test.cjs`：补充 `26.1215` 全部回归测试。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：317 项全部通过（含 `appServerHostRunner.test.cjs` 在 `26.1215.2850.0` 真实 `app-server-host.js` 上的启动与 Cap'n Web 往返）；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过，且 `patchOfficialAsset` 扫描 `26.1215.2850.0` 全部 9635 个已补丁 chunk 零告警；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1215.2850.0` 完整离线包与安装器构建通过（零补丁漂移，双 `ELECTRONASAR` 哈希已更新，`models-api.json` 包含 17 个模型）；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1215.2850.0\build-metadata.json -RequireInstallerAsset`：ASAR 补丁校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）与离线功能探针（`22/52` 设置分区可见，无告警）全量通过；
     - 安装包路径：`dist/offline/codex-offline-26.1215.2850.0/codex-offline-26.1215.2850.0-setup.exe`（SHA256：`28692AD967DBC4FF5C24F93E878BBBDBA23C5CE5BEC08E79A43E9E24B62C33C2`）。
  4. **未覆盖风险**：gate 报告相对 `26.1201.5006.0` 有 `87 new / 32 gone / 8 changed`，尚未按 `docs/maintenance/gate-report.md` 逐一审阅，`docs/baselines/gate-baseline.json` 未更新；未在真实 GUI 中手工点击永久 Worktree 创建、Computer Use、归档会话翻页、Web 模式浏览器交互或安装器升级/卸载全流程。

### English

- Fixed the offline package build failure and Web Gateway compatibility drifts on official build `26.1215.2850.0` (CI Run `50366693406`):
  1. **Root cause**:
     - Permanent worktree starting-ref resolver (`worker.js`) destructured `{commit}` in the non-string branch guard and added a `watchScopedGitReadGeneration` retry before the `right-ahead` comparison.
     - Browser Use trust path (`early-bootstrap-134`) inlined `` `${...}/scripts/browser-service.mjs` `` instead of naming a `browserServicePath` property while continuing to pass it via `NODE_REPL_TRUSTED_CODE_PATHS`.
     - The `features.js_repl` default config split `include_permissions_instructions:!1` into a sibling spread object (`aV={...aH,include_permissions_instructions:!1,...}`) and widened the gap to `web_search:"disabled"` past 500 chars.
     - The Computer Use installed-plugin path resolver became an anonymous Rspack export `L:async function({codexHome:e,marketplaceName:...,marketplaces:r}){let n=process.env,...;return ...,p(i?e:null,n)}` without `env`/`pathExists` parameters.
     - The archived threads pagination generator added `timeoutMs:3e4` to `thread/list` options and extracted the async `formattedTitle` mapper into an imported helper `eT.p(e.data,r)`.
     - Web Gateway: `26.1215` `app-server-host.js` added `E.images.register(...)` during `openRemoteManagerKernel` and required `StorageTarget.snapshot.queue` to be `{revision, value}` rather than `null`; `webview.asar`'s `connect-app-host` handshake added an `Incompatible desktop RPC level` guard and chained `telemetry.then(...)` / `DisposableStack` disposal on the returned host stub.
     - Upstream added two ChatGPT account-gated settings sections (`phone` and `benefits`).
  2. **Changes**: updated `scripts/patch-app-asar.mjs`, `scripts/verify-offline-package.ps1`, `web-gateway/gateway/src/official/appServerHostRunner.ts`, and `web-gateway/gateway/src/official/assetPatches.ts`; documented `phone` and `benefits` in `scripts/offline-feature-expectations.json` and promoted `docs/baselines/offline-features.json` / `docs/offline-features.md` to `26.1215.2850.0`; added regression tests in `scripts/test/` and `web-gateway/gateway/test/`.
  3. **Verification**: all 317 unit tests pass, Web Gateway builds cleanly with zero `patchOfficialAsset` warnings across `26.1215.2850.0` webview chunks, and `build-offline-package.ps1 -RequireInstaller` + `verify-offline-package.ps1 -RequireInstallerAsset` pass with zero patch drift and zero probe warnings (`22/52` settings sections visible). Installer: `dist/offline/codex-offline-26.1215.2850.0/codex-offline-26.1215.2850.0-setup.exe` (SHA256: `28692AD967DBC4FF5C24F93E878BBBDBA23C5CE5BEC08E79A43E9E24B62C33C2`).
  4. **Residual risk**: gate report shows `87 new / 32 gone / 8 changed` vs `26.1201.5006.0` (not yet audited; `docs/baselines/gate-baseline.json` unchanged); manual GUI click-through for worktree creation, Computer Use, archived pagination, Web UI browser session, and installer upgrade/uninstall was not performed.

## 2026-12-16

### 中文

- 修复 `26.1212.4238.0` 官方包离线构建失败问题（CI Run `49622089978`）：
  1. **根因**：
     - `26.1212.4238.0` 的 Rspack 渲染器产物将跨模块导出调用由间接调用 `(0,mod.fn)(...)` 改为直接成员调用 `mod.fn(...)`，且部分模块的 require 形参被压缩为非 `n` 标识符，导致 4 处静态 `webview.asar` 补丁失配：
       - Fast mode 可用性补丁（`ipV4` 模块 `c=_&&!S&&null!=w?a.W(w):null`）；
       - Computer Use `node_repl` 顶层动态工具列表补丁（`return r.p({channel:"tools",tools:[...]})`）；
       - Workspace Dependencies 设置门控补丁（`var A=t("eXbv")` + `ez.Z(A.D)`）；
       - 自定义模型显示名回退补丁（`e=d.K(p,{stripGptPrefix:w})`）。
     - 侧边栏 Activity 优先级开关从 Jotai getter `({get:e})=>...` 迁移为 signal `derived$` atom `(e,{get:t})=>e.derived$(null,()=>t(o.J,"4039078146")&&"denied"!==t(i.E).status)`，导致 `patchSidebarActivitySurface` 失配。
     - 归档会话分页生成器在 `thread/list` 请求选项中新增 `coalesce:!1`（`{priority:"background",source:"thread_list",coalesce:!1}`），导致 `patchArchivedThreadsPartialList` 失配。
     - 上游 DeepSeek 官方模型目录脚本更新了 `deepseek-flash`（启用 `tool_mode: "code_mode_only"`、`node_repl_disabled: false` 与 GPT-6 指令模板，图像输入与搜索能力保持不变），导致 `build-api-model-catalog.mjs` 的固定 SHA256 校验失败。
  2. **改动落点**：
     - `scripts/patch-app-asar.mjs`：兼容 Rspack 直接成员调用（Fast mode `serviceTierAccess`、Computer Use `node_repl` 工具校验包装并保持 `return ` 空格合法语法、Workspace Dependencies 非 `n` require 形参与直接 hook 调用、模型显示名格式化器）；`patchSidebarActivitySurface` 支持 `derived$` signal atom；`patchArchivedThreadsPartialList` 捕获并原样保留可选 `coalesce:!1` 请求选项。
     - `scripts/verify-offline-package.ps1`：同步更新 Fast mode 未补丁残留检查、顶层 `node_repl` namespace 工具包装断言与侧边栏 Activity `derived$` 断言。
     - `web-gateway/gateway/src/official/assetPatches.ts`：同步更新 `FAST_MODE_SERVICE_TIER_ACCESS_PATTERN` 支持直接成员调用（`a.W(w)`），并验证所有运行时补丁在未补丁的 `26.1212.4238.0` `webview.asar` 上均正常命中。
     - `scripts/build-api-model-catalog.mjs`：审阅上游 DeepSeek 目录变更后更新 `DEEPSEEK_CATALOG_SHA256` 至 `a152c463c488b77098baa612266ce803d39c9f83d19d25788855328fcffb5c12`。
     - `scripts/offline-feature-expectations.json`、`docs/baselines/offline-features.json`、`docs/offline-features.md`：为上游新增的 ChatGPT 账号设置分区 `trusted-access` 补充说明，并将基线 promote 至 `26.1212.4238.0`（`22/51` 个设置分区离线可见）。
     - `scripts/test/offline-ui-gates.test.cjs`、`scripts/test/current-bundle-compatibility.test.cjs`、`scripts/test/model-availability-patches.test.cjs`、`web-gateway/gateway/test/officialAssetPatches.test.cjs`：补充 `26.1212` 全部补丁与验证器回归测试。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：316 项全部通过；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1212.4238.0` 完整离线包与安装器构建通过（零补丁漂移，双 `ELECTRONASAR` 哈希已更新，`models-api.json` 包含 17 个模型）；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1212.4238.0\build-metadata.json -RequireInstallerAsset`：ASAR 补丁校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）与离线功能探针（`22/51` 设置分区可见，无告警）全量通过；
     - 安装包路径：`dist/offline/codex-offline-26.1212.4238.0/codex-offline-26.1212.4238.0-setup.exe`（SHA256：`53DB760EA06108EA0BE60C40432FEA4D43A2FF5AC458255AE50B2F2F1D7B71BE`）。
  4. **未覆盖风险**：gate 报告相对 `26.1201.5006.0` 有 `65 new / 29 gone / 0 changed`，尚未按 `docs/maintenance/gate-report.md` 逐一审阅，`docs/baselines/gate-baseline.json` 未更新；未在真实界面中手工点击 Fast mode 切换、归档会话翻页、Workspace Dependencies 设置项或安装器升级/卸载全流程。

### English

- Fixed the offline package build failure on official build `26.1212.4238.0` (CI Run `49622089978`):
  1. **Root cause**:
     - Rspack output in `26.1212.4238.0` switched cross-module calls from indirect `(0,mod.fn)(...)` to direct member calls `mod.fn(...)` (and minified module require params to identifiers other than `n`), breaking four static webview patches: Fast mode `serviceTierAccess` (`a.W(w)`), Computer Use `node_repl` dynamic tools validator (`return r.p({channel:"tools",tools:[...]})`), Workspace Dependencies gate hook (`var A=t("eXbv")` + `ez.Z(A.D)`), and custom model-label fallback (`d.K(p,{stripGptPrefix:w})`).
     - The sidebar Activity priority selector migrated from Jotai `({get:e})=>...` to a signal `derived$` atom `(e,{get:t})=>e.derived$(null,()=>t(o.J,"4039078146")&&"denied"!==t(i.E).status)`.
     - The archived threads pagination generator added `coalesce:!1` to `thread/list` request options (`{priority:"background",source:"thread_list",coalesce:!1}`).
     - Upstream DeepSeek updated `deepseek-flash` in its Codex setup script (`tool_mode: "code_mode_only"`, `node_repl_disabled: false`, GPT-6 prompt template; image/search capabilities unchanged), changing the catalog SHA256.
  2. **Changes**: updated `scripts/patch-app-asar.mjs`, `scripts/verify-offline-package.ps1`, and `web-gateway/gateway/src/official/assetPatches.ts` for all six bundle drifts; updated `DEEPSEEK_CATALOG_SHA256` in `scripts/build-api-model-catalog.mjs`; documented `trusted-access` in `scripts/offline-feature-expectations.json` and promoted `docs/baselines/offline-features.json` / `docs/offline-features.md` to `26.1212.4238.0`; added regression tests across `scripts/test/` and `web-gateway/gateway/test/`.
  3. **Verification**: all 316 unit tests pass, Web Gateway builds cleanly, `build-offline-package.ps1 -RequireInstaller` and `verify-offline-package.ps1 -RequireInstallerAsset` pass with zero patch drift and zero probe warnings (`22/51` settings sections visible). Installer: `dist/offline/codex-offline-26.1212.4238.0/codex-offline-26.1212.4238.0-setup.exe` (SHA256: `53DB760EA06108EA0BE60C40432FEA4D43A2FF5AC458255AE50B2F2F1D7B71BE`).
  4. **Residual risk**: gate report shows `65 new / 29 gone / 0 changed` vs `26.1201.5006.0` (not yet audited; `docs/baselines/gate-baseline.json` unchanged); manual UI click-through for Fast mode, archived pagination, Workspace Dependencies, and installer upgrade/uninstall was not performed.

## 2026-12-12

### 中文

- 修复 `26.1209.x` 官方包离线构建失败问题（CI Run `48853641020`，本地以当前 Store 包 `26.1209.2770.0` 复现）：
  1. **根因**：
     - 上游在主进程原生实现了 `show-settings`（`desktopApplication.showSettings` 直接把主窗口导航到 `` `/settings/${section}` ``），旧的 `"not implemented in Electron"` throw 分支不再包含 `show-settings`，导致 `patch-app-asar.mjs` 报 `REQUIRED PATCH FAILED: Could not locate the "not implemented" throw for show-settings`。
     - 渲染器动态工具构建器 `DNqo.Nz` 改为通过 app-context 校验器返回：`return(0,r.p)({channel:"tools",tools:[...]})`，导致 `COMPUTER_USE_NODE_REPL_DYNAMIC_TOOLS_TOP_LEVEL_RE` 失配（`Could not locate renderer dynamic tools list to expose Computer Use node_repl.js`）。
     - 动态工具调用处理器 `ysE7.t` 改为“返回结果”契约：`callTool()` 直接传入 `{scope,params,hostId,signal,transport,callerSource}`（不再有 `serverRequest`），处理器返回 `{contentItems,success}` 或 `null`，由调用方回包；执行权声明守卫以 `return null;` 结束，导致 node_repl 调用桥接失配。
     - 离线功能探针：「设置 → 代码审查」不再可见。上游移除了语言服务器配置为空时的内置 `latex`（texlab）默认项，本地 LSP「代码导航」标签页完全依赖 Statsig 动态配置 `codex-app-language-server-config` 下发，离线无配置；`cloud`/`app` 标签页仍需 ChatGPT 登录（`unsupported-auth`）。属上游行为变化，离线包不伪造在线配置。上游同时移除了 `cloud-settings`、`cloud-environments`、`environments` 分区。
  2. **改动落点**：
     - `scripts/patch-app-asar.mjs`：新增 `SETTINGS_NATIVE_SHOW_SETTINGS_RE`，识别上游原生 `showSettings` 实现时视为设置处理器已存在（不再打补丁，其他结构仍 fail-closed）；`COMPUTER_USE_NODE_REPL_DYNAMIC_TOOLS_TOP_LEVEL_RE` 支持捕获并原样闭合 `(0,X.p)({channel:"tools",tools:...})` 包装；新增 `COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_RETURNING_RE`，在返回式处理器中桥接 `node_repl/js` 到 app-server `mcpServer/tool/call` 并直接返回结果。
     - `scripts/verify-offline-package.ps1`：顶层 `node_repl` namespace 断言接受 app-context 校验器包装。
     - `web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs`：更新 `settings-route-map` 补丁记录证据。
     - `scripts/test/current-bundle-compatibility.test.cjs`：新增 `26.1209` 动态工具列表、返回式工具调用桥接（含执行验证与 fail-closed）及原生 `showSettings` 识别回归测试。
     - `scripts/offline-feature-expectations.json`、`docs/baselines/offline-features.json`、`docs/offline-features.md`：`code-review` 移入 `expectHidden` 并补充原因，移除上游已删除的 `cloud-settings` 期望；基线 promote 至 `26.1209.2770.0`。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：315 项全部通过；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1209.2770.0` 完整离线包与安装器构建通过；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1209.2770.0\build-metadata.json -RequireInstallerAsset`：ASAR 补丁校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）与离线功能探针（`22/50` 设置分区可见）全量通过；
     - 安装包路径：`dist/offline/codex-offline-26.1209.2770.0/codex-offline-26.1209.2770.0-setup.exe`（SHA256：`2B36CDFB9C13A10ADA7B4861D2B9CC65E264AB9B0795AAEAFD3B5E659A72B53A`）。
  4. **未覆盖风险**：gate 报告相对 `26.1201.5006.0` 有 `33 new / 25 gone`（其中 15 个新 gate 按默认放开），尚未按 `docs/maintenance/gate-report.md` 逐一审阅，`docs/baselines/gate-baseline.json` 未更新；未在真实界面中手动点击 Computer Use `node_repl` 调用与设置跳转。
- 新增 `GPT-6.3-Astra`（`gpt-6.3-astra`）并将 `models-api.json` 升级为“版本底座 + 锁定 `main` commit 按规则自动补全”机制：
  - 包内 CLI `0.177.1` 对应的 `rust-v0.177.1` 目录仍作为底座，已有模型的参数不被 `main` 覆盖；
  - `scripts/build-api-model-catalog.mjs` 解析 `openai/codex` `main` 的 40 位 commit SHA（支持 `--latest-commit` 复现），将底座缺少且满足 `visibility = "list"`、`supported_in_api = true` 与 `minimal_client_version <= codex-cli` 的新模型自动补入（当前补入 `gpt-6.3-astra`），不再为每个新模型手工维护固定指纹；对采用 `code_mode_only` + `use_responses_lite: true` 的补入模型统一应用 custom-provider 临时修正，未知工具形状仍 fail-closed；
  - `scripts/build-offline-package.ps1` 将 `modelCatalog`（含 `latestCatalogCommit`、`backfilledSlugs`、`skippedLatestSlugs`）写入 `build-metadata.json` 并在构建日志输出；
  - `scripts/verify-offline-package.ps1` 断言 `gpt-6.3-astra` 可见、API 可用且被包内 `codex.exe debug models` 成功加载；同步更新 `scripts/test/api-model-catalog.test.cjs` 与 `docs/models-api.md`。

### English

- Fixed the offline package build failure on official build `26.1209.x` (CI Run `48853641020`, reproduced locally on Store build `26.1209.2770.0`):
  1. **Root cause**: upstream implemented `show-settings` natively in the main process (`desktopApplication.showSettings`), so the old "not implemented" throw no longer lists it; the renderer dynamic tools builder now returns through the app-context validator `(0,r.p)({channel:"tools",tools:[...]})`; the dynamic tool call handler now returns the tool result (no `serverRequest`, claim guard ends with `return null;`); and Settings → Code review is hidden offline because upstream dropped the built-in `latex` language-server default, leaving the local Code Navigation tab entirely driven by the Statsig dynamic config `codex-app-language-server-config` (other tabs still require ChatGPT auth). Upstream also removed the `cloud-settings`, `cloud-environments`, and `environments` sections.
  2. **Changes**: `scripts/patch-app-asar.mjs` accepts the native `showSettings` handler, closes the captured tools-validator wrapper, and bridges `node_repl/js` in the returning handler; `scripts/verify-offline-package.ps1` accepts the wrapped top-level namespace; contract evidence updated; regression tests added; offline feature expectations/baseline moved `code-review` to hidden and dropped the removed `cloud-settings` expectation.
  3. **Residual risk**: the gate report shows `33 new / 25 gone` vs `26.1201.5006.0` (15 new gates default-on) pending the gate review; `gate-baseline.json` was not updated. Computer Use `node_repl` calls and settings navigation were not clicked through manually.
- Added `GPT-6.3-Astra` (`gpt-6.3-astra`) and upgraded `models-api.json` generation to versioned-base + pinned-commit rule-based backfill from `openai/codex` `main`: the `rust-v<cli>` tag remains the source of truth for all models it contains, while `build-api-model-catalog.mjs` resolves `main` to a 40-char commit SHA (recorded in `build-metadata.json` under `modelCatalog` and reproducible via `--latest-commit`) and automatically backfills any missing model with `visibility: "list"`, `supported_in_api: true`, and `minimal_client_version <= codex-cli`. Backfilled models using `code_mode_only` + `use_responses_lite: true` receive the custom-provider workaround while unreviewed tool shapes fail closed; the package verifier asserts `gpt-6.3-astra` is listed, API-supported, and loaded by the bundled `codex.exe`.

## 2026-12-06

### 中文

- 修复 `26.1201.5006.0` 官方包离线构建与验证失败问题（CI Run `47557073731` / Issue `#150`）：
  1. **根因**：
     - 上游在 `26.1201.5006.0` 的桌面 Git worker（`.vite/build/worker.js`）重构了 permanent worktrees 的 starting-ref 解析函数，向 `upstream-ref` 查询传入 `"full"` 参数并直接比较完整远端引用与 `right-ahead` 状态（不再在函数体内拼接 `` `refs/remotes/${a}` ``），导致 `patchWorktreeHeadRefResolver` fail-closed 失配。
     - 同版本渲染器动态工具构建器 `JGl5.Nz`（`webview/assets/async/710843.*.js`）移除了 `supportsNamespaces` 三元回退分支，改为基于 `eagerToolNames` / `deferredToolNames` 无条件返回顶层 `namespace` 数组，导致 `patchComputerUseNodeReplDynamicTools` 与 `verify-offline-package.ps1` 的顶层 `node_repl` 断言失配。
     - 同版本「设置 → 导入」移除了已全量毕业的正向 Statsig gate `3278809559`（`case "import"` 现仅检查 `!statsigLoading && !killSwitch`，由反向 kill-switch `2373428540` 控制），导致 `verify-offline-package.ps1` 查找 `3278809559` 时报 `Current import settings gate chunk was not found in app.asar.`。
  2. **改动落点**：
     - `scripts/patch-app-asar.mjs`：更新 `patchWorktreeHeadRefResolver` 兼容 `26.1201` 带 `"full"` 参数与直接 `right-ahead` 比较的解析器前缀；更新 `COMPUTER_USE_NODE_REPL_DYNAMIC_TOOLS_TOP_LEVEL_RE` 与替换函数，适配无条件返回顶层 `namespace` 数组的 `JGl5.Nz` 形态，未知结构仍保持 fail-closed。
     - `scripts/verify-offline-package.ps1`：同步支持无三元回退分支的顶层 `node_repl` namespace 校验（仍拒绝嵌套进 `tools` 数组的错误形态）；在正向 `import-settings-gate` 毕业缺席时校验 `case "import"` 的纯反向门控形态并断言 kill-switch `2373428540` 保留在 `DESKTOP_GATE_DENYLIST` 中（若未来重新引入正向门控仍会 fail-closed）。
     - `scripts/test/current-bundle-compatibility.test.cjs`、`scripts/test/offline-ui-gates.test.cjs`：新增 `26.1201` worktree starting-ref 解析器、无条件 namespace 动态工具列表及「设置 → 导入」毕业门控验证器回归测试。
     - `scripts/offline-feature-expectations.json`、`docs/baselines/gate-baseline.json`、`docs/baselines/offline-features.json`、`docs/offline-features.md`、`docs/architecture/plan-b-patch-migration-inventory.md`：审阅并同步 `26.1201.5006.0` Statsig gate 基线（633 个 ID，`11 new / 12 gone / 0 changed` vs `26.1123.12889.0`）与离线功能探针基线（`23/53` 个设置分区离线可见：新增「辅助功能」可见、「`native-companion`」上游默认隐藏）。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：310 项全部通过；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1201.5006.0` 完整离线包、跨平台 Web 包与安装器构建通过（`patch-app-asar.mjs` 零补丁漂移，双 `ELECTRONASAR` 哈希已更新）；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1201.5006.0\build-metadata.json -RequireInstallerAsset`：ASAR 与双 `ELECTRONASAR` 完整性校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）及离线功能探针（`23/53` 设置分区可见）全量通过；
     - 安装包路径：`dist/offline/codex-offline-26.1201.5006.0/codex-offline-26.1201.5006.0-setup.exe`（SHA256：`5E8D6F6E0D8CA2CD4CE5AA407113592D787369AE107E554D0377179D7BB566C9`）。
  4. **未覆盖风险**：未在真实 Git 仓库中人工点击新建 permanent worktree 端到端流程，也未在真实用户环境中执行安装器升级/卸载全流程；Web Gateway 通过全部官方 chunk 的 `assetPatches` 零告警扫描及单元集成测试，未在本版本上额外执行浏览器手动点击交互。

### English

- Fixed offline package build and verification failures on official build `26.1201.5006.0` (CI Run `47557073731` / Issue `#150`):
  1. **Root cause**:
     - Upstream refactored the permanent worktree starting-ref resolver in `.vite/build/worker.js` to pass `"full"` to the `upstream-ref` lookup and compare directly against the `right-ahead` state without constructing `` `refs/remotes/${a}` `` inline, causing `patchWorktreeHeadRefResolver` to fail closed.
     - The renderer dynamic tools builder `JGl5.Nz` (`webview/assets/async/710843.*.js`) dropped its `supportsNamespaces` fallback branch and now unconditionally returns the top-level `namespace` array using `eagerToolNames` / `deferredToolNames`, causing `patchComputerUseNodeReplDynamicTools` and `verify-offline-package.ps1`'s top-level `node_repl` check to miss.
     - Upstream graduated the positive Statsig gate `3278809559` for Settings → Import (`case "import"` now checks only `!statsigLoading && !killSwitch`, guarded by inverted kill-switch `2373428540`), causing `verify-offline-package.ps1` to fail with `Current import settings gate chunk was not found in app.asar.`.
  2. **Changes applied**:
     - `scripts/patch-app-asar.mjs`: updated `patchWorktreeHeadRefResolver` for the `26.1201` `"full"` upstream-ref lookup + inline `right-ahead` comparison shape, and updated `COMPUTER_USE_NODE_REPL_DYNAMIC_TOOLS_TOP_LEVEL_RE` / replacement for the unconditional top-level `namespace` array return while keeping unknown shapes fail-closed.
     - `scripts/verify-offline-package.ps1`: accepted the unconditional top-level `node_repl` namespace array return while still rejecting nested `tools` placement; accepted the graduated Settings → Import visibility branch when its `2373428540` kill-switch remains in `DESKTOP_GATE_DENYLIST` while failing closed if a positive gate is reintroduced.
     - `scripts/test/current-bundle-compatibility.test.cjs` and `scripts/test/offline-ui-gates.test.cjs`: added regression tests for the `26.1201` worktree resolver, unconditional dynamic tools namespace return, and graduated Import settings verifier checks.
     - `scripts/offline-feature-expectations.json`, `docs/baselines/gate-baseline.json`, `docs/baselines/offline-features.json`, `docs/offline-features.md`, and `docs/architecture/plan-b-patch-migration-inventory.md`: audited and synced `26.1201.5006.0` Statsig gate baseline (633 IDs, `11 new / 12 gone / 0 changed` vs `26.1123.12889.0`) and offline feature baseline (`23/53` settings sections visible offline: added visible `accessibility` and upstream-hidden `native-companion`).
  3. **Verification**:
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`: all 310 tests passed;
     - `npm --prefix .\web-gateway run build:gateway`: succeeded;
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`: full offline package, cross-platform web archive, and installer build succeeded for `26.1201.5006.0` (zero patch drift, both `ELECTRONASAR` hashes updated);
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1201.5006.0\build-metadata.json -RequireInstallerAsset`: ASAR + dual `ELECTRONASAR` verification, 90s direct-launch offline smoke (`direct-exe-survived-offline-launch`), and offline feature probe (`23/53` visible) all passed;
     - Installer path: `dist/offline/codex-offline-26.1201.5006.0/codex-offline-26.1201.5006.0-setup.exe` (SHA256: `5E8D6F6E0D8CA2CD4CE5AA407113592D787369AE107E554D0377179D7BB566C9`).
  4. **Residual risk**: Permanent worktree creation UI flow and live user-profile installer upgrade/uninstall flows were not manually clicked through end-to-end; Web Gateway was validated via zero-warning `assetPatches` scan across all official webview chunks and automated test suites rather than manual browser click-through.

## 2026-12-03

### 中文

- 修复 `26.1123.12889.0` 官方包离线构建失败问题（CI Run `46946468341`）：
  1. **根因**：
     - 上游在 `26.1123.12889.0` 将渲染器资源从 `resources/app.asar` 拆分到同级独立归档 `resources/webview.asar`（约 375 MB，包含 `webview/index.html` 与 `webview/assets/**`），且 `ChatGPT.exe` 内嵌的 `ELECTRONASAR` PE 完整性资源改为同时记录 `resources\app.asar` 与 `resources\webview.asar` 两个 header SHA256。此前 `patch-app-asar.mjs`、`asar-integrity-resource.cjs`、`build-offline-package.ps1`、`verify-offline-package.ps1`、`gate-report.mjs`、`extract-webview-from-asar.mjs`、`offline-feature-probe.mjs`、`smoke-renderer-gates.mjs` 及 Web Gateway 官方包提取逻辑均假定 `webview/` 位于 `app.asar` 内部，导致 `patch-app-asar.mjs` 报错 `webview/assets directory not found` 且 `gate-report.mjs` 扫出 0 个门控。
     - 同版本渲染器归档会话列表分页生成器（`webview/assets/async/410778.*.js`）在 `yield` 前新增了异步标题格式化 IIFE（`formattedTitle`），导致 `patchArchivedThreadsPartialList` 无法匹配。
  2. **改动落点**：
     - `scripts/asar-integrity-resource.cjs`：扩展 `updateEmbeddedAsarIntegrity` / `updateEmbeddedAsarIntegrityResource` 支持指定 `resourceFile`（默认 `resources\app.asar`，新增 `WEBVIEW_ASAR_RESOURCE_FILE = "resources\\webview.asar"`），按 JSON 键精确原地重写对应哈希并保持未知形态 fail-closed。
     - `scripts/patch-app-asar.mjs`：兼容同级 `resources/webview.asar`（构建前同步执行未修补校验、独立解压与重打包，并在重打包后同步更新 `ChatGPT.exe` 中 `resources\webview.asar` 的 `ELECTRONASAR` 哈希）；更新 `ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE` 与替换逻辑以适配 `26.1123` 的异步 `formattedTitle` IIFE，同时保留格式化标题与离线缓存回放语义。
     - `scripts/build-offline-package.ps1`、`scripts/verify-offline-package.ps1`、`scripts/gate-report.mjs`、`scripts/extract-webview-from-asar.mjs`、`scripts/offline-feature-probe.mjs`、`scripts/smoke-renderer-gates.mjs`：同步支持读取同级 `resources/webview.asar`；`verify-offline-package.ps1` 额外校验 `ChatGPT.exe` 内嵌 `ELECTRONASAR` 哈希与重打包后的 `app.asar` / `webview.asar` 一致。
     - `web-gateway/gateway/src/official/AsarWebviewExtractor.ts`、`CodexBundleSourceInfoReader.ts`、`OfficialBundleCache.ts`：当 `app.asar` 不含 `webview/` 时回退从同级 `webview.asar` 解压渲染器资源，并将 `webview.asar` 的文件大小与修改时间纳入本地缓存失效判断。
     - `scripts/test/asar-integrity-resource.test.cjs`、`scripts/test/current-bundle-compatibility.test.cjs`、`scripts/test/gate-report.test.cjs`、`web-gateway/gateway/test/appServerHostRunner.test.cjs`：补充双 `ELECTRONASAR` 条目重写与 fail-closed、`26.1123` 归档会话 `formattedTitle` 生成器、`gate-report` 与 Web Gateway 拆分 `webview.asar` 回归测试。
     - `docs/baselines/gate-baseline.json`、`docs/baselines/offline-features.json`、`docs/offline-features.md`：同步至 `26.1123.12889.0`（634 个 Statsig ID，`9 new / 6 gone / 0 changed`；`22/51` 个设置分区离线可见，相对 `26.1120.6357.0` 无变化）。
  3. **验证结果**：
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：308 项全部通过；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1123.12889.0` 完整离线包、跨平台 Web 包与安装器构建通过（`patch-app-asar.mjs` 全部补丁应用且零漂移，双 `ELECTRONASAR` 哈希已更新）；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1123.12889.0\build-metadata.json -RequireInstallerAsset`：ASAR 与双 `ELECTRONASAR` 完整性校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）及离线功能探针（`22/51` 设置分区可见）全量通过。
  4. **未覆盖风险**：未人工点击桌面端“设置 → 数据控制 → 归档会话”交互验证 `formattedTitle` 展示效果，也未在真实用户环境中执行安装器升级/卸载全流程；Web Gateway 仅通过 9,287 个官方 chunk 的 `assetPatches` 零告警校验及 `app-server-host` Cap'n Web 集成测试，未在本版本上重新跑无头浏览器端到端点击。

### English

- Fixed offline package CI build failure on official build `26.1123.12889.0` (CI Run `46946468341`):
  1. **Root cause**:
     - Upstream split renderer assets out of `resources/app.asar` into a sibling `resources/webview.asar` (~375 MB containing `webview/index.html` and `webview/assets/**`) in `26.1123.12889.0`, and `ChatGPT.exe`'s embedded `ELECTRONASAR` PE integrity resource now lists SHA256 header hashes for both `resources\app.asar` and `resources\webview.asar`. `patch-app-asar.mjs`, `asar-integrity-resource.cjs`, `build-offline-package.ps1`, `verify-offline-package.ps1`, `gate-report.mjs`, `extract-webview-from-asar.mjs`, `offline-feature-probe.mjs`, `smoke-renderer-gates.mjs`, and the Web Gateway bundle extractor all assumed `webview/` lived inside `app.asar`, causing `patch-app-asar.mjs` to fail with `webview/assets directory not found` and `gate-report.mjs` to scan 0 gates.
     - The archived threads pagination generator (`webview/assets/async/410778.*.js`) also wrapped its yielded page in an async title-formatting IIFE (`formattedTitle`), causing `patchArchivedThreadsPartialList` to miss.
  2. **Changes applied**:
     - `scripts/asar-integrity-resource.cjs`: generalized `updateEmbeddedAsarIntegrity` / `updateEmbeddedAsarIntegrityResource` to accept a target `resourceFile` (defaulting to `resources\app.asar` and exporting `WEBVIEW_ASAR_RESOURCE_FILE = "resources\\webview.asar"`), rewriting the exact JSON entry in place while staying fail-closed on drifted shapes.
     - `scripts/patch-app-asar.mjs`: added sibling `resources/webview.asar` support (pristine check, separate extract/repack, and updating `resources\webview.asar` in `ChatGPT.exe`'s `ELECTRONASAR` resource); updated `ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE` and replacement to preserve the `26.1123` async `formattedTitle` IIFE along with offline cache replay.
     - `scripts/build-offline-package.ps1`, `scripts/verify-offline-package.ps1`, `scripts/gate-report.mjs`, `scripts/extract-webview-from-asar.mjs`, `scripts/offline-feature-probe.mjs`, and `scripts/smoke-renderer-gates.mjs`: added sibling `resources/webview.asar` support; `verify-offline-package.ps1` also verifies that `ChatGPT.exe`'s embedded `ELECTRONASAR` header hashes match both repacked archives.
     - `web-gateway/gateway/src/official/AsarWebviewExtractor.ts`, `CodexBundleSourceInfoReader.ts`, and `OfficialBundleCache.ts`: fall back to extracting `webview/` from sibling `webview.asar` when absent from `app.asar`, and track `webview.asar` size/mtime in bundle cache invalidation.
     - `scripts/test/asar-integrity-resource.test.cjs`, `scripts/test/current-bundle-compatibility.test.cjs`, `scripts/test/gate-report.test.cjs`, and `web-gateway/gateway/test/appServerHostRunner.test.cjs`: added regression tests for dual-entry `ELECTRONASAR` rewriting, the `26.1123` `formattedTitle` archived-threads generator, `gate-report` split-asar scanning, and Web Gateway split-asar extraction/cache invalidation.
     - `docs/baselines/gate-baseline.json`, `docs/baselines/offline-features.json`, and `docs/offline-features.md`: synced to `26.1123.12889.0` (634 Statsig IDs, `9 new / 6 gone / 0 changed`; `22/51` settings sections visible offline, unchanged from `26.1120.6357.0`).
  3. **Verification**:
     - `npm --prefix .\web-gateway run build:gateway`: succeeded;
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`: all 308 tests passed;
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`: full offline package, cross-platform web archive, and installer build succeeded for `26.1123.12889.0` (zero patch drift, both `ELECTRONASAR` hashes updated);
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1123.12889.0\build-metadata.json -RequireInstallerAsset`: ASAR + dual `ELECTRONASAR` verification, 90s direct-launch offline smoke (`direct-exe-survived-offline-launch`), and offline feature probe (`22/51` visible) all passed.
  4. **Residual risk**: Settings -> Data controls -> Archived `formattedTitle` rendering was not manually clicked in desktop UI, and installer upgrade/uninstall flows were not re-executed on a live user profile; Web Gateway was validated via zero-warning `assetPatches` scan across all 9,287 chunks and `app-server-host` Cap'n Web tests rather than a fresh headless browser click-through.

## 2026-11-29

### 中文

- 补齐 Web 端 `appServices.workspaceFiles.readBinary` 桥接与 Gateway 只读资产白名单契约，消除插件详情页内联图标预加载时的 `Failed to inline local image` 告警：
  1. **根因**：
     - 上游 `26.1120` 渲染器在打开插件详情页及内联预览本地图片时，经 `CBsD` / `fGzQ` 调用 `appServices.workspaceFiles.readBinary(params)`（并通过 `q77y.P` 期待带 `[Symbol.dispose]` 的 RpcPromise 与 `{ contentsBase64, mimeType, tooLarge? }` 对象返回结构）。
     - Web 端 `codex-bridge-polyfill.js` 此前未在 `window.__codexWebAppServices` 上暴露 `workspaceFiles`，导致读取 `workspaceFiles.readBinary` 抛出 `TypeError` 并记录 `Failed to inline local image` 告警；同时 Gateway 侧 `CODEX_ASSET_ROOTS` 缺少 `~/.codex/plugins` 与 `~/.codex/generated_images`，且 `localFiles.ts` 的 `readFileBinary` 在拒绝路径时返回裸 `null`、未规范化 Windows `/C:/...` / `file:///C:/...` / `app://fs/@fs/` 路径、也未返回 `mimeType` 或执行 `maxBytes` / `resourceRoot` / `followSymlinks: false` 校验。
  2. **改动落点**：
     - `web-gateway/gateway/src/ipc/codex/GatewayCodexIpcPort.ts`：在 `CODEX_ASSET_ROOTS` 中补齐 `path.join(CODEX_HOME, "generated_images")` 与 `path.join(CODEX_HOME, "plugins")`（仍严格拦截 `auth.json`、`config.toml` 等根级敏感文件）。
     - `web-gateway/gateway/src/ipc/codex/localFiles.ts`：规范化 `file://`、`app://fs/@fs/` 与 `/C:/...` 路径；升级 `readFileBinary` 对齐 `26.1120` `workspaceFiles.readBinary` 契约，返回 `{ path, contentsBase64, mimeType }`，对超限返回 `{ contentsBase64: null, tooLarge: true }`，对远程 URL、目录、未授权或不存在路径统一返回 `{ contentsBase64: null }`（不再返回裸 `null`），并强制执行 `isWithinAllowedRoots`、`resourceRoot` 包含校验与 `followSymlinks: false` 符号链接拒绝。
     - `web-gateway/web-shell/codex-bridge-polyfill.js`：新增 `createCodexWebWorkspaceFiles` 并挂载到 `window.__codexWebAppServices.workspaceFiles`，将 `local` host 的 `readBinary` 转发至 Gateway `read-file-binary` IPC 并包装为带 `[Symbol.dispose]` 的 RpcPromise，非 `local` host 直接返回 `{ contentsBase64: null }`。
     - `web-gateway/gateway/test/webCompat261120.test.cjs`：新增 `localFiles` `read-file-binary`（含多种 Windows 路径形态、插件与生成图白名单、`maxBytes`、`resourceRoot`、`followSymlinks: false` 及 `auth.json`/`config.toml` 拦截）与 `codex-bridge-polyfill.js` `workspaceFiles.readBinary` 回归测试。
  3. **验证结果**：
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：303 项全部通过；
     - 无头 Edge CDP 实测：访问 Plugins 列表（11/11 图片加载）并进入 Browser 插件详情页（13/13 图片加载），渲染器自动触发 `browser.png` 与 `composer-icon.png` 的 `read-file-binary` IPC 调用且成功返回 `image/png` base64，`auth.json` 仍返回 `{ contentsBase64: null }`，`readBinary` / `Failed to inline local image` 告警、控制台错误、未捕获异常与 HTTP ≥ 400 错误均为 0；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1120.6357.0` 离线包、Web 压缩包与安装器构建通过，零补丁漂移；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1120.6357.0\build-metadata.json -RequireInstallerAsset`：ASAR 校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）与离线功能探针（`22/51` 设置分区可见）全量通过；
     - 安装包路径：`dist/offline/codex-offline-26.1120.6357.0/codex-offline-26.1120.6357.0-setup.exe`（SHA256：`8F2E27068BF6C0FB1C5633169B5E4BC512D03C4A2268D4D423670C6BB1DBAD4A`）。
  4. **未覆盖风险**：
     - `workspaceFiles` 本次按最小改动原则仅接入 `readBinary`，其他按需可选方法（如 `browseDirectory`、`saveCopy`、`createTemporaryFile`）仍保持未暴露并由上游调用点安全降级；`followSymlinks: false` 的真实符号链接用例在无管理员权限的 Windows 测试环境未通过 `fs.symlinkSync` 实测，仅覆盖普通文件与 `resourceRoot` 越界校验。

### English

- Added the Web `appServices.workspaceFiles.readBinary` bridge and aligned Gateway read-only asset allowlist contracts, eliminating the `Failed to inline local image` warning on plugin detail pages:
  1. **Root cause**:
     - Upstream `26.1120` renderer code (`CBsD` / `fGzQ`) calls `appServices.workspaceFiles.readBinary(params)` (wrapped via `q77y.P`, expecting a `[Symbol.dispose]`-capable RpcPromise resolving to `{ contentsBase64, mimeType, tooLarge? }`) when opening plugin detail views and inlining local images.
     - `codex-bridge-polyfill.js` previously omitted `workspaceFiles` on `window.__codexWebAppServices`, throwing a `TypeError` caught as a `Failed to inline local image` warning; meanwhile `GatewayCodexIpcPort.ts` lacked `~/.codex/plugins` and `~/.codex/generated_images` in `CODEX_ASSET_ROOTS`, and `localFiles.ts` `readFileBinary` returned raw `null` for blocked paths, did not normalize Windows `/C:/...` / `file:///C:/...` / `app://fs/@fs/` paths, and did not return `mimeType` or enforce `maxBytes`, `resourceRoot`, or `followSymlinks: false`.
  2. **Changes applied**:
     - `web-gateway/gateway/src/ipc/codex/GatewayCodexIpcPort.ts`: added `path.join(CODEX_HOME, "generated_images")` and `path.join(CODEX_HOME, "plugins")` to `CODEX_ASSET_ROOTS` while keeping `auth.json` and `config.toml` blocked.
     - `web-gateway/gateway/src/ipc/codex/localFiles.ts`: normalized `file://`, `app://fs/@fs/`, and `/C:/...` paths; aligned `readFileBinary` with the `26.1120` `workspaceFiles.readBinary` contract (`{ path, contentsBase64, mimeType }`, `{ contentsBase64: null, tooLarge: true }` on `maxBytes` overflow, `{ contentsBase64: null }` on remote URLs / directories / disallowed or missing paths), enforcing `isWithinAllowedRoots`, `resourceRoot` containment, and `followSymlinks: false` symlink rejection.
     - `web-gateway/web-shell/codex-bridge-polyfill.js`: added `createCodexWebWorkspaceFiles` and exposed it as `window.__codexWebAppServices.workspaceFiles`, forwarding local `readBinary` calls to Gateway's `read-file-binary` IPC as a disposable RpcPromise and returning `{ contentsBase64: null }` for non-local hosts.
     - `web-gateway/gateway/test/webCompat261120.test.cjs`: added unit/integration regression tests for `localFiles` `read-file-binary` and `codex-bridge-polyfill.js` `workspaceFiles.readBinary`.
  3. **Verification**:
     - `npm --prefix .\web-gateway run build:gateway`: succeeded;
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`: all 303 tests passed;
     - Headless Edge CDP: verified Plugins list (11/11 images loaded) and Browser plugin detail page (13/13 images loaded) trigger real renderer `read-file-binary` calls for `browser.png` and `composer-icon.png` (`image/png`), keep `auth.json` blocked (`{ contentsBase64: null }`), and produce 0 `readBinary` / `Failed to inline local image` warnings, 0 console errors, 0 uncaught exceptions, and 0 HTTP >= 400 errors;
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`: built `codex-offline-26.1120.6357.0` with zero patch drift;
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1120.6357.0\build-metadata.json -RequireInstallerAsset`: ASAR checks, 90s direct-launch smoke (`direct-exe-survived-offline-launch`), and offline feature probe (`22/51` visible) all passed;
     - Installer: `dist/offline/codex-offline-26.1120.6357.0/codex-offline-26.1120.6357.0-setup.exe` (SHA256: `8F2E27068BF6C0FB1C5633169B5E4BC512D03C4A2268D4D423670C6BB1DBAD4A`).
  4. **Remaining risks**:
     - Only `workspaceFiles.readBinary` was wired for minimal scope; optional write/temp-file helpers (`browseDirectory`, `saveCopy`, `createTemporaryFile`, etc.) remain unset and safely guarded by upstream callers; real OS symlink creation under `followSymlinks: false` was not exercised in unprivileged Windows unit tests (regular-file and `resourceRoot` containment paths are covered).

## 2026-11-28

### 中文

- 清理并校对 `26.1120.6357.0` 离线开关清单与离线功能清单，同时升级 Statsig 扫描器与 Web Gateway 对 `26.1120` Rspack 产物的适配：
  1. **根因**：
     - 上游 `26.1120` 将渲染器构建工具由 Vite 切换为 Rspack（`__rspack_esm_ids` + `webview/assets/async/*.js`），导致 `scripts/gate-report.mjs` 原 Vite 扫描器漏扫大量门控引用（仅扫出 265 个 ID），也导致 Web Gateway（`server.ts` / `assetPatches.ts` / `codex-bridge-polyfill.js`）无法重写 `/assets/async/*.js`、`codex-primary-runtime-preload` `<meta>` 标签、`p.p="/"`、Rspack 形态的 `connect-app-host`，且缺少 `process.type = "renderer"` 引发 `js-sha256` 读取空 `NtJ1.Buffer` 崩溃。
     - 离线契约中积累了 26 个已失效的 `forcedTrue` 数字 ID、已下线的 `"3413548395": false`、4 个已废弃桌面功能键（`artifactsPane`、`browserAgent`、`browserAgentAvailable`、`computerUseNodeRepl`）、101 个失效及 73 个非 gate 类型的 `DESKTOP_GATE_DENYLIST` 条目，以及 `patch-app-asar.mjs` 中已不可达的 `removeLegacyOfflinePluginQueryPatches`。
     - 同时在 `26.1120` 中，上游把原渲染器内的 `AppServerManager` 移入 Electron utility process（`.vite/build/app-server-host.js`），改为通过 Cap'n Web RPC `appServices.appServerManagers`（约 35+ RPC 方法、47 处 `.rpc.subscribe`）与渲染器通信。
  2. **改动落点**：
     - `scripts/gate-report.mjs`、`scripts/test/gate-report.test.cjs`、`docs/baselines/gate-baseline.json`：保留 Vite 扫描路径并新增 Rspack 模块切分、`req.d` 导出类型传播与调用点识别；重新扫描 `26.1120.6357.0` 发现 631 个 ID 并刷新基线。
     - `web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs`、`scripts/desktop-patches/init.cjs`、`scripts/patch-app-asar.mjs`、`scripts/verify-offline-package.ps1`、`web-gateway/gateway/test/capabilityContract.test.cjs`、`scripts/test/offline-ui-gates.test.cjs`：清理失效 `forcedTrue`/`forcedFalse`/桌面功能键（替换为 `"computerUse"`）与死代码；`DESKTOP_GATE_DENYLIST` 从 425 条精简为 263 条（移出失效与非 gate ID，新增 12 个已确认的云端/广告/结账/Gizmo/遥测开关）。
     - `scripts/offline-feature-expectations.json`、`docs/baselines/offline-features.json`、`docs/offline-features.md`：将全部 22 个实测可见设置分区锁定进 `expectVisible`，并将 `data-controls` 说明中的「Archived chats」对齐为界面实际文案「已归档的聊天」；通过 `offline-feature-probe.mjs --promote` 重新生成文档与基线。
     - `web-gateway/gateway/src/official/{AsarWebviewExtractor.ts,CodexBundleSourceInfoReader.ts,LocalCodexBundleProvider.ts,OfficialBundleCache.ts,assetPatches.ts,capnwebLite.ts,appServerHostRunner.ts,AppServerHostService.ts}`、`web-gateway/gateway/src/server.ts`、`web-gateway/gateway/src/ipc/codex/{chatgptBackend.ts,fetchIpc.ts,viewMessages.ts}`、`web-gateway/web-shell/codex-bridge-polyfill.js`、`web-gateway/gateway/test/{capnwebLite.test.cjs,appServerHostRunner.test.cjs,officialAssetPatches.test.cjs,webCompat261120.test.cjs}`、`scripts/extract-webview-from-asar.mjs`、`scripts/verify-offline-package.ps1`：支持嵌套 `assets/async/*.js|css` 路径与 `codex-primary-runtime-preload` `<meta>` 改写，修补 Rspack runtime `p.p="/official/"`、Rspack `connect-app-host`（含 `onRpcBroken`/`dup`），并在 `web-gateway` 内通过独立 Node 子进程托管官方 `.vite/build/app-server-host.js` 与 structured `Cap'n Web` 二进制编解码经 `/ws/app-server-manager` 透明隧道连接（`SettingsTarget.open()` 返回可展开的纯对象 `operations`，补齐 `PreparationTarget.captureGit` 与 `ThreadsServiceTarget.open().readWorktreePreference`）；同时修复 `26.1120` `account/read`（`workspaceRouting.chatgptAccountId`、`userId`，并优先采用 JWT `https://api.openai.com/auth` 中的 OpenAI `user_id`/`chatgpt_user_id` 与 `profile.email` 而非 OAuth `sub`）与 `/accounts/check/v4-2023-04-27` 的 `entitlement`/`last_active_subscription` 契约、`MessageEvent` `origin/source`、`mcp-response` 路由、`windowAppServerEvents: "all"` 与 `request-app-server-state` 快照回放、`workspaceRoots` 桥接、`appServices.{notifications,openIn,remoteConnections,appInfo,threadProjectAssignments}` 方法契约（修复切换历史会话时的 `registerVisibleConversation` 崩溃）、`Element.prototype.setAttribute` / `HTMLImageElement.prototype.src` 同步 `app://fs/` 改写、`/assets/*` 字体静态映射与 `server.ts` Windows `/api/app-fs/@fs/` 盘符解析及只读插件资源 allowlist，以及 `/wham/onboarding/context`、`/tbo`、`/automations`、`/settings/user`、`/ps/plugins/*`（复用共享 `matchPluginServiceRequest` 契约，未知详情返回 404 避免空指针）、`/celsius/ws/user` 的离线兜底。
  3. **验证结果**：
     - `node .\scripts\check-gate-override-sync.mjs`：18 个 gate ID 保持同步；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：301 项全部通过；
     - 无头 Edge CDP 实测：Web 版首屏、真实历史会话点击加载完整消息、Plugins 列表与插件图标（11/11 `naturalWidth > 0`、`200 /api/app-fs/@fs/...`）+ Browser 插件详情、`/assets/OpenAISans-Semibold.ba1cdafb47.woff2`（`200`）与设置弹窗（33 个设置分区）均正常渲染，HTTP ≥ 400 为 0、`ERR_UNKNOWN_URL_SCHEME` 为 0、控制台与未捕获 JS 异常为 0；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1120.6357.0` 离线包、Web 压缩包（已包含 `cache/official-bundle/host/app-server-host.js`）与安装器构建通过，零补丁漂移；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1120.6357.0\build-metadata.json -RequireInstallerAsset`：ASAR 校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）与离线功能探针（`22/51` 设置分区可见，0 problems / 0 contradictions / 0 warnings）全量通过；
     - 安装包路径：`dist/offline/codex-offline-26.1120.6357.0/codex-offline-26.1120.6357.0-setup.exe`（SHA256：`A00E48C3821C5B8E76793B078FBC302D7B1D30B83CE19C9D72EE8471F2A21D5B`）。
  4. **未覆盖风险与待决事项**：
     - 安装器 GUI 安装/卸载全流程及 `config.toml` 根级 `model_catalog_json` 清理本次通过 `scripts/test/` 单元测试与包验证器覆盖，未在全新虚拟机执行端到端点击安装/卸载；Web 端插件详情侧栏图标预加载仍可能调用 `appServices.workspaceFiles.readBinary`（`try/catch` 已捕获降级为 `null`，不影响详情页展示，暂只记 1 条 warning）。

### English

- Audited and cleaned offline feature switches and the offline feature inventory on Store payload `26.1120.6357.0`, upgraded the Statsig gate scanner for Rspack, and updated Web Gateway asset patching for `26.1120`:
  1. **Root cause**:
     - Upstream `26.1120` switched the renderer bundler from Vite to Rspack (`__rspack_esm_ids` + `webview/assets/async/*.js`), causing `scripts/gate-report.mjs` to miss wrapper-based gate calls (finding only 265 IDs) and breaking Web Gateway (`server.ts` / `assetPatches.ts` / `codex-bridge-polyfill.js`) across nested `/assets/async/*.js` routes, `codex-primary-runtime-preload` `<meta>` tags, Rspack `p.p="/"`, Rspack `connect-app-host` shapes, and `js-sha256` (`process.type` missing on `window.process`).
     - The offline contract also accumulated 26 dead `forcedTrue` numeric IDs, retired `"3413548395": false`, 4 dead desktop feature keys (`artifactsPane`, `browserAgent`, `browserAgentAvailable`, `computerUseNodeRepl`), 101 dead and 73 non-gate-only `DESKTOP_GATE_DENYLIST` entries, plus unreachable `removeLegacyOfflinePluginQueryPatches` in `patch-app-asar.mjs`.
     - Additionally, `26.1120` moved `AppServerManager` out of the renderer into Electron's utility process (`.vite/build/app-server-host.js`) behind Cap'n Web RPC `appServices.appServerManagers` (~35+ methods and 47 `.rpc.subscribe` sites).
  2. **Changes applied**:
     - `scripts/gate-report.mjs`, `scripts/test/gate-report.test.cjs`, `docs/baselines/gate-baseline.json`: added Rspack module splitting, `req.d` export kind propagation, and call-site scanning; refreshed the `26.1120.6357.0` baseline from 265 to 631 IDs.
     - `web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs`, `scripts/desktop-patches/init.cjs`, `scripts/patch-app-asar.mjs`, `scripts/verify-offline-package.ps1`, `web-gateway/gateway/test/capabilityContract.test.cjs`, `scripts/test/offline-ui-gates.test.cjs`: removed dead `forcedTrue`/`forcedFalse`/desktop feature keys (replacing `computerUseNodeRepl` marker with `computerUse`) and dead patcher code; trimmed `DESKTOP_GATE_DENYLIST` from 425 to 263 while adding 12 confirmed `26.1120` cloud/ads/checkout/gizmo/telemetry gates.
     - `scripts/offline-feature-expectations.json`, `docs/baselines/offline-features.json`, `docs/offline-features.md`: locked all 22 visible settings sections in `expectVisible`, aligned `data-controls` note wording to `「已归档的聊天」`, and promoted baseline/docs via `offline-feature-probe.mjs --promote`.
     - `web-gateway/gateway/src/official/{AsarWebviewExtractor.ts,CodexBundleSourceInfoReader.ts,LocalCodexBundleProvider.ts,OfficialBundleCache.ts,assetPatches.ts,capnwebLite.ts,appServerHostRunner.ts,AppServerHostService.ts}`, `web-gateway/gateway/src/server.ts`, `web-gateway/gateway/src/ipc/codex/{chatgptBackend.ts,fetchIpc.ts,viewMessages.ts}`, `web-gateway/web-shell/codex-bridge-polyfill.js`, `web-gateway/gateway/test/{capnwebLite.test.cjs,appServerHostRunner.test.cjs,officialAssetPatches.test.cjs,webCompat261120.test.cjs}`, `scripts/extract-webview-from-asar.mjs`, `scripts/verify-offline-package.ps1`: added nested `assets/async/*.js|css` & `<meta>` preload rewrites, Rspack runtime `p.p="/official/"`, Rspack `connect-app-host` mocking (with `onRpcBroken`/`dup`), Node child-process hosting of upstream `.vite/build/app-server-host.js` bridged over `/ws/app-server-manager` via structured Cap'n Web frames (`SettingsTarget.open()` returning a spreadable plain `operations` object, plus `PreparationTarget.captureGit` and `ThreadsServiceTarget.open().readWorktreePreference`), `26.1120` compatibility fixes for `account/read` (`workspaceRouting.chatgptAccountId`, `userId`, preferring OpenAI `user_id`/`chatgpt_user_id` and `profile.email` from JWT claims over OAuth `payload.sub`), `entitlement`/`last_active_subscription` on `/accounts/check/v4-2023-04-27`, `MessageEvent` `origin/source`, `mcp-response` routing, `windowAppServerEvents: "all"` snapshot replay on `request-app-server-state`, `workspaceRoots` bridge, `appServices.{notifications,openIn,remoteConnections,appInfo,threadProjectAssignments}` methods (fixing thread-click `registerVisibleConversation` crash), synchronous `app://fs/` interception in `Element.prototype.setAttribute` / `HTMLImageElement.prototype.src`, `/assets/*` font static serving + Windows `/api/app-fs/@fs/` drive parsing & read-only plugin asset allowlist in `server.ts`, and offline fallbacks for `/wham/onboarding/context`, `/tbo`, `/automations`, `/settings/user`, `/ps/plugins/*` (using shared `matchPluginServiceRequest` and returning 404 on unknown plugin details), and `/celsius/ws/user`.
  3. **Verification**:
     - `node .\scripts\check-gate-override-sync.mjs`: 18 gate IDs in sync;
     - `npm --prefix .\web-gateway run build:gateway`: succeeded;
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`: all 301 tests passed;
     - Headless Edge CDP: verified Web UI renders Home, real local thread history messages, Plugins list & icons (11/11 `naturalWidth > 0`, `200 /api/app-fs/@fs/...`), Browser plugin detail, `200 /assets/OpenAISans-Semibold.ba1cdafb47.woff2`, and Settings dialog (33 sections) with 0 HTTP >= 400 errors, 0 `ERR_UNKNOWN_URL_SCHEME`, 0 console errors, and 0 uncaught exceptions;
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`: built `codex-offline-26.1120.6357.0` with zero patch drift and `cache/official-bundle/host/app-server-host.js` inside `-web.zip`;
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1120.6357.0\build-metadata.json -RequireInstallerAsset`: ASAR checks, 90s direct-launch smoke (`direct-exe-survived-offline-launch`), and offline feature probe (`22/51` visible, 0 problems / 0 contradictions / 0 warnings) all passed;
     - Installer: `dist/offline/codex-offline-26.1120.6357.0/codex-offline-26.1120.6357.0-setup.exe` (SHA256: `A00E48C3821C5B8E76793B078FBC302D7B1D30B83CE19C9D72EE8471F2A21D5B`).
  4. **Remaining risks**:
     - Interactive GUI install/uninstall paths were covered by `scripts/test/` and package verification rather than a clean-VM GUI walkthrough; inline plugin composer-icon loading may still log a non-fatal warning when `appServices.workspaceFiles.readBinary` is undefined (handled via catch -> `null` without affecting plugin detail rendering).

## 2026-11-27

### 中文

- 修复桌面端对话输入框底部不显示上下文用量圆圈的问题（在 `26.1120.5083.0` 定位并同步覆盖最新 Store 包 `26.1120.6357.0`）：
  1. **根因**：
     - 上游新增反向 Statsig 开关 `"1799487541"`：输入框上下文圆圈（`993845`）、`设置 → 通用 → 显示上下文用量` 开关（`25051`）与会话 token 用量订阅（`304470`/`308531`/`523871`）均要求 `!gate("1799487541")`。因 `"1799487541"` 未列入 `DESKTOP_GATE_DENYLIST`，离线「未知 gate 默认开启」补丁（`/*codex-offline:default-on-gate-atom*/`）将其置为 `true`，导致圆圈与设置项一起被隐藏。
     - `showContextWindowUsage`（存储键 `show-context-window-usage`）在上游主进程（`.vite/build/*.js`，含 `appServices.settings.readAll()`）与渲染器（`webview/assets/async/*.js`）中均默认 `default:!1`（`false`）。
  2. **修复落点**：
     - `web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs`：将 `"1799487541"` 加入 `DESKTOP_GATE_DENYLIST` 并补充反向开关注释；在 `DESKTOP_ASAR_PATCHES` 注册 `/*codex-offline:context-window-usage-default-on*/`（`kind: "patch"`, `tier: "required"`, `assert: "marker"`）。
     - `scripts/patch-app-asar.mjs`：新增 `patchContextWindowUsageDefaultOn` 并在主进程 bundle（6 个 `.vite/build/*.js`）与渲染器 bundle（2 个 `webview/assets/async/*.js`）双侧将 `showContextWindowUsage` 的 `default:!1` 翻转为 `!0/*codex-offline:context-window-usage-default-on*/`，未知形态 fail-closed；用户后续仍可在「设置 → 通用」中手动关闭并持久化覆盖。
     - `scripts/verify-offline-package.ps1`：校验 `OMIV` atom denylist 包含 `"1799487541"`、主进程与 webview 均命中 `/*codex-offline:context-window-usage-default-on*/`，且无残留 `default:!1` / `default:false`。
     - `web-gateway/gateway/test/capabilityContract.test.cjs`、`scripts/test/offline-ui-gates.test.cjs`：补充 `"1799487541"` denylist 断言、已注册补丁清单断言以及 `patchContextWindowUsageDefaultOn` 多形态/幂等/fail-closed 单元测试。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：288 项全部通过；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1120.6357.0` 完整离线包与安装器构建通过（`patch-app-asar.mjs` 零漂移，6 个主进程 bundle + 2 个 webview bundle 全部打上 `context-window-usage-default-on`，`app.asar` 抽检 `patchedCount: 8, residualCount: 0, omivDenied: true`）；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1120.6357.0\build-metadata.json -RequireInstallerAsset`：ASAR 校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）及离线功能探针（`22/51` 设置分区可见）全量通过；
     - 安装包路径：`dist/offline/codex-offline-26.1120.6357.0/codex-offline-26.1120.6357.0-setup.exe`（SHA256：`27F27F32103FB07346B2043EBEC59F41616530E9BAF7D192650100C0A898D016`）。
  4. **未覆盖风险**：离线直启冒烟与设置探针未在带 token 用量的真实交互式对话中点击「设置 → 通用 → 显示上下文用量」开关并观察对话圆圈显隐；`gate-report.mjs` 的 `CALL_SITE_RE` 对 webpack 形态的 `e(m.JW,"...")` / `(0,tD.Zj)("...")` 仍有漏扫，需另案增强（本次保持改动最小，未调整基线扫描器）。

### English

- Fixed missing composer context-window usage ring in Desktop builds (diagnosed on `26.1120.5083.0` and built/verified on latest Store payload `26.1120.6357.0`):
  1. **Root cause**:
     - Upstream introduced an inverted Statsig kill-switch gate `"1799487541"`: the composer context ring (`993845`), Settings → General → Show context usage toggle (`25051`), and thread token-usage subscription (`304470`/`308531`/`523871`) all require `!gate("1799487541")`. Because `"1799487541"` was missing from `DESKTOP_GATE_DENYLIST`, `/*codex-offline:default-on-gate-atom*/` defaulted it to `true` offline, hiding both the ring and the Settings toggle.
     - Upstream also defines `showContextWindowUsage` (`key: "show-context-window-usage"`) with `default: !1` in both main-process (`.vite/build/*.js`, backing `appServices.settings.readAll()`) and renderer (`webview/assets/async/*.js`) bundles.
  2. **Fixes applied**:
     - `web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs`: added `"1799487541"` to `DESKTOP_GATE_DENYLIST` and registered `/*codex-offline:context-window-usage-default-on*/` (`kind: "patch"`, `tier: "required"`, `assert: "marker"`) in `DESKTOP_ASAR_PATCHES`.
     - `scripts/patch-app-asar.mjs`: added `patchContextWindowUsageDefaultOn` and applied it to both `mainBundleFiles` (6 `.vite/build/*.js` files) and `webviewJsFiles` (2 `webview/assets/async/*.js` files), flipping `default:!1` to `!0/*codex-offline:context-window-usage-default-on*/` while keeping the setting toggleable in Settings → General and failing closed on drift.
     - `scripts/verify-offline-package.ps1`: verified `"1799487541"` in the patched `OMIV` denylist, `/*codex-offline:context-window-usage-default-on*/` in both main and webview bundles, and zero `default:!1`/`default:false` residuals.
     - `web-gateway/gateway/test/capabilityContract.test.cjs`, `scripts/test/offline-ui-gates.test.cjs`: added denylist, contract-list, and unit tests for `patchContextWindowUsageDefaultOn`.
  3. **Verification**:
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`: all 288 tests passed;
     - `npm --prefix .\web-gateway run build:gateway`: build succeeded;
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`: built `codex-offline-26.1120.6357.0` with zero patch drift (`patchedCount: 8, residualCount: 0, omivDenied: true` verified in `app.asar`);
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1120.6357.0\build-metadata.json -RequireInstallerAsset`: ASAR checks, 90s direct-launch smoke (`direct-exe-survived-offline-launch`), and offline feature probe (`22/51` visible) all passed;
     - Installer: `dist/offline/codex-offline-26.1120.6357.0/codex-offline-26.1120.6357.0-setup.exe` (SHA256: `27F27F32103FB07346B2043EBEC59F41616530E9BAF7D192650100C0A898D016`).
  4. **Residual risk**: direct-launch smoke and the settings probe do not drive a multi-turn conversation with live token usage or toggle `Show context usage` in the Settings UI; `gate-report.mjs`'s `CALL_SITE_RE` still does not parse webpack `e(m.JW,"...")` / `(0,tD.Zj)("...")` call sites (kept out of scope for minimal diff).

## 2026-11-25

### 中文

- 修复 `26.1120.5083.0` Store 包离线构建失败问题（CI Run `45465718175` / Issue #147）：
  1. **根因**：
     - 上游在 `26.1120.5083.0` 移除了冗余的 `resources/plugins/openai-bundled/plugins/chrome/scripts/browser-service.mjs`（以及同目录下的 `.wasm` 资源）；`plugins/chrome/scripts/browser-client.mjs` 仅保留通过 `globalThis.nodeRepl.rpc("browser", ...)` 调用服务的薄封装。
     - 运行时实际加载的浏览器服务位于两处：
       - `resources/plugins/openai-bundled/plugins/browser/scripts/browser-service.mjs`（由主进程 `early-bootstrap` 通过 `pluginName: "browser"` 注册给 `node_repl`）；
       - `resources/cua_node/bin/node_modules/@oai/browser-desktop/scripts/browser-service-core.mjs`（由 `cua_repl` / `unified-computer-use` 通过 `@oai/browser-desktop/service` 延迟加载，包含相同的 native-pipe 与 ambient-network 实现）。
     - `scripts/patch-app-asar.mjs`（`patchChromePluginScripts`）与 `scripts/verify-offline-package.ps1` 此前仅检查 `plugins/chrome/scripts/browser-service.mjs`；该文件移除后两处回退到薄封装 `plugins/chrome/scripts/browser-client.mjs`，导致 native-pipe 符号查找失败。
  2. **修复落点**：
     - `scripts/patch-app-asar.mjs`（`patchChromePluginScripts`）：优先定位并修补存在的 `plugins/browser/scripts/browser-service.mjs` 与 `plugins/chrome/scripts/browser-service.mjs`（两者均缺失时仍回退 `plugins/chrome/scripts/browser-client.mjs` 以保持 fail-closed），同时在存在 `resources/cua_node/bin/node_modules/@oai/browser-desktop/scripts/browser-service-core.mjs` 时一并修补；同步修补 `plugins/browser/scripts/check-native-host-manifest.js`（当存在时）以兼容中文 Windows `reg query` 输出；仍按 `plugins/chrome/scripts/browser-client.mjs` 计算 SHA256。
     - `scripts/verify-offline-package.ps1`：同步扩展浏览器服务与 `check-native-host-manifest.js` 校验，对所有命中的 bundled `browser-service.mjs` 与 `cua_node/.../browser-service-core.mjs` 执行 JS 语法检查及 6 个必需标记 / 已移除超时标记校验。
     - `scripts/test/current-bundle-compatibility.test.cjs`：新增 `26.1120` 布局（`plugins/browser/scripts/browser-service.mjs` + `cua_node/.../browser-service-core.mjs` + 缺失 bundled service 时的 fail-closed）回归测试，并更新 `verify-offline-package.ps1` 契约正则。
     - `docs/baselines/gate-baseline.json`、`docs/baselines/offline-features.json` 与 `docs/offline-features.md`：同步至 `26.1120.5083.0`（265 个 Statsig id，二次扫描 0 new / 0 gone / 0 changed；`22/51` 设置分区离线可见，相对 `26.1117.4957.0` 无变化）。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：287 项全部通过；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1120.5083.0` 完整离线包与安装器构建通过（`patch-app-asar.mjs` 全部补丁应用且零漂移）；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1120.5083.0\build-metadata.json -RequireInstallerAsset`：ASAR 与双浏览器服务运行时校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）及离线功能探针（`22/51` 设置分区可见，0 警告 0 报错）全量通过。
  4. **未覆盖风险**：未在真实 Chrome 扩展或 `@oai/browser-desktop` 实机浏览器会话中端到端驱动浏览器工具交互；`offline-feature-probe` 仅覆盖 API Key / 未登录模式下的设置导航可见性，不覆盖 ChatGPT 登录态或设置子页内部表单交互。

### English

- Fixed offline package build failure on Microsoft Store build `26.1120.5083.0` (CI Run `45465718175` / Issue #147):
  1. **Root cause**:
     - Upstream removed the duplicate `resources/plugins/openai-bundled/plugins/chrome/scripts/browser-service.mjs` (and its `.wasm` assets) in `26.1120.5083.0`; `plugins/chrome/scripts/browser-client.mjs` is only a thin RPC facade (`globalThis.nodeRepl.rpc("browser", ...)`).
     - The actual browser service implementations live in:
       - `resources/plugins/openai-bundled/plugins/browser/scripts/browser-service.mjs` (registered by `early-bootstrap` via `pluginName: "browser"` for `node_repl`), and
       - `resources/cua_node/bin/node_modules/@oai/browser-desktop/scripts/browser-service-core.mjs` (loaded by `cua_repl` / `unified-computer-use` via `@oai/browser-desktop/service`, carrying the same native-pipe and ambient-network logic).
     - Both `scripts/patch-app-asar.mjs` (`patchChromePluginScripts`) and `scripts/verify-offline-package.ps1` only checked `plugins/chrome/scripts/browser-service.mjs`, so after its removal they fell back to the thin `plugins/chrome/scripts/browser-client.mjs` facade and failed to locate native pipe symbols.
  2. **Fixes applied**:
     - `scripts/patch-app-asar.mjs` (`patchChromePluginScripts`): locate and patch every present bundled `browser-service.mjs` (`plugins/browser` and `plugins/chrome`, falling back to `plugins/chrome/scripts/browser-client.mjs` only when neither exists so a missing plugin service still fails closed), plus `resources/cua_node/bin/node_modules/@oai/browser-desktop/scripts/browser-service-core.mjs` when present; also patch `plugins/browser/scripts/check-native-host-manifest.js` when present for localized Windows `reg query` output; continue hashing `plugins/chrome/scripts/browser-client.mjs`.
     - `scripts/verify-offline-package.ps1`: extend syntax and marker verification to every present bundled `browser-service.mjs`, `cua_node/.../browser-service-core.mjs`, and `plugins/browser/scripts/check-native-host-manifest.js`.
     - `scripts/test/current-bundle-compatibility.test.cjs`: added a `26.1120` regression test covering `plugins/browser` + `cua_node` service patching and fail-closed fallback when both bundled `browser-service.mjs` files are absent, and updated verifier assertions.
     - `docs/baselines/gate-baseline.json`, `docs/baselines/offline-features.json`, and `docs/offline-features.md`: synced to `26.1120.5083.0` (265 Statsig ids, `0 new / 0 gone / 0 changed` on re-scan; `22/51` settings sections visible offline, unchanged from `26.1117.4957.0`).
  3. **Verification**:
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`: all 287 tests passed;
     - `npm --prefix .\web-gateway run build:gateway`: build succeeded;
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`: full offline package and installer build succeeded for `26.1120.5083.0` (`patch-app-asar.mjs` applied with zero drift);
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1120.5083.0\build-metadata.json -RequireInstallerAsset`: ASAR and dual browser-service verification, 90s direct-launch offline smoke (`direct-exe-survived-offline-launch`), and offline feature probe (`22/51` visible, 0 warnings, 0 errors) all passed.
  4. **Residual risk**: browser-tool execution was not driven end-to-end against a live Chrome extension or `@oai/browser-desktop` session; `offline-feature-probe` covers Settings navigation visibility in API-key / unauthenticated mode only, not authenticated ChatGPT mode or in-panel form interactions.

## 2026-11-21

### 中文

- 修复 `26.1117.3838.0` / `26.1117.4957.0` Store 包离线构建与验证失败问题（CI Run `44798197221` / `44866612542` / Issue #146）：
  1. **根因**（`patch-app-asar.mjs` 在 `26.1117` bundle 上共三处 required 补丁锚点漂移）：
     - **Chrome browser-use native pipe 直连补丁漂移（`/*codex-offline:browser-use-native-pipe-direct*/`）**：`resources/plugins/openai-bundled/plugins/chrome/scripts/browser-service.mjs` 的共享传输工厂将 `n.createConnection(e)` 包入 try/catch（失败时重抛 `browser_connect_failed` 诊断），socket 先存入临时变量再 `new <transport>(o,t)`；原 `transportFactoryMatch` 只匹配"直连 return"单一形态而失配。
     - **Workspace Dependencies 设置 gate 漂移（`/*codex-offline:workspace-dependencies-settings*/`）**：gate 求值从模块作用域赋值（`X=ge("3026692602")`）迁移进设置面板组件的 hook 调用 `(0,<hook>)(<eXbv别名>.D)`，再经 `wi(host, gate)` 合并决定是否渲染 Workspace Dependencies 分区；两个旧正则均失配。
     - **Custom 模型标签回退补丁漂移（`/*codex-offline:model-id-display-name-fallback*/`）**：`composer.mode.local.model.custom` 描述符删除了 `description:"Custom model from config"` 字段，导致 descriptor 锚点失配。
  2. **修复落点**：
     - `scripts/patch-app-asar.mjs`：
       - `patchChromeBrowserClient`：`transportFactoryMatch` 改为共享 guard 前缀 + 双形态匹配（直连 return / try-catch 包裹后 return，catch 翻译体仅做有界扫描），transport class 按形态取第 7/第 6 捕获组；
       - `patchWorkspaceDependenciesSettingsGate`：新增第三形态——先要求文件内存在 `{D:"3026692602"}` 导出映射（语义锚点、失败关闭），再将 `(0,*)(<eXbv别名>.D)` 的 hook 求值调用替换为 `!0/*marker*/`；下游 `wi` 对真值 gate 即开启分区，语义与旧补丁一致；
       - `patchModelDisplayNameFallback`：descriptor 与 fallbackPattern 中的 `description` 字段改为可选（兼容 `26.1111` 及更早形态）。
     - `scripts/test/current-bundle-compatibility.test.cjs`：补充 `26.1117` 三处新形态的回归测试（含无 gate-id 映射时失败关闭的用例）。
     - `scripts/test/model-availability-patches.test.cjs`：补充无 `description` 字段 + memo 化 formatter 分支的新 fixture。
  3. **CI 重试暴露的附加问题（直连冒烟就绪信号失效）**：
     - 深入定位（直接驱动 26.1117 包内 `codex.exe app-server` 验证）：CLI 对 `__codex_initialize__` 握手请求的响应时间约 2ms，**握手本身从未被阻塞**；curated 插件 `startup_sync` 在后台线程运行，不影响就绪。
     - 真正的失效点：26.1117 起主进程（main-process）日志不再转发到 `--enable-logging` 捕获的 stdout（渲染进程日志仍可见），而直连冒烟一直用主进程连接日志 `Codex CLI initialized` 作为 app-server 就绪信号，导致信号永远等不到。
     - 修复：就绪断言语义不变（本地 app-server 连接初始化完成），接受渲染进程侧 `Loading local plugin inventory` 作为同等信号（该 React Query 仅在本地连接初始化后才触发）；观察窗口 30s→90s（`scripts/verify-offline-package.ps1` 与 `scripts/offline-direct-launch-smoke.mjs`），与 `offline-feature-probe` 对齐。
     - 残余影响：`26.1117` 离线首次启动时后台会尝试 curated 插件同步并在约 30s 后失败，不影响使用；后续可考虑打包 curated 插件快照（`has_local_curated_plugins_snapshot` 可跳过存档回退）。
  4. **离线功能探针与基线同步（CI Run `44866612542` 在 `offline-feature-probe` 失败）**：
     - 根因：核对 `26.1117` 渲染层确认是上游能力变化，而非 Statsig gate 误放——
       - `code-review`：上游在 `Sptq` / `aeqi` / `B02U`（`CodeReviewAppSettings`）新增本地 LSP `Code Navigation` 标签页（经 `appServices.lsp.configuredLanguageIds` 驱动，无需 ChatGPT 登录或 gate），未登录时仅隐藏 `cloud` 与 `app` 标签页；
       - `notifications`：上游 `FRRX`（`use-visible-settings-sections`）在桌面端固定返回可见，`NotificationsSettingsPage` 对未登录桌面端展示本地通知开关与提示音选择，同时保持 `ChatGPT notifications` 区块隐藏；
       - 设置导航分组：上游将原 `personal` 分组拆分为 `profile`、`account`、`app`、`data-privacy`（共 7 组，仍为 51 个唯一 slug）。
     - 修复与同步：
       - `scripts/offline-feature-probe.mjs`：`GROUP_TITLES` 补全 `profile`、`account`、`app`、`data-privacy` 中文分组标题映射（保留 `personal` 以兼容历史 fixture）；
       - `scripts/test/offline-feature-probe.test.cjs`：新增 `26.1117` 七分组结构渲染中文标题的回归测试；
       - `scripts/offline-feature-expectations.json`：将 `notifications` 与 `code-review` 迁入 `expectVisible`，从 `expectHidden` 与 `notes` 中移除；
       - 通过 `offline-feature-probe.mjs --promote` 更新 `docs/baselines/offline-features.json` 与 `docs/offline-features.md` 至 `26.1117.4957.0`（`22/51` 设置分区离线可见）；
       - 同步 `docs/baselines/gate-baseline.json` 至 `26.1117.4957.0`（264 个 id，二次扫描 0 new / 0 gone / 0 changed）。
  5. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：286 项全部通过；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1117.4957.0` 完整离线包与安装器构建通过（所有 `patch-app-asar` 补丁均应用且无漂移告警）；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1117.4957.0\build-metadata.json -RequireInstallerAsset`：ASAR 补丁校验、90 秒直连离线启动冒烟（`direct-exe-survived-offline-launch`）与离线功能探针（`22/51` 设置分区可见，0 警告 0 报错）全量通过；
     - 产物路径：`dist\offline\codex-offline-26.1117.4957.0\codex-offline-26.1117.4957.0-setup.exe`（`SHA256`: `5381F7D99A28E2810EAA48D02BAD9AAA0E1600BAC1B7FADD69BA99BDD3B52F5C`）。
  6. **未覆盖风险**：`26.1117` 离线首次启动时后台 curated 插件同步约 30 秒后失败，不影响就绪与使用；`offline-feature-probe` 仅覆盖 API Key / 未登录模式下的设置导航可见性，不覆盖 ChatGPT 登录态或设置子页内部表单交互。

### English

- Fixed offline package build and verification failures on Microsoft Store builds `26.1117.3838.0` / `26.1117.4957.0` (CI Runs `44798197221` / `44866612542` / Issue #146):
  1. **Root causes** (three required patch anchors drifted on the `26.1117` bundle):
     - **Chrome browser-use native pipe direct patch drift (`/*codex-offline:browser-use-native-pipe-direct*/`)**: the shared transport factory in `resources/plugins/openai-bundled/plugins/chrome/scripts/browser-service.mjs` now wraps `n.createConnection(e)` in a try/catch that rethrows a `browser_connect_failed` diagnostic, stashing the socket in a temp var before `new <transport>(o,t)`; the single-shape `transportFactoryMatch` regex missed.
     - **Workspace Dependencies settings gate drift (`/*codex-offline:workspace-dependencies-settings*/`)**: gate evaluation moved from a module-scope assignment (`X=ge("3026692602")`) into an in-component hook call `(0,<hook>)(<eXbvAlias>.D)`, combined with the host via `wi(host, gate)` to decide whether the Workspace Dependencies section renders; both legacy regexes missed.
     - **Custom model-label fallback drift (`/*codex-offline:model-id-display-name-fallback*/`)**: the `composer.mode.local.model.custom` descriptor dropped its `description:"Custom model from config"` field, breaking the descriptor anchor.
  2. **Fixes applied**:
     - `scripts/patch-app-asar.mjs`:
       - `patchChromeBrowserClient`: `transportFactoryMatch` now uses a shared guard prefix with two accepted shapes (direct return / try-catch-wrapped return with only a bounded scan of the minified catch body); the transport class is taken from capture group 7 or 6 depending on the shape;
       - `patchWorkspaceDependenciesSettingsGate`: added a third shape — require the `{D:"3026692602"}` export mapping in the file first (semantic anchor, fail-closed), then force the `(0,*)(<eXbvAlias>.D)` hook evaluations to `!0/*marker*/`; downstream `wi` treats any truthy gate as enabled, matching the legacy patch semantics;
       - `patchModelDisplayNameFallback`: the `description` field in the descriptor and fallbackPattern is now optional (compatible with `26.1111` and earlier).
     - `scripts/test/current-bundle-compatibility.test.cjs`: added `26.1117` regression tests for all three shapes, including a fail-closed case without the gate-id mapping.
     - `scripts/test/model-availability-patches.test.cjs`: added a fixture for the description-less descriptor with the memo-ized formatter branch.
  3. **Follow-up found by the CI retry (direct-launch smoke readiness signal)**:
     - Deeper diagnosis (drove the bundled `codex.exe app-server` directly): the CLI answers the `__codex_initialize__` handshake in ~2ms — the handshake was never blocked; the curated-plugin `startup_sync` runs on a background thread and does not gate readiness.
     - The actual breakage: since `26.1117`, main-process logs are no longer forwarded to the `--enable-logging` captured stdout (renderer logs still are), and the direct-launch smoke used the main-process connection log `Codex CLI initialized` as its app-server readiness signal — so the signal never appeared.
     - Fix: readiness semantics unchanged (local app-server connection initialized); the renderer-side `Loading local plugin inventory` line is now accepted as an equivalent signal (that query only fires after the local connection initializes). The observation window also grew 30s → 90s in `scripts/verify-offline-package.ps1` and `scripts/offline-direct-launch-smoke.mjs`, matching `offline-feature-probe`.
     - Residual impact: on first offline launch `26.1117` still attempts the curated plugin sync in the background and fails after ~30s; harmless. A future improvement can ship a curated plugins snapshot (`has_local_curated_plugins_snapshot` skips the archive fallback).
  4. **Offline feature probe and baseline sync (CI Run `44866612542` failed in `offline-feature-probe`)**:
     - Root cause: inspecting the `26.1117` renderer confirmed genuine upstream capability changes rather than an unintended Statsig gate leak:
       - `code-review`: `Sptq` / `aeqi` / `B02U` (`CodeReviewAppSettings`) added a local LSP `Code Navigation` tab backed by `appServices.lsp.configuredLanguageIds` (no ChatGPT login or gate required), while `cloud` and `app` review tabs remain hidden without ChatGPT auth;
       - `notifications`: `FRRX` (`use-visible-settings-sections`) now makes `notifications` visible in the Codex desktop app, exposing local desktop notification toggles and sound settings in `NotificationsSettingsPage` while keeping `ChatGPT notifications` hidden unauthenticated;
       - Settings navigation groups: upstream split `personal` into `profile`, `account`, `app`, and `data-privacy` (7 groups, 51 unique slugs).
     - Fixes & baseline updates:
       - `scripts/offline-feature-probe.mjs`: added Chinese `GROUP_TITLES` mappings for `profile`, `account`, `app`, and `data-privacy` (keeping `personal` for older fixtures);
       - `scripts/test/offline-feature-probe.test.cjs`: added a regression test covering the 7-group split headings in `renderUserDocument`;
       - `scripts/offline-feature-expectations.json`: moved `notifications` and `code-review` to `expectVisible` and removed them from `expectHidden` and `notes`;
       - Promoted `docs/baselines/offline-features.json` and `docs/offline-features.md` to `26.1117.4957.0` via `offline-feature-probe.mjs --promote` (`22/51` sections visible);
       - Synced `docs/baselines/gate-baseline.json` to `26.1117.4957.0` (264 ids; second scan reports `0 new / 0 gone / 0 changed`).
  5. **Verification**:
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`: all 286 tests passed;
     - `npm --prefix .\web-gateway run build:gateway`: build succeeded;
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`: full offline package and installer build succeeded for `26.1117.4957.0` (all `patch-app-asar` patches applied with zero drift);
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1117.4957.0\build-metadata.json -RequireInstallerAsset`: ASAR patch verification, 90s direct-launch offline smoke (`direct-exe-survived-offline-launch`), and offline feature probe (`22/51` visible, 0 warnings, 0 errors) all passed;
     - Installer output: `dist\offline\codex-offline-26.1117.4957.0\codex-offline-26.1117.4957.0-setup.exe` (`SHA256`: `5381F7D99A28E2810EAA48D02BAD9AAA0E1600BAC1B7FADD69BA99BDD3B52F5C`).
  6. **Residual risk**: on first offline launch `26.1117` still attempts the background curated plugin sync and fails after ~30s; initialization and usage are unaffected. `offline-feature-probe` covers Settings navigation visibility in API-key / unauthenticated mode only, not authenticated ChatGPT mode or in-panel form interactions.


## 2026-11-18

### 中文

- 修复可选自定义模型目录缺少 `gpt-6.2-sol` 和 `gpt-6.2-astra`：当包内 CLI 对应的官方目录尚未包含这两个模型时，从最新官方目录补入并逐项校验内容指纹，同时应用自定义 Provider 请求兼容设置；离线包验证器会检查两个模型的可见性、API 支持和包内 CLI 的加载结果。

### English

- Added `gpt-6.2-sol` and `gpt-6.2-astra` to the optional custom-model catalog when missing from the bundled CLI's versioned catalog. The fallback entries are individually hash-pinned, receive the custom-provider compatibility settings, and are checked by the offline package verifier.

## 2026-11-15

### 中文

- 修复 `26.1111.2228.0`（内部 `26.1111.21308`）Store 包离线构建失败问题（CI Run `43629786150` / Issue #145）：
  1. **根因**：
     - **永久 worktree 起始引用解析器漂移（`/*codex-offline:worktree-head-ref*/`）**：`.vite/build/worker.js` 中的 `async function Sz(e,t,r)` 在 `if("HEAD"===t||"@"===t)` 前新增了非字符串分支（`if("string"!=typeof t){...fetchRemoteDefault...}`），导致原有 `patchWorktreeHeadRefResolver` 正则无法匹配。
     - **Computer Use 插件运行时路径解析器漂移（`/*codex-offline:computer-use-resource-runtime-paths*/`）**：`.vite/build/early-bootstrap-*.js` 将原同步 `for(...)` 遍历改为 `async function` + `.some(... .plugins.some(...))` 与条件 `await` 形态，导致 `COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE` 与 `verify-offline-package.ps1` 的 `COMPUTER_USE_CANONICAL_RUNTIME_PATHS_PATCHED_RE` 失配。
     - **已归档对话设置面板离线可见性形态漂移（`/*codex-offline:archived-settings-offline-local-visibility*/`）**：`webview/assets/async/678916.*.js` 将 `isError` / `isLocalArchiveError` / `isDurableArchiveError` / `chatGptArchiveError` 统一重构为 `archiveSources` 数组 prop（包含 `"device"`、`"cloudChats"`、`"chatgpt"`），原有 `isError` / `chatGptArchiveError` 锚点失效。
  2. **修复落点**：
     - `scripts/patch-app-asar.mjs`：
       - 更新 `patchWorktreeHeadRefResolver` 正则前瞻，支持 `if("HEAD"===t||"@"===t)` 前的可选非字符串分支前缀；
       - 更新 `COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE`，兼容同步 `for(...)` 与 `26.1111` 的 `async function` + `.some(... .plugins.some(...))` 形态；
       - 扩展 `patchArchivedSettingsOfflineVisibility`，匹配 `archiveSources` prop 并仅保留 `e.source === \`device\``，在离线时屏蔽云端归档失败行并保持本地空状态/列表可见。
     - `scripts/verify-offline-package.ps1`：同步更新 `COMPUTER_USE_CANONICAL_RUNTIME_PATHS_PATCHED_RE` 与 `archivedSettingsOfflineLocalVisibilityPatched` 校验正则。
     - `scripts/test/current-bundle-compatibility.test.cjs`：补充 `26.1111` 三处补丁与校验器的回归单元测试（含幂等性与失败关闭用例）。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：全部测试通过；
     - `npm --prefix .\web-gateway run build:gateway`：构建通过；
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`：`codex-offline-26.1111.2228.0` 离线包与安装器构建通过（所有 `patch-app-asar` 补丁均应用且无漂移告警）；
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1111.2228.0\build-metadata.json`：ASAR 补丁校验、30 秒直连离线启动冒烟与离线功能探针（20/51 设置分区可见）全量通过；
     - 产物路径：`dist\offline\codex-offline-26.1111.2228.0\codex-offline-26.1111.2228.0-setup.exe`（`SHA256`: `AA333B9ADB4FE4A98090C6492CE6682C55B8B8DB576E327710DF904C1625B943`）。

### English

- Fixed offline package build failure on Microsoft Store build `26.1111.2228.0` (internal `26.1111.21308`, CI Run `43629786150` / Issue #145):
  1. **Root causes**:
     - **Worktree starting-ref resolver drift (`/*codex-offline:worktree-head-ref*/`)**: `.vite/build/worker.js` added a non-string guard (`if("string"!=typeof t){...fetchRemoteDefault...}`) before `if("HEAD"===t||"@"===t)`, causing `patchWorktreeHeadRefResolver` to miss.
     - **Computer Use runtime path resolver drift (`/*codex-offline:computer-use-resource-runtime-paths*/`)**: `.vite/build/early-bootstrap-*.js` switched from a synchronous `for(...)` loop to an `async function` using `.some(... .plugins.some(...))` and a conditional `await`, causing `COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE` and verifier `COMPUTER_USE_CANONICAL_RUNTIME_PATHS_PATCHED_RE` to miss.
     - **Archived settings offline local visibility drift (`/*codex-offline:archived-settings-offline-local-visibility*/`)**: `webview/assets/async/678916.*.js` replaced individual `isError` / `isLocalArchiveError` / `isDurableArchiveError` / `chatGptArchiveError` props with a unified `archiveSources` array (`device`, `cloudChats`, `chatgpt`), breaking the previous prop anchor.
  2. **Fixes applied**:
     - `scripts/patch-app-asar.mjs`: Updated `patchWorktreeHeadRefResolver` to allow the optional non-string guard before `HEAD`/`@`; updated `COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE` for the `async function` `.some(...)` layout; added `archiveSources` handling in `patchArchivedSettingsOfflineVisibility` filtering to `device` so offline cloud archive failures stay suppressed while local archive state stays intact.
     - `scripts/verify-offline-package.ps1`: Updated `COMPUTER_USE_CANONICAL_RUNTIME_PATHS_PATCHED_RE` and `archivedSettingsOfflineLocalVisibilityPatched` regexes to verify the `26.1111` patched shapes.
     - `scripts/test/current-bundle-compatibility.test.cjs`: Added regression, idempotency, and fail-closed unit tests covering all three `26.1111` patches and verifier assertions.
  3. **Verification**:
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`: All tests passed;
     - `npm --prefix .\web-gateway run build:gateway`: Build succeeded;
     - `pwsh -NoProfile -File .\scripts\build-offline-package.ps1 -RequireInstaller`: Built `codex-offline-26.1111.2228.0` cleanly with no patch drift warnings;
     - `pwsh -NoProfile -File .\scripts\verify-offline-package.ps1 -BuildMetadataPath .\dist\offline\codex-offline-26.1111.2228.0\build-metadata.json`: Passed ASAR checks, 30s direct-launch offline smoke, and offline feature probe (`20/51` settings sections visible);
     - Installer path: `dist\offline\codex-offline-26.1111.2228.0\codex-offline-26.1111.2228.0-setup.exe` (`SHA256`: `AA333B9ADB4FE4A98090C6492CE6682C55B8B8DB576E327710DF904C1625B943`).

## 2026-11-12

### 中文

- 修复桌面端聊天分支（Fork chat）依然报错 `Failed to fork chat` 的问题（Issue #143 追修）：
  1. **根因**：
     - Electron 桌面端的会话分支与 Capnweb RPC 调用（如 `AppServerManager.forkConversationFromLatest`）是通过 MessagePort 直接调用主进程服务，主进程随后直接向通过 `child_process.spawn` 启动的 `codex.exe app-server` 子进程写入 stdio JSON-RPC 行。
     - 该调用链路完全不经过 Electron 的 `message-from-view` IPC 通道，因此前序仅在 `ipcMain` 拦截清洗的方案在桌面端完全未生效。带有残缺 `mcp_servers.codex_app` 的 `thread/fork` 请求仍旧直接进入 Rust 解析器并抛出 `-32600 failed to load configuration: invalid transport in mcp_servers.codex_app`，导致界面弹出 `Failed to fork chat` 错误 Toast。
  2. **修复**：
     - `scripts/desktop-patches/init.cjs`：在主进程中拦截 `child_process.spawn`，识别参数包含 `app-server` 的子进程并包装其 `stdin.write` 与 `stdin.end` 管道。对所有写入底层 Rust 服务的 JSON-RPC 请求流执行行缓冲与实时解析，对含有 `"config"` 的请求调用共享契约 `sanitizeCodexAppMcpConfig` 彻底剥离缺失 transport 的 `codex_app` 配置。在主进程与底层服务的唯一物理通信边界完成统一清洗，免疫前端及主进程内部实现与函数名漂移。
     - `scripts/test/model-availability-patches.test.cjs`：补充针对 `init.cjs` 中 `child_process.spawn` stdio 拦截、跨 chunk 分包缓冲和配置清洗的单元测试。

### English

- Fixed desktop chat branching (Fork chat) still failing with `Failed to fork chat` (Issue #143 follow-up):
  1. **Root cause**:
     - Desktop conversation branching via Capnweb RPC (`AppServerManager.forkConversationFromLatest`) communicates directly from the renderer over MessagePort to the main process, which writes JSON-RPC lines directly to the stdio of the `codex.exe app-server` child process spawned via `child_process.spawn`.
     - This execution path never routes through Electron's `message-from-view` IPC channel. Consequently, the previous `ipcMain` interception hook was never triggered on desktop, and `thread/fork` requests containing invalid `mcp_servers.codex_app` reached the Rust deserializer directly, failing with `-32600 failed to load configuration: invalid transport in mcp_servers.codex_app`.
  2. **Fixes applied**:
     - `scripts/desktop-patches/init.cjs`: Hooked `child_process.spawn` to detect `app-server` child processes and wrapped their `stdin.write` / `stdin.end` streams. Sanitizes buffered JSON-RPC lines containing `"config"` using the shared `sanitizeCodexAppMcpConfig` contract before writing to the Rust process, cleanly stripping invalid `codex_app` configurations regardless of upstream RPC shifts.
     - `scripts/test/model-availability-patches.test.cjs`: Added unit tests verifying `init.cjs` child process stdio interception, line buffering across chunks, and config sanitization.

## 2026-11-11

### 中文

- 修复 26.1103.4239.0 / 26.1103.7773.0 语言切换为中文无法显示（锁死为英文）与创建聊天分支（Fork chat）失败问题：
  1. **根因**：
     - **语言显示问题**：
       - 上游 Rspack/SWC 压缩器在近期构建产物中将模板字符串反引号更改为普通字符串双引号字面量：`.get("enable_i18n",!1)` 与 `.get("locale_source","IDE")`。原有 `scripts/patch-app-asar.mjs`、`web-gateway/gateway/src/official/assetPatches.ts` 以及 `scripts/verify-offline-package.ps1` 仅匹配反引号语法 `.get(\`enable_i18n\`,!1)`，未能命中双引号形态，导致渲染进程静态补丁遗漏，`enable_i18n` 依然为 `false`。当 `enable_i18n` 为 `false` 时，前端语言包（`zh-CN.json`）动态引入被完全跳过，传给 `IntlProvider` 的 `messages` 为 `undefined`，界面被固定锁死在英文回退。
       - 运行期 Statsig 动态配置 `72216192`（`enable_i18n: true`, `locale_source: "SYSTEM"`）未在 `capabilityContractData.cjs` 共享契约中预置种子，导致离线桌面端和 Web Gateway 运行期 Statsig 初始化未携带默认国际化开关。
     - **创建聊天分支失败**：
       - 桌面端 renderer 在用户点击“创建分支”（Fork chat / `thread/fork`）时，通过 `readCodexConfig` 读取的配置中携带了扁平键 `"mcp_servers.codex_app": { enabled_tools: ["create_thread", "send_message_to_thread", "handoff_thread", "fork_thread"] }`。
       - 该对象仅声明了工具启用列表，缺少 `command` 或 `url` 传输（transport）参数。当该 payload 传递给底层 Rust `codex app-server` 时，Rust 反序列化解析器校验失败，抛出错误：`-32600 failed to load configuration: invalid transport in mcp_servers.codex_app`，导致创建分支立即弹出错误 Toast。
       - 此前 Gateway `appServerBridge.ts` 仅检测带尾随点的 `"mcp_servers.codex_app."` 前缀，未剔除无尾随点的扁平键 `"mcp_servers.codex_app"`，且 `viewMessages.ts` 未对 `thread/fork` 记录工作区映射元数据；桌面端 `scripts/desktop-patches/init.cjs` 亦未在 `mcp-request` 通道上清洗缺少 transport 的 `codex_app` 配置。
  2. **修复落点**：
     - `web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs`：
       - 在 `STATSIG_DEFAULT_DYNAMIC_CONFIGS` 中加入 `"72216192": { enable_i18n: true, locale_source: "SYSTEM" }`，确保桌面端和 Web Gateway 默认生效。
       - 实现并导出统一共享契约函数 `sanitizeCodexAppMcpConfig`，严格检查并清理缺少有效 `command` 或 `url` 传输定义的扁平键 `"mcp_servers.codex_app"`、点号前缀 `"mcp_servers.codex_app.*"` 以及嵌套对象 `mcp_servers.codex_app`。
     - `web-gateway/gateway/src/ipc/codex/appServerBridge.ts`：引入共享契约 `sanitizeCodexAppMcpConfig`，在会话启动与恢复时清洗请求配置。
     - `web-gateway/gateway/src/ipc/codex/viewMessages.ts`：支持 `thread/fork` 调用后通过 `workspaceRuntime.recordThreadStartMetadata` 记录分支会话与工作区映射。
     - `scripts/desktop-patches/init.cjs`：在 `ipcMain.handle` 与 `ipcMain.on` 的 `codex_desktop:message-from-view` 及 `message-from-view` 通道中，拦截 `mcp-request`（`thread/start`、`thread/resume`、`thread/fork`、`turn/start`）与 `thread-prewarm-start`，调用 `sanitizeCodexAppMcpConfig` 过滤缺失 transport 的配置。
     - `scripts/patch-app-asar.mjs`：更新 webview 资源补丁逻辑，同时支持反引号与双引号两种匹配形态（`I18N_NEEDLES` / `LOCALE_SOURCE_NEEDLES`）。
     - `web-gateway/gateway/src/official/assetPatches.ts`：更新 `patchI18nDefaultsChunk` 兼容反引号与双引号形态。
     - `scripts/verify-offline-package.ps1`：将未补丁标记检查正则更新为同时断言反引号与双引号形态 `/\.get\([`"](enable_i18n|locale_source)[`"]/`。
     - `scripts/build-api-model-catalog.mjs`：同步 DeepSeek 官方脚本最新更新（`minimal_client_version` 升至 `0.164.0`），更新固化的 `DEEPSEEK_CATALOG_SHA256` 为 `b97bf97e8226dee76bcfc9dcc503e11ef96cd2ca56371acd30f1f54c2f0396bb`，消除 CI 离线模型目录生成校验失败。
     - 单元测试：在 `capabilityContract.test.cjs`、`webCompat26908.test.cjs`、`model-availability-patches.test.cjs` 中补充了针对国际化配置种子、分支创建配置清洗、网关分发与桌面 IPC 拦截的测试用例。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：全量 274 项测试通过；
     - `npm --prefix .\web-gateway run build:gateway`：构建成功；
     - `build-offline-package.ps1 -RequireInstaller`：离线包与安装程序构建成功；
     - `verify-offline-package.ps1`：完整性断言、30 秒启动冒烟测试与离线功能探针全量通过（20/51 设置分区可见）；
     - 产物：`dist\offline\codex-offline-26.1103.7773.0\`，`codex-offline-26.1103.7773.0-setup.exe` SHA256=`D17871A52CA311D3094DF32B1CE6D07F44F7E62B94FCDD6B20DB1D4297FDD0EC`。

### English

- Fixed Chinese language display failure (stuck on English fallback) and chat branch forking failure (`thread/fork` toast error) in 26.1103.4239.0 / 26.1103.7773.0:
  1. **Root cause**:
     - **Language display issue**:
       - Upstream Rspack/SWC minifier changed template backticks to double-quoted string literals: `.get("enable_i18n",!1)` and `.get("locale_source","IDE")`. Existing matchers in `scripts/patch-app-asar.mjs`, `web-gateway/gateway/src/official/assetPatches.ts`, and `scripts/verify-offline-package.ps1` only checked for template backticks `.get(\`enable_i18n\`,!1)`, leaving `enable_i18n` as `false` in the webview bundle. When `enable_i18n` is `false`, dynamic import of the locale messages (`zh-CN.json`) is skipped entirely and `messages` passed to `IntlProvider` is `undefined`, locking the UI in the English fallback.
       - Statsig dynamic config `72216192` (`enable_i18n: true`, `locale_source: "SYSTEM"`) was not seeded in `capabilityContractData.cjs`, leaving offline desktop and Web Gateway runtimes without the default i18n dynamic config.
     - **Chat branch forking failure**:
       - When clicking "Fork chat", the desktop renderer invokes `thread/fork` with a configuration containing flat `"mcp_servers.codex_app": { enabled_tools: ["create_thread", "send_message_to_thread", "handoff_thread", "fork_thread"] }`.
       - Because this object specifies tools without a valid transport (`command` or `url`), Rust `codex app-server` fails deserialization with `-32600 failed to load configuration: invalid transport in mcp_servers.codex_app`, immediately surfacing the error toast.
       - Previously, Gateway's `appServerBridge.ts` only checked for `"mcp_servers.codex_app."` (with trailing dot), ignoring the exact flat key, and did not record thread-workspace metadata for `thread/fork`. Desktop's `init.cjs` also lacked `mcp-request` interception to strip transportless `codex_app` configs.
  2. **Fixes applied**:
     - `web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs`:
       - Seeded dynamic config `"72216192": { enable_i18n: true, locale_source: "SYSTEM" }` into `STATSIG_DEFAULT_DYNAMIC_CONFIGS`.
       - Implemented and exported `sanitizeCodexAppMcpConfig` in the shared capability contract to strip flat `"mcp_servers.codex_app"`, dotted keys, and nested servers without transport.
     - `web-gateway/gateway/src/ipc/codex/appServerBridge.ts`: Sanitized conversation configs via `sanitizeCodexAppMcpConfig`.
     - `web-gateway/gateway/src/ipc/codex/viewMessages.ts`: Recorded thread workspace metadata on `thread/fork` via `workspaceRuntime.recordThreadStartMetadata`.
     - `scripts/desktop-patches/init.cjs`: Wrapped `ipcMain.handle` and `ipcMain.on` on `message-from-view` channels to sanitize `mcp-request` and `thread-prewarm-start` payloads.
     - `scripts/patch-app-asar.mjs` & `web-gateway/gateway/src/official/assetPatches.ts`: Supported both backtick and double-quote variations for `enable_i18n` and `locale_source`.
     - `scripts/verify-offline-package.ps1`: Updated verification regexes to assert both backtick and double-quote needle variations.
     - `scripts/build-api-model-catalog.mjs`: Updated pinned `DEEPSEEK_CATALOG_SHA256` to `b97bf97e8226dee76bcfc9dcc503e11ef96cd2ca56371acd30f1f54c2f0396bb` following upstream DeepSeek setup script update (`minimal_client_version` bump to `0.164.0`).
     - Unit tests: Added test coverage in `capabilityContract.test.cjs`, `webCompat26908.test.cjs`, and `model-availability-patches.test.cjs`.
  3. **Verification**:
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`: all 274 unit tests passed;
     - `npm --prefix .\web-gateway run build:gateway`: succeeded;
     - `build-offline-package.ps1 -RequireInstaller`: package and installer compiled successfully;
     - `verify-offline-package.ps1`: all package integrity checks, 30s launch smoke test, and offline feature probes passed (20/51 settings sections visible);
     - Output: `dist\offline\codex-offline-26.1103.7773.0\`, `codex-offline-26.1103.7773.0-setup.exe` SHA256=`D17871A52CA311D3094DF32B1CE6D07F44F7E62B94FCDD6B20DB1D4297FDD0EC`.

## 2026-11-07

### 中文

- 修复 26.1103.4239.0（及 26.1103.3517.0）离线包构建与 CI 失败（Issue #142）：
  1. **根因**：上游推送新版本 `26.1103.4239.0`，引入了三处代码形态漂移：
     - **归档会话生成器匿名化**：`scripts/patch-app-asar.mjs` 中 `ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE` 原本强制要求命名生成器函数 `async function*(?<fn>[A-Za-z_$][\w$]*)`，但在 26.1103 中被打包混淆为匿名生成器表达式 `return async function*(e,t,a){...}`，导致无法匹配并报错 `Could not locate renderer archived thread list pagination to patch.`。
     - **侧边栏 Activity 优先级门禁重构**：`patchSidebarActivitySurface` 原本匹配 26.1016 的函数形态 `function PWa(){let e=Qv(IWa),t=Z(l_);return e&&t.status!==\`denied\`}`，在 26.1103 中被内联为原子选择器 getter：`({get:e})=>e(i.JW,"4039078146")&&"denied"!==e(a.EB).status`，导致静态补丁失配并报错 `Could not locate the sidebar Activity priority surface.`。
     - **浏览器插件（browser-use）描述符迁移函数内联**：`scripts/patch-app-asar.mjs` 中的 `BROWSER_USE_DESCRIPTOR_CURRENT_RE` 预期 `migrate:[A-Za-z_$][\w$]*\}` 变量引用形态，而在 26.1103 中被直接内联为异步函数字面量 `migrate:async function(e){...}`，导致 browser-use 描述符未被命中，触发离线包验证器报错 `Bundled browser-use descriptor was not patched for offline marketplace materialization.`。
  2. **修复落点**：
     - `scripts/patch-app-asar.mjs`：
       - `ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE`：放宽生成器函数名为可选 `(?<fn>[A-Za-z_$][\w$]*)?`，并在替换中使用 `${fn ?? ''}`，兼容匿名生成器表达式。
       - `patchSidebarActivitySurface`：更新为单一形态（Single-shape）原子选择器正则，匹配 `({get:e})=>e(i.JW,"4039078146")&&"denied"!==e(a.EB).status` 并替换为 `({get:e})=>!0/*codex-offline:sidebar-activity-view*/&&...`。
       - `BROWSER_USE_DESCRIPTOR_CURRENT_RE` 与 `BROWSER_USE_DESCRIPTOR_CURRENT_PATCHED_RE`：将尾部锚点改为 `,migrate:`，支持内联 `migrate:async function` 描述符。
     - `scripts/verify-offline-package.ps1`：
       - 同步更新 `sidebarActivityPatchedSurfaceRe`、`sidebarActivityUnpatchedSurfaceRe` 和 `BROWSER_USE_DESCRIPTOR_CURRENT_PATCHED_RE`，保持离线包验证器与补丁器断言精确一致。
     - `scripts/test/offline-ui-gates.test.cjs`、`scripts/test/current-bundle-compatibility.test.cjs`：
       - 更新测试桩代码为 26.1103 选择器形态；增加对匿名生成器表达式和内联 `migrate:async function` 的单元测试。
  3. **验证结果**：
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`：全量 271 项测试通过；
     - `npm --prefix .\web-gateway run build:gateway`：构建成功；
     - `build-offline-package.ps1 -RequireInstaller`：离线包与安装程序构建成功；
     - `verify-offline-package.ps1`：完整性断言、30 秒启动冒烟测试与离线功能探针全量通过（20/51 设置分区可见）；
     - 产物：`dist\offline\codex-offline-26.1103.4239.0\`，`codex-offline-26.1103.4239.0-setup.exe` SHA256=`A1595A659354D771920AA20BEDFC7894312168059BF508309174D36E364732D8`。

### English

- Fixed 26.1103.4239.0 (and 26.1103.3517.0) offline package build and CI failures (Issue #142):
  1. **Root cause**: Upstream pushed new release `26.1103.4239.0`, introducing three syntactic/structural bundle drifts:
     - **Anonymous archived threads generator**: `ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE` in `scripts/patch-app-asar.mjs` strictly required a named generator function `async function*(?<fn>...)`, but 26.1103 minified it as an anonymous generator expression `return async function*(e,t,a){...}`.
     - **Sidebar Activity priority gate atom refactoring**: `patchSidebarActivitySurface` expected the function-style gate check `function PWa(){let e=Qv(IWa),t=Z(l_);return e&&t.status!==\`denied\`}`, which was refactored in 26.1103 into an atom selector getter: `({get:e})=>e(i.JW,"4039078146")&&"denied"!==e(a.EB).status`.
     - **Inlined browser-use migration function**: `BROWSER_USE_DESCRIPTOR_CURRENT_RE` expected a variable reference `migrate:[A-Za-z_$][\w$]*\}`, but 26.1103 inlined the async migration handler `migrate:async function(e){...}` directly, causing the descriptor patch to be missed and failing offline package verification.
  2. **Fixes applied**:
     - `scripts/patch-app-asar.mjs`:
       - `ARCHIVED_THREADS_DATA_CONTROLS_CURRENT_RE`: made function name group optional `(?<fn>[A-Za-z_$][\w$]*)?` and replaced with `${fn ?? ''}`.
       - `patchSidebarActivitySurface`: updated single-shape matcher for the atom selector pattern `({get:e})=>e(i.JW,"4039078146")&&...` replacing with `({get:e})=>!0/*codex-offline:sidebar-activity-view*/&&...`.
       - `BROWSER_USE_DESCRIPTOR_CURRENT_RE` / `BROWSER_USE_DESCRIPTOR_CURRENT_PATCHED_RE`: anchored on `,migrate:` to support inlined async migration handlers.
     - `scripts/verify-offline-package.ps1`:
       - Synchronized `sidebarActivityPatchedSurfaceRe`, `sidebarActivityUnpatchedSurfaceRe`, and `BROWSER_USE_DESCRIPTOR_CURRENT_PATCHED_RE`.
     - `scripts/test/offline-ui-gates.test.cjs`, `scripts/test/current-bundle-compatibility.test.cjs`:
       - Updated fixtures and added tests for anonymous generator expressions and inlined `migrate:async function`.
  3. **Verification**:
     - `node --test .\scripts\test\*.test.cjs .\web-gateway\gateway\test\*.test.cjs`: all 271 unit tests passed;
     - `npm --prefix .\web-gateway run build:gateway`: succeeded;
     - `build-offline-package.ps1 -RequireInstaller`: package and installer compiled successfully;
     - `verify-offline-package.ps1`: all package integrity checks, 30s launch smoke test, and offline feature probes passed (20/51 settings sections visible);
     - Output: `dist\offline\codex-offline-26.1103.4239.0\`, `codex-offline-26.1103.4239.0-setup.exe` SHA256=`A1595A659354D771920AA20BEDFC7894312168059BF508309174D36E364732D8`.

## 2026-11-05

### 中文

- 修复 26.1029.7803.0 离线包构建与 CI 失败：
  1. **根因**：上游在 26.1029.7803.0 中升级了打包与压缩混淆工具链（由 Vite/Rollup 切换至 Rspack，并升级 swc/terser 压缩器），引入了多项结构与代码形态漂移：
     - **Webview 静态资源结构与命名调整**：Webview 入口脚本由原 `assets/index-*.js` 变为按 `assets/<id>.<hash>.js` 命名并在 `index.html` 动态引入；异步 chunk 全部迁移至 `webview/assets/async/<id>.<hash>.js`。解压验证脚本、Web Zip 校验以及探针脚本因严格按旧命名与非递归正则匹配而报错。
     - **设置页代码拆分与模块解耦**：设置页与导航逻辑被拆入 `assets/async/` 下的数字 chunk（如 `968499...`），原 `import-settings-gate-*.js` 独立 chunk 被并入通用数字 chunk。当前由 `capabilityContractData.cjs` 启用的设置导入 gate `3278809559` 被移至 `572868...` chunk，导致旧版基于文件名寻找 gate chunk 的逻辑失效。
     - **useServiceTierAccess Hook 独立切分**：`useServiceTierAccess` 被拆分到 7 个独立的 async chunk 中，且这些 chunk 中不再包含内联字面量 `'fast_mode'`，触发了 `patchFastModeAvailability` 前置守卫跳过，导致 Fast mode 补丁残留。
     - **代码混淆模式漂移**：
       - 操作数顺序颠倒：出现大量 `null==x` / `0===x.length` / `null!=f` 等 Yoda 条件句式；
       - 函数调用间接化：大量导出函数调用变更为 `(0, r.fn)(...)`；
       - 正则字符类与转义：`patchSidebarActivitySurface` 中变量名匹配字符类转义异常；`patchExternalAgentConfigDirectGateCalls` 与 `patchDirectStatsigGateCalls` 双引号/反引号混用；
       - `bundled_plugins_marketplace_install_failed` 异常处理块移除 `install-wsl` 分支且变量名提取需适配 `null!=s`。
  2. **修复落点**：
     - `scripts/patch-app-asar.mjs`：
       - `patchFastModeAvailability`：放宽守卫允许匹配包含 `serviceTierAccess` 的 async chunk，适配操作数反转与 `(0, i.W6)(f)` 间接调用；
       - `patchSidebarActivitySurface`：修正正则字符类 `[\w$]`，适配操作数反转与单双引号；
       - `patchUnauthenticatedCapabilityDefaultOn`：支持 `null==authMethod` 与双引号，规范化替换代码保证幂等；
       - `patchDirectStatsigGateCalls`、`patchDefaultOnStatsigGateAtom`、`patchOfflineNetworkModeDefaults`、`patchArchivedThreadsListHostQuery`、`patchArchivedThreadsLocalArchiveVisibility`：适配 `(0, ...)` 间接调用与 Yoda 条件；
       - `patchBundledPluginCacheLockNonfatal`：适配 `26.1029` 中 `null!=s` 结构。
     - `scripts/extract-webview-from-asar.mjs`、`scripts/verify-offline-package.ps1`、`scripts/offline-feature-probe.mjs`、`scripts/build-cross-platform.sh`、`scripts/setup-linux.sh`：
       - Webview 资源解析支持通过 `index.html` 查找 entry scripts，并将 webview asset 正则改为递归匹配 `webview/assets/**/*.js`；
       - `verify-offline-package.ps1` 增加对数字 async chunk 中 gate `3278809559` 的解析提取；支持 `tar.exe` 提速解压与自定义 `$WorkRoot`。
     - `web-gateway/gateway/src/official/assetPatches.ts`：
       - 同步更新 `patchFastModeChunk` 正则，适配操作数反转与间接调用。
     - `scripts/test/current-bundle-compatibility.test.cjs`、`scripts/test/offline-ui-gates.test.cjs`、`web-gateway/gateway/test/officialAssetPatches.test.cjs`：
       - 增加针对 26.1029.7803.0 混淆形态的单元测试。
  3. **功能探针与 Gate 基线更新**：
     - 运行 `offline-feature-probe` 确认 20/51 设置分区可见，金标准全部满足，0 矛盾；
     - 执行 `--promote` 刷新基线至 26.1029.7803.0，更新 `docs/baselines/offline-features.json` 与 `docs/offline-features.md`；
     - 更新 `docs/baselines/gate-baseline.json`，完成全量 Statsig gate 审阅。
  4. **验证**：
     - `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 270 项单元测试全量通过；
     - `npm --prefix ./web-gateway run build:gateway` 成功；
     - `build-offline-package.ps1 -RequireInstaller` 离线包与安装程序构建成功；
     - `verify-offline-package.ps1` 完整性断言、30 秒启动冒烟测试与离线功能探针全量通过；
     - 产物：`dist\offline\codex-offline-26.1029.7803.0\`，setup.exe SHA256=`48FAEFFB42F9DB676B5386D66BE56CEEEDE49119D1E780C3A4456925D4699779`。

### English

- Fixed 26.1029.7803.0 offline package build and CI failures:
  1. **Root cause**: Upstream upgraded its bundling and minification toolchain in 26.1029.7803.0 (migrating from Vite/Rollup to Rspack and updating swc/terser minifiers), introducing structural and syntactic drift:
     - **Webview static asset layout changes**: Webview entry script was renamed from `assets/index-*.js` to `assets/<id>.<hash>.js` dynamically referenced in `index.html`; asynchronous chunks moved into `webview/assets/async/<id>.<hash>.js`. Package extraction, web zip verification, and probe scripts failed due to rigid non-recursive asset path checks.
     - **Settings code splitting**: Settings navigation logic was relocated to numeric chunks under `assets/async/` (e.g. `968499...`), and the standalone `import-settings-gate-*.js` chunk was merged into numeric modules. Active import gate `3278809559` enabled by `capabilityContractData.cjs` moved to `572868...`, breaking legacy gate file search.
     - **useServiceTierAccess hook splitting**: Upstream split `useServiceTierAccess` into 7 separate async chunks without an inline `'fast_mode'` string literal, causing `patchFastModeAvailability`'s entry guard to skip patching and trigger residual checks in verification.
     - **Minification pattern drift**:
       - Inverted operands: widespread Yoda conditions such as `null==x`, `0===x.length`, `null!=f`;
       - Indirect ES module function invocations: `(0, r.fn)(...)`;
       - Character class escapes & quote variations: regex escape issue in `patchSidebarActivitySurface`; mixed double/backtick quotes in gate matchers;
       - `bundled_plugins_marketplace_install_failed` error handling removed `install-wsl` case and required matching `null!=s`.
  2. **Fixes**:
     - `scripts/patch-app-asar.mjs`:
       - `patchFastModeAvailability`: Broadened guard to allow chunks containing `serviceTierAccess`, adapting to inverted operands and `(0, i.W6)(f)` indirect calls;
       - `patchSidebarActivitySurface`: Fixed regex character class `[\w$]`, handling inverted operands and quote styles;
       - `patchUnauthenticatedCapabilityDefaultOn`: Supported `null==authMethod` and double quotes, ensuring canonical replacement;
       - `patchDirectStatsigGateCalls`, `patchDefaultOnStatsigGateAtom`, `patchOfflineNetworkModeDefaults`, `patchArchivedThreadsListHostQuery`, `patchArchivedThreadsLocalArchiveVisibility`: Adapted to indirect calls `(0, ...)` and Yoda conditions;
       - `patchBundledPluginCacheLockNonfatal`: Supported 26.1029's `null!=s` pattern.
     - `scripts/extract-webview-from-asar.mjs`, `scripts/verify-offline-package.ps1`, `scripts/offline-feature-probe.mjs`, `scripts/build-cross-platform.sh`, `scripts/setup-linux.sh`:
       - Added fallback to inspect `<script src="/assets/*.js">` in `index.html` and enabled recursive scanning (`webview/assets/**/*.js`);
       - Updated `verify-offline-package.ps1` to resolve gate `3278809559` in numeric async chunks, and added `tar.exe` support with custom `$WorkRoot`.
     - `web-gateway/gateway/src/official/assetPatches.ts`:
       - Updated `patchFastModeChunk` regex to match inverted operands and indirect calls.
     - `scripts/test/current-bundle-compatibility.test.cjs`, `scripts/test/offline-ui-gates.test.cjs`, `web-gateway/gateway/test/officialAssetPatches.test.cjs`:
       - Added unit tests for 26.1029.7803.0 minification patterns.
  3. **Feature Probe and Gate Baseline Updates**:
     - Verified 20/51 settings sections visible via `offline-feature-probe`, meeting all gold standard assertions with 0 contradictions;
     - Promoted baseline to 26.1029.7803.0, updating `docs/baselines/offline-features.json` and `docs/offline-features.md`;
     - Reviewed Statsig gates and regenerated `docs/baselines/gate-baseline.json`.
  4. **Verification**:
     - All 270 unit tests pass (`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs`);
     - Web gateway builds cleanly (`npm --prefix ./web-gateway run build:gateway`);
     - Offline package and installer built successfully (`build-offline-package.ps1 -RequireInstaller`);
     - `verify-offline-package.ps1` passed all integrity, smoke launch, and probe assertions;
     - Artifact: `dist\offline\codex-offline-26.1029.7803.0\`, setup.exe SHA256=`48FAEFFB42F9DB676B5386D66BE56CEEEDE49119D1E780C3A4456925D4699779`.

## 2026-11-03

### 中文

- 修复最新版本快速模式（Fast mode）选项消失问题（issue #140）：
  1. **根因**：上游在 26.1027+ 中重构了快速模式（serviceTier）可用性判断逻辑，由原有的内联属性检查重构为 `useServiceTierAccess` hook。由于 hook 内部将可用性强绑定至官方在线鉴权方式（`chatgpt`、`personalAccessToken`、`amazonBedrock`），在离线/自定义 API-Key 模式下返回 `serviceTierAccess = null`：
     - `availableOptions` 计算过滤掉 `fast` / `priority`，剩余长度为 1（仅 `default`）；
     - Composer 模型选择器检查 `availableOptions.length > 1` 判定为假，从而彻底隐藏快速模式切换控件；
     - 设置页 General 选项中 `availableOptions.length <= 1` 判定为假，隐藏默认速度等级设置；
     - `/fast` 快捷命令因 `isFastModeAvailable` 为假被禁用。
     - 同时，旧版 `patchFastModeAvailability` 正则无法匹配新版 `useServiceTierAccess` 形态，且因缺少 fail-closed 断言导致静默失配跳过。
  2. **修复落点**：
     - `scripts/patch-app-asar.mjs`：
       - 更新 `patchFastModeAvailability`，精确定位 `useServiceTierAccess` hook 并强制注入 `{fast:!0,ultrafast:!0}` 及补丁标记 `/*codex-offline:fast-mode-auth-method*/`；
       - 为 `fastModeAuthPatched` 添加 fail-closed 断言，防止未来前端混淆漂移时静默失效；
     - `web-gateway/gateway/src/official/assetPatches.ts`：
       - 新增 `patchFastModeChunk`，在 Web Gateway 静态资源服务层拦截官方 chunk 并应用相同兼容补丁；
     - `web-gateway/gateway/src/ipc/codex/featurePatches.ts`：
       - 补齐 `patchConfigRequirements`，确保离线环境返回的 `requirements.featureRequirements` 包含 `fast_mode: true` 与 `ultrafast_mode: true`；
     - `scripts/verify-offline-package.ps1`：
       - 增加 `/*codex-offline:fast-mode-auth-method*/` 补丁标记与未补丁模式的完整性断言；
     - `web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs`：
       - 同步更新 capability contract 中 `fast-mode-auth-method` 的证据链条与描述；
     - `scripts/test/offline-ui-gates.test.cjs` & `web-gateway/gateway/test/officialAssetPatches.test.cjs`：
       - 增加 `useServiceTierAccess` 补丁逻辑及幂等性的单元测试。
  3. **验证**：
     - `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 270 项全量通过；
     - `npm --prefix ./web-gateway run build:gateway` 编译成功；
     - `build-offline-package.ps1 -RequireInstaller` 离线包与安装程序构建成功；
     - `verify-offline-package.ps1` 包完整性验证、直接启动冒烟测试与离线功能探针全量通过（20/51 设置分区可见，金标准断言满足）；
     - 产物：`dist\offline\codex-offline-26.1027.3384.0\`，setup.exe SHA256=`34FEFBEDA91C6406E3A6CDA3E4269AAD47C8EDDFFBA3892FDD6323C93D75A216`。

### English

- Fixed missing Fast mode option in latest versions (issue #140):
  1. **Root cause**: Upstream refactored the fast mode / service tier availability calculation in 26.1027+ from inline checks into a dedicated `useServiceTierAccess` hook. The hook restricted access strictly to official online auth methods (`chatgpt`, `personalAccessToken`, `amazonBedrock`), returning `serviceTierAccess = null` under offline / API-key configurations:
     - `availableOptions` filtered out `fast` / `priority`, reducing the list to only `['default']` (`length === 1`);
     - The composer model picker omitted the speed tier selector entirely when `availableOptions.length <= 1`;
     - Settings -> General completely hid the default speed tier dropdown when `availableOptions.length <= 1`;
     - The `/fast` slash command was disabled due to failed feature checks;
     - The legacy `patchFastModeAvailability` regex did not match the new hook structure, and the absence of a fail-closed assertion allowed silent patch skipping.
  2. **Fixes**:
     - `scripts/patch-app-asar.mjs`:
       - Updated `patchFastModeAvailability` to precisely target the `useServiceTierAccess` hook, injecting `{fast:!0,ultrafast:!0}` and the marker `/*codex-offline:fast-mode-auth-method*/`;
       - Added a fail-closed assertion on `fastModeAuthPatched` to prevent silent drift;
     - `web-gateway/gateway/src/official/assetPatches.ts`:
       - Added `patchFastModeChunk` to patch HTTP-served webview chunks dynamically;
     - `web-gateway/gateway/src/ipc/codex/featurePatches.ts`:
       - Updated `patchConfigRequirements` to ensure `featureRequirements.fast_mode` and `ultrafast_mode` are enabled in gateway responses;
     - `scripts/verify-offline-package.ps1`:
       - Added integrity assertions for `FAST_MODE_AUTH_METHOD_PATCH_MARKER` and verified zero unpatched residuals;
     - `web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs`:
       - Synchronized capability contract evidence for `fast-mode-auth-method`;
     - `scripts/test/offline-ui-gates.test.cjs` & `web-gateway/gateway/test/officialAssetPatches.test.cjs`:
       - Added comprehensive unit tests covering the new hook patch pattern and idempotency.
  3. **Verification**:
     - All 270 unit tests pass (`node --test`);
     - Web gateway builds cleanly (`build:gateway`);
     - Offline package and installer built successfully via `build-offline-package.ps1 -RequireInstaller`;
     - `verify-offline-package.ps1` passes all integrity, smoke launch, and offline feature probe assertions (20/51 settings sections visible);
     - Artifact: `dist\offline\codex-offline-26.1027.3384.0\`, setup.exe SHA256=`34FEFBEDA91C6406E3A6CDA3E4269AAD47C8EDDFFBA3892FDD6323C93D75A216`.

## 2026-11-01

### 中文

- 修复 26.1027.3384.0 离线包构建与 CI 失败（issue #139）：
  1. **根因**：上游在 26.1027 中调整了前端构建与压缩混淆工具链，导致多处代码模式漂移：
     - 字符串规范化由反引号变更为双引号（`"HEAD"`、`"@"===t`、`"legacy"`、`"disabled"` 等）；
     - 操作数规范化顺序颠倒（`t.target==null` -> `null==t.target`、`"win32"===n` -> `n==="win32"`、`k.length===0` -> `0===k.length`）；
     - ES Module 间接调用转换（`(0, r6.Tg)(e)`、`(0, ec.kTr)(...)`）；
     - 函数定义内联化与动态提取（Settings BrowserWindow 依赖的 electron 变量名由固定标识符变为动态提取）；
     - 代码拆分漂移：Workspace Dependencies Gate（`3026692602`）相邻的 Gate `3693343337` 被移至 `general-settings-*.js`，导致相邻 gate 的 lookahead 匹配失败；
     - 主进程 app-server sandbox override 参数结构更新（新增包含 `features.code_mode_host=true` 的数组结构）。
  2. **修复落点**：
     - `scripts/patch-app-asar.mjs`：
       - 更新 `patchWorktreeHeadRefResolver`，适配双引号与可选的 `var` 变量提升；
       - 更新 `SETTINGS_NOT_IMPLEMENTED_CASE_BLOCK_RE` 与 `buildSettingsReplacement`，支持引号兼容并动态捕获 electron 模块变量名；
       - 更新 `AUTOMATION_RUNTIME_TARGET_CWD_RE` 与替换函数，支持操作数反转与双引号；
       - 更新 `APP_SERVER_SANDBOX_OVERRIDE_PATCHES`，支持包含 `code_mode_host` 的新启动参数数组；
       - 更新 `WINDOWS_BROWSER_USE_CAPABILITY_CANONICAL_RE`，支持操作数颠倒；
       - 更新 `NODE_REPL_FEATURE_CONFIG_CURRENT_RE`、`FEATURE_OVERRIDES_CONFIG_NAMESPACE_RE`、`NODE_REPL_CONFIG_HELPER_RE`，适配匿名内联函数与长度比较；
       - 更新 `COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE`、`COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE`、`CHROME_DESCRIPTOR_CURRENT_RE`、`BROWSER_USE_DESCRIPTOR_CURRENT_RE`，适配间接调用 `(0, ...)` 与双引号；
       - 更新 `patchWorkspaceDependenciesSettingsGate`，将相邻 gate `3693343337` 设为可选 lookahead。
     - `scripts/verify-offline-package.ps1`：
       - 同步放宽 `APP_SERVER_SANDBOX_OVERRIDE`、`BROWSER_USE_DESCRIPTOR_CURRENT_PATCHED_RE`、`NODE_REPL_FEATURE_CONFIG_CURRENT_DISABLED_RE`、`COMPUTER_USE_CANONICAL_RUNTIME_PATHS_PATCHED_RE` 验证规则。
     - `scripts/test/current-bundle-compatibility.test.cjs`：
       - 新增 26.1027 bundle 真实 fixtures（settings、worktree、computer-use runtime paths、browser descriptors、automation cwd、workspace dependencies gate）并验证补丁与断言。
  3. **功能探针与 Gate 基线更新**：
     - 运行 `offline-feature-probe` 实测确认 20/51 设置分区可见（金标准全部满足）；
     - 执行 `--promote` 刷新基线至 26.1027.3384.0，同步更新 `docs/baselines/offline-features.json` 与 `docs/offline-features.md`；
     - 完成 26.1027.3384.0 全量 Statsig gate 审阅并更新 `docs/baselines/gate-baseline.json`（共 819 个 ID，33 new / 99 gone / 144 changed，44 个核心离线 gate 同步生效）。
  4. **验证**：
     - `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 269 项全过；
     - `npm --prefix ./web-gateway run build:gateway` 成功；
     - `build-offline-package.ps1 -RequireInstaller` 构建成功；
     - `verify-offline-package.ps1` 完整性与冒烟验证全量通过。
     - 产物：`dist\offline\codex-offline-26.1027.3384.0\`，setup.exe SHA256=`E76E0490E8E782C5CF79A94098143C022DFE17EFEFF88596AB43C0F68F187052`。

### English

- Fixed offline build and CI failure on 26.1027.3384.0 (issue #139):
  1. **Root cause**: Upstream bundle toolchain and minifier adjustments caused multiple code pattern drifts:
     - String literals canonicalized from template backticks to double quotes (`"HEAD"`, `"@"===t`, `"legacy"`, `"disabled"`, etc.);
     - Normalized operand ordering inverted (`t.target==null` -> `null==t.target`, `"win32"===n` -> `n==="win32"`, `k.length===0` -> `0===k.length`);
     - Module calls transformed into indirect calls (`(0, r6.Tg)(e)`, `(0, ec.kTr)(...)`);
     - Helper functions inlined/dynamically referenced (the electron variable in Settings BrowserWindow dynamically matched instead of hardcoded);
     - Code splitting drift: Gate `3693343337` moved from `configuration-panel-*.js` to `general-settings-*.js`, causing adjacent lookahead for Workspace Dependencies Gate `3026692602` to fail;
     - App-server sandbox launch argument updated with an array including `features.code_mode_host=true`.
  2. **Fixes**:
     - `scripts/patch-app-asar.mjs`:
       - Updated `patchWorktreeHeadRefResolver` to handle double quotes and optional hoisted `var`;
       - Updated `SETTINGS_NOT_IMPLEMENTED_CASE_BLOCK_RE` and `buildSettingsReplacement` to dynamically capture the electron module variable and support quotes;
       - Updated `AUTOMATION_RUNTIME_TARGET_CWD_RE` and its replacer to support inverted operands and quotes;
       - Added double-quoted and `code_mode_host`-enabled launch patterns to `APP_SERVER_SANDBOX_OVERRIDE_PATCHES`;
       - Updated `WINDOWS_BROWSER_USE_CAPABILITY_CANONICAL_RE` to match inverted operands;
       - Updated `NODE_REPL_FEATURE_CONFIG_CURRENT_RE`, `FEATURE_OVERRIDES_CONFIG_NAMESPACE_RE`, and `NODE_REPL_CONFIG_HELPER_RE`;
       - Updated `COMPUTER_USE_RUNTIME_PATHS_CANONICAL_RE`, `COMPUTER_USE_SCHEDULED_FORWARD_REQUEST_NEEDLE`, `CHROME_DESCRIPTOR_CURRENT_RE`, and `BROWSER_USE_DESCRIPTOR_CURRENT_RE` to accommodate indirect calls and double quotes;
       - Updated `patchWorkspaceDependenciesSettingsGate` to make adjacent gate `3693343337` optional in lookahead.
     - `scripts/verify-offline-package.ps1`:
       - Relaxed verification patterns for `APP_SERVER_SANDBOX_OVERRIDE`, `BROWSER_USE_DESCRIPTOR_CURRENT_PATCHED_RE`, `NODE_REPL_FEATURE_CONFIG_CURRENT_DISABLED_RE`, and `COMPUTER_USE_CANONICAL_RUNTIME_PATHS_PATCHED_RE`.
     - `scripts/test/current-bundle-compatibility.test.cjs`:
       - Added 26.1027 bundle fixtures and tests for settings, worktree, computer-use runtime paths, browser descriptors, automation cwd, and workspace dependencies gate.
  3. **Feature probe & gate baseline update**:
     - `offline-feature-probe` confirmed 20/51 settings sections visible (gold-standard assertions met);
     - Promoted baseline to 26.1027.3384.0 via `--promote`, updating `docs/baselines/offline-features.json` and `docs/offline-features.md`;
     - Reviewed Statsig gates and refreshed `docs/baselines/gate-baseline.json` for 26.1027.3384.0 (819 total IDs, 33 new / 99 gone / 144 changed, 44 core offline gates verified).
  4. **Verified**:
     - All 269 unit tests pass;
     - Web gateway builds cleanly;
     - `build-offline-package.ps1 -RequireInstaller` succeeds;
     - `verify-offline-package.ps1` passes all package integrity, smoke, and probe checks.
     - Artifact: `dist\offline\codex-offline-26.1027.3384.0\`, setup.exe SHA256=`E76E0490E8E782C5CF79A94098143C022DFE17EFEFF88596AB43C0F68F187052`.

## 2026-10-25

### 中文

- 修复 26.1021.3705.0 离线包构建与 CI 失败（issue #138）：
  1. **根因**：上游在 26.1021 中对渲染进程动态工具调用（dynamic tool call）进行了代码分割（拆分至 `initialize-app-host-services-*.js`）。函数体新增 `try { var t = j(); ... }` 包裹，移除了 `record_private_review` 工具特权判断；且 host resolver 函数（`function kg(e, t)`）移至 `app-initial-*.js`，在当前模块中以 `import { irr as jd }` 引入并在调用点 `let f = X(l), p = jd(n, i)` 直接调用。原有基于单文件就地定义搜索的 `findAppServerRequestBusName` 与旧形态严格正则失配，触发 fail-closed 退出。
  2. **修复落点**：
     - `scripts/patch-app-asar.mjs`：
       - 更新 `COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_CANONICAL_RE`，将 `try` 序言与 `record_private_review` 守卫设为可选，适配 26.1021 代码分割后结构并植入 `COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_PATCH_MARKER`；
       - 增强 `findAppServerRequestBusName`：支持直接匹配 handler 内 `dynamic_app_tool_renderer_execution_started` 后的导入调用点标识符。
     - `scripts/verify-offline-package.ps1`：同步更新离线包验证器中 `findAppServerRequestBusName` 双模式匹配逻辑；
     - `scripts/test/current-bundle-compatibility.test.cjs`：新增 `DYNAMIC_TOOL_HANDLER_26_1021` 真实 fixture 及其对补丁和验证器断言的单元测试。
- 功能探针与 Gate 基线更新：
  - 运行 `offline-feature-probe` 实测确认 20/51 分区可见（金标准全部满足，保持 26.1016 可见集一致）；
  - 执行 `--promote` 刷新基线至 26.1021.3705.0，同步更新 `docs/baselines/offline-features.json` 与 `docs/offline-features.md`；
  - 完成 26.1021.3705.0 全量 Statsig gate 审阅并更新 `docs/baselines/gate-baseline.json`（共 885 个 ID，二次扫描收敛至 0 new / 0 gone / 0 changed 差异）。
- 验证：`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 268 项全过；`npm --prefix ./web-gateway run build:gateway` 成功；`build-offline-package.ps1 -RequireInstaller` 成功构建；`verify-offline-package.ps1` 冒烟与功能探针全量通过（20/51 设置分区可见，金标准断言满足）。产物：`dist\offline\codex-offline-26.1021.3705.0\`，setup.exe SHA256=`5F8626710B4AC6F435AB7AF49D4D6615CD106B8D6255EB44A224614537B40427`。

### English

- Fixed offline build and CI failure on 26.1021.3705.0 (issue #138):
  1. **Root cause**: Upstream in 26.1021 code-split renderer dynamic tool call handling into `initialize-app-host-services-*.js`. The handler body was wrapped in `try { var t = j(); ... }` and the `record_private_review` claim bypass was removed. Furthermore, the host resolver (`kg(e, t)`) remained in `app-initial-*.js` and was imported into `initialize-app-host-services` (as `jd(n, i)`). `findAppServerRequestBusName` failed to locate the inline definition in the split file and failed closed.
  2. **Fixes**:
     - `scripts/patch-app-asar.mjs`: Updated `COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_CANONICAL_RE` to make the `try` prologue and `record_private_review` disjunct optional; enhanced `findAppServerRequestBusName` to locate the imported host resolver identifier right after `dynamic_app_tool_renderer_execution_started`;
     - `scripts/verify-offline-package.ps1`: Synchronized the dual-lookup logic in `findAppServerRequestBusName`;
     - `scripts/test/current-bundle-compatibility.test.cjs`: Added `DYNAMIC_TOOL_HANDLER_26_1021` real fixture and verified patch and verification acceptance.
- Feature probe & gate baseline update:
  - `offline-feature-probe` verified 20/51 settings sections visible (gold-standard assertions met, unchanged from 26.1016);
  - Promoted baseline to 26.1021.3705.0 via `--promote`, synchronizing `docs/baselines/offline-features.json` and `docs/offline-features.md`;
  - Completed Statsig gate review and refreshed `docs/baselines/gate-baseline.json` for 26.1021.3705.0 (885 total IDs, 0 diff after baseline sync).
- Verified: All 268 unit tests pass; `npm --prefix ./web-gateway run build:gateway` succeeds; `build-offline-package.ps1 -RequireInstaller` succeeds; `verify-offline-package.ps1` passes all smoke and probe assertions (20/51 settings sections visible). Artifact: `dist\offline\codex-offline-26.1021.3705.0\`, setup.exe SHA256=`5F8626710B4AC6F435AB7AF49D4D6615CD106B8D6255EB44A224614537B40427`.

## 2026-10-22

### 中文

- 修复 26.1016.6573.0 离线包构建失败：
  1. **根因**：上游在 26.1016 中将侧边栏 Activity priority surface 读取函数（`PWa`，gate `4039078146`）的返回值逻辑从 `return e&&(t.status===\`allowed\`||t.status===\`loading\`)` 简化为 `return e&&t.status!==\`denied\``。原补丁正则与验证器规则未匹配到旧形态，触发 fail-closed 退出。
  2. **修复落点**：
     - `scripts/patch-app-asar.mjs`：更新 `patchSidebarActivitySurface` 匹配正则与替换逻辑，适配 `t.status!==\`denied\`` 语法并植入 `SIDEBAR_ACTIVITY_VIEW_PATCH_MARKER`；
     - `scripts/verify-offline-package.ps1`：同步更新离线包验证器中 `sidebarActivityPatchedSurfaceRe` 和 `sidebarActivityUnpatchedSurfaceRe` 正则；
     - `scripts/test/offline-ui-gates.test.cjs`：更新单元测试 fixture 与断言至 26.1016 真实结构。
- 功能探针与基线更新：
  - 运行 `offline-feature-probe` 实测确认 20/51 分区可见（金标准全部满足，新增离线可见设置分区「模型提供商」`gateways`）；
  - 执行 `--promote` 刷新基线至 26.1016.6573.0，同步更新 `docs/baselines/offline-features.json` 与 `docs/offline-features.md`；
  - 完成 26.1016.6573.0 全量 Statsig gate 审阅并更新 `docs/baselines/gate-baseline.json`（共 853 个 ID，26 new / 10 gone / 7 changed，二次扫描收敛至 0 差异）。
- 验证：`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 266 项全过；`build-offline-package.ps1 -RequireInstaller` 构建成功；`verify-offline-package.ps1` 完整性与冒烟验证全量通过。产物：`dist\offline\codex-offline-26.1016.6573.0\`，setup.exe SHA256=`494954595C4DAC9FCFAFE8FC9C44404F3932245500FAD979F097F7F32B37ECBC`。

### English

- Fixed offline build failure on 26.1016.6573.0:
  1. **Root cause**: Upstream in 26.1016 simplified the return statement for the sidebar Activity priority surface getter (`PWa`, gate `4039078146`) from `return e&&(t.status===\`allowed\`||t.status===\`loading\`)` to `return e&&t.status!==\`denied\``. `patch-app-asar.mjs` failed closed when the matcher drifted.
  2. **Fixes**:
     - `scripts/patch-app-asar.mjs`: Updated `patchSidebarActivitySurface` matcher to the single-shape 26.1016 syntax with `SIDEBAR_ACTIVITY_VIEW_PATCH_MARKER`;
     - `scripts/verify-offline-package.ps1`: Synchronized regex assertions in the package verifier;
     - `scripts/test/offline-ui-gates.test.cjs`: Updated unit test fixture and assertions.
- Feature probe & baseline promotion:
  - `offline-feature-probe` verified 20/51 settings sections visible (gold-standard assertions met; new offline-visible panel "Model Gateways" / `gateways`);
  - Promoted baseline to 26.1016.6573.0 via `--promote`, synchronizing `docs/baselines/offline-features.json` and `docs/offline-features.md`;
  - Completed Statsig gate review and updated `docs/baselines/gate-baseline.json` for 26.1016.6573.0 (853 total IDs, 0 diff after baseline sync).
- Verified: All 266 unit tests pass; `build-offline-package.ps1 -RequireInstaller` succeeds; `verify-offline-package.ps1` passes full integrity and smoke tests. Artifact: `dist\offline\codex-offline-26.1016.6573.0\`, setup.exe SHA256=`494954595C4DAC9FCFAFE8FC9C44404F3932245500FAD979F097F7F32B37ECBC`.

## 2026-10-21

### 中文

- 修复 26.1002+ 离线环境下严重卡顿 / 冻结问题（issue #136）：
  1. **根因 1（WSL 高频重连风暴）**：26.1002 提高 app-server 最低版本要求至 0.141.0，Windows 自动发现的默认 WSL 分发自动标记 `autoConnect: true`，启动即建立连接。当系统 WSL 内安装的 codex-app-server 低于 0.141.0 时抛出 `codex-app-server-version-unsupported`，`shouldStopRetryingRemoteConnection` 未拦截该错误，导致主进程进入 0 延迟无限重连循环（几分钟内反复拉起 `wsl.exe` 数百次），主事件循环与 IPC 广播被严重淹没，窗口出现极高延迟与卡死（Jank）。
     - 修复落点 1（`scripts/patch-app-asar.mjs` 中的 `patchDurableSignInRetryStop`）：扩展注入在 `shouldStopRetryingRemoteConnection` 开头的守卫，当错误包含 `codex-app-server-version-unsupported` 时，与 durable 未登录错误同样执行 `stopReconnectTimer()` 并返回 `true`，两条失败路径均以 `restart_retry_limit_reached` 结束本次尝试，杜绝零延迟死循环。
     - 修复落点 2（`scripts/desktop-patches/init.cjs`）：在 `patchSharedObjectPayload` 和 `set-remote-wsl-connections-enabled` IPC 处理中，将 WSL 连接项的 `autoConnect` 强制归一化为 `false`，离线启动不自动发起后台 WSL 进程连接。
  2. **根因 2（Statsig 离线 30 秒 TCP 超时）**：离线环境下 Statsig SDK 向 `ab.chatgpt.com/v1/initialize` 发起 POST 请求，Chromium `webRequest` 不支持将 POST 请求重定向到 `data:` URI，导致请求穿透到网络层等待 30 秒 TCP 超时。
     - 修复落点（`scripts/desktop-patches/init.cjs`）：在 `setupWebRequestInterceptor` 中，对 `*://ab.chatgpt.com/*` 的 POST 请求执行 `callback({ cancel: true })`（0ms Fail-Fast，`ERR_BLOCKED_BY_CLIENT`），配合 Layer 2 的本地 shared-object 补丁使 Statsig 立即回退到本地离线配置，消除 30 秒卡顿。
  3. **根因 3（拼写检查阻塞打字与 GPU 渲染降级）**：
     - **打字延迟与光标卡顿**：Electron 默认在主窗口开启拼写检查，ProseMirror 富文本输入框在输入混排中英文、代码变量时触发 Windows 原生拼写检查字典全量比对，造成每次按键 50-200ms 明显上屏延迟。修复落点：在 `init.cjs` 中对 session 显式调用 `setSpellCheckerEnabled(false)`，完全禁用拼写检查。
     - **滚动掉帧与渲染卡顿**：检测到虚拟显示适配器或特定显卡驱动时，Chromium 将 GPU 光栅化降级为 CPU 软件渲染。修复落点：在 `init.cjs` 启动期通过 `app.commandLine.appendSwitch` 注入 `ignore-gpu-blocklist`、`enable-gpu-rasterization` 和 `enable-zero-copy`，强制硬件光栅化与显存零拷贝传输，消除滚动与窗口缩放掉帧。
     - **全量遥测 0ms Fail-Fast**：将 `setupWebRequestInterceptor` 拦截范围扩展至 Datadog、Sentry、Segment、Statsig API/CDN 和客户端更新等全部出站遥测端点，一律返回 `{ cancel: true }`，杜绝后台网络阻塞。
  4. **契约与测试同步**：
     - `web-gateway/gateway/src/ipc/codex/capabilityContractData.cjs` 登记版本不支持守护；
     - `scripts/verify-offline-package.ps1` 同步断言 marker 与守卫形态；
     - `scripts/test/current-bundle-compatibility.test.cjs` 与 `model-availability-patches.test.cjs` 补充针对版本错误断言、WSL autoConnect 过滤、Statsig/遥测 0ms 取消、硬件加速开关及拼写检查禁用的自动化测试。
- 验证：`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 全量 264 个测试通过；`npm --prefix ./web-gateway run build:gateway` 构建成功。

### English

- Fixed severe UI stutter / freeze in offline environments on 26.1002+ (issue #136):
  1. **Root cause 1 (WSL infinite reconnection storm)**: 26.1002 bumped the minimum required app-server version to 0.141.0. On Windows, auto-discovered WSL distros are assigned `autoConnect: true` by default. When the installed version in WSL is outdated, connection fails with `codex-app-server-version-unsupported`. `shouldStopRetryingRemoteConnection` did not recognize this error as non-retryable, throwing the main process into a zero-delay reconnection loop (spawning `wsl.exe` hundreds of times within minutes) that starved the main event loop and flooded IPC, causing severe UI jank.
     - Fix 1 (`scripts/patch-app-asar.mjs` in `patchDurableSignInRetryStop`): Extended the injected guard in `shouldStopRetryingRemoteConnection` to call `stopReconnectTimer()` and return `true` whenever the error contains `codex-app-server-version-unsupported`, halting retry loops at `restart_retry_limit_reached`.
     - Fix 2 (`scripts/desktop-patches/init.cjs`): Intercepted `remote_wsl_connections` in `patchSharedObjectPayload` and `set-remote-wsl-connections-enabled` IPC handling to force `autoConnect: false` for offline mode.
  2. **Root cause 2 (Statsig 30-second TCP timeout offline)**: Statsig SDK sends POST requests to `ab.chatgpt.com/v1/initialize`. Chromium's `webRequest` API disallows redirecting POST requests to `data:` URIs, so the request fell through to the network stack where it hung for a 30s TCP timeout.
     - Fix (`scripts/desktop-patches/init.cjs`): In `setupWebRequestInterceptor`, intercept POST requests to `*://ab.chatgpt.com/*` with `callback({ cancel: true })` (0ms fail-fast), allowing Statsig to immediately fall back to local shared-object defaults.
  3. **Root cause 3 (Spellchecker input latency & GPU rasterization fallback)**:
     - **Typing latency**: Chromium's built-in spellchecker runs dictionary verification on every keystroke in ProseMirror contenteditable inputs, causing 50-200ms input latency in offline developer environments. Fixed by disabling spellchecking across sessions via `setSpellCheckerEnabled(false)` in `init.cjs`.
     - **Scroll & resize frame drops**: Virtual display drivers or iGPUs trigger Chromium's GPU driver blocklist, falling back to CPU software rasterization. Fixed by injecting `ignore-gpu-blocklist`, `enable-gpu-rasterization`, and `enable-zero-copy` via `app.commandLine.appendSwitch` in `init.cjs`.
     - **Telemetry 0ms fail-fast**: Expanded `setupWebRequestInterceptor` to block Datadog, Sentry, Segment, Statsig APIs, and update endpoints with `{ cancel: true }`.
  4. **Contracts & verification**: Synchronized `capabilityContractData.cjs`, `verify-offline-package.ps1`, and unit tests.
- Verified: All 264 unit tests pass via `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs`; `npm --prefix ./web-gateway run build:gateway` succeeds.

## 2026-10-17

### 中文

- 完成 26.1013.3656.0 gate 审阅（`scripts/gate-report.mjs` 报告，流程见 `docs/maintenance/gate-report.md`）：
  1. **新增 26 个 id 加入 `DESKTOP_GATE_DENYLIST`**（逐一核对 bundle 读取点后按类归档，注释记录在契约头）：账号/工作区身份 7 个（`217963745`+`1696552190` 身份源 atom、`2034334892` 工作区方案、`2259614083` 工作区账号排序、`2777527054` ChatGPT 登录专属、`2438148931`+`3042818307` 账号警告横幅）；计费 `2799430872`（credits 结账加载文案）；云端注册 `1199393483`（学生 Codex 注册）；云端共享 `1665452992`（宠物分享）；广告/投放 `4101895715`（图片卡片展示、广告曝光过渡）；遥测 `349610806`（readiness/exposure-log）；GPTs 智能体构建 `1010509169`（部署/草稿 API 可用性）；NUX `2247892263`（code-review GitHub 链接 NUX）；Space 云端工作区 3 个（`1442582935` 文件搜索索引、`2092319279`+`2457328746` 推荐标签页查询、`2648108507` landing-page-v2 跳转/拉取）；用途未证实的通用 chunk 1 个（`3368287113`）；防御性拒开 `581294493`（nativeReplay，当前走 getFeatureGate 业务直调不在默认开启作用面上，防上游改路由）；种子集更新后扫描新浮出水面 8 个（`494797613` 收藏/文件库、`711121807`+`4117608041` 转 Page 云端写入、`1205965498` ChatGPT 会话视图、`1450219610` 内容引用/GPTs、`2230082701` 插件连接器安全提示拉取、`3104400975` chronicle 录制器提醒）。
  2. **保留默认开启 5 个**（本地功能或无害行为）：`1538937767`（localThreadStoreCompression 设置项）、`1937538638`（本地会话投影参数）、`3681340459`（回复保存动作）、`451195040`（窗口转移路由行为）、`2733752831`（composer 复制序列化 span）。
  3. **109 个「changed」定性**：97 个是扫描器分类漂移（`via:reader` 不变、种子集变化导致 kind 丢失），不影响补丁运行时；7 个 kind 转向 gate 的（`834063493`、`2983946247`、`3960854641`、`4123456658`、`2083739836`、`2656155954`、`2133596510`）全部已在 denylist；2 个离开 gate kind 的无害。
  4. **契约清理候选保留不删**（与 26.1007 审阅一致）：denylist 中 68 个未再读到、forcedTrue 27 个未再读到、108 个仅作 config/layer/experiment 读取——变量传参的 id 静态扫描不可见，删除前需运行时确认。
  5. **基线更新为 26.1013.3656.0**（`docs/baselines/gate-baseline.json`，837 个 id；补入 denylist 后扫描收敛，二次运行 0 new/0 gone/0 changed）。
- 顺带定位（未改动，归属功能探针审阅流程）：「设置 → 代码审查」分区在 26.1013 不再可见，链路为 `code-review-access` 的 `app.visible = runCodexInWsl 本地特性(!==!0) && Ydi && 能力.atom`，隐藏来自能力/本地特性臂而非 Statsig gate；`rosalind` 为新分区（`visible:h&&re!=null`），离线不可见。两者的期望备注与基线更新留待功能探针审阅。
- 完成 26.1013.3656.0 功能探针审阅：「设置 → 代码审查」不再可见的根因确认——26.1013 的 `code-review-access` 给代码审查能力加了登录方式判定（`authMethod` 非 ChatGPT 时返回 `unsupported-auth`），属上游产品决定，离线包不绕过（API Key / 未登录模式备注「需要登录 ChatGPT 账号」，并加入 `expectHidden`）；`rosalind` 确认为 OpenAI 云端科学研究助手（onboarding 文案「Rosalind」，跨论文/数据集比对证据），设置分区随插件安装出现，离线未安装故不可见。两个分区均补齐 `offline-feature-expectations.json` 备注与期望，`--promote` 刷新 `docs/baselines/offline-features.json` 并重新生成 `docs/offline-features.md`（19/50 可见，相对 26.1007：不再可见「代码审查」、新增隐藏分区「Rosalind」）；262 个测试全部通过。用户可见的 Release 说明由 CI 从 `offline-features-release.md` 自动生成。
- 验证：`capabilityContract.test.cjs` 新增「26.1013 gate review decisions are pinned」锁定上述取舍；`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 262 个测试全部通过；`check-gate-override-sync` OK；`npm --prefix ./web-gateway run build:gateway` 通过；`build-offline-package.ps1 -RequireInstaller` 构建成功（gate 报告 837 id 0 漂移、补丁无漂移）；`verify-offline-package.ps1` 通过（功能探针 19/50 与审阅前一致，金标准断言全部满足）。产物：`dist\offline\codex-offline-26.1013.3656.0\`，setup.exe SHA256=`D1153CA20BF54632C3240CC4C46741F783B9013921C09C2097E1F76B53FE5376`。未创建 tag / GitHub Release。

### English

- Completed the 26.1013.3656.0 gate review (per `docs/maintenance/gate-report.md`):
  1. **Added 26 ids to `DESKTOP_GATE_DENYLIST`** (each verified at its bundle read site, categorized in the contract header comment): account/workspace identity (7), billing checkout label, cloud enrollment (student Codex), pet sharing, ads/placement, telemetry (readiness/exposure-log), GPTs agent builder, code-review-link NUX, Space cloud workspace (3), one unconfirmed general-chunk id, one defensive deny (`581294493` nativeReplay — currently read via a direct `getFeatureGate` business call outside the default-on seams), and 8 ids surfaced only after the scan seed set grew with the new denylist entries.
  2. **Left 5 ids default-on** as local/harmless (`1538937767` localThreadStoreCompression, `1937538638` local thread projection, `3681340459` response save action, `451195040` window-transfer routing, `2733752831` composer copy serialization).
  3. **Classified the 109 "changed" entries**: 97 are scanner classification drift (same `via:reader`, kind lost to the seed-set change) with no runtime effect on the patches; the 7 ids whose kind turned toward gate (`834063493`, `2983946247`, `3960854641`, `4123456658`, `2083739836`, `2656155954`, `2133596510`) are all already denylisted; 2 leaving the gate kind are harmless.
  4. **Contract cleanup candidates left in place** (same as the 26.1007 review): 68 denylist + 27 forcedTrue ids no longer read and 108 denylist ids read only as config/layer/experiment — variable-passed ids are invisible to the static scan, so removal needs runtime confirmation first.
  5. **Baseline refreshed to 26.1013.3656.0** (`docs/baselines/gate-baseline.json`, 837 ids; the scan converged after the denylist additions — a second run reports 0 new / 0 gone / 0 changed).
- Also traced (no change; belongs to the offline-feature-probe review): the Settings → Code review section is no longer visible on 26.1013 — the chain is `code-review-access` `app.visible = runCodexInWsl local feature (!==!0) && Ydi && capability atom`; the hiding comes from the capability/local-feature arm, not a Statsig gate. `rosalind` is a new section (`visible:h&&re!=null`), hidden offline. Expectation notes and baseline refresh for both are deferred to the feature-probe review.
- Completed the 26.1013.3656.0 offline-feature-probe review: the Settings → Code review root cause is confirmed — 26.1013's `code-review-access` adds an auth-method check to the code-review capability (`unsupported-auth` when `authMethod` is not ChatGPT), an upstream product decision the offline package does not work around (API-key / logged-out modes get the note "requires a ChatGPT sign-in" and the section is pinned in `expectHidden`); `rosalind` is confirmed to be OpenAI's cloud scientific-research assistant (onboarding title "Rosalind", comparing evidence across papers/datasets) whose settings section appears with its plugin and stays hidden offline. Both sections gained `offline-feature-expectations.json` notes and expectations, and `--promote` refreshed `docs/baselines/offline-features.json` plus the generated `docs/offline-features.md` (19/50 visible; vs 26.1007: "Code review" no longer visible, new hidden section "Rosalind"). All 262 tests pass; the user-facing release note is generated by CI from `offline-features-release.md`.
- Verified: new "26.1013 gate review decisions are pinned" case in `capabilityContract.test.cjs`; all 262 `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` tests pass; `check-gate-override-sync` OK; `npm --prefix ./web-gateway run build:gateway` passes; `build-offline-package.ps1 -RequireInstaller` builds cleanly (gate report 837 ids 0 drift, no patch drift); `verify-offline-package.ps1` passes (feature probe unchanged at 19/50, all golden assertions hold). Artifacts: `dist\offline\codex-offline-26.1013.3656.0\`, setup.exe SHA256=`D1153CA20BF54632C3240CC4C46741F783B9013921C09C2097E1F76B53FE5376`. No tag or GitHub Release was created.

- 修复 26.1013.3656.0（Store 最新版）构建失败：上游 bundle 漂移导致 `patch-app-asar.mjs` 两处必填补丁失败关闭。
  1. **Settings IPC 的 "not implemented" 锚点**：26.1013 把 switch 的消息变量从 `t` 改名为 `n`，字面量 needle 失配。按 single-shape 规则重写为捕获变量的正则（锚定稳定的 case 标签与错误文案，不再硬编码 minified 变量名），替换体由捕获的变量名生成；旧变量名的 bundle 不再匹配，失败关闭。
  2. **侧边栏 Activity 优先级 surface**：26.1013 把 return 里的布局订阅调用从 surface 函数中移除，surface 变为二读函数 `function vza(){let e=Kv(bza),t=q(t_);return e&&(t.status===\`allowed\`||t.status===\`loading\`)}`（gate id 变量仍在模块 init 中赋 `4039078146`）。补丁与验证器的 surface 正则按 single-shape 规则同步重写为新形态，语义不变（强制 gate 读取为 `!0`）。
- 验证：新增/更新回归用例——settings 用例覆盖 26.1013 真实形态（`n.type`）与变量改名场景（`t.type` 走捕获路径），sidebar 用例改用 26.1013 真实形态并断言幂等；两个新锚点均在未打补丁的真实 bundle 上实测命中。`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 共 261 个测试全部通过；`build-offline-package.ps1 -RequireInstaller` 对 26.1013.3656.0 构建成功（补丁漂移摘要：全部应用）；`verify-offline-package.ps1 -BuildMetadataPath ./dist/offline/codex-offline-26.1013.3656.0/build-metadata.json` 通过（direct-launch 冒烟正常，WSL `update-required` 为既有预期噪音）。产物：`dist\offline\codex-offline-26.1013.3656.0\`，setup.exe SHA256=`49EE150B91A920F0EF6B9CA80BC6250D06BDF83E05EF49563580153D3FC6C358`。未创建 tag / GitHub Release。
- 待办（不阻塞构建）：gate 报告与 26.1007 基线差异较大（757 个 id，33 新增 / 85 消失 / 109 疑似复用），需按 `docs/maintenance/gate-report.md` 流程审阅 denylist/override 并更新基线；离线功能探针显示可见设置分区 19/50（基线 20/49），新增隐藏分区 `rosalind`、`code-review` 暂无备注，需审阅后用 `offline-feature-probe.mjs --promote` 更新基线与期望清单。

### English（构建修复）

- Fixed the 26.1013.3656.0 (latest Store) build failure: upstream bundle drift made two required `patch-app-asar.mjs` patches fail closed.
  1. **The Settings IPC "not implemented" anchor**: 26.1013 renamed the switch message variable from `t` to `n`, so the literal needle no longer matched. Under the single-shape rule it is rewritten as a variable-capturing regex anchored on the stable case labels and error text (no more hardcoded minified variable name); the replacement is generated from the captured name. Bundles with the old variable name no longer match and fail closed.
  2. **The sidebar Activity priority surface**: 26.1013 dropped the layout-subscription call from the surface's return statement; the surface is now a two-read function `function vza(){let e=Kv(bza),t=q(t_);return e&&(t.status===\`allowed\`||t.status===\`loading\`)}` (the gate-id variable is still assigned `4039078146` in the module init). The surface regexes in both the patcher and the verifier are rewritten to the new shape under the single-shape rule, with unchanged semantics (force the gate read to `!0`).
- Verified: regression cases added/updated — the settings case covers the real 26.1013 shape (`n.type`) plus a renamed-variable case (`t.type` exercising the capture path), and the sidebar case uses the real 26.1013 shape and asserts idempotence; both new anchors were additionally smoke-tested against the unpatched real bundle. All 261 `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` tests pass; `build-offline-package.ps1 -RequireInstaller` builds 26.1013.3656.0 (patch drift summary: all patches applied); `verify-offline-package.ps1 -BuildMetadataPath ./dist/offline/codex-offline-26.1013.3656.0/build-metadata.json` passes (direct-launch smoke OK; the WSL `update-required` lines are the known expected noise). Artifacts: `dist\offline\codex-offline-26.1013.3656.0\`, setup.exe SHA256=`49EE150B91A920F0EF6B9CA80BC6250D06BDF83E05EF49563580153D3FC6C358`. No tag or GitHub Release was created.
- Follow-up (not build-blocking): the gate report differs substantially from the 26.1007 baseline (757 ids, 33 new / 85 gone / 109 likely repurposed) and needs the `docs/maintenance/gate-report.md` review before updating the baseline and denylist/override entries; the offline feature probe reports 19/50 visible Settings sections (baseline 20/49), and the newly hidden sections `rosalind` and `code-review` have no notes yet — review, then refresh the baseline and expectations with `offline-feature-probe.mjs --promote`.

## 2026-10-12

### 中文

- 包源新增 `official_cdn` 模式并设为默认（issue #134）：OpenAI 官方企业部署文档（learn.chatgpt.com「Deploy the Windows app」）公布了最新 Store 签名包的直链（`persistent.oaistatic.com/codex-app-prod/ChatGPT-x64.msix`，另有 arm64 与离线许可证），其 blob 元数据头自带包标识（`x-ms-meta-package_identity`）与版本号（`x-ms-meta-package_version`）。新解析器 `scripts/resolve-official-cdn-url.mjs` 用一次 HEAD 请求即可解析当前版本，不再依赖第三方 `store.rg-adguard.net` 及其 Playwright 浏览器回退；CI 每日版本检查（`get-app-source-version.ps1`）同步走该模式。完整性校验从 rg-adguard 表格里的 SHA1 改为「下载前记录 ETag + Content-Length，下载后复核 ETag 且校验字节数」（`import-store-bundle-from-url.ps1` 新增 `-SourceMode`/`-ExpectedEtag`/`-ExpectedSize`），包本身仍是 Store 签名。缓存复用要求来源模式、包族、版本、文件名与 ETag 全部一致。`rg_adguard` 与 `installed_store` 模式保留；官方直链只提供最新 Retail 版，Preview/Insider 通道仍需 `rg_adguard`。`config/offline-package.json` 的 `appSource.mode` 已切换为 `official_cdn` 并新增 `appSource.cdnUrl`。
- 验证：新增 `scripts/test/official-cdn-resolver.test.cjs`（头部解析、缺头失败关闭、包标识不匹配拒绝、构建/版本脚本接线断言）与 `current-bundle-compatibility.test.cjs` 的 official_cdn 缓存兼容用例；`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 共 261 个测试全部通过；`npm --prefix ./web-gateway run build:gateway` 通过；对线上 CDN 实测解析到 26.1007.2314.0；`build-offline-package.ps1 -RequireInstaller` 经 official_cdn 模式完整出包（ETag 复核通过，补丁无漂移），`verify-offline-package.ps1 -BuildMetadataPath ./dist/offline/codex-offline-26.1007.2314.0/build-metadata.json` 通过（direct-launch 冒烟正常，WSL `update-required` 为既有预期噪音；离线功能探针 20/49 分区可见，与基线一致）。产物：`dist\offline\codex-offline-26.1007.2314.0\`，setup.exe SHA256=`94AEFCDDC65E52A6C294561DBE4C63E6B37421DABCAF741C40372DD119A904A4`。未创建 tag / GitHub Release。
- README 的「只要官方原版」一键直链从本项目 Release 资产改为 OpenAI 官方 CDN 直链（`persistent.oaistatic.com/codex-app-prod/ChatGPT-x64.msix`，始终最新、Store 签名），Release 资产与 rg-adguard 网页/脚本降为备用方式，并补充 arm64 直链与离线许可证链接。

### English

- Added an `official_cdn` app-source mode and made it the default (issue #134): OpenAI's enterprise deployment guide (learn.chatgpt.com, "Deploy the Windows app") publishes a direct link to the latest Store-signed package (`persistent.oaistatic.com/codex-app-prod/ChatGPT-x64.msix`, plus arm64 and an offline license), and its blob metadata headers carry the package identity (`x-ms-meta-package_identity`) and version (`x-ms-meta-package_version`). The new resolver `scripts/resolve-official-cdn-url.mjs` resolves the current version with a single HEAD request — no more dependency on the third-party `store.rg-adguard.net` or its Playwright browser fallback; the daily CI version check (`get-app-source-version.ps1`) uses the same mode. Integrity checking moves from the rg-adguard SHA1 table to "record ETag + Content-Length at resolve time, re-check the ETag and byte count after download" (`import-store-bundle-from-url.ps1` gains `-SourceMode`/`-ExpectedEtag`/`-ExpectedSize`); the package itself stays Store-signed. Source-cache reuse requires source mode, package family, version, file name and ETag to all match. The `rg_adguard` and `installed_store` modes remain available; the official link serves only the latest Retail package, so Preview/Insider rings still need `rg_adguard`. `config/offline-package.json` now sets `appSource.mode` to `official_cdn` and adds `appSource.cdnUrl`.
- Verified: new `scripts/test/official-cdn-resolver.test.cjs` (header parsing, fail-closed on missing headers, identity-mismatch rejection, build/version script wiring assertions) plus an official_cdn cache-compat case in `current-bundle-compatibility.test.cjs`; all 261 `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` tests pass; `npm --prefix ./web-gateway run build:gateway` passes; live resolution against the CDN returns 26.1007.2314.0; `build-offline-package.ps1 -RequireInstaller` produced the full package through the official_cdn mode (ETag re-check passed, every patch applied without drift) and `verify-offline-package.ps1 -BuildMetadataPath ./dist/offline/codex-offline-26.1007.2314.0/build-metadata.json` passes (direct-launch smoke OK; the WSL `update-required` lines are the known expected noise; the offline feature probe reports 20/49 visible Settings sections, matching the baseline). Artifacts: `dist\offline\codex-offline-26.1007.2314.0\`, setup.exe SHA256=`94AEFCDDC65E52A6C294561DBE4C63E6B37421DABCAF741C40372DD119A904A4`. No tag or GitHub Release was created.
- The README "official MSIX only" one-click link now points at OpenAI's official CDN direct link (`persistent.oaistatic.com/codex-app-prod/ChatGPT-x64.msix`, always latest and Store-signed) instead of this project's release asset; the release asset and the rg-adguard page/scripts are demoted to fallbacks, and the arm64 link plus the offline license link are documented.

## 2026-10-10

### 中文

- 修复离线包「设置 → 导入」（从 Claude Code 等外部智能体导入配置和会话）整体不可用：Statsig gate `2373428540` 是一个反向的关闭开关，renderer 用 `checkGate` 的结果初始化一个 atom，值为 true 时会隐藏设置入口，并让导入流程、命令面板入口和首启引导里的导入全部直接返回。官方版离线时这个开关为 false；我们的 checkGate 默认开启补丁把它打开了，于是导入被禁用。修复：把它加入 `DESKTOP_GATE_DENYLIST`（契约注释新增“反向关闭开关”分类，契约测试锁定）。由离线功能探针发现：A/B（26.1007.2314.0 stage 按构建流程复原、还原 %40 编码目录、重新打补丁）后，设置分区可见数从 19/49 变为 20/49，新增「导入」，应用快照等其余分区不变；期望清单和用户文档（`docs/offline-features.*`）已同步。
- 新增 gate 报告（`scripts/gate-report.mjs`，说明见 `docs/gate-report.md`）：构建在打补丁前对原始 `app.asar` 盘点全部 Statsig id，列出每个 id 的种类、名称、所在 chunk 和离线判定（forced-true / denied / default-on / not-a-gate / seeded-config）。报告同时与提交的基线 `docs/gate-baseline.json`（26.1007.2314.0）对比，列出新增、消失和疑似被复用的 id，以及契约中可能已经过时的条目。报告写到 `dist/offline/reports/<version>/`（不随 Release 发布），CI 上也追加到 job summary；它只做诊断，失败只告警。读取函数通过解析 chunk 的 import/export 学习，不依赖 minified 名。26.1007 的首份报告共 809 个 id。待后续确认的清理线索：denylist 中有 113 个 id 实际只作为 layer/config 读取，对 gate seam 不起作用；另有 37 个 denylist 条目和 27 个 forced-true 条目在 bundle 中已找不到。本次只记录，没有改动契约。
- 新增离线功能探针（`scripts/offline-feature-probe.mjs`，说明见 `docs/offline-feature-probe.md`）：`verify-offline-package.ps1` 在启动冒烟测试后，以 API Key / 未登录 / 断网模式启动离线包，读取设置导航实际显示的分区（`data-settings-panel-slug`），与 bundle 中的静态导航全集对比，生成 `dist/offline/reports/<version>/offline-features.{json,md}`。探针先自检：静态全集必须提取成功、可见项必须属于全集、必然可见项必须出现、导航连续 3 次读取一致；结构问题会换新的用户目录重试一次。随后断言 `scripts/offline-feature-expectations.json` 中在界面上确认过的结论（应用快照、电脑操控、宠物、Worktrees 等可见；账单、云端偏好设置、调试等不可见），任一项矛盾即让验证失败。不可见分区的名称和原因按 slug 记录在同一文件中，原因依据渲染层的可见性规则。26.1007 结果：49 个设置分区中 19 个可见，连续 3 次运行结果一致。审阅后的结果提交为基线 `docs/offline-features.json`，并生成面向用户的 `docs/offline-features.md`（README「风险与限制」中有链接）。之后每次验证都会与基线对比：设置分区有变化时生成一段简短的 Release 说明，由 CI 插入 Release；无变化时不出现，超过 5 项只写数量。维护者用 `--promote` 更新基线。
- 修复 issue #129：定时构建在商店新版本 **26.1007.2314.0** 上三次重试全部失败（`Could not locate renderer archived thread list pagination to patch.`）。本地完整构建确认这是本版本**唯一**一处漂移，其余补丁全部无漂移应用。
  1. **归档会话加载器改为流式**：26.1007 把设置 → 数据控制 → 归档的 `thread/list` 分页从 React Query `queryFn` 改成按主机的 async generator，每页 `yield` 给 streamed query（`refetchMode:"replace"`，local 与 durable 主机各一个查询）。`archived-threads-partial-list` / `archived-threads-cache-fallback` 补丁按 single-shape 规则改为锚定该 generator：已产出的页保留在 streamed query 中；中途失败被记录而不再抛出（**abort 仍然抛出**，React Query 可以正常取消）；一页都没拿到时按主机重放上一次完整列表。缓存从单个列表改为以 hostId 为键的对象，避免 local 与 durable 互相覆盖。旧 `queryFn` 形态不再匹配，失败关闭。
  2. **归档面板 isError**：26.1007 把本地与 durable 归档错误拆到独立的 `isLocalArchiveError` / `isDurableArchiveError` prop，组合 isError 只剩云端任务与 ChatGPT 会话两项。补丁把这两项网络错误替换为同一 props 对象中 `isLocalArchiveError` 的表达式，离线语义保持“列表为空 + 本地查询错误”。验证器 marker 正则原样接受。
- 应用快照（应用快照设置入口缺失的排查）：26.1007 中 `1193530394` 已变为 realtimeConversationPrompt（实时语音）配置，其 `appshots_enabled` 只控制语音会话里的应用快照动态工具；设置分区与编辑器入口改由 gate `1304276663` +（Windows）`2124127696` + 原生捕获助手 `supported` 决定。这两个 gate 不在 denylist 中，已由 gate-atom/wrapper 默认开启补丁覆盖。在新构建的 26.1007 包上实测（隔离 CODEX_HOME、代理/DNS 全封，ChatGPT 登录与 API-key 两种模式）：设置 → 集成 → 「应用快照」可见且页面正常渲染，主进程注册了 `DoubleAlt` 快捷键。只更新了契约注释，未改行为。26.1002 包未单独复现。
- 验证：新增回归用例实际执行打补丁后的 generator（完整列表、首页失败重放缓存、中途失败保留已流式页、abort 传播），旧 26.1002 形态失败关闭；isError 用例使用 26.1007 真实形态并验证幂等。`node --test` 共 244 个测试全部通过；`npm --prefix ./web-gateway run build:gateway` 通过；`build-offline-package.ps1` 对 26.1007.2314.0 构建成功，`build-offline-package.ps1 -RequireInstaller` 出包后 `verify-offline-package.ps1` 通过（含 direct-launch 冒烟）。setup.exe SHA256=`BB4A96EAC965BD40801BDABE2A1A141F3C762F4FCBE15A64647CC535E54949FE`。未创建 tag / GitHub Release。

### English

- Fixed Settings → Import (importing configuration and sessions from external agents such as Claude Code) being unavailable in the offline package: Statsig gate `2373428540` is an inverted kill switch. The renderer seeds an atom from `checkGate`, and when it is true the Settings entry is hidden and the import flows, the command-palette entry and onboarding import all return early. The official app sees false offline, but our default-on checkGate patch opened it and disabled import. Fix: add it to `DESKTOP_GATE_DENYLIST` (new "inverted kill switch" category in the contract comment, pinned by the contract test). Found by the offline feature probe: an A/B on the 26.1007.2314.0 stage (restored per the build pipeline, %40-encoded directories decoded, re-patched) moves the visible Settings sections from 19/49 to 20/49, adding Import with every other section unchanged; the expectations and the user doc (`docs/offline-features.*`) are updated.
- Added a gate report (`scripts/gate-report.mjs`, see `docs/gate-report.md`): before patching, the build inventories every Statsig id the unpatched `app.asar` reads, with its kind, name, chunks and offline decision (forced-true / denied / default-on / not-a-gate / seeded-config). It also diffs against the committed baseline `docs/gate-baseline.json` (26.1007.2314.0) to list new, removed and likely repurposed ids, plus contract entries that may be stale. The report is written to `dist/offline/reports/<version>/` (not a release asset) and appended to the CI job summary; it is diagnostic only, and a failure is just a warning. Readers are learned by resolving chunk imports and exports rather than relying on minified names. The first report for 26.1007 lists 809 ids. Cleanup leads to confirm later: 113 denylist ids are only read as layers or configs, so they have no effect on the gate seams, and 37 denylist entries plus 27 forced-true entries no longer appear in the bundle. These are only recorded here; the contract is unchanged.
- Added an offline feature probe (`scripts/offline-feature-probe.mjs`, see `docs/offline-feature-probe.md`): after the launch smoke, `verify-offline-package.ps1` starts the package in API-key / logged-out / offline mode, reads which Settings sections it actually shows (`data-settings-panel-slug`), compares them with the bundle's static navigation, and writes `dist/offline/reports/<version>/offline-features.{json,md}`. The probe checks itself first: the static set must be extracted, every visible section must belong to it, the always-present sections must show, and the navigation must read the same three times in a row; structural problems are retried once from a fresh profile. It then asserts the UI-confirmed expectations in `scripts/offline-feature-expectations.json` (App snapshots, Computer use, Pets, Worktrees etc. visible; Billing, Cloud preferences, Debug etc. hidden), and any contradiction fails verification. Hidden sections carry a label and reason per slug in the same file, taken from the renderer's own visibility rules. 26.1007: 19 of 49 Settings sections visible, identical across three runs. The reviewed result is committed as the baseline `docs/offline-features.json`, which generates the user-facing `docs/offline-features.md` (linked from the README risks section). Every verification diffs against the baseline: when the Settings sections change, a short release-notes section is written and inserted by CI; it is absent when nothing changed and reduced to a count above five items. Maintainers refresh the baseline with `--promote`.
- Fixed issue #129: the scheduled build failed all three attempts on the new Store version **26.1007.2314.0** (`Could not locate renderer archived thread list pagination to patch.`). A full local build confirmed it is the **only** drift in this version; every other patch applies without drift.
  1. **The archived-thread loader is now streamed**: 26.1007 replaced the Settings → Data controls → Archived `thread/list` pagination `queryFn` with a per-host async generator that `yield`s each page to a React Query streamed query (`refetchMode:"replace"`, one query each for the local and durable hosts). Under the single-shape rule the `archived-threads-partial-list` / `archived-threads-cache-fallback` patch now anchors on that generator: pages already yielded stay in the streamed query, a mid-stream failure is recorded instead of rethrown (**aborts still rethrow** so React Query can cancel), and the last complete list is replayed per host only when no page arrived. The cache moved from a single list to an object keyed by hostId so local and durable never overwrite each other. The retired `queryFn` shape no longer matches and fails closed.
  2. **Archived panel isError**: 26.1007 moved the local and durable archive errors into their own `isLocalArchiveError` / `isDurableArchiveError` props, leaving only the cloud-task and ChatGPT-conversation terms in the combined isError. The patch replaces those two network terms with the `isLocalArchiveError` expression from the same props object, so the offline semantics stay "list empty + local query error". The verifier's marker regex accepts the output unchanged.
- App snapshots (investigation of the missing settings entry): in 26.1007 `1193530394` became the realtimeConversationPrompt (realtime voice) config, and its `appshots_enabled` only controls the appshot dynamic tool inside voice sessions; the settings section and composer entry now depend on gate `1304276663` + (Windows) `2124127696` + the native capture helper reporting `supported`. Neither gate is on the denylist, and the gate-atom/wrapper default-on patches cover both. Verified at runtime on the freshly built 26.1007 package (isolated CODEX_HOME, proxy/DNS blocked, both ChatGPT-login and API-key modes): Settings → Integrations → "App snapshots" is visible and the page renders, and the main process registers the `DoubleAlt` hotkey. Only the contract comment changed; behavior is unchanged. The 26.1002 package was not reproduced separately.
- Verified: new regression cases execute the patched generator (full list, first-page failure replays the cache, a mid-stream failure keeps the pages already streamed, abort propagates), and the 26.1002 shape fails closed; the isError case uses the real 26.1007 shape and checks idempotence. All 244 `node --test` tests pass; `npm --prefix ./web-gateway run build:gateway` passes; `build-offline-package.ps1` builds 26.1007.2314.0 and `build-offline-package.ps1 -RequireInstaller` builds it and `verify-offline-package.ps1` passes (direct-launch smoke included). setup.exe SHA256=`BB4A96EAC965BD40801BDABE2A1A141F3C762F4FCBE15A64647CC535E54949FE`. No tag or GitHub Release was created.

## 2026-10-08

### 中文

- 修复 issue #127：定时构建在商店新版本 **26.1002.7124.0** 上三次重试全部失败。两个互不相关的问题，修好第一处后又暴露出第二处漂移：
  1. **Computer Use node_repl.js 动态工具调用桥找不到 app-server 请求总线**（attempt 2，`patch-app-asar.mjs` 失败关闭）：26.1002 删除了旧的总线函数（``throw Error(`AppServerManager RPC is not connected`)`` → `forHost`），该文案只剩在 app-initial 的性能快照辅助函数里。handler 所在的 app-shared chunk 改用一个按主机解析 app-server RPC 的函数：优先 AppServerManager RPC，回退到主机自身 client，失败时以 `AppServerManager RPC is unavailable for hostId` 拒绝；原生代码有 11 处在其返回值上链式调用 `.sendRequest`（`config/read`、`plugin/list`、`thread/items/list` 等），它就是总线的直接替代。补丁器与验证器的 `findAppServerRequestBusName` 按 single-shape 规则改为锚定该解析器定义，缺失即失败关闭。同时 handler 的原生响应调用新增 `threadId:` 成员，responder 查找要求该成员，注入的响应以同样方式透传 thread。handler 正则本身在 26.1002 上无需改动。
  2. **设置 → 数据控制 → 归档面板 isError**：isError 表达式与 26.928 完全一致，但其后不再紧跟 `onLoadNextPage`，而是新增的 `chatGptArchiveError` 与 `onRetryChatGptArchive` 两个 prop。正则的后向锚点改为 `,chatGptArchiveError:`，替换语义不变（保留 items 为空 + 本地可用 + 本地查询错误，丢弃 durable 与云端项）；新的 `chatGptArchiveError` 不动——它单独承载 ChatGPT 归档错误（配 `onRetryChatGptArchive`），不再参与 isError。验证器的 marker 检查原样接受新输出。
  3. **`daily-launcher-codex-home.test.cjs` 在 Windows runner 上偶发 `EPERM`**（attempt 1、3）：`Codex.cmd` 与 `Launch Codex Direct.cmd` 经 `start` 拉起 `ChatGPT.exe`，探针进程（位于临时包根目录内的 `node.exe` 副本）在 `probe.txt` 出现时可能仍在退出，测试立即删除包根目录被 Windows 拒绝。测试改为带 `maxRetries`/`retryDelay` 的删除，等待探针释放目录；启动器本身无改动。
- 复现方式：本会话容器的网络策略拒绝 `store.rg-adguard.net` 与微软分发 CDN，故在修复分支上用一个临时只读诊断 workflow（`permissions: contents: read`、无发布步骤）在 GitHub runner 上下载 26.1002 包、打印相关 chunk 形态，并在同一 workflow 中对修复跑完整 Windows 构建与离线包验证；该 workflow 已删除。详见 `docs/issue-127-codex-26.1002-build-failure.md`。
- 验证：新增回归用例以 26.1002 真实形态执行 node_repl 桥（解析器/handler/responder）与归档面板 isError 补丁，在旧补丁器上失败；桥在只有已退役总线或 responder 丢失 `threadId` 时失败关闭；验证器接受新解析器并拒绝旧总线。本地（Linux）`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 244 个测试中 228 通过、14 个 Windows 专属跳过，2 个失败为容器缺少 `pwsh`（`repair-threads.test.cjs`，在 main 上同样失败，与本改动无关）；`npm --prefix ./web-gateway run build:gateway` 通过。Windows runner 上 `node --test ./scripts/test/*.test.cjs` 通过（含启动器测试），`build-offline-package.ps1`（含安装器）对 26.1002.7124.0 构建成功，`verify-offline-package.ps1 -RequireInstallerAsset` 通过（`Offline package verification passed.`，含 direct-launch 冒烟）。CI 产物 `codex-offline-26.1002.7124.0-setup.exe` SHA256 `D8052CC47EB9E5F3083E55DF38DFB443FABCD76E3F982EEDA933AD37D27EF7ED`（该产物未上传、未发布，正式发布由 main 上的流水线重新构建）。

### English

- Fixed issue #127: the scheduled build failed all three attempts on the new Store version **26.1002.7124.0**. Two unrelated problems; fixing the first exposed a second drift behind it:
  1. **The Computer Use node_repl.js dynamic tool-call bridge lost its app-server request bus** (attempt 2, `patch-app-asar.mjs` failed closed): 26.1002 removed the old bus function (``throw Error(`AppServerManager RPC is not connected`)`` → `forHost`); the string survives only in a performance-snapshot helper in app-initial. The handler's own app-shared chunk now resolves the per-host app-server RPC through a function that prefers the AppServerManager RPC, falls back to the host's own client and rejects with `AppServerManager RPC is unavailable for hostId`; eleven native call sites chain `.sendRequest` on its result (`config/read`, `plugin/list`, `thread/items/list`, …), so it is the bus's direct replacement. `findAppServerRequestBusName` in both the patcher and the verifier is rewritten, under the single-shape rule, to anchor on that resolver's definition and fails closed without it. The handler's native response call also gained a `threadId:` member; the responder lookup requires it and the injected response passes the thread the same way. The handler regex itself needed no change for 26.1002.
  2. **Settings → Data controls → Archived panel isError**: the isError expression is identical to 26.928, but it is no longer followed by `onLoadNextPage`; the new `chatGptArchiveError` and `onRetryChatGptArchive` props sit in between. The lookahead now anchors on `,chatGptArchiveError:`; the replacement is unchanged (items-empty + local-available + local query error, durable and cloud terms dropped). The new `chatGptArchiveError` prop is left alone — it carries the ChatGPT archive error separately (with `onRetryChatGptArchive`) and no longer feeds isError. The verifier's marker check accepts the result as is.
  3. **`daily-launcher-codex-home.test.cjs` intermittently hit `EPERM` on the Windows runner** (attempts 1 and 3): `Codex.cmd` and `Launch Codex Direct.cmd` start `ChatGPT.exe` through `start`, so the probe (a `node.exe` copy running inside the temporary package root) can still be exiting when `probe.txt` appears, and Windows refused the immediate removal. The test now retries the removal (`maxRetries`/`retryDelay`) until the probe releases the directory; the launchers are unchanged.
- Reproduction: this session's container is denied `store.rg-adguard.net` and the Microsoft delivery CDN, so a temporary read-only diagnostic workflow on the fix branch (`permissions: contents: read`, no publish steps) downloaded the 26.1002 package on a GitHub runner, printed the relevant chunk shapes, and ran the full Windows build and package verifier on the fix; that workflow has been removed. See `docs/issue-127-codex-26.1002-build-failure.md`.
- Verified: new regression cases run the node_repl bridge (resolver/handler/responder) and the archived-panel isError patch against the real 26.1002 shapes and fail on the previous patcher; the bridge fails closed when only the retired bus is present or the responder drops `threadId`; the verifier accepts the new resolver and rejects the retired bus. Locally (Linux) `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs`: 228 of 244 pass, 14 Windows-only tests skip, and 2 fail because the container has no `pwsh` (`repair-threads.test.cjs`, failing identically on main, unrelated); `npm --prefix ./web-gateway run build:gateway` passes. On the Windows runner `node --test ./scripts/test/*.test.cjs` passes (launcher tests included), `build-offline-package.ps1` (with the installer) builds 26.1002.7124.0, and `verify-offline-package.ps1 -RequireInstallerAsset` passes (`Offline package verification passed.`, direct-launch smoke included). The CI-built `codex-offline-26.1002.7124.0-setup.exe` has SHA256 `D8052CC47EB9E5F3083E55DF38DFB443FABCD76E3F982EEDA933AD37D27EF7ED` (not uploaded or published; the release pipeline on main rebuilds it).

## 2026-10-05

### 中文

- 修复 26.928 离线包「电脑操控」（unified computer use）入口缺失：上游 26.928 新增 `unified-computer-use` 插件（`cua_repl` MCP 服务 + TinySky CUA 运行时），主进程可用性判断为 `features.browserUseTinysky && (inAppBrowserUse || externalBrowserUse || computerUse)`，而 renderer 的 `browserUseTinysky` 就是 Statsig gate `1892382740`（随 `electron-desktop-features-changed` 下发，主进程同时把它镜像进 node_repl 子进程的 `BROWSER_USE_TINYSKY_ENABLED`）。该 id 在 26.924 静态扫描时因"只出现在通用 chunk、用途不明"整批进入 `DESKTOP_GATE_DENYLIST`，离线恒为 false：主进程判定不可用 → 统一插件不进插件清单，`config.toml` 被写入 `BROWSER_USE_TINYSKY_ENABLED="0"` 并注册指向 `ChatGPT.exe` 的假 `cua_repl` 占位工具。修复：把 `1892382740` 移出 denylist（契约注释重新分类，契约测试锁定不得再拒绝；`419294242` 等其余 id 保持不变）。A/B 实测（26.928.3736.0 stage 副本：从已打补丁 asar 精准移除 3 处 denylist 条目、重打包、改写 ELECTRONASAR 完整性资源；隔离 CODEX_HOME、代理/DNS 全封）：统一插件变为 `installed:true/enabled:true/availability:AVAILABLE`，应用写入 `BROWSER_USE_TINYSKY_ENABLED="1"` 且不再注册假占位；`offline-direct-launch-smoke` 通过。composer「电脑」mention 与插件页 Computer Use 卡片在基线/实验组均存在（来自旧 `computer-use` 插件，与本 gate 无关）。验证：`node --test` 全部 243 个测试通过，`check-gate-override-sync.mjs` 通过，gateway 构建通过。**注意：尚未用本改动重新出包**——发布前需按验证矩阵重跑 `build-offline-package.ps1 -RequireInstaller` 与 `verify-offline-package.ps1`；A/B 辅助脚本留存于 `build/repatch-cu-gate.cjs` 与 `build/cu-gate-probe.mjs`。
- Computer Use 端到端验收（`e2e-computer-use-tool-smoke.mjs`，A/B 副本 + 克隆的真实 CODEX_HOME + 真实模型后端）通过：`@电脑` mention → 线程注入 node_repl → 模型经官方 `@oai/sky` JavaScript 入口执行 `list_apps`（`isArray:true, count:40`，含真实窗口枚举）→ 回答带 marker 与 `COMPUTER_USE_TOOL_AVAILABLE`。**关键观察：统一栈（`cua_repl`）在该环境下注册为空工具集（`mcp_extension_server_tools_empty authStatus=unsupported`——需要 ChatGPT 账号授权），实际执行全部走旧 `node_repl` 通道（`status=ready`）**。结论：离线/API-key 环境下 26.928 电脑操控的执行层仍依赖现有 node_repl 补丁组，统一栈不能替代；逐补丁消融（判定哪些 degraded 补丁可退役）仍需后续按契约 reverify 要求在完整安装包上做。顺带修复 e2e 脚本三处老化问题：mention 菜单项不再是 `role=button`（改为点击尝试 + 菜单可见时才回退键盘 Enter，由结构化 mention 断言把关）、26.928.31416+ 的菜单文案变为 interface shortDescription（正则兼容两种形态）、共享 CODEX_HOME 会恢复上一轮 composer 草稿（启动时清空 `composer-prompt-drafts-v1/v2`）；诊断快照现在在选中新前也落盘。`current-bundle-compatibility` 测试同步通过。
- 出包并验证（rg-adguard 已恢复，标准构建流程）：`build-offline-package.ps1 -RequireInstaller` 解析到商店最新 **26.930.3930.0** 并全部补丁无漂移应用（无临时缓存源改动、无本地 crx 覆盖）；`verify-offline-package.ps1 -BuildMetadataPath ./dist/offline/codex-offline-26.930.3930.0/build-metadata.json` 通过（direct-launch 冒烟正常，日志中的 WSL `update-required` 为既有预期噪音）。**26.930 复核**：上游 renderer 的 gate 读取函数从 `Oh` 更名 `Hc`，但 gate `1892382740` 仍在且继续驱动 `browserUseTinysky` → 统一插件可用性条件不变，本修复对新版本同样生效；新包 asar 内嵌 denylist 已确认移除该 id（3 处数组均无残留）。产物：`dist\offline\codex-offline-26.930.3930.0\`，setup.exe SHA256=`BAA900FA49ED8ED737256CB8AE6778D25070006D7513A6D9E53D4A09A4574034`（SHA256SUMS.txt 同步列出 portable.zip / skills.zip / web.zip / msix / models-api.json）。尚未创建 tag / GitHub Release。

### English

- Fixed the missing computer-control entry ("电脑操控", unified computer use) in the 26.928 offline package: upstream 26.928 added the `unified-computer-use` plugin (`cua_repl` MCP server + TinySky CUA runtime), and the main process makes it available only when `features.browserUseTinysky && (inAppBrowserUse || externalBrowserUse || computerUse)`; the renderer's `browserUseTinysky` is Statsig gate `1892382740` (dispatched via `electron-desktop-features-changed`, mirrored by main into the node_repl child env as `BROWSER_USE_TINYSKY_ENABLED`). That id entered `DESKTOP_GATE_DENYLIST` in the bulk 26.924 static scan as "only seen in generic chunks, purpose unknown", so offline it stays false: the main process deems the plugin unavailable → it never enters the plugin inventory, `config.toml` gets `BROWSER_USE_TINYSKY_ENABLED="0"` plus a fake `cua_repl` placeholder pointing at `ChatGPT.exe` (unavailable dummy tool). Fix: remove `1892382740` from the denylist (contract comment reclassified, contract test pins it as never-denied; `419294242` and all other ids untouched). A/B on a 26.928.3736.0 stage copy (surgically removed the 3 embedded denylist entries from the patched asar, repacked, rewrote the ELECTRONASAR integrity resource; isolated CODEX_HOME, proxy/DNS blocked): the unified plugin flips to `installed:true/enabled:true/availability:AVAILABLE`, the app writes `BROWSER_USE_TINYSKY_ENABLED="1"` and stops registering the fake placeholder; `offline-direct-launch-smoke` passes. The composer「电脑」mention and the plugins-page Computer Use card exist in both groups (they come from the legacy `computer-use` plugin, independent of this gate). Verified: all 243 `node --test` tests pass, `check-gate-override-sync.mjs` passes, gateway build passes. **Note: no package has been rebuilt with this change yet** — re-run `build-offline-package.ps1 -RequireInstaller` and `verify-offline-package.ps1` per the verification matrix before releasing; the A/B helper scripts are kept at `build/repatch-cu-gate.cjs` and `build/cu-gate-probe.mjs`.
- Computer Use end-to-end acceptance (`e2e-computer-use-tool-smoke.mjs`, A/B copy + cloned real CODEX_HOME + real model backend) passes: the `@电脑` mention → thread starts with node_repl injected → the model drives Windows through the official `@oai/sky` JavaScript entry and runs `list_apps` (`isArray:true, count:40`, real window enumeration) → the answer carries the marker and `COMPUTER_USE_TOOL_AVAILABLE`. **Key observation: the unified stack (`cua_repl`) registers an empty tool set in this environment (`mcp_extension_server_tools_empty authStatus=unsupported` — it requires ChatGPT account auth), and the actual execution runs entirely through the legacy `node_repl` channel (`status=ready`)**. Conclusion: on offline/API-key environments the 26.928 computer-control execution layer still depends on the existing node_repl patch group; the unified stack cannot replace it. Per-patch ablation (which degraded patches are retirable) still needs the contract's reverify flow on a full installer package. Also fixed three aging issues in the e2e script: the mention menu item is no longer `role=button` (click attempt plus an Enter fallback that only fires when the menu is visible, with the structured-mention assertion as the gate), 26.928.31416+ renders the interface shortDescription instead of the skill description (regex accepts both shapes), and a shared CODEX_HOME restores the previous run's composer draft (the launcher now clears `composer-prompt-drafts-v1/v2`); diagnostics are now also written before selection. `current-bundle-compatibility` passes against the updated script.
- Package build and verification (rg-adguard recovered, standard pipeline): `build-offline-package.ps1 -RequireInstaller` resolved the newest Store bundle **26.930.3930.0** and applied every static patch without drift (no temporary cache-source workaround, no local crx override); `verify-offline-package.ps1 -BuildMetadataPath ./dist/offline/codex-offline-26.930.3930.0/build-metadata.json` passes (direct-launch smoke OK; the WSL `update-required` lines in the log are the known expected noise). **26.930 recheck**: upstream renamed the renderer gate-reader `Oh` to `Hc`, but gate `1892382740` still exists and still feeds `browserUseTinysky` → the unified-plugin availability condition is unchanged, so this fix applies to the new version as well; the new package's embedded denylist was confirmed to no longer carry the id (all 3 arrays clean). Artifacts: `dist\offline\codex-offline-26.930.3930.0\`, setup.exe SHA256=`BAA900FA49ED8ED737256CB8AE6778D25070006D7513A6D9E53D4A09A4574034` (SHA256SUMS.txt lists portable.zip / skills.zip / web.zip / msix / models-api.json). No tag or GitHub Release was created.

## 2026-10-01

### 中文

- 修复 issue #123 的"离线定时任务是旧式单列布局且一直显示「正在加载任务」"：26.928 的新导航（左侧图标栏 + 定时任务侧栏 `ScheduledSidebar`「即将执行」）由 Statsig gate `3085093835` 控制——renderer 的导航模式判定（`GSr`）在 atom 路径 `zR` 与 app-shared 的 `Ao` 都读这个 gate，两者皆 false 时返回 `legacy`。该 id 在 `c573fdc` 随静态扫描整批进入 `DESKTOP_GATE_DENYLIST`，未做单独界面 A/B，离线包因此固定在旧导航。旧导航下 `/scheduled` 经 `SDa` 落到云端已安排任务表，而 `automations.cloud` 在未登录时判定为可用、其 `cloud-automations/table` 查询又因无账号被禁用，永远停在 pending，表现为骨架屏「无法刷新」。修复：把 `3085093835` 移出拒绝名单（契约测试锁定不得再拒绝）。新导航下主区是 `ScheduledLanding`，任务列表走本地 `list-automations`（侧栏查询本身是 `networkMode:"always"`），不经过云端表。实测（26.928.2636.0 stage 副本重打补丁 + 隔离 CODEX_HOME、无 auth.json、代理/DNS 全封）：基线复现旧布局与常驻骨架屏；修复后出现图标栏（首页/定时任务/插件/探索/代码审查，无离线不可用的云端入口）、侧栏「即将执行」列出本地任务、点开任务详情正常；`navigator.onLine=false` 下同样正常。本地完整构建解析到商店新版 `26.928.3736.0`，全部静态补丁无漂移应用，`verify-offline-package.ps1` 通过，新包上重复上述点击路径通过；setup.exe SHA256=`476cd3b59fc60cd6abf30f8aa3375d938ef981b2c686605eae26425348d28402（含下一条 durable 修复的最终包）`。冒烟日志中的 `Sign in to ChatGPT to start a durable thread` 在基线（gate 仍被拒）同样出现 43 次，与本修复无关，已由下一条修复。
- 修复离线未登录时 durable 主机无限重连：26.928 renderer 在 `remote-connections/bootstrap` 同步后无条件添加 durable host manager 并拉取最近聊天（`thread/list`, `source=recent_threads`）；主进程 durable transport 因无 ChatGPT 令牌抛出 `Sign in to ChatGPT to start a durable thread.`，`AppServerConnection` 对非远程主机不设上限地重排重连（实测 3.5 分钟 14 次，每次多行堆栈日志）。新增 required 静态补丁 `durable-sign-in-retry-stop`：两条失败路径都会询问的 `shouldStopRetryingRemoteConnection` 在 durable 主机遇到这条确切错误时停止计时器；不记录 non-retryable fatal error，之后的按需请求（如登录后）仍会重新连接。单定义锚定（排除 `this.` 调用点），零处或多处即失败关闭；主进程中错误文案缺失时同样失败关闭，避免守卫变成死代码。验证器断言 marker 与守卫形态；契约注册表、补丁清单测试同步。实测（26.928.3736.0 stage 副本重打补丁、无 auth.json、代理/DNS 全封）：durable 连接尝试 3.5 分钟内从 14 次降为 1 次，定时任务侧栏、任务详情不受影响。
- 修复 issue #124（26.924.6891.0 模型列表不出现 GPT-6.1 Sol）。
  - **根因**：renderer 的模型过滤（`S2r`）在 Statsig `107580212`（model_availability）为 `use_hidden_models:false` 时只显示 `!hidden` 模型。离线包把该配置清空为 `{available_models:[],use_hidden_models:false}`（init.cjs 既有语义，防止云端 allowlist 把名单外模型全部藏掉），而 ChatGPT 账号的云端目录把 `gpt-6.1-sol` 作为隐藏条目下发——官方端靠账号级 allowlist 显示它，离线端于是被过滤。不是目录没有该模型，而是可见性闸门把它藏了。
  - **改动**（规则集中在共享契约 `scripts/desktop-patches/model-catalog-compat.cjs`，单一事实源）：
    1. 契约新增 `GPT_6_1_SOL_SLUG` 与 `patchWireModelListResult`：只把已存在且被隐藏的 `gpt-6.1-sol` 恢复可见，**不做任何合成**（本地目录尚无该模型时，不能向 API-key 用户提供一个后端不存在的模型）；`patchModelListResult`（Gateway 路径）同步增加该条目的取消隐藏，Astra 合成语义不变。
    2. 桌面 `init.cjs` 新增 `patchModelListResponsePayload`：在 Layer 0 已包装的 `webContents.send` 上识别桌面 wire 协议里 `requestMethod: "model/list"` 的 `mcp-response`（26.928 实测形态：`{type,hostId,hostMetrics,message:{id,result},requestMethod}`），对 `message.result` 套用上述契约；其它 requestMethod、其它通道一律不动。桌面 wire 路径刻意不合成 Astra——账号不可用的模型不能因为离线补丁而显示。
    3. 验证器 `desktopModelAvailabilityMarkers` 新增 5 个 marker（契约 require、wire 补丁函数、`requestMethod` 判别、`STATSIG_DEFAULT_DYNAMIC_CONFIGS`）。
  - **同步文档**：`docs/models-api.md` 的默认列表兼容规则描述改为"共享契约单一事实源 + Gateway/桌面 wire 两条路径"。
- 推进 issue #123（26.928 定时任务、应用快照）中已定位的部分：
  - **应用快照（Web 端 + 桌面端 dynamic config 缺口）**：26.928 起 composer 捕获入口与设置分区改由 Statsig dynamic config `1193530394` 的 `appshots_enabled` 驱动（renderer `lp("1193530394")`，缺省 false）。完成并接通既有 WIP：契约新增 `STATSIG_DEFAULT_DYNAMIC_CONFIGS`（`web-gateway/.../capabilityContractData.cjs`），Web gateway 的 initialize/bootstrap 本地应答（`featurePatches.ts`）与桌面 `init.cjs` 的 Statsig 拦截（initialize 假响应 + shared-object 快照的 `dynamic_configs` 容器）现在都播种该字段。`1193530394` 仍在 gate denylist 中——26.928 它已是 dynamic config id，denylist 条目对 atom 路径无害，保留并已在契约注释中重新分类说明。
  - **诊断结论（26.928.1915.0 便携包 + 隔离 CODEX_HOME 实测，带探针日志）**：
    1. `configRequirements/read` 未登录时返回 `{requirements:null}`，**不是**应用快照的阻塞点——renderer 用 `requirements?.allowAppshots !== !1` 判定时 null 等于"无企业约束"（allow_appshots 仅在企业 requirements.toml 显式 false 时禁用）；捕获原生助手 `codex-computer-use-swift.exe` 能正常 spawn 且不退出；设置分区/功能 gate（`1532120159`/`1304276663`/`2124127696`）均未被 denylist 覆盖、由 atom 补丁打开。剩余嫌疑集中在登录后的 `appshot-hotkey-state` 查询与 26.928 首跑 sandbox onboarding，需登录环境复测。
    2. 定时任务桌面链路全部本地：`list-automations` 实测返回成功；主进程调度器离线照跑；云端同步 gate 已被 denylist 正确关闭。注意已有个别自动化钉在已被上游移除的 `gpt-5.4`（如 2026-05 创建的 "Nightly CI report"）——26.928 起定时触发必然失败，官方版同理，需用户改选现存模型。Web 端创建定时任务走 `AUTOMATION_BACKEND_REQUIRED_ERROR` 属设计行为。
- 验证：`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 237 个测试全部通过（新增：契约 6.1 取消隐藏/不合成、wire 补丁语义、init.cjs wire 拦截端到端、init.cjs dynamic config 播种、验证器 marker 同步断言）；`npm --prefix ./web-gateway run build:gateway` 通过；补丁后的 init.cjs 装进 26.928.1915.0 便携包实测启动到登录屏无异常、IPC 探针无错误；`check-gate-override-sync.mjs` 通过。`-RequireInstaller` 完整构建因 rg-adguard 故障（HTTP 522）改用**临时**缓存源改动完成（改动已回滚，不进仓库）：`patch-app-asar` 全部 `all patches applied or already correct`，`verify-offline-package.ps1` 通过（含 direct-launch 冒烟），setup.exe SHA256=`97c33484fe0c03c0aebad093af4db8d90295dcef4f91fc3038ac73f23b4b5e90`。发布前建议 rg-adguard 恢复后再跑一次标准构建确认源指纹。
- 26.928.1915.0 包的实测反馈与跟进：
  1. **应用快照（#123）**：用户环境复测两次，探针日志确认入口/热键/前台窗口识别/原生助手（`windows_appshots_v2` 握手）全部正常，失败点为原生助手策略拒绝 `WINDOWS_ELEVATED_TARGET_BLOCKED`——用户整台桌面（explorer/终端/Chrome）均提权运行，OpenAI 策略不允许捕获提权窗口（官方版同一助手二进制，同机行为必然一致）。以 `runas /trustlevel:"Medium Level" notepad.exe` 启动非提权目标即可正常捕获。
  2. **UI 布局**：用户反馈离线包仍是旧布局——经排查，商店在本机已静默更新到 `26.928.2636.0`（codex CLI 0.159.2，内嵌目录已含 `gpt-6.1-sol`，modelCount 13），离线包基于的 26.928.1915.0 已是旧构建。已从 `C:\Program Files\WindowsApps\OpenAI.Codex_26.928.2636.0_x64__2p2nqsd0c76g0` 逐字节导出源码（3596 文件校验一致），复用同样的临时缓存源改动 + 本地 crx（`chromeExtensionSourceCrx`）完成 `26.928.2636.0` 构建：全部静态补丁无漂移应用，`verify-offline-package.ps1` 通过（direct-launch 冒烟正常），setup.exe SHA256=`ce64279695678d67deed08d90355df9c5ee224bf1083d65bc4ac8e695793a428`（`dist\offline\codex-offline-26.928.2636.0\`）。临时改动已回滚；本地配置副本留存于 `build/local-offline-package.json`（gitignored）。构建期曾因 D: 盘写满失败一次，已清理 `build/probe-928` 与旧 stage（约 8GB）。
- 注：发布流水线在 rg-adguard 恢复前，可继续用「WindowsApps 已装新版 + 临时缓存源改动」方式出包；`installed_store` 源模式当前只能取到本机注册的旧版（26.924.2636 未注册给当前用户），故未走该模式。
- 修复 issue #123 的"定时任务入口在纯离线环境不可见"（用户反馈的延续）：那台目标机器无法访问 openai 官网、仅在 `config.toml` 配置自定义 provider、从不在应用内登录，而 26.928 的定时任务入口（`/scheduled` 导航与路由守卫）改由 **能力查询（capability）** 驱动——renderer 的能力判定器（app-shared）在"未认证（authLoading 且 authMethod==null）"时永远返回 `isLoading`，于是 `automations.local`/`automations.cloud` 恒不可见，入口隐藏、直接访问 `/scheduled` 也被重定向回首页。新增 required 静态补丁 `unauthenticated-capability-default-on`：把判定器的"未认证"分支拆出并改为 `isCapable:!0`（与其下方 apiKey 分支语义一致——本地能力不依赖账号），ChatGPT 账号加载中的分支原样保留；单形态锚定，出现零处或多处同类分支即失败关闭。验证器同步断言补丁 marker 与未补丁残留形态；契约注册表、补丁清单锁定测试同步更新。判定结论：API key 登录的官方用户本就有该能力（`authMethod!=='chatgpt'` 分支），本补丁只对齐"未登录但软件可用"的纯离线场景。

### English

- Fixed the issue #123 follow-up "offline scheduled tasks use the old single-column layout and stay on 'Loading tasks'": the 26.928 navigation (icon rail + `ScheduledSidebar` with "Upcoming") is controlled by Statsig gate `3085093835` — the renderer navigation-mode resolver (`GSr`) reads it through both the atom (`zR`) and app-shared (`Ao`) paths and returns `legacy` when both are false. The id entered `DESKTOP_GATE_DENYLIST` in the bulk static scan of `c573fdc` without its own UI A/B, so the offline package was pinned to the legacy navigation. Under the legacy navigation `/scheduled` goes through `SDa` to the cloud scheduled-tasks table; `automations.cloud` is capable while unauthenticated but its `cloud-automations/table` query is disabled without an account, so it stays pending forever (the skeleton that "never refreshes"). Fix: remove `3085093835` from the denylist (the contract test pins it as never-denied). Under the new navigation the main area is `ScheduledLanding` and the list comes from the local `list-automations` (the sidebar query itself is `networkMode:"always"`), never the cloud table. Verified on a re-patched 26.928.2636.0 stage copy with an isolated CODEX_HOME, no auth.json and proxy/DNS blocked: the baseline reproduces the legacy layout and the permanent skeleton; after the fix the icon rail (Home/Scheduled/Plugins/Explore/Code review, no cloud-only entries) appears, "Upcoming" lists local tasks and task details open; same with `navigator.onLine=false`. A full local build resolved the newer Store version `26.928.3736.0`; every static patch applied without drift, `verify-offline-package.ps1` passed and the same click path passed on the new package; setup.exe SHA256=`476cd3b59fc60cd6abf30f8aa3375d938ef981b2c686605eae26425348d28402 (final package, includes the durable fix below)`. The smoke log's `Sign in to ChatGPT to start a durable thread` appears 43 times on the baseline too (gate still denied), so it is unrelated to the gate; fixed by the next entry.
- Fixed the endless durable-host reconnect loop when offline and signed out: after `remote-connections/bootstrap` syncs, the 26.928 renderer unconditionally adds the durable host manager and lists its recent threads (`thread/list`, `source=recent_threads`); the main-process durable transport has no ChatGPT token and throws `Sign in to ChatGPT to start a durable thread.`, and `AppServerConnection` reschedules reconnects for non-remote hosts without a limit (14 attempts in 3.5 minutes, each logging stack traces). New required static patch `durable-sign-in-retry-stop`: `shouldStopRetryingRemoteConnection`, which both failure paths consult, stops the timer for that exact durable error; no non-retryable fatal error is recorded, so a later on-demand request (e.g. after signing in) still connects. Single-definition anchor (`this.` call sites excluded), zero or multiple definitions fail closed, and a missing error literal in the main bundle fails closed so the guard can never go dead. The verifier asserts the marker and guard shape; contract registry and patch-inventory test updated. Verified on a re-patched 26.928.3736.0 stage copy (no auth.json, proxy/DNS blocked): durable attempts dropped from 14 to 1 over 3.5 minutes; the scheduled sidebar and task details are unaffected.
- Fixed the issue #123 follow-up "automations entry invisible on a pure-offline machine": the target machine cannot reach openai.com, only configures a custom provider in `config.toml`, and never signs in inside the app. Since 26.928 the automations entry (`/scheduled` nav and route guard) is driven by a **capability query** — the renderer capability selector (app-shared) returns `isLoading` forever while unauthenticated (`authLoading && authMethod == null`), so `automations.local`/`automations.cloud` never become visible: the nav entry hides and visiting `/scheduled` redirects home. New required static patch `unauthenticated-capability-default-on`: splits the selector's unauthenticated branch out and returns `isCapable:!0` (same semantics as the apiKey branch right below it — local capabilities have no account dependency); the chatgpt-account-loading branch stays untouched. Single-shape anchor: zero or multiple matching branches fail closed. The verifier asserts both the patch marker and the absence of the unpatched branch; the contract registry and the pinned patch-inventory test are updated in sync. Note: official users signed in with an API key already get this capability (the `authMethod!=='chatgpt'` branch); this patch only aligns the "never signed in but the app works" pure-offline case.

- Fixed issue #124 (GPT-6.1 Sol missing from the model list on 26.924.6891.0).
  - **Root cause**: the renderer's model filter (`S2r`) shows only `!hidden` models while Statsig `107580212` (model_availability) is `use_hidden_models:false`. The offline package clears that config to `{available_models:[],use_hidden_models:false}` (existing init.cjs semantics, preventing a cloud allowlist from hiding every out-of-list model), and the ChatGPT account's remote catalog delivers `gpt-6.1-sol` as a hidden entry — the official app shows it via the account-level allowlist, so the offline build filtered it out. The catalog had the model; the visibility gate hid it.
  - **Changes** (rules centralized in the shared contract `scripts/desktop-patches/model-catalog-compat.cjs`, single source of truth):
    1. The contract gains `GPT_6_1_SOL_SLUG` and `patchWireModelListResult`: unhide an existing hidden `gpt-6.1-sol` entry only, never synthesize one (when the local catalog lacks the model, API-key users must not be offered a model the backend cannot serve). `patchModelListResult` (Gateway path) unhides the same slug; Astra synthesis semantics unchanged.
    2. Desktop `init.cjs` gains `patchModelListResponsePayload`: on the already-wrapped `webContents.send` (Layer 0), recognize the desktop wire `mcp-response` whose `requestMethod` is `model/list` (26.928 observed shape: `{type,hostId,hostMetrics,message:{id,result},requestMethod}`) and normalize `message.result` through the contract; every other requestMethod and channel is untouched. The desktop wire path deliberately never synthesizes Astra — models an account cannot use must not appear because of an offline patch.
    3. The verifier's `desktopModelAvailabilityMarkers` gains five markers (contract require, wire patch function, `requestMethod` discrimination, `STATSIG_DEFAULT_DYNAMIC_CONFIGS`).
  - **Docs**: `docs/models-api.md` now describes the default-list compatibility rule as one shared contract consumed by both the Gateway and the desktop wire path.
- Advanced the diagnosed parts of issue #123 (26.928 scheduled tasks, app snapshots):
  - **App snapshots (Web + desktop dynamic config gap)**: since 26.928 the composer capture entry and settings section ride on the `appshots_enabled` field of Statsig dynamic config `1193530394` (renderer `lp("1193530394")`, defaulting to false). Completed and wired the existing WIP: the contract gains `STATSIG_DEFAULT_DYNAMIC_CONFIGS` (`web-gateway/.../capabilityContractData.cjs`), and both the Web gateway's local initialize/bootstrap responses (`featurePatches.ts`) and the desktop `init.cjs` Statsig interception (fake initialize response + `dynamic_configs` containers of shared-object snapshots) now seed it. `1193530394` stays on the gate denylist — a harmless no-op for the atom path since 26.928 made it a dynamic config id; the reclassification is documented in the contract comment.
  - **Diagnosis (26.928.1915.0 portable package, isolated CODEX_HOME, instrumented probes)**:
    1. `configRequirements/read` returns `{requirements:null}` when logged out — **not** the appshots blocker: the renderer's `requirements?.allowAppshots !== !1` treats null as "no enterprise constraint" (allow_appshots only disables Appshots when an enterprise requirements.toml sets it false). The native helper `codex-computer-use-swift.exe` spawns and stays alive; the settings/feature gates (`1532120159`/`1304276663`/`2124127696`) are off the denylist and opened by the atom patch. What remains is the post-login `appshot-hotkey-state` query and the 26.928 first-run sandbox onboarding — needs a logged-in retest.
    2. The desktop automation chain is fully local: `list-automations` succeeded in the probe; the main-process scheduler runs offline; the cloud-sync gate stays correctly denylisted. Note that some existing automations pin the removed `gpt-5.4` (e.g. the "Nightly CI report" created 2026-05) — scheduled runs fail on any 26.928, official included; owners must re-pin to an existing model. Creating automations from the Web build answering `AUTOMATION_BACKEND_REQUIRED_ERROR` is by design.
- Verified: all 237 tests in `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` pass (new: contract 6.1 unhide/no-synthesis, wire patch semantics, end-to-end init.cjs wire interception, init.cjs dynamic-config seeding, verifier marker sync assertions); `npm --prefix ./web-gateway run build:gateway` passes; the patched init.cjs booted the 26.928.1915.0 portable package to the login screen with clean IPC probes; `check-gate-override-sync.mjs` passes. The `-RequireInstaller` full build was completed via a **temporary** cache-source workaround (rg-adguard outage, HTTP 522; the workaround was reverted and is not in the repo): `patch-app-asar` reported `all patches applied or already correct`, `verify-offline-package.ps1` passed (including the direct-launch smoke), setup.exe SHA256=`97c33484fe0c03c0aebad093af4db8d90295dcef4f91fc3038ac73f23b4b5e90`. Re-run a standard resolver-based build once rg-adguard recovers to re-confirm the source fingerprint before publishing.

## 2026-09-30

### 中文

- 修复 CI `build-offline-package` 在商店新版本 `26.928.1915.0` 上失败的问题。上游 26.928 让三处静态补丁的锚点漂移，补丁器按设计失败关闭（CI 只报第一处，其余两处靠本地完整构建逐一暴露）。均按 single-shape 规则重写为当前形态：
  1. **Computer Use node_repl.js 动态工具调用桥**：执行认领条件新增了一个例外——mcp 通道的 `codex_app` `record_private_review` 工具跳过 `tryClaimExecution`。canonical 正则按当前形态锚定该 disjunct（`transport` 从可选解构改为必选并参与匹配），替换代码仍从 handler 自身的响应调用推导 `respond`/messageBus/`requestIdFn`，总线定义（`AppServerManager RPC is not connected`）未变。该例外对注入的 `node_repl`/`js` 桥无语义影响（不在例外列表内，仍走认领）。
  2. **侧栏归档会话分页加载器**：26.928 把加载器内联为 React Query `queryFn`（`async t=>{let{signal:n}=t,r=Te(a,e),…}`），abort 语义改为循环首尾 `throwIfAborted()`，send 改为预绑定调用。正则锚定 `queryFn:async` 与完整的 `throwIfAborted` 时序；替换语义不变——整个分页循环包进 try/catch，失败置 `_codexOfflineArchiveListFailed`，仅在"因失败且列表为空"时回退 `globalThis.__codexOfflineArchivedThreadsCache`。补丁器与验证器 marker 断言同步。
  3. **设置 → 数据控制 → 归档面板 isError**：26.928 把合并的 isError 内联进 jsx props 并新增 durable 主机连接状态（`disconnected`/`error`）这一云端项。归档源查询 `queries.some(...)` 仍只覆盖本地源，故保留 `items.length===0&&localAvailable&&queries.some(errFn)`，丢弃 durable 状态项与两个云端项，与 26.810 语义一致（issue #55：离线时归档会话不消失）。验证器对已打补丁 isError 形态的检测正则同步更新（`&&` 项数 0–2、可选 `.length===0` 与 `.some(...)`），覆盖 26.727/26.810/26.928 三种已知形态并在未打补丁时仍拒绝。
- 顺带确认：`26.928.1915.0` 内置 codex CLI 为 `0.159.0`（与 npm 最新稳定版一致），内嵌模型目录 10 个模型——相比 26.924 仅移除隐藏的 `gpt-5.4`，gpt-6/gpt-5.6 系列全部行为字段（含 custom-provider 覆盖的 `tool_mode`/`multi_agent_version`/`use_responses_lite`）零变化；renderer 已内置 gpt-6.1-sol 的升级公告弹窗 UI，但模型目录尚无该模型。
- 验证：`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 231 个测试全部通过（新增用例以 26.928 真实形态覆盖 node_repl 桥、归档分页 queryFn 的 try/catch+缓存注入、归档面板 isError 的云端项剔除）；`26.928.1915.0` 完整离线包构建（`-RequireInstaller`）补丁器 `all patches applied or already correct`，通过 `verify-offline-package.ps1`；包内 `models-api.json` 12 个模型（上游 10 + deepseek 2）。
- 修复 26.928 Web 端首屏渲染后整体崩溃的问题（桌面端不受影响）。26.928 新增的 `codex-micro-bridge` chunk 在首屏路由渲染后立即调用宿主 `codexMicro` 服务的 `getState()` / `ownsPrimaryWindow()` / `updateLighting()` / `updateAgentThreadKeys()`（旧方法 `getMicroStatus` 已无调用方），而 Web mock 只提供后者，`TypeError: r.getState is not a function` 把 `AppRoutes` 炸进 error boundary，显示"ChatGPT 遇到了问题"。mock 现补齐四个方法：`getState` 返回 `{status:'detached'}`（无 Micro 设备，跳过设备状态分支），`ownsPrimaryWindow` 返回 `false`（web 端无主窗口，lighting/agent-keys 路径自然停用），`updateLighting`（调用方以 `.then` 链接，必须返回 Promise）与 `updateAgentThreadKeys` 为空实现。补丁 query 随模块内容哈希自动失效浏览器缓存。
- Web 修复验证：`node --test` 232 个测试全部通过（新增回归用例断言 codexMicro mock 覆盖 26.928 micro-bridge 的完整方法面，且 `updateLighting` 必须返回 Promise）；以发布包 + 隔离 CODEX_HOME 实测 Web 端——主界面持续稳定（原崩溃点观察 12s+ 无 error boundary）、个人资料/云端会话列表/设置页（含全部分区导航）均正常渲染；发送消息被"更新 Agent 沙盒"首跑引导拦截属 26.928 应用级一次性 onboarding（`windowsSandbox/setupStart`），桌面端同样需要，非 Web 缺陷。

### English

- Fixed CI `build-offline-package` failing on the Store's new `26.928.1915.0`. Upstream 26.928 drifted three static-patch anchors at once and the patcher failed closed (CI only reports the first; the other two surfaced one by one in a full local build). Each is rewritten to the single current shape:
  1. **Computer Use node_repl.js dynamic tool-call bridge**: the execution-claim condition gained an exception — the mcp `codex_app` `record_private_review` tool now skips `tryClaimExecution`. The canonical regex anchors on that exact disjunct (`transport` went from an optional destructure to a required one and participates in the match); the replacement still derives `respond`/messageBus/`requestIdFn` from the handler's own response call, and the bus definition (`AppServerManager RPC is not connected`) is unchanged. The exception does not affect the injected `node_repl`/`js` bridge (not on the exception list, still claims).
  2. **Sidebar archived-threads pagination loader**: 26.928 inlined the loader as a React Query `queryFn` (`async t=>{let{signal:n}=t,r=Te(a,e),…}`), switched abort handling to `throwIfAborted()` at both ends of the loop and pre-bound the app-server request. The regex anchors on `queryFn:async` and the exact `throwIfAborted` sequencing; the replacement semantics are unchanged — the pagination loop moves inside a try/catch that records the failure and falls back to `globalThis.__codexOfflineArchivedThreadsCache` only when the fresh list is empty because of it. Patcher and verifier marker assertions stay in sync.
  3. **Settings → Data controls → Archived panel isError**: 26.928 inlined the combined isError into the jsx props and added the durable-host connection status (`disconnected`/`error`) as another cloud term. The archive-source queries in `queries.some(...)` still cover only local sources, so the patch keeps `items.length===0&&localAvailable&&queries.some(errFn)` and drops the durable term plus the two cloud terms, matching the 26.810 semantics (issue #55: archived chats stay visible offline). The verifier's detection regex for the patched isError shape is updated in sync (0–2 `&&` terms with optional `.length===0` and `.some(...)`), covering the three known shapes from 26.727/26.810/26.928 while still rejecting unpatched content.
- Also confirmed: `26.928.1915.0` bundles codex CLI `0.159.0` (same as the latest npm stable), and its embedded catalog has 10 models — versus 26.924 only the hidden `gpt-5.4` was removed, with zero changes to any gpt-6/gpt-5.6 behavior field (including the custom-provider override targets `tool_mode`/`multi_agent_version`/`use_responses_lite`); the renderer now ships the GPT-6.1 Sol upgrade-announcement modal UI, but the model catalog does not contain the model yet.
- Verified: all 231 tests in `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` pass (new cases execute the patcher against the real 26.928 shapes: the node_repl bridge, the archived queryFn try/catch + cache injection, and the cloud-term removal in the archived panel isError); a full offline build of `26.928.1915.0` (`-RequireInstaller`) reports `all patches applied or already correct` and passes `verify-offline-package.ps1`; the packaged `models-api.json` has 12 models (10 upstream + 2 deepseek).
- Fixed the 26.928 Web UI crashing wholesale right after the first paint (desktop unaffected). The new `codex-micro-bridge` chunk immediately calls the host `codexMicro` service's `getState()` / `ownsPrimaryWindow()` / `updateLighting()` / `updateAgentThreadKeys()` (the old `getMicroStatus` has no callers anymore), but the Web mock only provided the latter, so `TypeError: r.getState is not a function` blew `AppRoutes` into the error boundary ("ChatGPT met a problem"). The mock now provides all four: `getState` resolves `{status:'detached'}` (no Micro device, skips the device branch), `ownsPrimaryWindow` resolves `false` (no primary window on the web, so the lighting/agent-keys paths stay inert), and `updateLighting` (chained with `.then` by the caller, so it must return a Promise) plus `updateAgentThreadKeys` are no-ops. The patch query auto-evicts browser caches via the module content hash.
- Web fix verification: all 232 tests pass (a new regression case asserts the codexMicro mock covers the full 26.928 micro-bridge surface and that `updateLighting` returns a Promise); tested against the released package with an isolated CODEX_HOME — the main UI stays stable (12s+ at the former crash point with no error boundary), and the profile menu, cloud thread list and Settings (including all section navigation) render; message sending is gated by the "update the Agent sandbox" first-run onboarding, which is 26.928 app-level one-time onboarding (`windowsSandbox/setupStart`) that desktop requires too, not a Web defect.

## 2026-09-29

### 中文

- 修复离线包缺少官方新功能入口的问题（如设置里的「应用快照」「Mini 与虚拟宠物」）。
  - **原因**：renderer 读 Statsig gate 有两条路径，已有的 `default-on-gate-wrapper` 只包裹了 `checkGate`；UI hook 使用的 jotai gate atom 直接读 `getFeatureGate(key).value`，离线无评估时恒为 `false`，而且同一个 gate 可能在两条路径上一开一关。
  - **改动**：新增 required 补丁 `default-on-gate-atom`。它锚定上游自己的“评估已识别”判定，覆盖 atom 的两处写入（onMount 和 `values_updated`）。只有“无评估且不在 denylist”的 gate 默认开；已识别的值（包括显式 `false` 的 override）保持不变。
  - **范围**：只作用于 `webview/assets`。主进程 Statsig SDK，以及下发给 app-server 的 `executionValues` / tool catalog 等直接 `getFeatureGate` 调用都不受影响。
- `DESKTOP_GATE_DENYLIST` 由空列表改为按 26.924.2738.0 renderer 审查得到的 398 个 id：
  - 纳入：云端 / ChatGPT 专属、onboarding、插件界面、遥测、app-server 绑定，以及只在通用 chunk 中读取、用途无法确认的 gate；
  - 刻意不纳入：已由 `checkGate` 路径打开的 gate，本次只新增开启，不关闭现有功能；
  - atom 路径新开放 60 个本地功能 gate。

  审查方法与清单见 `docs/renderer-gate-atom-default-on.md`。
- 在同一 stage 上做了运行时 A/B（仅还原 atom 补丁，跑 direct-launch 冒烟），并记录补丁实际打开的 gate，据此修正了静态审查：
  - `375130565` 打开后会连接需要 ChatGPT 登录的 `durable` host 并反复重试，二分定位后已拒绝；
  - `3389661532`（工作区语音权限）、`1009060764`（卡顿检测遥测）以变量传入 id，由运行时打印发现，已拒绝；
  - `3855399757`（`wsl_remote_connections`）保留开启：它会自动连接 WSL 内的 Codex，WSL 内版本过旧时会显示 `update-required`，与官方行为一致。
- 通过 CDP 做了界面 A/B（隔离的 user-data 与临时 CODEX_HOME）：
  - 拒绝 `2423536643`：它会放出官方版不显示的内部「调试」设置页；
  - 拒绝 `3765605143`：ChatGPT「资料库」左栏入口，离线无法加载。无补丁版本来不显示它，所以这是唯一一个已被 `checkGate` 路径读取、仍列入 denylist 的 id；
  - 最终设置导航与官方版一致（仅缺云端专属项），「应用快照」「Mini 与虚拟宠物」页均正常渲染。
- 验证器新增断言：renderer 中 atom 两处写入都必须带 marker，并拒绝残留未打补丁的写入。
- 验证：`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 230 个测试全部通过，其中新增用例以 26.924 的真实 atom 形态执行补丁后代码，覆盖未识别、denylist、显式 false、已识别四种语义以及漂移时失败关闭。

### English

- Fixed official features missing from the offline package (e.g. Settings → App snapshots, Mini & pets).
  - **Cause**: the renderer reads Statsig gates through two paths, and the existing `default-on-gate-wrapper` only wraps `checkGate`. The jotai gate atom behind the UI hooks reads `getFeatureGate(key).value` directly, which is always `false` offline because there is no evaluation, so a single gate could be on through one path and off through the other.
  - **Change**: new required patch `default-on-gate-atom`. It anchors on upstream's own "evaluation recognized" predicate and covers both atom writes (on mount and on `values_updated`). A gate opens only when it has no evaluation and is not denylisted; recognized values, including explicit `false` overrides, stay authoritative.
  - **Scope**: only `webview/assets` is patched. The main-process Statsig SDK and direct `getFeatureGate` calls such as the app-server-bound `executionValues` and tool catalog are untouched.
- `DESKTOP_GATE_DENYLIST` goes from empty to 398 ids reviewed against the 26.924.2738.0 renderer:
  - Included: cloud/ChatGPT-only, onboarding, plugin surfaces, telemetry, app-server-bound gates, and gates read only from shared chunks whose purpose could not be established.
  - Deliberately excluded: gates the `checkGate` path already opens, since this change only opens gates and never closes existing ones.
  - 60 local-feature gates are newly opened on the atom path.

  The method and lists are in `docs/renderer-gate-atom-default-on.md`.
- A runtime A/B on the same stage (reverting only the atom patch, then running the direct-launch smoke) plus logging which gates the patch actually opens corrected the static review:
  - `375130565` makes the renderer connect to the `durable` host, which needs a ChatGPT sign-in, and retry; bisection isolated it and it is now denied.
  - `3389661532` (workspace voice access) and `1009060764` (renderer hang telemetry) pass their ids through a variable, surfaced through runtime logging, and are now denied.
  - `3855399757` (`wsl_remote_connections`) stays open. It auto-connects to Codex inside WSL and shows `update-required` when the WSL version is too old, matching official behaviour.
- A UI A/B through CDP (isolated user-data and a temporary CODEX_HOME):
  - `2423536643` is now denied: it exposed the internal Settings → Debug page that the official app hides.
  - `3765605143` is now denied: the ChatGPT Library sidebar entry cannot load offline. The unpatched app never showed it, so it is the only id on the denylist that the `checkGate` path also reads.
  - The final Settings navigation matches the official app, apart from cloud-only sections, and the App snapshots and Mini & pets pages render.
- The verifier now requires the marker on both atom writes and rejects any unpatched write.
- Verified: all 230 tests in `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` pass. The new cases execute the patched code against the real 26.924 atom shape and cover unrecognized, denylisted, explicit false and recognized gates, plus failing closed on drift.

## 2026-09-26

### 中文

- 修复 CI `build-offline-package` 在商店新版本 `26.924.1866.0` 上重试全部失败的问题（issue #121）。上游 26.924 同时让四处静态补丁的锚点漂移，补丁器按设计失败关闭；CI 只报第一处，其余三处靠本地完整构建逐一暴露。均按 single-shape 规则重写为当前形态：
  1. **Chrome native pipe 前缀函数**：`browser-service.mjs` 把 `codex-browser-use` 管道前缀函数挪进 esbuild 惰性模块初始化器（`var qa,Pc=le(()=>{…qa=t=>…})`），声明与赋值不再相邻，原来要求 `var X=` 的正则失配（`Could not locate Chrome browser-client native pipe symbols…`）。现改为锚定赋值本身。
  2. **Chrome 直连 setup 判定**：平台分发器变成先处理 `BROWSER_USE_BACKEND_PATHS` 覆盖的 async 函数，末尾才 `return t.platform==="win32"?…`；改为锚定返回的三元分发。已确认 26.924 的 setup 流程里没有新的桥接守卫（桥接只剩共享工厂一处，已由传输补丁绕开），与 26.917 一样只需打标记。
  3. **Computer Use node_repl.js 动态工具调用桥**：handler 把选项解构从形参挪进函数体并去掉了 `queryClient`；同时 renderer 不再经总线发 `thread/start`，导致 app-server 请求总线名也找不到。handler 正则改为当前签名，总线改为锚定其定义（`AppServerManager RPC is not connected` → `forHost`），补丁器与验证器同步。**顺带修复一个潜伏问题**：替换代码此前硬编码了响应函数名 `qzn`/`Up`/`zl`，26.917 恰好对上；26.924 中正确的是 `Dwn`/`ae`/`TA`，而 `qzn`/`Up`/`zl` 仍存在但指向无关符号——只修签名会让桥接在运行时静默调用错误函数。现从 handler 自身紧随其后的原生响应调用中推导这三个名字，找不到即失败关闭。
  4. **侧栏 Activity 优先级视图**：门控函数的 return 多订阅了一个侧栏布局 atom（`return Y(rA),e&&(…)`），补丁器与验证器的已打/未打补丁正则同步改为当前形态。
- 删除补丁器中早已无引用的 node_repl 旧形态常量（`COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_RE`/`_CODE`/`_CURRENT_CODE`/`_COMPAT_MISSING_RE`），其中也硬编码了 `ln`/`G`/`X`/`Ge` 等压缩名，避免日后被误用。
- 修复 issue #120 及同类入口：`Codex.cmd`、`Codex Web.cmd`、`_internal\tools\Launch Codex Direct.cmd` 都不读取 `skill-installer.env`，而 `Setup Codex.cmd`（`bootstrap-codex-skills.ps1`）会读，导致按 README 设置 `CODEX_HOME` 后，安装写入了自定义目录，桌面端、Web 端却仍使用 `~/.codex`。三个启动器现共用构建脚本中唯一一份导入逻辑，按与 setup 相同的优先级导入 `CODEX_HOME`：已继承的环境变量优先，其次包根目录 `skill-installer.env`，再次 `_internal\skill-installer.env`，同一文件内第一个值生效，相对路径按包根目录解析；只导入 `CODEX_HOME`，不把 `GITHUB_TOKEN` 等技能安装器变量带进应用进程。安装版快捷方式与 `codex://` 协议均经过 `Codex.cmd`，一并生效。验证器要求三个启动器都包含该导入。
- 修复 Web 端自 26.917 起停在官方启动屏、26.924 仍无法进入主界面的问题（与 issue #112 同症，属 Gateway 层修复）。逐层定位到五处原因：
  1. **connect-app-host mock 未生效**：26.917 起官方把握手从独立的 `connect-app-host-*.js` chunk 并进 `app-shared-*.js`，而 Gateway 按文件名分派 mock，补丁函数从未被调用、连失配告警也不会触发。现按协议常量 `{type:\`connect-app-host\`` 分派。
  2. **补丁查询串写死导致旧补丁版本被缓存一年**：官方资源以 `immutable, max-age=1y` 缓存，查询串是唯一失效手段，却固定为 `codex-web-worked-for=1`；Gateway 修复后，访问过的浏览器仍执行旧的、未打补丁的 chunk（排查中曾因此得出假阴性）。现改为 `codex-web-patch=<补丁模块内容哈希>`，补丁一改自动失效。
  3. **新宿主 service `httpFetch` 缺失**：26.924 renderer 的 HTTP 请求改经宿主 `httpFetch` service（`fetch(id, req)`/`cancel(id)`），不再发 `fetch` 消息，Web 端报 `HTTP fetch service is unavailable.`。web-shell polyfill 新增适配器，把它转发到 Gateway 既有的 `fetch` 通道（复用 Statsig 兜底、ChatGPT 后端代理与离线降级），并按桌面主进程 `prepareFetchInit` 的约定为字符串 JSON body 补 `Content-Type: application/json`。
  4. **缺少 `codex-app-server-initialized`**：26.924 renderer 依赖这条桌面端消息中的 app-server 版本判定 gateway OAuth 就绪，收不到就一直 `loading`。Gateway 现于 app-server `initialize` 后按桌面契约广播（版本取自 `userAgent` 的 `<name>/<version>`），并与桌面端一样在 renderer 发 `ready` 时定向补发快照。
  5. **登录后 Statsig bootstrap 超时拖慢首屏**：26.924 新增 `POST /wham/statsig/bootstrap`（renderer 5 秒超时），离线代理只会超时。Gateway 与 `ab.chatgpt.com` initialize 一样本地返回默认特性。首屏进入时间由 20～30 秒降到约 11～14 秒。
- 删除已失效的 Web 个性化补丁（针对 26.901 前 RPC 不可用、用写死名 `Me=C(S,…)` 把 `codex-agents-md` 查询换成空 mock）：26.924 下它静默失配，而个性化页经 Gateway 已能正常加载自定义指令，继续匹配只会把真实数据替换为空。
- 验证：`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 全绿（227 通过；`daily-launcher-codex-home.test.cjs` 以真实 `cmd.exe` 跑三个生成的启动器，`webHttpFetch`/`appServerInitialized`/`statsigBootstrap` 覆盖 Web 新契约）；`26.924.1866.0` 完整离线包构建（`-RequireInstaller`，补丁器 `all patches applied or already correct`）通过 `verify-offline-package.ps1`；Web 端在 26.924 上实测进入主界面、打开历史会话、进入设置 → 个性化均正常。

### English

- Fixed CI `build-offline-package` failing every retry on the Store's new `26.924.1866.0` (issue #121). Upstream 26.924 drifted four static-patch anchors at once and the patcher failed closed; CI only reports the first, the other three surfaced one by one in a full local build. Each is rewritten to the single current shape:
  1. **Chrome native pipe prefix helper**: `browser-service.mjs` moved the `codex-browser-use` pipe-prefix helper into an esbuild lazy module initializer (`var qa,Pc=le(()=>{…qa=t=>…})`), so its declaration and assignment are no longer adjacent and the `var X=` regex missed (`Could not locate Chrome browser-client native pipe symbols…`). It now anchors on the assignment.
  2. **Chrome direct setup detection**: the platform dispatcher became an async function that first honours `BROWSER_USE_BACKEND_PATHS` and only then `return t.platform==="win32"?…`; it now anchors on the returned ternary. Confirmed 26.924's setup flow has no new bridge guard (the bridge is only used by the shared factory, which the transport patch already bypasses), so as in 26.917 only the marker is needed.
  3. **Computer Use node_repl.js dynamic tool-call bridge**: the handler now destructures its options in the body and dropped `queryClient`; the renderer also stopped sending `thread/start` through the bus, so the app-server request bus name was not found either. The handler regex follows the new signature and the bus is anchored on its definition (`AppServerManager RPC is not connected` → `forHost`), in both patcher and verifier. **Also fixes a latent bug**: the replacement hard-coded the response helpers `qzn`/`Up`/`zl`, which happened to be right in 26.917; in 26.924 the right ones are `Dwn`/`ae`/`TA` while `qzn`/`Up`/`zl` still exist but name unrelated symbols — fixing only the signature would have made the bridge silently call the wrong functions at runtime. The three names are now derived from the handler's own native response call right after the claim, failing closed if absent.
  4. **Sidebar Activity priority view**: the gate function's return also subscribes to a sidebar layout atom (`return Y(rA),e&&(…)`); the patched/unpatched regexes in patcher and verifier follow the current shape.
- Removed the long-unreferenced legacy node_repl constants from the patcher (`COMPUTER_USE_NODE_REPL_DYNAMIC_TOOL_CALL_RE`/`_CODE`/`_CURRENT_CODE`/`_COMPAT_MISSING_RE`), which also hard-coded minified names such as `ln`/`G`/`X`/`Ge`, so nobody reuses them by mistake.
- Fixed issue #120 and its sibling entry points: `Codex.cmd`, `Codex Web.cmd` and `_internal\tools\Launch Codex Direct.cmd` did not read `skill-installer.env` while `Setup Codex.cmd` (`bootstrap-codex-skills.ps1`) does, so after setting `CODEX_HOME` there as the README describes, setup wrote to the custom home but the desktop app and Web gateway still used `~/.codex`. All three launchers now share the build script's single import routine with the same precedence as setup: an inherited environment variable wins, then the package-root `skill-installer.env`, then `_internal\skill-installer.env`; the first value in a file wins and relative paths resolve from the package root. Only `CODEX_HOME` is imported — skill-installer variables such as `GITHUB_TOKEN` stay out of the app processes. The installed shortcuts and the `codex://` protocol go through `Codex.cmd`, so they are covered too. The verifier requires the import in all three launchers.
- Fixed Web getting stuck on the official splash since 26.917 and still not reaching the main UI on 26.924 (same symptom as issue #112; fixed at the gateway layer). Five causes, found layer by layer:
  1. **connect-app-host mock never ran**: since 26.917 upstream folded the handshake from its own `connect-app-host-*.js` chunk into `app-shared-*.js`, while the gateway dispatched the mock by file name, so the patch never ran and its drift warning never fired. It now dispatches on the protocol constant `{type:\`connect-app-host\``.
  2. **Hard-coded patch query kept stale patches cached for a year**: official assets are served `immutable, max-age=1y` and the query string is the only eviction mechanism, yet it was fixed at `codex-web-worked-for=1`; after a gateway fix, browsers that had visited kept running the old unpatched chunk (this produced a false negative during the investigation). It is now `codex-web-patch=<hash of the patch module>`, so any patch change evicts automatically.
  3. **Missing `httpFetch` host service**: the 26.924 renderer sends HTTP through a host `httpFetch` service (`fetch(id, req)`/`cancel(id)`) instead of `fetch` messages, so Web failed with `HTTP fetch service is unavailable.`. The web-shell polyfill adds an adapter that forwards it to the gateway's existing `fetch` channel (reusing the Statsig fallback, ChatGPT backend proxy and offline degradation), and like the desktop main process's `prepareFetchInit` it adds `Content-Type: application/json` to string JSON bodies.
  4. **Missing `codex-app-server-initialized`**: the 26.924 renderer uses the app-server version from this desktop message to decide gateway OAuth readiness and stays `loading` without it. The gateway now broadcasts it per the desktop contract after app-server `initialize` (version parsed from `userAgent`'s `<name>/<version>`) and, like the desktop, replays the snapshot to a renderer when it sends `ready`.
  5. **Post-login Statsig bootstrap timeout slowed first paint**: 26.924 added `POST /wham/statsig/bootstrap` (5 s renderer timeout), which only times out when proxied offline. The gateway now answers it locally with the default features, like the `ab.chatgpt.com` initialize fallback. Time to the main UI dropped from 20–30 s to about 11–14 s.
- Removed the obsolete Web personalization patch (written for pre-26.901 RPC unavailability; it replaced the `codex-agents-md` query with an empty mock via hard-coded names `Me=C(S,…)`): on 26.924 it silently missed, and the personalization page now loads custom instructions through the gateway, so matching it again would only replace real data with an empty value.
- Verified: `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` all green (227 pass; `daily-launcher-codex-home.test.cjs` runs all three generated launchers under a real `cmd.exe`, and `webHttpFetch`/`appServerInitialized`/`statsigBootstrap` cover the new Web contracts); a full `26.924.1866.0` offline build (`-RequireInstaller`, patcher reports `all patches applied or already correct`) passes `verify-offline-package.ps1`; on 26.924 the Web UI reaches the main screen, opens an existing conversation, and loads Settings → Personalization.

## 2026-09-25

### 中文

- `models-api.json` 的 custom-provider 临时修正扩展到 `gpt-6-sol` / `gpt-6-luna`。这两个模型随 `26.917.8451.0`（`rust-v0.155.0-alpha.16.3` 目录）新进入目录，但修正名单只覆盖 astra 与 `gpt-5.6-*`，因此它们原样保留上游的 `tool_mode = code_mode_only`、`multi_agent_version = v2`、`use_responses_lite = true`：走 CRS 等自定义 provider 时会构造 Codex 后端专用的 Responses Lite 请求，与 GPT-5.6 当初的原生 `web_search` 注入问题同源（openai/codex#31882、#33250）。现与 GPT-5.6 一样置空这三个字段，并对上游字段与 `supports_search_tool` 做逐模型失败关闭校验；离线包验证器同步断言两者的修正字段，并要求内置 Codex 能加载这两个模型。OpenAI 官方账号后端不受影响。
- 验证：`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 全绿（204 通过）；按商店当前版本 `26.917.9434.0`（内置 codex CLI `0.155.0-alpha.16.4`）跑通完整离线包构建（补丁器 `all patches applied or already correct`，无锚点漂移）与 `verify-offline-package.ps1`（direct-exe 启动 app-server 与窗口均 ready）；包内 `models-api.json` 共 13 个模型，`gpt-6-sol` / `gpt-6-luna` 的三个字段已置空且 `supports_search_tool = true`。

### English

- Extended the `models-api.json` custom-provider override to `gpt-6-sol` / `gpt-6-luna`. Both arrived with `26.917.8451.0` (the `rust-v0.155.0-alpha.16.3` catalog), but the override list only covered astra and `gpt-5.6-*`, so they kept upstream's `tool_mode = code_mode_only`, `multi_agent_version = v2` and `use_responses_lite = true` — on CRS and other custom providers that builds the Codex-backend-only Responses Lite request, the same root cause as GPT-5.6's native `web_search` injection problem (openai/codex#31882, #33250). They now get the same three-field override, with per-model fail-closed checks on the upstream fields and `supports_search_tool`; the offline package verifier asserts their overridden fields and that the bundled Codex loads both models. The official OpenAI account backend is unaffected.
- Verified: `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` all green (204 pass); a full offline build of the Store's current `26.917.9434.0` (bundled codex CLI `0.155.0-alpha.16.4`) completes with no patch-anchor drift (`all patches applied or already correct`) and passes `verify-offline-package.ps1` (direct-exe launch, app-server and window ready); the packaged `models-api.json` has 13 models, with the three fields cleared and `supports_search_tool = true` for `gpt-6-sol` / `gpt-6-luna`.

## 2026-09-23

### 中文

- 修复 CI `build-offline-package` 在 `26.917.6896.0` 上连续三次重试全部失败的问题（issue #119）。上游 26.917 同时让两处静态补丁的语义锚点漂移，补丁器按设计失败关闭，构建停在 `Build offline bundle`：
  1. **Chrome native pipe**：`browser-service.mjs` 把桥接查找、「桥不可用」错误和 socket 连接从传输类的 `static async create` 整体移进了一个共享 async 工厂（auth broker 与本机凭据读取两个调用点也复用它），`create` 里只剩一行委托，原来匹配连接流程的两种 `create` 形态同时失配，抛 `Could not locate Chrome browser-client native pipe transport to add Windows fallback.`。现按 single-shape 规则重写为当前形态：先用桥接 getter、不可用消息函数和 `createConnection` 这三个语义符号定位那个工厂（仅用于取压缩后的工厂名与传输类名），补丁**仍然只落在 browser-use 发现流程真正调用的传输类 `create` 上**，共享工厂保持原样——Windows 下 auth broker 的 socket 同样由 `${browser-use 前缀}-${uuid}` 生成，改工厂会把它们一起从特权桥改道到 `node:net` 直连。
  2. **Windows Browser Use 能力覆盖**：上游把 `computerUseNodeRepl` 从能力对象里彻底删除（该键已不在 bundle 任何位置，能力 schema 里也没有了），并把 win32 分支收回成解析函数开头的 `let` 绑定；原正则要求 `,` 前缀且含 `computerUseNodeRepl:!0`，因此失配并抛 `Could not locate the Windows desktop feature override that enables node_repl.`。现按新形态重写，替换串改为直接展开共享契约的 `DESKTOP_BROWSER_USE_CAPABILITY_KEYS`，不再重复写死 `computerUse`/`computerUseNodeRepl`（此前会生成重复键）。
- 定位说明（便于下次复现）：① CI 只会报**第一处**失配，第二处要把完整构建跑到底才会暴露——只修第一处并不能让 CI 转绿；② MSIX 本身就是 ZIP，用 HTTP Range 先读尾部 EOCD、再读中央目录、最后只取目标条目，约 6 MB 就能从 792 MB 的官方包里取出 `browser-service.mjs` 复现匹配失败，无需整包下载；③ 本地 `build/source-app` 缓存可能是旧版本且已被打过补丁，必须以 `Assert-PristineAppSource` 认可的新导出为准，不要用旧 stage 目录推断新版本形态。
- 验证：`node --test ./scripts/test/*.test.cjs` 全绿；对 `26.917.6896.0` 跑通完整离线包构建（`build-offline-package.ps1`，补丁器报 `all patches applied or already correct`）并通过 `verify-offline-package.ps1`。
- 按商店当前版本 `26.917.8451.0`（26.917 系列的后续构建）验证并发布一版：内置 codex CLI 为 `0.155.0-alpha.16.3`，恰好满足上游新增 `gpt-6-sol` / `gpt-6-luna` 的 `minimal_client_version = 0.155.0`；模型目录从 `rust-v0.155.0-alpha.16.3` tag 烘焙，在 astra 与三个 `gpt-5.6-*` 之外新增这两个 gpt-6 系列模型（上游 `visibility` 均为 `list`），合并后共 13 个模型。相对 `26.917.6896.0` 无补丁锚点漂移（补丁器全部应用成功，未触发失败关闭）。
- 验证：本地跑通 `26.917.8451.0` 完整离线包构建与 `verify-offline-package.ps1`（`direct-exe-survived-offline-launch`，app-server 与窗口均 ready，`app.asar` 补丁校验通过）。
- 修复 gateway 测试套件的两处过期期望与一处测试污染（CI 只跑 `scripts/test`，gateway 测试自 #113 起红灯一直未暴露；2026-09-13 起发布的版本均带此红灯）：① "source data contract covers direct exe asar patch surfaces" 硬编码的 marker 清单停留在补丁边界重划（#113，下线 9 个补丁）之前，现改为锁定 contract 全部 34 条在册记录（含 zero-change sentinel）——增删补丁记录必须同步评审这份清单；② "archived thread listing avoids workspace scans" 期望旧的三元形态 `useStateDbOnly:${archived}?!0:...`，现与 `verify-offline-package.ps1` 的判定对齐，同时接受 26.831 起上游固化的 `useStateDbOnly:!0`；③ 归档回环测试在模块加载前把 `CODEX_HOME` 指到临时目录：`desktopState` 每次读写都重读 `$CODEX_HOME/.codex-global-state.json`，用真实 `~/.codex` 时，正在运行的 Codex Desktop 在写读间隙重写该文件会让归档回读随机丢条目（全套件高负载下必现），且测试会把 `_test_archive_*` 垃圾写进真实用户状态（本次从用户状态文件清出 102 条）；`webCompat26908` 的 worktree 期望路径同步改为与 `GatewayCodexIpcPort.ts` 相同的 `CODEX_HOME` 回退链。
- 验证：`node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` 连续 3 遍全绿（203 通过 0 失败）。

### English

- Fixed CI `build-offline-package` failing all three retries on `26.917.6896.0` (issue #119). Upstream 26.917 drifted two static-patch anchors at once, so the patcher failed closed and the build stopped at `Build offline bundle`:
  1. **Chrome native pipe**: `browser-service.mjs` moved the bridge lookup, the unavailable-bridge error and the socket connect out of the transport class's `static async create` and into one shared async factory that the auth-broker and native-credential call sites reuse, leaving `create` a one-line delegate. Both `create` shapes that carried the connect flow stopped matching, raising `Could not locate Chrome browser-client native pipe transport to add Windows fallback.` The needle is rewritten to the single current shape: the factory is located by three semantic symbols (bridge getter, unavailable-message function, `createConnection`) purely to recover the minified factory and transport-class names, and the patch **still lands only on the transport `create` that browser-use discovery calls**, leaving the shared factory alone — on Windows the auth-broker socket is generated as `${browser-use prefix}-${uuid}` too, so patching the factory would divert those sockets off the privileged bridge onto a direct `node:net` connect.
  2. **Windows Browser Use capability override**: upstream deleted `computerUseNodeRepl` outright (the key is gone from the whole bundle, including the capability schema) and folded the win32 branch back into the resolver's opening `let` binding. The old regex required a `,` prefix and `computerUseNodeRepl:!0`, so it missed and raised `Could not locate the Windows desktop feature override that enables node_repl.` It is rewritten against the new shape, and the replacement now expands the shared contract's `DESKTOP_BROWSER_USE_CAPABILITY_KEYS` instead of restating `computerUse`/`computerUseNodeRepl` (which previously emitted duplicate keys).
- Debugging notes for next time: (1) CI only reports the **first** miss — the second one surfaces only when a full build runs to completion, so fixing the first does not turn CI green; (2) an MSIX is a ZIP, so reading the trailing EOCD, then the central directory, then just the wanted entries over HTTP range requests pulls `browser-service.mjs` out of the 792 MB official package in about 6 MB, which is enough to reproduce the match failure without downloading the whole bundle; (3) a local `build/source-app` cache can be an older version that is already patched — trust a fresh export that `Assert-PristineAppSource` accepts rather than inferring the new shape from an old stage directory.
- Verified: `node --test ./scripts/test/*.test.cjs` all green; a full offline package build of `26.917.6896.0` completes (`build-offline-package.ps1`, patcher reports `all patches applied or already correct`) and passes `verify-offline-package.ps1`.
- Validated and released against the Store's current `26.917.8451.0` (a later build of the 26.917 train): the bundled codex CLI is `0.155.0-alpha.16.3`, which exactly meets the `minimal_client_version = 0.155.0` of the newly added upstream `gpt-6-sol` / `gpt-6-luna`; the model catalog is baked from the `rust-v0.155.0-alpha.16.3` tag and, on top of astra and the three `gpt-5.6-*` models, now includes these two gpt-6 models (both `visibility: list` upstream), 13 models in the merged catalog. No patch-anchor drift versus `26.917.6896.0` (all patches applied, fail-closed never triggered).
- Verified: full local build of `26.917.8451.0` passes `verify-offline-package.ps1` (`direct-exe-survived-offline-launch`, app-server and window both ready, `app.asar` patch checks pass).
- Fixed two stale expectations and one test-pollution case in the gateway test suite (CI only runs `scripts/test`, so the gateway suite had been red since #113 without anyone noticing; every release since 2026-09-13 shipped with it): (1) "source data contract covers direct exe asar patch surfaces" hard-coded a marker list from before the patch-boundary redesign (#113 dropped 9 patches) — it now locks the full contract inventory of 34 records (zero-change sentinels included), so adding/removing a patch record forces a review of this list; (2) "archived thread listing avoids workspace scans" expected the old ternary `useStateDbOnly:${archived}?!0:...` — it now matches the `verify-offline-package.ps1` judgment and also accepts the `useStateDbOnly:!0` form upstream has baked in since 26.831; (3) the archive round-trip test now points `CODEX_HOME` at a temp dir before module load: `desktopState` re-reads `$CODEX_HOME/.codex-global-state.json` on every get/set, and against the real `~/.codex` the running Codex Desktop rewrites that file between the test's write and read, so the archived entry randomly went missing (near-100% under full-suite load) — worse, the test wrote `_test_archive_*` junk into the real user state (102 entries cleaned out this time); `webCompat26908`'s expected worktree root now derives from the same `CODEX_HOME` fallback chain as `GatewayCodexIpcPort.ts`.
- Verified: `node --test ./scripts/test/*.test.cjs ./web-gateway/gateway/test/*.test.cjs` all green three consecutive runs (203 pass, 0 fail).

## 2026-09-19

### 中文

- 修复 `26.915.4065.0` 离线包启动即白屏、CI `build-offline-package` 在 `Verify offline bundle` 连续失败的问题（issue #116）：上游 `26.915` 给 bundle 的 `package.json` 新增了 `codexWindowsAppContainedCore: "1"`，主进程 bootstrap 因此进入一条仅 MSIX 成立的分支，在 import 主应用**之前**调用原生更新器的 `getCurrentPackageFamily()`；脱离 MSIX 容器时该原生调用抛 `The process has no package identity.`（调用点前的可选链只挡插件加载失败，挡不住调用本身抛错），外层 catch 随即销毁所有窗口，主应用从未启动。离线包本就不是 app-contained core（没有包标识、自带 bundled core），因此补丁把该字段置为 `"0"`，同时让运行时回到它实际附带的 `bundled` 核心选择路径。补丁锚定 manifest 字段名而非压缩标识符，可跨重新压缩存活；字段缺失或出现未知值时补丁器失败关闭，验证器另加一条反向断言拒绝仍带 `"1"` 的包。
- 定位说明（便于下次复现）：日志里最显眼的 `[sparkle] Failed to set up updater` 调用栈**不是**根因——它栈顶是 catch 内的 `startUpdaterAfterStartupFailure`，属二次失败，且 `initializeUpdaterOnce` 自带 try/catch 本就把它兜住；`phase=bootstrap-import-main` 也只是进入 try 前赋好的常量标签，并不代表失败发生在 import。用零补丁的官方原始载荷直启即可复现同样的失败，这条基线排除了本项目补丁的嫌疑，剩下的原始异常要靠给 bootstrap 的 catch 插桩才能打出来。
- 验证：对 `26.915.4065.0` 全补丁包运行 `offline-direct-launch-smoke.mjs` 通过（app-server 与窗口均 ready）；把该字段改回 `"1"` 后验证器如期失败关闭。

### English

- Fixed the `26.915.4065.0` offline package launching to nothing, which failed CI `build-offline-package` at `Verify offline bundle` on every retry (issue #116): upstream `26.915` added `codexWindowsAppContainedCore: "1"` to the bundle's `package.json`, which sends the main-process bootstrap down an MSIX-only branch that calls the native updater's `getCurrentPackageFamily()` *before* importing the main app. Outside an MSIX container that native call throws `The process has no package identity.` — the optional chain in front of it only guards a missing addon, not a throwing one — so the surrounding catch destroys every window and the main app never starts. The offline package genuinely is not an app-contained core build (no package identity, ships its own bundled core), so the patch declares the field as `"0"`, which also keeps the runtime on the `bundled` core-selection path it actually ships. The patch anchors on the manifest field name rather than a minified identifier, so it survives re-minification; a missing field or an unexpected value fails the build closed, and the verifier gained a negative assertion that rejects any package still shipping `"1"`.
- Debugging note for next time: the prominent `[sparkle] Failed to set up updater` stack in the logs is **not** the root cause — its top frame is `startUpdaterAfterStartupFailure`, invoked from inside the catch, and `initializeUpdaterOnce` already swallows that failure on its own. Likewise `phase=bootstrap-import-main` is a constant label assigned before the try block, not evidence that the import is where it broke. A pristine, zero-patch official payload reproduces the identical failure, which clears this project's patches; recovering the actual exception requires instrumenting the bootstrap catch.
- Verified: `offline-direct-launch-smoke.mjs` passes against a fully patched `26.915.4065.0` package (both app-server and window reach ready), and the verifier fails closed as expected once the field is flipped back to `"1"`.

## 2026-09-13

### 中文

- 官方原版 MSIX 作为 release 资产一键直发：构建时保留未修改的官方 x64 包并以稳定名 `OpenAI.Codex-x64.msix` 发布，README 顶部与 MSIX 小节提供 `/releases/latest/download/OpenAI.Codex-x64.msix` 一键直链——点击即下载、双击即安装，不再需要到 rg-adguard 二次输入；rg-adguard 网页与解析脚本保留为备用方式（ARM 设备仍需走备用方式选 arm64 包）。release notes 的资产清单同步列出该文件。
- 修复 DeepSeek + Ultra 组合报错 `The reasoning_text in the thinking mode must be passed back to the API`（issue #114）：`ultra-reasoning-effort` 补丁此前会给所有声明 `max` 的模型合成 Ultra 档位，第三方目录模型（`deepseek-flash` 声明 low/high/max）也因此暴露出 Ultra；DeepSeek 把 ultra 当作 thinking 模式并要求后续请求回传 `reasoning_text`，而 codex 不会回传，第二轮起必报错。现在合成仅限 `gpt-*` 模型（ultra 是 OpenAI 侧能力，GPT-6-Astra/Ultra 组合已实测验证），第三方目录模型保持其目录声明的档位。

### English

- The pristine official MSIX is now published as a release asset: the build preserves the unmodified official x64 package and ships it under the stable name `OpenAI.Codex-x64.msix`, and the README (top callout and MSIX section) links `/releases/latest/download/OpenAI.Codex-x64.msix` — one click to download, double-click to install, no more typing into rg-adguard. The rg-adguard page and the resolver script stay as fallbacks (ARM devices still need a fallback to pick the arm64 package). The release notes asset list mentions the new file.
- Fixed the DeepSeek + Ultra combination failing with `The reasoning_text in the thinking mode must be passed back to the API` (issue #114): the `ultra-reasoning-effort` patch used to synthesize an Ultra entry for every model advertising `max`, which exposed Ultra for third-party catalog models too (`deepseek-flash` declares low/high/max). DeepSeek treats ultra as thinking mode and requires `reasoning_text` echoed back on subsequent requests, which codex never sends, so every turn after the first fails. Synthesis is now limited to `gpt-*` models (ultra is an OpenAI-side capability, validated end to end with GPT-6-Astra/Ultra); third-party catalog models keep exactly the efforts their catalog declares.

## 2026-09-12

### 中文

- 修复 Web 端打开后永久停在官方启动屏（OpenAI logo 加载动画）的问题（issue #112）：Codex `26.908` 把 renderer 的宿主连接从 `rpc-*` chunk 里的 `de(){Q=ue(),$=await Q.services}` 迁移到独立的 `connect-app-host-*` chunk——通过 `window.postMessage({type:"connect-app-host"})` 向 Electron 宿主换取 MessagePort，Web 端无人应答导致 `initializeAppHostServices` 永久 await。Gateway 的运行时补丁仍以压缩标识符匹配旧形态，静默失配。现改为锚定协议常量 `connect-app-host` 替换该连接函数为直接返回 mock services；旧形态保留兼容，两类补丁失配时都会打警告并保持原样（失败关闭）。官方 asset 运行时补丁同步从 `server.ts` 抽到可单测的 `official/assetPatches` 模块，并补了针对新旧两种形态的回归测试。
- 用真实浏览器（Playwright）对 26.908 Web 版做端到端验证后补修了一串连环问题：Windows 下 app-server spawn 命令行用了 POSIX 单引号导致 `codex.exe app-server` 无法启动（改为 Windows 双引号）；`inbox-items` 缺 `unreadRunCounts` 字段导致 renderer 进错误边界；`codex-home` 误返回裸字符串而非 `{codexHome, worktreesSegment}`，attachments 路径退化为相对路径被 app-server 拒绝；26.908 新增的 61 个桌面宿主通知消息类型逐条 ACK；git worker 补 `subscribe-live-query`/`availability`/`config-value`/`review-summary`；mock services 补 `requestUserInputAutoResolution`；新增 `get-setting`/`get-settings`/`set-setting` 设置通道（renderer 会话恢复前要读 `useAppServerPermissionDefault`，缺失时 fetch 响应体为 undefined 会让 renderer `JSON.parse(undefined)` 崩溃）；`thread/start`/`thread/resume`/`thread/fork`/`turn/start` 的 config 覆盖在转发前剔除不完整的 `mcp_servers.codex_app` 碎片（其传输由桌面主进程注入，Web 端只有 `enabled_tools` 碎片会导致 app-server 报 `invalid transport`）；fetch-response 的 `bodyJsonString` 在值为 undefined 时归一为 `"null"`。验证结果：首页完整渲染、会话线程 2.5 秒内加载出消息、附件读取成功，0 页面错误、0 失败请求。

- Web 端新增 gateway 进程代号（server generation）：WS 握手时下发当前代号，页面配置的代号不一致（gateway 重启/升级后旧标签页还跑着过期代码、mock 缺失表现为各种 "not supported by this host"）时自动刷新一次，sessionStorage 记录目标代号防止刷新循环；代号注入首屏配置且 no-store。验证：页面正常加载无刷新循环，重启 gateway 后旧页面自动刷新恢复渲染。
- 修复 Web 端发送消息失败的连环问题（issue #112 后续）：26.908 会话创建会调用宿主 `threadProjectAssignments` 写项目归属，mock services 缺失时报 `Thread project membership is not supported by this host`——现经 fetch 桥对 gateway global-state 做 read-modify-write（与桌面端共享持久化状态）；未实现的 `vscode://codex/*` 端点把 `UNHANDLED_CODEX_CHANNEL` 哨兵 Symbol 直接当返回值序列化，`JSON.stringify(Symbol)` 产出 undefined 导致 fetch-response 丢 `bodyJsonString`，renderer `JSON.parse(undefined)` 报 `"undefined" is not valid JSON`、首条消息发送失败——现在哨兵会被显式识别：宿主 fire-and-forget 设置项（如 `global-dictation-hotkey-state`）按成功 ACK，真正未知的端点返回 501 明确报错而不是无法解析的响应，序列化层对不可 JSON 化的值兜底 `"null"`；`ensure-directory` 在 gateway 真实创建本地目录（等价桌面宿主行为）；`pending_worktrees` shared object 种子为 `[]`（桌面主进程启动即发布数组，缺省 null 会让 renderer 路由 atom 崩溃进错误边界）；`browser-use-session-route-capture` 等桌面通知补 ACK。验证结果：浏览器里新建会话发送首条消息成功，`turn/start` 返回 `turn/started` 进入 inProgress，无错误横幅、无错误边界。
- 修复 Web 端 worktree 全面不可用的问题（issue #112 后续）：① 设置 → Worktrees 页面崩溃进错误边界——旧 renderer mock 补丁对 26.908 新 chunk 静默失配后真实查询打到 gateway，而 `codex-worktrees` 返回的是旧契约 `{path, root, branch, isMainWorktree}`，renderer 对 undefined 的 `dir` 调 `.replace` 崩溃；现对齐桌面 worker（Khe）契约，两级扫描 worktreesRoot 返回 `{dir, gitDir}`（gitDir 经 `git rev-parse --git-common-dir` 解析主仓库根），mock 补丁按分层规则删除。② composer 的"本地/工作树"环境下拉不渲染——26.908 项目改由 app-server 管理后项目路径可以在磁盘任意位置，git worker 的 allowed-roots 校验只认 Desktop workspace roots，`stable-metadata` 对项目路径一律返回 null；现把 Desktop globalState `local-projects` 注册表与 `project/*` RPC 响应里的 rootPaths 纳入允许根。③ 工作树模式发消息卡在"正在等待工作树设置..."——`pending-worktree-create` 等 6 个消息此前被 ACK 吞掉；现实现完整的 pending worktree 状态机（queued → creating → worktree-ready/failed，全量广播 `pending_worktrees` shared object），真实执行 `git worktree add --detach`（支持 `working-tree` 起始状态带未提交改动），并实现 cancel/dismiss/retry/continue/update-metadata 语义；thread/start 按契约由 renderer 自己发起。④ `default-branch` 硬编 `master` 兜底导致 `fatal: invalid reference: master`——改为远端 HEAD → 当前分支 → 本地分支列表（偏好 main/master）→ init.defaultBranch 的解析链，未知时返回 null 由 renderer 按 main 兜底。⑤ git worker 补 `list-worktrees`/`resolve-worktree-for-thread`/`managed-worktree-state`/`delete-worktree`，fetch 桥补 `worktree-set-owner-thread`（归属写入 worktree 的 git config `codex.ownerThreadId`）。验证：浏览器里工作树模式发消息端到端成功（创建 worktree、会话启动、助手回复、settle 后 pending 卡片消失），设置页正常列出托管 worktree，新增 2 个回归测试。
- 跟进 Codex `26.908.4834.0` 的两处上游结构变化：渲染层动态工具列表改为从解构的 `tools` 参数构建（集合从数组字面量变成绑定）、应用命名空间描述被抽到共享绑定，补丁已针对新形态重写；同时上游把 Sky 的 tslib 依赖布局改浅，原先为规避 Windows 路径长度而做的缩短步骤不再有对应形态，予以退休——便携包 200 字符的解压路径预算检查仍然失败关闭，继续兜住未来重新变深的布局。
- 跟进 DeepSeek 官方 Codex 目录的改名与合并：`deepseek-v4-flash` 改名为 `deepseek-flash` 并且**自带图像输入**，独立的 `deepseek-v4-flash-vision-exp` 被上游移除。图像能力校验随之移到 `deepseek-flash`，不再允许它悄悄退化成纯文本模型。上游同时关闭了 `deepseek-v4-pro` 的搜索工具支持，因此能力校验从"所有型号必须一致"改为**按型号声明预期**，这样单个型号再变仍会被拦下。`config.toml` 里写着旧 `deepseek-v4-flash` 的需要改成 `deepseek-flash`。
- 修复包验证在中文等非 UTF-8 代码页的 Windows 上失败的问题：`codex debug models` 输出的是 UTF-8 JSON，而 PowerShell 用主机代码页解码原生命令输出，会打散模型指令模板里的非 ASCII 字符并使 JSON 无法解析。验证期间强制按 UTF-8 解码。
- 重划桌面补丁边界。补丁清单升级为记录，每条带 `kind`（活补丁 / 零改动哨兵）、`tier`（必需 / 陛落）、`assert`（marker / 缺席 / 反向）以及证据和重验条件；补丁器和验证脚本都从这份契约读取，不再各自硬编码。基线为官方 `26.903.8094.0`。
- 删除对当前 Store bundle 无作用的补丁：`windowsStore-patch` 及其 MSIX updater 打桩（该标志全包仅 1 处引用且在 Sentry 遥测里，注入它本身才是把 autoUpdater 指向未链接 MSIX 绑定的原因，A/B 实测移除后离线直启正常）、`electron-namespace-no-auto-updater`、`fast-mode-selector`、`fast-mode-service-tier-options`、`context-usage-visible`、`node-repl-config-reconcile-finally`、`feature-enablement-preserve-unified-exec`、`computer-use-input-mention`(+v2)、`unified-plugins-page`，并把 `computer-use-plugin-root-fallback` 合并进 `computer-use-resource-runtime-paths`。
- 每个补丁只保留与当前 Store bundle 匹配的一个形态；未识别的上游改动失败关闭，由重写补丁解决而不是再加变体。所有变体均对原始包实测后再取舍——`automation cwd` 名为 `LEGACY` 的形态才是生效的那个。
- 补丁器只接受未打补丁的 asar，构建在 staging 前校验源载荷，`import-store-bundle-from-url.ps1` 不再对导入的载荷打补丁（此前源与 stage 会被打两遍，靠补丁器幂等掩盖）。
- 契约成为单一事实源：`settings-route-map`、`locale-source-default`、`stdio-write-error-guard-v2` 不再绕过契约；`enable_i18n` 补丁此前既无 marker 也无任何断言，现已补齐身份与反向断言。必要性无法确定的 9 个补丁降级为告警并登记重验条件，不再造成硬性构建中断。

### English

- Fixed the web UI hanging forever on the official splash screen (OpenAI logo spinner) (issue #112): in Codex `26.908` the renderer moved host connection from the `rpc-*` chunk's `de(){Q=ue(),$=await Q.services}` into a dedicated `connect-app-host-*` chunk that trades a MessagePort with the Electron host via `window.postMessage({type:"connect-app-host"})`; with no host answering in the browser, `initializeAppHostServices` awaits forever. The Gateway runtime patch still matched the old shape by minified identifiers and silently no-opped. The patch now anchors on the `connect-app-host` protocol constant and replaces the connect function with one returning mock services; the legacy shape stays supported, and both patches warn and leave the source untouched (fail closed) when the shape drifts. The official-asset runtime patches moved from `server.ts` into a unit-testable `official/assetPatches` module with regression tests covering both shapes.
- End-to-end verification of the 26.908 web UI in a real browser (Playwright) surfaced and fixed a chain of follow-up issues: the app-server spawn command line used POSIX single quotes on Windows so `codex.exe app-server` never started (now double-quoted); `inbox-items` lacked the `unreadRunCounts` field, pushing the renderer into its error boundary; `codex-home` returned a bare string instead of `{codexHome, worktreesSegment}`, degrading attachment paths to relative ones the app-server rejects; the 61 new desktop-host notification message types in 26.908 are ACKed; the git worker gained `subscribe-live-query`/`availability`/`config-value`/`review-summary`; the mock services gained `requestUserInputAutoResolution`; new `get-setting`/`get-settings`/`set-setting` channels (the renderer reads settings before resuming a conversation, and a missing channel produced an undefined fetch body that crashed `JSON.parse`); `thread/start`/`thread/resume`/`thread/fork`/`turn/start` config overrides are stripped of incomplete `mcp_servers.codex_app` fragments before forwarding (the transport is injected by the desktop main process, and a fragment-only entry makes the app-server fail with `invalid transport`); and fetch-response `bodyJsonString` is normalized to `"null"` when the value is undefined. Result: the home page fully renders, conversation threads load their messages in ~2.5 seconds, and attachment reads succeed, with zero page errors and zero failed requests.
- Added a gateway server generation to the web UI: the current generation is pushed during the WS handshake, and when it differs from the generation baked into the page config (i.e. the gateway restarted or was upgraded while a tab kept running stale code, where missing mocks surface as various "not supported by this host" errors) the page reloads itself once; the target generation is recorded in sessionStorage to prevent reload loops, and the generation is injected into the first-screen config with no-store. Verified: pages load without any reload loop, and after a gateway restart a stale tab reloads itself and recovers.
- Fixed the chain of issues that broke sending messages in the web UI (follow-up to issue #112): 26.908 conversation creation calls the host `threadProjectAssignments` service to record project membership, and the missing mock threw `Thread project membership is not supported by this host` — the mock now does read-modify-write against the Gateway global-state over the fetch bridge, sharing persisted state with the desktop app; unimplemented `vscode://codex/*` endpoints leaked the `UNHANDLED_CODEX_CHANNEL` sentinel Symbol as a return value, and `JSON.stringify(Symbol)` yields undefined, so the fetch-response lost `bodyJsonString` and the renderer crashed with `"undefined" is not valid JSON`, failing the first message — the sentinel is now recognized explicitly: fire-and-forget host settings (e.g. `global-dictation-hotkey-state`) get a success ACK, genuinely unknown endpoints get a clear 501 instead of an unparseable response, and the serialization layer falls back to `"null"` for non-JSON-able values; `ensure-directory` now really creates the local directory in the Gateway (matching the desktop host); the `pending_worktrees` shared object is seeded with `[]` (the desktop main process publishes an array at startup, and a null default crashed a renderer route atom into the error boundary); desktop notifications such as `browser-use-session-route-capture` are ACKed. Verified: creating a conversation and sending the first message in a real browser succeeds, `turn/start` returns `turn/started` and the turn runs, with no error banner and no error boundary.
- Fixed worktrees being entirely unusable in the web UI (follow-up to issue #112): (1) Settings → Worktrees crashed into the error boundary — the old renderer mock patch silently missed the 26.908 chunk shape, the real query reached the Gateway, and `codex-worktrees` answered with the legacy contract `{path, root, branch, isMainWorktree}`, so the renderer called `.replace` on an undefined `dir`; the Gateway now follows the desktop worker (Khe) contract and two-level-scans worktreesRoot, returning `{dir, gitDir}` (gitDir resolved to the main repository root via `git rev-parse --git-common-dir`), and the mock patch was removed per the layering rules. (2) The composer's local/worktree environment dropdown never rendered — once projects became app-server-managed in 26.908 their paths can live anywhere on disk, but the git worker's allowed-roots check only honored Desktop workspace roots, so `stable-metadata` returned null for every project path; the Desktop globalState `local-projects` registry and the rootPaths from `project/*` RPC responses are now registered as additional allowed roots. (3) Sending a message in worktree mode stalled at "waiting for worktree setup" — the six `pending-worktree-*` messages were previously ACK-swallowed; the Gateway now implements the full pending-worktree state machine (queued → creating → worktree-ready/failed, broadcasting the full `pending_worktrees` shared object on every change), really executes `git worktree add --detach` (including `working-tree` starting states that carry uncommitted changes), and honors the cancel/dismiss/retry/continue/update-metadata semantics; thread/start stays with the renderer per the contract. (4) `default-branch` hardcoded a `master` fallback, producing `fatal: invalid reference: master` — it now resolves remote HEAD → current branch → local branch list (preferring main/master) → init.defaultBranch, returning null when unknown so the renderer falls back to main. (5) The git worker gained `list-worktrees`/`resolve-worktree-for-thread`/`managed-worktree-state`/`delete-worktree`, and the fetch bridge gained `worktree-set-owner-thread` (ownership stored in the worktree's git config `codex.ownerThreadId`). Verified end to end in a real browser: worktree-mode message creates the worktree, starts the conversation, gets an assistant reply, and the pending card settles away; the settings page lists managed worktrees; two new regression tests.
- Followed two upstream restructurings in Codex `26.908.4834.0`: the renderer dynamic tools list now builds from a destructured `tools` parameter, so the collection is a binding rather than an inline array literal, and the app-namespace description moved into a shared binding — the patch is rewritten against that shape. Upstream also flattened the Sky tslib dependency layout, so the path-shortening step that existed to keep Windows paths short no longer has a shape to act on and is retired; the portable zip's 200-character extraction budget still fails closed and remains the guard against a future deep layout.
- Followed DeepSeek's rename and consolidation of its official Codex catalog: `deepseek-v4-flash` is now `deepseek-flash` and **carries image input itself**, and the separate `deepseek-v4-flash-vision-exp` entry is gone upstream. The image capability check moved onto `deepseek-flash` so it cannot quietly regress to a text-only model. Upstream also turned the search tool off for `deepseek-v4-pro`, so capabilities are now asserted per model rather than requiring one answer from all of them — a later flip on a single model is still caught. Configs still naming `deepseek-v4-flash` need updating to `deepseek-flash`.
- Fixed package verification failing on Windows hosts whose code page is not UTF-8 (for example Chinese locales). `codex debug models` emits UTF-8 JSON, but PowerShell decodes a native command's output with the host code page, which mangles the non-ASCII characters in the model instruction templates and leaves the JSON unparseable. Verification now forces UTF-8 for that call.
- Redrew the desktop patch boundary. The patch list is now a record set: each entry carries `kind` (live patch or zero-change sentinel), `tier` (required or degraded), `assert` (marker, absence, or the upstream bad shape), plus the evidence behind it and what would settle it again. The patcher and the package verifier both read that contract instead of hardcoding their own answers. Established against the official `26.903.8094.0` bundle.
- Dropped patches that no longer affect the current Store bundle: `windowsStore-patch` and its MSIX updater stub (the flag has a single reference, inside Sentry's `build_type`, and setting it was itself what routed `autoUpdater` to the unlinked MSIX binding; an A/B launch test confirmed the offline package starts without either), `electron-namespace-no-auto-updater`, `fast-mode-selector`, `fast-mode-service-tier-options`, `context-usage-visible`, `node-repl-config-reconcile-finally`, `feature-enablement-preserve-unified-exec`, `computer-use-input-mention` (+v2) and `unified-plugins-page`, and merged `computer-use-plugin-root-fallback` into `computer-use-resource-runtime-paths`.
- Each patch keeps a single shape matching the current Store bundle; unrecognized upstream changes fail closed and are answered by rewriting the patch rather than adding another variant. Every variant was tested against the pristine bundle before being dropped — for automation cwd normalization the shape named `LEGACY` turned out to be the live one.
- The patcher accepts only an unpatched asar, the build verifies the source payload before staging, and `import-store-bundle-from-url.ps1` no longer patches what it imports. Previously the source and the staged copy were both patched, which only worked because the patcher was idempotent.
- The contract is now authoritative: `settings-route-map`, `locale-source-default` and `stdio-write-error-guard-v2` no longer assert themselves outside it, and the `enable_i18n` patch — which had neither a marker nor any assertion — gained both. Nine patches whose necessity could not be established are degraded to warnings that name their re-verification condition instead of failing the build.

## 2026-09-04

### 中文

- 修复本地构建在解压 primary runtime 插件包（`.tar.xz`）时报 `tar exit code 1` 的问题：构建现在优先使用 Windows 自带的 `System32\tar.exe`，并先用 `--version` 确认它支持 xz（bsdtar 需带 `liblzma`，GNU tar 需有 `xz` 且以 `--force-local` 调用）；都不满足时回退到 7-Zip，没有可用解压器时失败关闭并列出检查过的候选。解压失败还会带上解压器的真实输出与排查提示（缺少 xz 支持、符号链接权限、杀软占用、磁盘不足、工作目录过深或含非 ASCII 字符）。
- 生成的自定义模型目录和软件默认模型列表现在都会显示 `GPT-6-Astra`。构建会从 OpenAI 官方目录补入并校验固定指纹的 Astra 条目，为 custom provider 应用现有 Responses 兼容覆盖；Gateway 只补入或取消隐藏 Astra，其他隐藏模型保持隐藏。

### English

- Fixed local builds failing with `tar exit code 1` while extracting the primary runtime plugin archive (`.tar.xz`). The build now prefers the Windows-bundled `System32\tar.exe`, probes `--version` to confirm xz support (bsdtar must report `liblzma`; GNU tar needs an `xz` binary and is invoked with `--force-local`), falls back to 7-Zip when no tar qualifies, and fails closed listing every inspected candidate when nothing can read the archive. Extraction failures now carry the extractor's real output plus hints for the known causes: missing xz support, symlink privilege, antivirus locks, a full disk, and deep or non-ASCII work roots.
- Added `GPT-6-Astra` to both the generated custom model catalog and the app's default model list. Builds supplement the versioned catalog with a pinned official Astra entry and apply the existing custom-provider Responses compatibility fields; the Gateway exposes only Astra while leaving other hidden models hidden.

## 2026-09-03

### 中文

- 修复 Codex `26.901.1978.0` Store bundle 导致离线包验证失败的问题：新版本在 `ChatGPT.exe` 内嵌了 `ELECTRONASAR` asar 完整性资源且不暴露 fuse sentinel，导致无法再用 @electron/fuses 关闭校验。补丁器现在在重打包后把资源中的期望值重写为新 app.asar 头部字符串的 SHA256；资源形状漂移时构建失败关闭。
- 修复 Codex `26.901.2854.0` Store bundle 导致离线包构建失败的问题：renderer 的自定义 model 标签改为 React cache 形态后，补丁器现在从同一 renderer 函数中的 display-name formatter 解析兼容调用；未知形态仍会失败关闭。

### English

- Fixed offline package verification failing against the Codex `26.901.1978.0` Store bundle, which embeds an `ELECTRONASAR` asar integrity resource in `ChatGPT.exe` without exposing the fuse sentinel, so the check can no longer be disabled via @electron/fuses. After repacking, the patcher now rewrites the embedded value to the SHA256 of the new app.asar header string and fails closed when the resource shape drifts.
- Fixed offline package builds failing against the Codex `26.901.2854.0` Store bundle, whose renderer moved the custom-model label into a React-cache shape. The patcher now resolves the display-name formatter from the same renderer function before applying the compatibility fallback, while unknown shapes still fail closed.

## 2026-09-02

### 中文

- 修复 Codex `26.831.2377.0` Store bundle 导致离线包构建失败的问题：归档会话分页已迁移到 `data-controls` 新布局，补丁器现在仅针对该精确形状注入离线缓存回退；未知布局仍会失败关闭。

### English

- Fixed offline package builds failing against the Codex `26.831.2377.0` Store bundle, which moved archived-thread pagination into the new `data-controls` layout. The patcher now adds the offline cache fallback only for that exact shape and still fails closed on unknown layouts.

## 2026-08-30

### 中文

- 修复 portable ZIP 解压时的路径过深问题：归档条目现在相对于包根写入，保留隐藏文件并移除不必要的版本目录前缀；包验证器新增 200 字符的 ZIP 条目路径预算检查。
- 修复 26.825 设置页将 Computer Use、应用内浏览器和外部浏览器显示为不可用的问题：Gateway 现在在 `experimentalFeature/list` 边界强制补齐这三项 renderer 必需能力，同时保留其他实验特性和分页信息。

### English

- Fixed portable ZIP extraction failures caused by deep paths: archive entries are now written relative to the package root, hidden files remain included, and the unnecessary version-directory prefix is removed. The package verifier now enforces a 200-character ZIP entry path budget.
- Fixed Codex 26.825 settings reporting Computer Use, in-app browser, and external browser as unavailable: the Gateway now normalizes these three renderer-required capabilities at the `experimentalFeature/list` boundary while preserving other experimental features and pagination.

## 2026-08-28

### 中文

- 修复 Codex `26.825` Store bundle 结构变化导致离线包构建失败的问题：Worktree `HEAD` resolver 和带引号的 `features.js_repl` 共享配置现在有窄兼容匹配；未知结构仍会阻止出包。构建器现在先解析线上目标，`rg_adguard` 仅在来源模式、包族、版本、文件名和 SHA1 全部匹配时复用 source cache。

### English

- Fixed offline package builds failing against the Codex `26.825` Store bundle. The Worktree `HEAD` resolver and quoted `features.js_repl` shared configuration now have narrow compatibility matches, while unknown structures still block packaging. The builder resolves the online target first and reuses an `rg_adguard` source cache only when source mode, package family, version, file name, and SHA1 all match.

## 2026-08-27

### 中文

- 修复 Codex `26.820.7780.0` 创建永久 Worktree 时将字面量 `HEAD` 错误解析为 `refs/heads/HEAD`、导致创建失败的问题。
- 每日离线包构建时间由北京时间 11:00 调整为 03:00。

### English

- Fixed permanent Worktree creation in Codex `26.820.7780.0` failing because the literal `HEAD` starting ref was incorrectly resolved as `refs/heads/HEAD`.
- Moved the daily offline package build from 11:00 to 03:00 Beijing time.

## 2026-08-26

### 中文

- 修复 Codex `26.820.7780.0` renderer 将动态工具 namespace 描述提取为共享变量后导致离线包构建失败的问题；兼容匹配保留原有守卫并继续对未知结构失败关闭。

### English

- Fixed offline package builds failing against Codex `26.820.7780.0`, whose renderer extracted the dynamic-tool namespace description into a shared binding; the narrow compatibility match preserves existing guards and still fails closed on unknown shapes.

## 2026-08-22

### 中文

- 修复 Codex `26.818.x` renderer 在动态工具处理器中新增执行元数据后导致离线包构建失败的问题；兼容补丁现在保留中止与执行声明守卫，并继续在未识别上游形态时阻止出包。
- 更新 DeepSeek 官方 Codex 模型目录指纹，纳入新增的 `deepseek-v4-flash-vision-exp` 条目，同时继续校验既有模型能力字段。
- 对 `deepseek-v4-flash-vision-exp` 增加独立图像输入能力校验，避免把视觉模型误当作纯文本模型发布。

### English

- Fixed offline package builds failing after Codex `26.818.x` added execution metadata to the renderer dynamic-tool handler; the compatibility patch preserves abort and execution-claim guards while still failing closed on unknown upstream shapes.
- Updated the pinned hash for DeepSeek's official Codex model catalog to include the new `deepseek-v4-flash-vision-exp` entry while keeping capability checks for the existing models.
- Added a dedicated image-input capability check for `deepseek-v4-flash-vision-exp` so the vision model cannot be published as a text-only entry.

## 2026-08-19

### 中文

- 修复 Codex `26.814.x` 最新 Store bundle 导致离线包构建失败的问题：Chrome 的 `browser-service.mjs` 新入口、跨 chunk 的 trusted-path 信任形态、Computer Use 规范 runtime 路径、共享 Chrome 插件描述符和 renderer `node_repl` 动态工具调用现在都有窄兼容匹配；未识别的后续漂移仍会阻止出包。

### English

- Fixed offline package builds against the latest Codex `26.814.x` Store bundle: the new Chrome `browser-service.mjs` entry, cross-chunk trusted-path shape, canonical Computer Use runtime path, shared Chrome plugin descriptors, and renderer `node_repl` dynamic-tool handler now have narrow compatibility matches; unrecognized future drift still blocks packaging.

## 2026-08-15

### 中文

- 修复 Codex `26.810.7004.0` 的 renderer 动态工具结构变化导致最新版离线包无法生成的问题。
- Computer Use 的 `node_repl.js` 兼容补丁现在会保留新版 `deferLoading`、线程归属、实时委派和客户端协调守卫，仅补入顶层 namespace、无 namespace fallback 与调用桥；缺少必需 marker 时仍会阻止出包。
- 归档设置兼容补丁现在识别新版带空列表守卫的 `isError` 别名，只保留本地归档查询错误，避免两个云端归档源在离线时隐藏已加载的本地会话。
- Sidebar Activity priority surface 的权限状态读取器不再锁定单个压缩变量名，并继续由专用 marker 静态启用与验包。
- Sky 0.6.11 的 tslib 路径缩短现在兼容 `dist/node_modules/.pnpm` 布局，重写 34 个导入并删除超过 Windows MAX_PATH 的依赖缓存路径。
- Sky 缓存清理会在递归删除前拒绝根目录或子目录中的 NTFS reparse point，避免 `.pnpm` Junction 把删除范围带出 staging 目录。
- Chrome `browser-client.mjs` 的环境读取补丁不再复用新版压缩函数参数名，并会修复旧构建缓存中已生成的 `function zn(t){let t=...}` 无效代码。
- 离线包验证器在当前 import-settings gate chunk 缺失时改为直接失败，避免上游改名、合并或内联该 chunk 后静默放过入口回归。

### English

- Fixed the latest offline package build failing after Codex `26.810.7004.0` changed the renderer dynamic-tool structure.
- The Computer Use `node_repl.js` compatibility patch now preserves the new `deferLoading`, thread-ownership, realtime-delegation, and client-coordination guards while adding only the top-level namespace, namespace-free fallback, and call bridge. Missing required markers still block packaging.
- The archived-settings compatibility patch now recognizes the guarded `isError` alias, preserves only local archive-query failures, and prevents two offline cloud-source errors from hiding loaded local conversations.
- The Sidebar Activity priority surface no longer pins its permission-status reader to one minified alias and remains statically enabled and verified through its dedicated marker.
- Sky 0.6.11 tslib path shortening now supports the `dist/node_modules/.pnpm` layout, rewrites 34 imports, and removes the dependency-cache path that exceeds Windows MAX_PATH.
- Sky cache cleanup now rejects NTFS reparse points in the cache root or descendants before recursive deletion, preventing a `.pnpm` junction from carrying deletion outside staging.
- The Chrome `browser-client.mjs` ambient-network patch no longer reuses a minified function parameter and repairs invalid `function zn(t){let t=...}` output already present in cached exports.
- Package verification now fails when the current import-settings gate chunk is missing, preventing an upstream rename, merge, or inline change from silently bypassing the settings-entry tripwire.

### Verification

- `node --test scripts/test/*.test.cjs web-gateway/gateway/test/*.test.cjs` (115/115 passed)
- `npm --prefix web-gateway run build:gateway`
- Full installer and portable package build for Codex `26.810.7004.0`
- Offline package verification and 30-second direct-launch smoke test

## 2026-08-13

### 中文

- 恢复最新版离线桌面设置中的“导入”和“连接”入口：共享能力契约跟进新的导入设置 gate，并重新启用本地桌面的远程连接 gate；配对、鉴权和网络错误仍沿用官方行为。
- 离线包验证器现在会从当前 `import-settings-gate-*.js` 读取 gate ID，并在共享契约或桌面运行时未同步时阻止出包，避免上游 gate 漂移再次静默隐藏入口。

### English

- Restored the Import and Connections entries in the latest offline desktop settings. The shared capability contract now tracks the current import-settings gate and re-enables the local desktop remote-connections gates, while pairing, authentication, and network failures keep their upstream behavior.
- Package verification now reads the gate ID from the current `import-settings-gate-*.js` chunk and blocks packaging when the shared contract or desktop runtime falls out of sync, preventing future upstream gate drift from silently hiding the entry.

### Verification

- Targeted offline UI and Gateway capability-contract tests
- Gateway TypeScript build
- Full script and Gateway regression suites
- Current-bundle installer build and offline package verification

## 2026-08-12

### 中文

- 修复 Featured 等插件分类的“查看另外 N 个”入口无法进入完整分类页的问题：Gateway 与桌面运行时现在明确选择官方统一插件页，不再误入点击处理为空的旧版 storefront；仅对旧构建缓存执行定向迁移。
- 安装器新增“使用内置自定义 model 目录”选项；重新安装时取消勾选或卸载会清除安装器管理的目录文件及对应 `model_catalog_json`，不会删除其他 provider、API key 或用户自定义目录。
- 将插件服务断网降级迁移到 Gateway/桌面 IPC 的共享兼容核心，renderer 只保留通用离线查询策略。
- 将传递依赖 `brace-expansion` 更新到 `5.0.9`，修复 npm audit 报告的 high 级拒绝服务漏洞。

### English

- Fixed Featured and other plugin-category “see more” rows failing to open the complete category view. The Gateway and desktop runtime now explicitly select the official unified plugins page instead of the legacy storefront whose click handler is empty; only previously patched build caches receive a targeted migration.
- Added an installer option for the bundled custom model catalog. Unchecking it on a later install or uninstalling removes only the installer-managed catalog and its `model_catalog_json` entry, preserving other providers, API keys, and user catalogs.
- Moved plugin-service network fallback into a shared Gateway/desktop IPC compatibility core; the renderer now keeps only the generic offline query policy.
- Updated the transitive `brace-expansion` dependency to `5.0.9`, resolving the high-severity denial-of-service advisory reported by npm audit.

### Verification

- `node --test scripts/test/*.test.cjs web-gateway/gateway/test/*.test.cjs`
- Gateway TypeScript build
- Current-bundle patch against Codex `26.803.10989.0`
- Full installer and portable package build
- Offline package verification and desktop direct-launch smoke test

## 2026-08-09

### 中文

- 修复系统离线或 Windows 仍报告在线但外网被策略拒绝（如 `net::ERR_NETWORK_ACCESS_DENIED`）时，插件页遮蔽本地和内网市场的问题；明确的 Chromium 网络不可达错误会让云端目录降级为空结果，本地插件查询与安装保持可用。
- 恢复离线状态下 Activity 视图的优先级筛选入口，并让 Skills 页面继续加载本地插件管理数据。
- 不再强制开启依赖云服务的远程连接功能开关，避免离线界面暴露不可用入口。
- 将完整脚本回归测试纳入发布工作流，覆盖离线 UI、插件市场和模型目录补丁。

### English

- Fixed local and intranet marketplaces being hidden when Windows reports online while external access is policy-blocked (for example, `net::ERR_NETWORK_ACCESS_DENIED`), as well as when Windows reports offline. Known Chromium network-unavailable errors now degrade cloud catalogs to empty results while local plugin queries and installs remain runnable.
- Restored the Activity priority filter while offline and kept local plugin-management data loading on the Skills page.
- Stopped forcing cloud-only remote connection gates in offline builds, avoiding unusable UI entries.
- Added the complete script regression suite to the release workflow, covering offline UI, plugin marketplace, and model-catalog patches.

### Verification

- `node --test scripts/test/*.test.cjs`
- `node --test web-gateway/gateway/test/*.test.cjs`
- `npm --prefix web-gateway run build:gateway`
- Full installer and portable package build for Codex `26.803.5235.0`
- Offline package verification and direct-launch UI smoke test

## 2026-08-08

### 中文

- 每个 Release 现在额外提供一个与包内 Codex CLI 精确匹配的 `models-api.json`，合并 DeepSeek 官方条目，并为 GPT-5.6 custom provider 搜索问题提供受校验的临时目录覆盖。
- 恢复 Activity View 的优先级筛选入口，并让 Fast 模式在离线/API Key 场景保持可见可选。
- 兼容 Codex `26.803.5235.0` 的 Chrome native pipe、平台分发器和运行时环境变量读取结构，修复最新版无法生成离线包的问题。
- 增加当前 bundle 结构与离线 UI gate 的回归测试。

### English

- Each Release now includes a `models-api.json` catalog matched to the bundled Codex CLI, combining official DeepSeek entries with a guarded temporary GPT-5.6 custom-provider compatibility override.
- Restored the Activity View priority filter and kept Fast mode available in offline/API-key sessions.
- Added compatibility for Codex `26.803.5235.0` Chrome native-pipe, platform-dispatch, and runtime environment-reader shapes, fixing offline package generation for the latest release.
- Added regression coverage for the current bundle structure and offline UI gates.

### Verification

- `node --test scripts/test/api-model-catalog.test.cjs`
- `node --test scripts/test/*.test.cjs`
- `npm --prefix web-gateway run build:gateway`
- Full installer and portable package build for Codex `26.803.5235.0`
- Offline package verification and 30-second direct-launch smoke test

## 2026-05-17

### English

- Added `Codex Web.cmd`, a localhost-first browser gateway for the offline package.
- Simplified the web path into a local shell around the packaged Codex renderer and app-server. The package no longer carries the extra Electron compatibility runtime, generated channel registry, or duplicated app-name registration layer.
- Removed external source branding from the web shell UI and storage keys. The browser entrypoint now presents itself as `Codex Offline`.
- Packaging now builds and copies the web gateway runtime into `_internal\web`, and the verifier checks the browser launcher, gateway files, and package history file.

### 中文

- 新增 `Codex Web.cmd`，作为离线包的本地优先浏览器 gateway。
- 将 Web 路径收敛成“本地运行壳”：浏览器访问包内 Codex renderer，gateway 桥接到包内 app-server；不再随包携带额外 Electron 兼容运行时、生成式 channel registry 或重复的应用名称登记层。
- 清理 Web 壳 UI 和存储键里的外部来源标识；浏览器入口现在统一显示为 `Codex Offline`。
- 打包流程会构建并复制 Web gateway 运行时到 `_internal\web`，校验脚本会检查浏览器启动器、gateway 文件和历史记录文件。

### Verification

- `npm --prefix web-gateway run build:gateway`
- `node --check web-gateway/start-web.mjs`
- `pwsh -NoProfile -File ./scripts/build-offline-package.ps1 -SkipInstaller -MetadataOutputPath ./build/tmp/web-refactor-build-metadata.json`
- `pwsh -NoProfile -File ./scripts/verify-offline-package.ps1 -BuildMetadataPath ./build/tmp/web-refactor-build-metadata.json`
- Browser smoke on `http://127.0.0.1:3744`
- Desktop feature gates now use the shared capability contract from both the Gateway and `init.cjs`. A central renderer Statsig seam enables unknown gates by default while preserving explicit false decisions; the existing known-gate patch remains as a fallback when the upstream seam drifts.

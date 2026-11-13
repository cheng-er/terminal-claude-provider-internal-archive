# M6-B 启动信任与模型名单报告

基：`45a9897`。B1 `75bc56d`，B2 `44f3f6d`，B3 为本报告所在提交。工作树 `terminal-native-launch-model-b-1113`，只实施和测试，未部署，未改 `D:/CCSwitch/RemoteAgent/terminal-chat`、`~/.paseo`、`~/.claude`。

## 1. B1 启动校验跟随 Claude 更新

### 1.1 实现

- `native-mcp-launch-trust.mjs:193`：`verifyLaunchProgram(program,claudePath,policy,deps)`。默认策略为 Authenticode 签名 + 最低版本；`policy.claudeSha256` 存在时仍走严格哈希模式，不要求签名。
- `native-mcp-launch-trust.mjs:134`：`readAuthenticodeSignature` 调系统 Windows PowerShell `Get-AuthenticodeSignature`，`-NoProfile -NonInteractive`，默认 8000ms 超时；超时、启动失败、非零退出、坏 JSON 一律 fail closed。不联网。
- 签名主体解析（`dnParts`/`dnValue`/`signatureCommonName`）按 X.500 引号和转义切分，要求唯一 `CN` 的值精确等于 `Anthropic, PBC`，不是子串匹配。
- `native-mcp-launch-trust.mjs:173`：校验和 spawn 使用同一个 realpath；每次启动计算实际文件 SHA256，写进返回值 `{path,sha256,signer,version,policy,identity}`。identity 含规范路径、dev、ino、size、mtimeNs、ctimeNs。
- 签名结论按 `路径 + dev/ino/size/mtimeNs/ctimeNs + SHA256` 缓存在进程内（`defaultSignatureCache`，最多 64 条），身份任一变化重查；失败结论不缓存，避免把暂时性检查失败永久化。
- `native-mcp-private-config.mjs:332-346`：runtime 允许 `claudeSha256`、`claudeMinVersion` 至少一个；把 policy 传给 `verifyLaunchProgram`，返回值带 `claudeMinVersion` 和 `program` 证明。
- `managed-launcher.mjs:8-9,20`：启动证明写入 `launch/<runId>.exit.json` 的 `program` 字段（原回执无 sha256 位置，新增此处承载实际哈希、签名主体、版本和文件身份）。

### 1.2 错误码

沿用：`MCP_LAUNCH_PROGRAM_INVALID`、`MCP_LAUNCH_PROGRAM_MISMATCH`。

新增：
- `MCP_LAUNCH_SIGNATURE_INVALID`：无签名或签名状态非 Valid。
- `MCP_LAUNCH_SIGNER_MISMATCH`：主体 CN 不精确等于 `Anthropic, PBC`。
- `MCP_LAUNCH_SIGNATURE_TIMEOUT`：签名检查超时。
- `MCP_LAUNCH_SIGNATURE_CHECK_FAILED`：PowerShell/解析失败，fail closed。
- `MCP_LAUNCH_VERSION_TOO_OLD`：文件版本低于 `claudeMinVersion`。
- `MCP_LAUNCH_VERSION_READ_FAILED`：最低版本策略下读不到版本。

### 1.3 证据

- 红：`artifacts/m6-b/launch-model-b-1113/red/B1-red.log`（45a9897，8 个用例全部因旧签名 `claudeSha256` 字符串/无签名策略失败）。
- 行为红：`red/B1-B2-B3-baseline-behavior.log`。45a9897 上同一 exe 内容更新后，`verifyLaunchProgram` 返回 `MCP_LAUNCH_PROGRAM_MISMATCH`，即真实自动更新会拒绝启动。
- 绿：`B1-green.log`，8/8，exit 0；`B1-launcher-regression.log`，launcher 7/7，exit 0。
- 本机真实 Claude 只读读取（未运行 claude）：`real-claude-readonly.json`、`real-install-readonly.json`。
  - 路径：`C:/Program Files/nodejs/node_global/node_modules/@anthropic-ai/claude-code/bin/claude.exe`
  - 版本：`2.1.323`
  - SHA256：`5064e6e0572dca86257363ca04d48653eef20ef27f1bd04b504ed7199ed3fd13`
  - 签名：`Valid`；主体 `CN="Anthropic, PBC", O="Anthropic, PBC", ...`；指纹 `60C2D9C51F09822FFF4F194DE9EEDB67451292D1`
  - 本机首次签名检查约 1.6s；同进程第二次命中缓存（launcher 内 `verifiedNativeMcpLaunchConfig` 和启动前复核共用）。

## 2. B2 校验与执行同一文件，更新窗口不误报

### 2.1 实现

- 重试在 `native-mcp-launch-trust.mjs:193` 包裹完整 `verifyLaunchProgramOnce`；仅对 `ENOENT`/`EBUSY` 重试，每次重新 realpath、stat、读文件、算哈希、查版本/签名。默认 `launchRetryPolicy`（`:95`）= 最多 5 次、总时长 3000ms、间隔 200ms；超过报 `MCP_LAUNCH_PROGRAM_UNAVAILABLE`。
- `managed-launcher.mjs:24`：spawn 使用校验返回的 realpath `programProof.path`，不再走 `.cmd`/硬链接间接执行。
- `managed-launcher.mjs:26`：spawn 后立即再取一次 `launchFileIdentity`，与校验时不一致则 `child.kill()` 并写 `MCP_LAUNCH_PROGRAM_CHANGED`。
- `launch-spec.mjs:13`、`managed-owner.mjs:323` 删除启动前 `fs.access` 预检，避免更新窗口内提前失败，把有界重试留给 launcher。
- `deployment.mjs:14`：`resolveClaudeExecutable` 接受 `.exe`、`.cmd`、`.bat`、`.ps1` 和无扩展名 shim，解析到同包 `bin/claude.exe` 或 `node_modules/@anthropic-ai/claude-code/bin/claude.exe`。
- `deployment.mjs:70`：新部署写 `claudePath`（包内 exe）+ `claudeMinVersion`；默认删除旧 `claudeSha256`，避免旧哈希在自动更新后使启动全部失败。显式 `--claude-sha256 <64位小写hex>` 才保留严格哈希模式。未运行 `--apply`。

### 2.2 证据

- 红：`red/B2-red.log`（45a9897 无 `launchRetryPolicy` 等接口，import 失败）；行为红 `red/B1-B2-B3-baseline-behavior.log`：`.ps1` shim 直接报错，缺失文件 1ms 内失败、没有重试。
- 绿：`B2-green.log`，6/6，exit 0。覆盖：`.ps1` 解析、旧哈希清除/显式严格模式、ENOENT 在限内恢复、超限失败、spawn 使用 realpath、校验后替换触发 `MCP_LAUNCH_PROGRAM_CHANGED` 且子进程被结束。
- 额外部署回归：`B2-deployment-regression.log`、`B2-deployment-regression2.log`。`tests/r3/rework.test.mjs` 的 R3 在 45a9897 同样失败（`B3-m5-3-rules-base.log` 与临时 45a9897 worktree 复现），不是本段引入；任务要求的回归表不受影响。

### 2.3 剩余风险

- 校验后到 spawn 的窗口已用“spawn 后立即再 stat 身份”兜底；但若替换发生在“spawn 后 stat 前”且 Windows 已开始映射新文件，子进程可能已执行极短时间后才被结束。该窗口为进程创建级，无法在用户态完全消除。
- 只比较身份字段（含 size/mtime/ctime），不再二次读全文件哈希；若攻击者能在保持全部身份字段不变的情况下替换内容，属于同权限攻击者边界。
- 重试期间 Claude 包目录持续缺失超过 5 次/3 秒仍会明确失败，不 spawn。

## 3. B3 模型名单跟随已安装 Paseo 和 Claude

### 3.1 实现

- `managed-contract.mjs:22`：`readAsarFile` 自行解析 asar 头（不依赖 Electron），只读打开 `C:/Program Files/Paseo/resources/app.asar`（可用 `TERMINAL_CHAT_PASEO_ASAR` 覆盖），限制头 64MB、单个条目 2MB，校验 asar integrity（hex/base64）。
- `managed-contract.mjs:56`：`loadInstalledClaudeManifest` 读取
  `/node_modules/@getpaseo/server/dist/server/server/agent/providers/claude/model-manifest.js`，
  在空 `vm` 上下文求值；拒绝 import/require/process/globalThis/Function 等语法，超时 1s。
- 结构校验：`getClaudeManifestModels` 必须存在；每个模型必须有 `provider:'claude'`、非空 `id`、`label`、`description`，可选 `contextWindowMaxTokens`/`thinkingOptions` 做类型校验；重复 id 拒绝。
- 过滤：所有可见列表调用官方函数时传 `new Set()` 作为 discovery 集合，所以 `requiresDiscovery` 模型（Mythos 5.2/5.1）不进入 catalog；同时用 `undefined` 取完整 manifest 供 usage 容量查询。Claude 版本从 runtime `claudePath` 的包 `package.json` 或 Windows 文件版本读取，不运行 claude 调模型。
- `managed-contract.mjs:75`：`initializeModelCatalog` 在 bridge 启动时调用；读取/校验失败只记 `MODEL_CATALOG_*` 诊断并退回 vendor 清单，不抛到 bridge。状态对象 `modelCatalogStatus` 含 `source/reason/paseoVersion/claudeVersion/entry/sha256/error/manifestCount/catalogCount`。
- `bridge.mjs:60`：bridge 启动即 `initializeModelCatalog({claudePath:runtimeConfig?.claudePath,log})`，日志记录 `model-catalog` 状态。
- `usage.mjs:6`：`modelCapacity` 改为按当前 manifest（含已安装源）查询，先精确 id 再归一化别名。
- `vendor-sync.mjs:123`：保留固定清单 pin 比较，并注明它是 asar 读不到时的离线回退；升级需显式评审，不静默跟随。

### 3.2 证据与真机结果

- 红：`red/B3-red.log`（45a9897 无新导出，import 失败）；行为红 `red/B1-B2-B3-baseline-behavior.log`：45a9897 的 catalog 含 `claude-mythos-5-2`、`claude-mythos-5-1`（requiresDiscovery 泄漏）。
- 绿：`B3-green.log`，6/6，exit 0。覆盖：已安装清单优先、requiresDiscovery 过滤、版本过滤、读取失败回退、结构错误回退、真机只读 catalog。
- 真机只读（`tests/m6/m6-b-real-install-probe.mjs`，`real-install-probe.log`、`real-install-readonly.json`）：
  - Paseo `0.16.0-beta.2`，app.asar 内 manifest SHA256 `4208c431ffb3711649a31ab6837d7cf720f01dcc051e2c482125af0b17a386b5`
  - Claude `2.1.323`
  - catalog 17 项，含 `claude-fable-5-2`，不含 `claude-mythos-5-2`；完整 ID 见 `real-installed-catalog.json`
  - 读取过程只读，不修改安装目录、不联网。
- 真实 catalog ID：`claude-opus-5-5`、`claude-opus-5`、`claude-fable-5-2`、`claude-fable-5-1`、`claude-fable-5`、`claude-opus-4-8[1m]`、`claude-opus-4-8`、`claude-sonnet-5-5`、`claude-sonnet-5`、`claude-sonnet-5[1m]`、`claude-opus-4-7[1m]`、`claude-opus-4-7`、`claude-opus-4-6[1m]`、`claude-opus-4-6`、`claude-sonnet-4-6[1m]`、`claude-sonnet-4-6`、`claude-haiku-5-5`。

### 3.3 剩余风险

- 求值安装目录中的 manifest 源码属于“信任已安装 Paseo”的边界；已用空 vm 上下文和语法白名单缩小能力，但不是 OS 级隔离。
- asar 布局是 Paseo 内部格式；未来 Paseo 若改变条目路径或头格式，会走 vendor 回退并留诊断，不会阻断 bridge。
- 回退时版本过滤仍使用已安装 Claude 版本；若版本也读不到，官方函数按“未给版本”处理，可能多列出高版本模型，但 requiresDiscovery 仍被过滤。

## 4. 回归与检查

在 `git worktree` 临时副本（detached HEAD `ae50aee`，不污染工作树）执行，环境 `M6_TLS_SHORT_ROOT=1`。日志在 `artifacts/m6-b/launch-model-b-1113/regression/`。

| 检查 | 命令 | 结果 |
|---|---|---|
| HTTPS coordinator16 | `node --test --test-timeout=45000 tests/m6-mcp-https-coordinator.test.mjs` | 16/16，exit 0 |
| DS3a26 | `node --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 26/26，exit 0 |
| DS1b+private25（含 M2 launcher 7） | `node --test --test-timeout=45000 tests/m6-mcp-https-run.test.mjs tests/m6-mcp-https-launch.test.mjs tests/m6-mcp-private-config.test.mjs` | 25/25，exit 0 |
| 定点六文件36 | `node --test tests/m6/coordinator-flow.test.mjs tests/m6/mcp-admission-period.test.mjs tests/m6/mcp-issued.test.mjs tests/m6/mcp-refresh-cycles.test.mjs tests/m6/mcp-open-publication.test.mjs tests/m6/mcp-takeover-recovery.test.mjs` | 36/36，exit 0 |
| HTTP19 | `node --test --test-timeout=45000 tests/r3/m5-3-http.test.mjs tests/r3/m5-3b-multi.test.mjs tests/m6-http-namespace.test.mjs` | 19/19，exit 0 |
| TLS9 | `node --test --test-timeout=45000 tests/m6-mcp-registry-tls.test.mjs` | 9/9，exit 0 |
| listener27 | `node --test --test-timeout=45000 tests/m6-mcp-tls-listener.test.mjs` | 27/27，exit 0 |
| discover+admission | `node --test tests/m6-mcp-ds5-discover.test.mjs tests/m6-mcp-ds5-admission.test.mjs` | 8/8（discover 1 + admission 7），exit 0 |

新 suite：
- 系统 Node：`new-suites-node.log`，20/20，exit 0。
- Node24 `D:/CCSwitch/paseo-qq/work/reviews/sol-feishu-baseline/runtime/node-v24.22.2-win-x64/node.exe`：`new-suites-node24.log`，20/20，exit 0。

静态：
- `node --check` 14 个改动/新增 JS：`node-check.log`，0 失败。
- `git -c core.whitespace=cr-at-eol diff --check 45a9897 HEAD`：`diff-check.log`，exit 0。

## 5. 给部署者的配置说明

- 新部署只写：`claudePath`（指向包内 `bin/claude.exe`，不用 shim/硬链接）、`claudeMinVersion`（部署时优先读实际 exe 的 FileVersion，读不到才退回 package 版本）、`paseoInstallRoot`（`--paseo-root`，默认 `C:\Program Files\Paseo`）。读不到版本写 `0.0.0` 并在 dry-run 中可见。
- 旧 runtime 的 `claudeSha256`：仍被识别并严格校验，行为不变。重新部署且不传 `--claude-sha256` 会删除旧哈希并写最低版本，避免自动更新后启动失败；需要继续严格哈希的部署显式传 `--claude-sha256 <64位小写hex>`。
- 签名策略无需额外字段；默认启用，要求签名主体精确 `CN="Anthropic, PBC"` 且实际执行文件 FileVersion ≥ `claudeMinVersion`。
- 模型清单只从 `paseoInstallRoot/resources/app.asar` 读取，根外路径和任何环境覆盖都不会被接受；读取/校验失败自动回退 vendor。

## 6. 证据清单

均在 `artifacts/m6-b/launch-model-b-1113/`：
- `red/`：B1/B2/B3 红日志、45a9897 行为红。
- `B1-green.log`、`B1-launcher-regression.log`、`B2-green.log`、`B3-green.log`、`B3-usage-regression.log`、`B3-bridge-regression.log`。
- `new-suites-node.log`、`new-suites-node24.log`。
- `node-check.log`、`diff-check.log`。
- `real-claude-readonly.json`、`real-install-readonly.json`、`real-install-probe.log`、`real-installed-catalog.json`。
- `regression/`：8 个回归日志。
- `B2-deployment-regression*.log`、`B3-m5-3-rules-base.log`。

未提交私钥、bearer、完整配置或响应正文；未连接/探测禁用端口，未结束任何非本任务进程。

## 7. 返工 1（相对 7f3c82a）

依据独立验收 `review-B-7f3c82a`，逐项返工。红日志在 `artifacts/m6-b/launch-model-b-1113/rework1/red/`，绿日志在 `rework1/` 与 `rework1/regression/`。

### 7.1 I1 清单来源与求值隔离

红：`red/rework1-red.log` 中 `R1-I1` 三项在 7f3c82a 全红：`TERMINAL_CHAT_PASEO_ASAR` 可把任意 asar 当安装清单；`asarPath` 可在可信根之外；宿主 Set 传入清单函数后 `d.constructor.constructor('return process')()` 取得宿主 Node 版本。

修法：
- 删除 `TERMINAL_CHAT_PASEO_ASAR` 环境入口；生产默认根硬编码 `DEFAULT_PASEO_INSTALL_ROOT='C:\Program Files\Paseo'`（`managed-contract.mjs:10`）。部署时由 `--paseo-root`（默认同值）写入 runtime `paseoInstallRoot`（`deployment.mjs:7,37,72`），bridge 只传该字段（`bridge.mjs:60`）。
- `trustedInstallRoot`/`trustedAsarPath`（`managed-contract.mjs:15-28`）先 realpath 安装根，再 realpath `resources/app.asar`，要求后者落在根内；越界或不存在都拒绝并回退。
- 清单源码只在独立子进程 `model-manifest-probe.mjs` 求值（`managed-contract.mjs:71-87`）。子进程经 stdin 收源码，vm 上下文不含 `process`/`require`，discovery 参数用上下文内 `new Set()` 创建；函数调用在 `vm.runInContext` 的 1s 超时内执行。主进程只解析/校验 stdout 的纯 JSON，不再 `import vm`，不把宿主对象传入清单代码。
- 子进程硬超时 2500ms（受总预算剩余时间限制）；超时、非零退出、坏 JSON、超 4MB 输出都算失败并回退。
- 信任边界：只信任部署写入的可信安装根中的 Paseo 官方 `model-manifest.js`，等同信任 Paseo 本身；其他来源（环境变量、任意 `asarPath`、根外 realpath）一律拒绝。测试通过函数参数 `installRoot`/`asarPath` 注入假根，生产 bridge 不传 `asarPath`。

绿：`rework1/all-new-node.log`、`all-new-node24.log`，30/30；其中 `R1-I1` 三例通过，宿主版本未出现在 catalog，越界 asar 回退 vendor。

### 7.2 I2 原子回退，bridge 照常启动

红：7f3c82a 上 `function-loop` 子进程 2.5s 未返回；`late-getter` 在 `applyModelCatalog` 外抛出；`no-thinking` 得到空 catalog 后 `defaults()` 报错。

修法：
- `initializeModelCatalog`（`managed-contract.mjs:97-115`）整条链路在 try/catch 内，读取、子进程、JSON、结构校验、catalog 提交任一步失败都原子回退 vendor；回退自身也包在 try 内，最终不抛错。`bridge.mjs:60` 顶层 await 不会因清单异常中断。
- `validateModelDefinitions` 要求 provider/id/label/description 非空，`thinkingOptions` 若存在必须非空且 option 字段齐全；`validateCatalogModels`（`:89-95`）要求过滤后 catalog 非空、每项 `thinkingOptions` 非空且 `defaultThinkingOptionId` 在其中。`applyModelCatalog` 先完成全部校验再改数组，避免半提交。
- 子进程函数调用超时 1s/硬超时 2500ms；`initialize` 总预算 3500ms（`MODEL_CATALOG_BUDGET_MS`）。

绿：`function-loop` 约 1.2s 返回 vendor；`late-getter`、`no-thinking` 均回退且 `defaults()`/`ManagedBridge` 构造成功（`R1-I2` 通过）。

### 7.3 I3 终止确认

红：7f3c82a 的 `kill-false` 回执仍写 `MCP_LAUNCH_PROGRAM_CHANGED` 和 `exitedAt`，未确认子进程已退出。

修法：`managed-launcher.mjs:15,48-59` 身份不一致时先 `kill()`，再用 `waitForExit` 最多等 1500ms。`termination={requested,killResult,confirmed,...}` 写入回执；确认退出才写 `exitedAt` 并报 `MCP_LAUNCH_PROGRAM_CHANGED`；kill 返回 false/抛异常/等待超时写 `MCP_LAUNCH_PROGRAM_TERMINATION_UNCONFIRMED`、`detectedAt`，不写 `exitedAt`，并立即结束 launcher 进程。

绿：`R1-I3` 两例通过：kill false 且不退出 → unconfirmed 且无 `exitedAt`；正常退出 → CHANGED 且 `termination.confirmed=true`。

### 7.4 I4 spawn 阶段瞬时 ENOENT/EBUSY 重试

红：7f3c82a 第一次 spawn ENOENT 后 count=1 直接失败。

修法：`managed-launcher.mjs:8,38-47` 在启动总截止时间内对“尚未成功创建”的 ENOENT/EBUSY 最多重试 5 次、间隔 200ms；每次重试前重新 realpath、完整校验（签名/版本/哈希），再 spawn。子进程已创建后才发现身份变化走 I3，不自动重启。

绿：`R1-I4` 两例通过：首次 ENOENT、第二次成功，spawn 计数 2、回执 code 0；持续 ENOENT 在预算内报 `MCP_LAUNCH_PROGRAM_UNAVAILABLE`。

### 7.5 I5 最低版本只认实际执行文件

红：7f3c82a 的 `official-compare` 用例中，复制 cmd.exe（FileVersion 10.0.26100.9549）配相邻 `package.json` 999.0.0，最低 999.0.0 被放行。

修法：新增 `readClaudeFileVersion`（`native-mcp-launch-trust.mjs:150`），只读取实际 exe 的 PE 版本资源（FileMajorPart/FileMinorPart/FileBuildPart/FilePrivatePart）；`readClaudePackageVersion`（`:161`）只供 B3 模型过滤。`verifyLaunchProgramOnce`（`:210-218`）的最低版本比较只用 `readClaudeFileVersion`，读不到/非法即 `MCP_LAUNCH_VERSION_READ_FAILED`，不再看 package.json。部署的最低版本优先取 FileVersion，取不到才退回 package 版本（`deployment.mjs:25`）。真实 claude.exe 已只读确认 FileVersion `2.1.323.0`、ProductVersion `2.1.323.0`。

绿：`R1-I5` 通过（cmd 副本 + package 999 → `MCP_LAUNCH_VERSION_TOO_OLD`）。

### 7.6 M1 版本解析严格

`parseVersion`（`native-mcp-launch-trust.mjs:142`）只接受 `^\d+(\.\d+){1,3}$`；每段必须是安全整数且 ≤65535。FileVersion 用数值分段构造，避免 Windows 常见的 `(WinBuild...)` 后缀；普通版本字符串仍严格拒绝尾部字符。`R1-M1` 覆盖 `2.1.323garbage`、`2.1.323.0evil`、`65536.1.1`、五段版本和超大组件，全部拒绝；`2.1.323.0` 通过。

### 7.7 M2 端到端总时限

新增 `LAUNCH_STARTUP_BUDGET_MS=10000`（`native-mcp-launch-trust.mjs:96`）。launcher 从开始解析到 spawn 共用同一个绝对 `deadline`；`verifiedNativeMcpLaunchConfig` 和第二次校验都接收该 deadline。签名、版本读取的单次超时取 `min(各自上限, 剩余时间)`；文件哈希按 8MB 分块并在每块后检查 deadline；重试等待取 `min(200ms, 剩余时间)`；spawn 等待和重试检查同一 deadline。返工 2 进一步把 recovery/terminal lease 等待和锁后的私有 store 校验纳入同一 deadline（见 8.4）。实际边界：启动上限为 10000ms；失败后的终止确认另列 ≤1500ms 收尾预算，不属于启动上限。不会再把 3000ms 单独表述为端到端上限。`R1-M2` 用 50ms deadline + 慢签名器验证会报 `MCP_LAUNCH_PROGRAM_UNAVAILABLE`。

### 7.8 回归与证据

- 新 suite（含返工 `m6-b-rework1.test.mjs`）系统 Node 30/30，Node24 30/30，均 exit 0，0 skip。
- `B-任务单` 回归全部在本报告所在返工提交的临时 worktree 重跑：HTTPS16/16、DS3a26/26、DS1b+private25/25、定点六文件36/36、HTTP19/19、TLS9/9、listener27/27、discover+admission8/8，合计 166/166，所有组 exit 0。日志 `rework1/regression/`。
- `node --check` 13 个改动/新增 JS 全部 exit 0（`rework1/node-check.log`）；`git -c core.whitespace=cr-at-eol diff --check 7f3c82a HEAD` exit 0。
- 真机只读重跑（`rework1/real-install-probe.log`、`real-install-readonly.json`）：Claude FileVersion `2.1.323.0`、package `2.1.323`、签名 Valid、主体 `CN="Anthropic, PBC"`；Paseo `0.16.0-beta.2`，catalog 17 项，含 `claude-fable-5-2`，不含 `claude-mythos-5-2`。
- 独立官方函数对照仍在 `m6-b-model-catalog.test.mjs` 真机用例中执行（测试进程内 data URL 导入安装清单源码），catalog 与其过滤结果逐项相等；生产路径不使用该导入。
- 说明：`tests/m6-mcp-https-launch.test.mjs` 的 T5c 故障注入点随哈希改为分块读取，从拦截 `readFileSync(process.execPath)` 改为拦截 `openSync(process.execPath)`；仍在读取实际执行文件后、下一次校验前修改 managed generation，断言未放宽。

## 8. 返工 2（相对 9a21786）

依据 `review-B-7f3c82a/rework1/review.md` 的 N1–N5。红日志 `artifacts/m6-b/launch-model-b-1113/rework2/red/rework2-red.log`，绿日志 `rework2/` 与 `rework2/regression/`。

### 8.1 N1 unpacked 一律拒绝

先只读确认本机真实安装：`model-manifest.js` 与 `/package.json` 均为 `unpacked:false`（size 15206 / 621，offset 28931654 / 122070310），因此按裁定直接拒绝 unpacked，不需要实文件根内检查方案。

红：`R2-N1` 在 9a21786 上通过根内 asar + 根外 `app.asar.unpacked` junction 得到 `source=installed`，catalog 含外部 sentinel；`/package.json` unpacked 也未拒绝。

修法：`readAsarFile` 遇到条目标记 `unpacked` 直接抛 `MODEL_CATALOG_UNPACKED_NOT_ALLOWED`（`managed-contract.mjs:44-46`）；`loadInstalledClaudeManifest` 读取 `/package.json` 时对该错误重抛，其余缺失/损坏仍按诊断处理（`:82-85`）。清单和包元数据都只接受 asar 内打包字节。

绿：`R2-N1` 的 manifest 与 package 两个 unpacked 例均 `source=vendor`，reason 含 `UNPACKED_NOT_ALLOWED`，外部 id 不进入 catalog。

### 8.2 N2 原生 fs 错误归一重试

红：9a21786 的 `open`/`stat`/`read` 原生 ENOENT/EBUSY 只有 `error.code`，被 `if(error?.code)throw error` 直接冒出，`verifyLaunchProgram` 的 retry 只看 `error.cause.code`，六例均 calls=1、sleeps=0。

修法：`verifyLaunchProgramOnce` 的文件身份/哈希 catch（`native-mcp-launch-trust.mjs:228`）把原生 `ENOENT`/`EBUSY` 统一包成 `fsFailure`，保留 `cause.code`；明确 MCP 错误码原样抛出。覆盖 realpath、stat、open、分块 read 路径。哈希按文件大小读取，避免为 EOF 额外多一次 read。

绿：`R2-N2` 六例（open/stat/read × ENOENT/EBUSY）均 calls=2、sleeps=1、哈希正确；持续失败仍按有界重试预算报 `MCP_LAUNCH_PROGRAM_UNAVAILABLE`。

### 8.3 N3 逐模型剔除不可用 effort

红：9a21786 的唯一 banana 模型得到 `source=installed`，`argv(defaults())` 抛 `Unsupported effort`；正常+banana 混合时 banana 仍进入 catalog，没有诊断。

修法：`applyModelCatalog`（`managed-contract.mjs:95-111`）在提交前逐模型计算产品认可的 `isClaudeThinkingEffort` 集合；集合为空或 `defaultThinkingOptionId` 不在集合内的模型剔除，并记录 `{id,reason:UNSUPPORTED_EFFORT|UNSUPPORTED_DEFAULT_EFFORT}` 到 `status.removedModels`。剔除后为空抛 `MODEL_CATALOG_NO_USABLE_MODELS`，由 `initializeModelCatalog` 整体回退 vendor；`argv(defaults())` 必须能生成。

绿：`R2-N3` 混合例 `source=installed`、只保留 good、`removedModels` 列出 banana；唯一 banana 例整体回退 vendor，`argv(defaults())` 与 effort options 正常。真机 `removedModels=[]`。

### 8.4 N4 租约等待纳入 10s 总时限

红：9a21786 在 recovery 锁被持有 11200ms 时 launcher 约 12546ms 才失败（复验记录 12783ms），10s 上限未覆盖 lease 等待。

修法：`verifiedNativeMcpLaunchConfig`（`native-mcp-private-config.mjs:316-357`）把 `deadline` 换算为 `withNativeRunLease` 的 `waitMs`，并在拿锁后、private store 创建/校验前后用 `check()` 检查剩余预算；等待超期或 deadline 已过统一报新错误码 `MCP_LAUNCH_LEASE_TIMEOUT`，不 spawn。程序校验和 spawn 仍用同一 deadline。终止确认保留独立 ≤1500ms 收尾预算。

绿：`R2-N4` 使用自有 recovery 锁持有 11200ms，launcher 实测 10104ms 失败退出，未生成 fake Claude marker，回执 `error=MCP_LAUNCH_LEASE_TIMEOUT`（`rework2/n4-evidence.log`）。报告口径已改为：启动上限 10000ms，失败收尾另加 ≤1500ms，不再声称仅毫秒级误差。

### 8.5 N5 版本原始字符串严格校验

红：9a21786 的 `parseVersion` 先 `trim()`，前置空格、尾置空格、尾置换行的 `2.1.323` 三例全部被接受。

修法：`parseVersion`（`native-mcp-launch-trust.mjs:142`）不再 trim，原始字符串必须匹配 `^\d+(\.\d+){1,3}$`。FileVersion 读取器用 PowerShell 数值字段拼版本，不靠传输字符串去空白；真实 claude.exe 仍读出 `2.1.323.0`。

绿：`R2-N5` 三例均报 `MCP_LAUNCH_VERSION_READ_FAILED`；真机只读 FileVersion `2.1.323.0`。

### 8.6 回归与证据

- 新 suite（返工 1+2 共 42 项）系统 Node 42/42、Node24 42/42，exit 0，0 skip（`rework2/all-new-node*.log`）。
- `B-任务单` 回归在返工 2 产品提交的临时 worktree 从头重跑：HTTPS16/16、DS3a26/26、DS1b+private25/25、定点六文件36/36、HTTP19/19、TLS9/9、listener27/27、discover+admission8/8，合计 166/166，所有组 exit 0（`rework2/regression/`）。
- 真机只读重跑（`rework2/real-install-probe.log`、`real-install-readonly.json`）：FileVersion `2.1.323.0`、package `2.1.323`、签名 Valid、`CN="Anthropic, PBC"`；Paseo `0.16.0-beta.2`，catalog 17 项，含 `claude-fable-5-2`、不含 `claude-mythos-5-2`，`removedModels=[]`。
- `node --check` 改动/新增 mjs 全部 exit 0；`git -c core.whitespace=cr-at-eol diff --check 9a21786 HEAD` exit 0。

## 9. 返工 3（相对 d04bfbc）

依据 `review-B-7f3c82a/rework2/review.md` 的 R3-I1、R3-M1。红日志 `artifacts/m6-b/launch-model-b-1113/rework3/red/rework3-red.log`，绿日志 `rework3/`。

### 9.1 R3-I1 private store 内部外部调用共享启动截止时间

红：d04bfbc 的 `windowsAcl` 固定 `timeout:15000`。用自有 launcher fixture 和 preload 替身拦截 store init / read，各模拟 11000ms（按传入 timeout 截断）：init 实测 11124ms、read 11436ms 后才失败，均超过 10s 启动预算。

修法：
- `windowsAcl(input,{deadline})`（`native-mcp-private-config.mjs:110-121`）每次调用取 `remaining=deadline-Date.now()`；`remaining<=0` 不发起调用，直接 `MCP_LAUNCH_LEASE_TIMEOUT`；否则 `timeout=min(15000, remaining)`。deadline 下的 ETIMEDOUT/signal 映射为 `MCP_LAUNCH_LEASE_TIMEOUT`，其他 ACL 错误保持原码。
- `createNativeMcpPrivateStore` 接收可选 `deadline`，内部创建 `acl` 包装并注入 registry TLS（`:123-128`），store 的 init/read/create/identity 等所有 `windowsAcl` 调用都走该包装。
- launch 路径在创建 store 时传 `deadline`（`:347,359`）；bridge/coordinator 等非 launch 调用不传，仍用默认 15000ms。
- 锁后、store 创建/verify 前后的 `check()` 保留；程序校验和 spawn 仍共用同一 deadline。

绿：
- `R3-I1` init 阶段：`configuredTimeoutMs=9992`，elapsed 10123ms，回执 `MCP_LAUNCH_LEASE_TIMEOUT`，无 fake Claude marker。
- `R3-I1` verify/read 阶段：`configuredTimeoutMs=9691`，elapsed 10112ms，同样回执且无 marker。
- 非 launch `createNativeMcpPrivateStore` 捕获到 timeout=15000ms，语义未变。

### 9.2 R3-M1 hashFile 句柄清理

红：d04bfbc 的 `openSync`/`fstatSync` 在 try/finally 之前；第一次 fstat 抛 EBUSY 后重试成功，但 opened=2、closed=1、liveUnclosed=1。

修法：`hashFile`（`native-mcp-launch-trust.mjs:177-192`）open 成功后立即进入 try/finally，fstat、buffer 分配、分块读取和哈希都在同一清理边界；任何异常都会 close。

绿：`R3-M1` 第一次 fstat EBUSY 后恢复，校验成功，opened=2、closed=2、live=0。

### 9.3 总时限口径（准确版）

一次启动的 10000ms 上限从 launcher 起点覆盖：recovery/terminal lease 等待、private store 创建与 `verifyRunConfig` 及其 `windowsAcl` 外部调用（每次 timeout=min(15000ms, 剩余)）、realpath/stat/分块 hash、FileVersion、签名、spawn 重试与 spawn 等待。剩余≤0 不发起调用并报 `MCP_LAUNCH_LEASE_TIMEOUT`。身份变化后的终止确认是失败收尾，单独最多 1500ms，不计入启动上限；因此最坏为启动 10s + 收尾 1.5s。此前“仅毫秒级收尾误差”的描述已作废。

### 9.4 回归与证据

- 全部 m6-b suite（返工 1/2/3）系统 Node 46/46、Node24 46/46，exit 0，0 skip（`rework3/all-new-node*.log`）。
- 受 private-config 影响的 DS1b+private 独立跑 25/25，exit 0（`rework3/private25.log`）。
- `B-任务单` 全部回归在返工 3 产品提交的临时 worktree 从头重跑：HTTPS16/16、DS3a26/26、DS1b+private25/25、定点六文件36/36、HTTP19/19、TLS9/9、listener27/27、discover+admission8/8，合计 166/166，所有组 exit 0（`rework3/regression/`）。
- 真机只读重跑：FileVersion `2.1.323.0`、package `2.1.323`、签名 Valid、`CN="Anthropic, PBC"`；Paseo `0.16.0-beta.2`，catalog 17 项，含 `claude-fable-5-2`、不含 `claude-mythos-5-2`、`removedModels=[]`（`rework3/real-install-probe.log`）。

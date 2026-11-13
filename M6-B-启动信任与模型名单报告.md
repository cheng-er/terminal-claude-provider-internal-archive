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

- 新部署只写：`claudePath`（指向包内 `bin/claude.exe`，不用 shim/硬链接）、`claudeMinVersion`（部署时读到的版本，读不到写 `0.0.0` 并在 dry-run 中可见）。
- 旧 runtime 的 `claudeSha256`：仍被识别并严格校验，行为不变。重新部署且不传 `--claude-sha256` 会删除旧哈希并写最低版本，避免自动更新后启动失败；需要继续严格哈希的部署显式传 `--claude-sha256 <64位小写hex>`。
- 签名策略无需额外字段；默认启用，要求签名主体精确 `CN="Anthropic, PBC"` 且文件版本 ≥ `claudeMinVersion`。
- `--claude-path` 现在也接受 `.ps1`；dry-run 显示最终包内 `claudePath`。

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

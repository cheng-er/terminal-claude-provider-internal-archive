# M6-DS5 默认协议修复报告

状态：DONE_WITH_CONCERNS（返工 3 的 I2 已关闭，N1/N2 已修；ENOENT 产品路径风险待主会话裁定，见 §10；未覆盖边界见 §7）
工作树：`C:/Users/程环宇/.paseo/worktrees/1qvms7fx/terminal-native-ds3b2-https-e2e-1112`
初始 HEAD：`0f0a47f`（clean）
提交：DS5a `bf3732e`；DS5b 为本报告所在提交（最终 HEAD 见 git log）
产品改动：`stage/terminal-chat/native-mcp-transport.mjs`、`stage/terminal-chat/native-mcp-private-config.mjs`；未改 registry-tls、HTTPS listener、launcher、coordinator.mjs、managed-bridge、managed-owner、takeover-worker。`git diff --stat 0f0a47f -- stage` 仅上述两个产品文件。

环境：系统 Node `v26.13.0`；固定 Node24 `D:/CCSwitch/paseo-qq/work/reviews/sol-feishu-baseline/runtime/node-v24.22.2-win-x64/node.exe`（`v24.22.2`）；隔离 daemon `0.16.0-beta.2`；**返工 1 重跑时当前安装的原 Claude 为 `2.1.323 (Claude Code)`，SHA256 `5064e6e0…3fd13`**（DS5 原提交期间该文件曾自动更新；2.1.322/`345996…` 只属于 run1）。原 Claude 只在 B 方法白名单环境跑 `mcp list`，无真实凭据、不调模型。

## 1. 修复

### 1.1 DS5a：server/discover 不转发不支持的协议头

`native-mcp-transport.mjs:95` 改为：仅当 `metadata.rpcMethod!=='server/discover'` 时转发客户端的 `mcp-protocol-version`。其它方法照旧。未改 run-guard unknown 语义；4xx 仍按 unknown。

证据：

- 对 `0f0a47f` 红：`DS5a/red-t1-0f0a47f.log`，产品返回 `400 Bad Request: Unsupported protocol version: 2026-07-28`。
- 修复后绿：`DS5a/green-t1.log`，`server/discover` 返回上游 `200 -32601`，receipt complete；随后 initialize/tools/list 200。
- 变异（去掉 discover 判断）：`DS5a/mut-no-discover-strip.log`，T1 再次红（400 !== 200）。
- 测试：`tests/m6-mcp-ds5-discover.test.mjs`（T1）；fixture 增加 `discoverMode:'real-daemon'` 与 `upstreamRequests()`。

### 1.2 DS5b：准入成本缓存

`native-mcp-private-config.mjs:125-148` 新增进程内 ACL/所有权证明缓存：

- 缓存键包含：规范化路径、`dev/ino/size/mtimeMs/ctimeMs`、当前 `coordinator.lock` 的 `pid/token`、formal generation、文件名集合与 exact 标记。
- 命中时只复用 ACL 证明（sid/rootSddl/folderSddl/文件 sddl）；**每次仍重新读取记录/config/CA 内容并复核记录 owner、config sha、bearer/route、CA sha、TLS 有效期、upstream 内容、receipt begin/settle**。
- 读取前后各取一次文件身份；任一变化或 stat/read 失败 → 退回完整 `windowsAcl`。
- 缓存只在 store 实例内存（每 coordinator 一个），不落盘、不跨进程；最多 128 项。
- 未改 run-guard；未合并 `getRunSnapshot` 调用，靠缓存命中把重复 verify 降到毫秒级。

## 2. 耗时归属（修前）

修前 `windowsAcl` 每次都是独立 PowerShell `-EncodedCommand`，读/验 root、folder、record/config/CA 的 ACL。`native-run-guard.mjs:179-186` 的 `begin` 调用：
1. `getRunSnapshot` → `store.locked.verifyRunConfig` → `readRecord` + `read`（5 次 ACL/文件操作中的前 2 次）；
2. `getUpstreamSnapshot` → `readUpstreamSnapshot`（1 次）；
3. 再次 `getRunSnapshot`（2 次）。
即每条转发请求 5 次 PowerShell ACL 读；第 2 次 `getRunSnapshot` 是必需的 generation 复核。GET 也在 `native-mcp-transport.mjs:88` 先 `adapter.begin`，到 `:93` 才回 405，因此也付同样成本。

修前实测（DS4/DS5 基线，系统 Node）：

| 项 | 实测 |
|---|---|
| `store.verifyRunConfig`（独立） | 975 / 988 / 985 ms |
| `store.readRunAuth`（独立） | 1004 / 992 / 977 ms |
| `store.readUpstreamSnapshot`（独立） | 636 / 654 / 644 ms |
| 产品 HTTPS route p50 / p95（20 次，warm 后） | 2632.13 / 2673.46 ms |
| 上游直接 MCP `initialize` / `tools/list` | 16.2 / 14.7 ms |

修前证据：`DS5b/timing/store-timing.json`、`DS5b/timing/upstream-product.json`、`DS5b/timing/red-0f0a47f.log`。

## 3. T3 修后计时

同一 warm HTTPS route，20 次 tools/list（先 warm 一次）：

| 环境 | p50 | p95 | 单次 `verifyRunConfig`（缓存命中） | 单次 `readUpstreamSnapshot`（缓存命中） |
|---|---|---|---|---|
| 系统 Node v26.13.0 | 40.52 ms | **53.78 ms** | 5.97 ms | 2.78 ms |
| 固定 Node24 v24.22.2 | 48.20 ms | **63.29 ms** | 5.14 ms | 3.04 ms |

目标 p95 ≤ 300ms，两个环境均通过。修后证据：`DS5b/timing/green-new-suites-system.log`、`green-new-suites-node24.log`。首次请求/换 generation/lock 后仍执行完整 ACL 校验（冷路径；T2b 实测 `verifyRunConfig` 约 648–654ms）。

## 4. 测试（先红后绿）

### T1（discover 去头）

| 阶段 | 结果 |
|---|---|
| `0f0a47f` | 红：`400 Unsupported protocol version`；`DS5a/red-t1-0f0a47f.log` |
| DS5a 修复后 | 绿 1/1；discover 200 -32601、receipt complete；initialize/tools 200；`DS5a/green-t1.log` |
| 变异去 discover 去头 | 红 1/1；`DS5a/mut-no-discover-strip.log` |

T1 还断言 discover 上游请求的 `mcp-protocol-version` 为空，initialize 上游仍收到 `2025-11-25`。

### T2（缓存正确性，全部通过）

| 用例 | 结果 |
|---|---|
| T2a 缓存命中后撤销 run | 下一请求 503，通过 |
| T2b 缓存命中后替换 lock token | 下一请求 503，且直接 `verifyRunConfig` 走完整重验约 648–678ms（阈值 ≥300ms） |
| T2c 替换 config 文件身份（内容损坏） | 下一请求 503；恢复原文件后 200 |
| T2d 仅改 ACL（`icacls /grant *S-1-1-0:(R)`） | 实测 ctime 变化 → 身份 miss → 完整重验 → 503；具体数值见 `green-new-suites-system.log` |

T2 变异：

- 缓存键去掉 lock → T2b 红（`fullVerifyMs` 未 ≥300ms）；`DS5b/timing/mut-cache-no-lock.log`。
- 缓存键去掉身份 → T2d 红（ACL 改后仍 200）；`DS5b/timing/mut-cache-no-identity.log`。
- 两个变异文件均已恢复，`node --check` exit 0。

说明：T2c 的内容校验本身每次请求都做，身份缓存只影响 ACL 证明；T2d 证明 ACL 变更会使 ctime 变、从而 miss。若某文件系统/ACL 写入不改变 ctime，则属于同 SID 边界，不能声称已覆盖；本次实测 ctime 会变。

### T3（性能）

- 修前：p95 2673.46ms（`red-0f0a47f.log`）→ 红。
- 修后系统 Node：p95 53.78ms；Node24：p95 63.29ms → 绿。
- 新 suite 两个环境各 6/6 通过（T1 + T2a–d + T3）。

## 5. 默认设置重跑真实 Claude（3 次）

`tests/m6/https-claude-handshake-probe.mjs` 已去掉 `MCP_PROTOCOL_NEGOTIATION=legacy`、`MCP_TIMEOUT`、`MCP_CONNECT_TIMEOUT_MS`；B 方法其余隔离环境不变。判据增加 `discover` 和 `toolsComplete`（stdout 不含 `tools fetch failed`）。

| 运行 | Claude 版本 / SHA256 | discover | initialize | tools/list | Connected | 无 tools fetch failed | 错误 CA 请求/bearer | 请求数 |
|---|---|---|---|---|---|---|---|---|
| run1 | 2.1.323 / `5064e6e0…3fd13` | 200 | 200 | 200 | true | true | 0 / 0（完整时段） | 5 |
| run2 | 2.1.323 / `5064e6e0…3fd13` | 200 | 200 | 200 | true | true | 0 / 0（完整时段） | 5 |
| run3 | 2.1.323 / `5064e6e0…3fd13` | 200 | 200 | 200 | true | true | 0 / 0（完整时段） | 5 |

三次均使用同一基准哈希（`M6_CLAUDE_BASELINE_SHA256`）且 `shaMatches=true`；错误 CA 的 0 请求按 observer 完整时段计数（`periodRequestCount`），不只按正确 bearer 过滤。

三次 `m1-handshake.json` 均 `passed:true`；实际 stdout 为 `paseo: https://127.0.0.1:<port>/native-mcp/... (HTTP) - ✓ Connected`，无 `tools fetch failed`。证据：`DS5b/M1/run{1,2,3}/`。

## 6. M2/M3 重跑

| 层 | 结果 | 证据 |
|---|---|---|
| M2 launcher/PTY/fakeClaude | 25/25 通过（HTTPS initialize/tools、官方 create/send、父子身份、一次 physical 启动、refresh 保 route/ref/CA、HTTP 404 零 handler、子 env 单 CA） | `DS5b/M2/` |
| M3 takeover | 13/13 通过 | `DS5b/M3/takeover/` |
| M3 preverify | 9/9 通过；`MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH`，零 child、零 receipt | `DS5b/M3/preverify/` |
| M3 coordinator 重启 | 8/8 通过；旧 route `ECONNREFUSED`，新 formal open 恢复；8 receipts | `DS5b/M3/restart/` |
| M3 stop | 6/6 通过；listener/端口关闭、binding 仍 running、4 receipt 未变；unknown=0 | `DS5b/M3/stop/` |
| M3 unavailable | 4/4 通过；`unavailable/EADDRINUSE`、终端 running、无 `--mcp-config`、notice | `DS5b/M3/unavailable/` |

## 7. 回归与未覆盖边界

| 检查 | 结果 |
|---|---|
| HTTPS coordinator 16 | 16/16 exit 0 |
| DS3a coordinator TLS 26 | 26/26 exit 0 |
| DS1b + private12 25 | 25/25 exit 0 |
| 定点六文件 36 | 36/36 exit 0 |
| HTTP19 | 19/19 exit 0 |
| TLS9 | 9/9 exit 0 |
| listener27 | 27/27 exit 0（见下） |
| 新 discover suite | 系统 Node 1/1；Node24 1/1 |
| 新 admission suite | 系统 Node 5/5；Node24 5/5 |

listener27 的 `FIXED_C_SHA256` 原本绑定 `7e27d1c` 的 transport；DS5a 合法改了 transport，故将 `tests/m6-fixed-c-fixture.mjs` 的固定提交/哈希更新为 DS5a `bf3732e` / `aa1868…b8180`，listener27 复跑 27/27。此改动是测试 pin，不是 listener 产品改动。

未覆盖边界：

- 缓存只缓存 ACL/所有权证明；内容仍逐次读取/hash。若文件内容与身份（路径/dev/ino/size/mtime/ctime）全部相同而 ACL 改变且 ctime 不变，属同 SID 未保证边界；本次 `icacls` 实测 ctime 变化，故未观察到该情形。
- 缓存键含 coordinator lock pid/token 与 formal generation；lock/generation 变化会 miss 并完整重验；撤销/锁替换/新 generation 的生效时机未变晚（T2a/T2b/T2c、DS3b-1 G7/G8 均绿）。
- 缓存不跨进程；launcher/short-lived store 不共享。
- 未验证真实模型/UI、Electron 内置 Node 24.20、长时间/并发压力、证书过期与轮换、旧会话迁移；与 DS3b-2 报告一致。
- `fixed-c` pin 更新意味着 listener 的“固定 C 字节”现在指向 DS5a 的 transport；若后续再改 transport，仍须同步更新该 pin 并重跑 listener27。

## 8. 证据

- `artifacts/m6-https-e2e/DS5a/`：T1 红/绿/变异。
- `artifacts/m6-https-e2e/DS5b/M1/run{1,2,3}`：三次默认 Claude 握手、observer、run/start/stop/resources。
- `DS5b/M2`、`DS5b/M3/*`：重跑证据。
- `DS5b/tests/`：新 suite 与全部回归日志。
- `DS5b/timing/`：修前 store/上游数据、修前 p95、修后系统/Node24 p95、T2 变异日志。

清理：本段所有隔离 run 均经 `stop-https.ps1` 按 `resources.json` 结束；工作树 clean，不监听禁用端口，真实 Paseo 16868 未动。

## 9. 返工 1（验收 I1/I2/I3）

### I1：ACL 证明与实际读取身份绑定

`native-mcp-private-config.mjs:125-160` 重写缓存断言：

- 缓存值保存 `ids`（root/folder/每个文件的规范化路径+dev/ino/size/mtime/ctime）。
- 命中：读取前当前 ids 必须与缓存 ids 完全一致；每个文件读取前身份必须等于当前 ids 对应项，读取后再次相等；root/folder 读取后重核；lock 重核；任一不符走完整校验。
- miss：完整 `windowsAcl` 前取 before ids，校验并读取后取 after ids；before≠after 或 lock 变化则拒绝本次（`MCP_PRIVATE_ACL_FAILED`），不写缓存。after 取样后的窗口与未缓存版本相同，属已声明同 SID 边界。
- 内容/owner/config SHA/bearer/route/CA/upstream/receipt 仍每请求核对。

测试：`tests/m6-mcp-ds5-admission.test.mjs` 新增 T2e（命中路径 key 取样后改 ACL）和 T2f（miss 填充时完整校验后、after 取样前改 ACL）。对 `ee4281a`：T2e `accepted=true` 红；T2f `triggered=false` 红；返工后两条均 `MCP_PRIVATE_ACL_FAILED` 通过。证据 `DS5-rework1/red-i1-ee4281a.log`、`green-new-suites-system.log`。

### I2：stop 只从已核验资源扩展

`tests/m6/stop-https.ps1:13-49` 重写：

- 先按 `resources.json` 逐条核对当前 `CreationDate` 与 `CommandLine`；只有完全一致者进入 `trusted`。
- 只从 `trusted` 根向下扩展；子进程创建时间不得早于父记录；不再按命令行子串补入，也不再把未核验旧 PID 加入 owned。
- `untrustedCandidates` 只记录在 `stop.json`，不授予结束权限。
- 结束只针对 `trusted` + 已扩展子树的 `killRecords`，逐个再次核对身份；未知/身份变化只跳过。
- 为记录启动后出现的 terminal-worker/coordinator/launcher/fakeClaude，`start-https.ps1` 启动 `record-https-processes.ps1`，把当前 run 根命令行对应的进程身份写入 `resources.json`（记录的是当前身份，不沿用历史 PID）；stop 仍只信任 resources。
- 新增 `tests/m6/stop-https-simulation.ps1`：PID 复用无关父/子不被结束；正常资源树完整结束。对 `ee4281a` 红（killed `100002`，`Owned processes remain: 100001`）；修复后 `pid-reuse-unrelated` killed=`{}`、`normal-owned-tree` killed=`{100001,100002}`，exit 0。证据 `red-i2-ee4281a.log`、`green-i2.log`。
- 真实 M1 run 复验 stop：leftoverPorts=0、leftoverProcs=0。

### I3：默认 Claude 版本/哈希与 wrapper

- 探针路径改为 `start.json.claudeRealPath`（`start-https.ps1` 新增 `-ClaudePath`），不再写死；`run-https-probe.ps1` 新增 `-ResultFile` 并读取 probe 写入的 `M6_PROBE_EXIT_FILE` 真实退出码；结果文件缺失即失败。
- 探针每次启动读取 `claude.exe --version` 与 SHA256；`M6_CLAUDE_BASELINE_SHA256`/`M6_CLAUDE_BASELINE_VERSION` 为必填基准，哈希/版本不符立即失败；总判据加入 `shaMatches`/`versionMatches`。
- 本机当前 Claude：`2.1.323 (Claude Code)`，SHA256 `5064e6e0572dca86257363ca04d48653eef20ef27f1bd04b504ed7199ed3fd13`。返工三次均使用该基准：run1/2/3 全 `passed:true`，discover/initialize/tools 200、Connected、无 tools fetch failed；错误 CA `periodRequestCount=0`、bearer=0。
- wrapper 负例：无基准时 probe 退出文件写 1，wrapper `-ResultFile` 缺失检查 exit 1（`DS5-rework1/wrapper-missing-result.log`）；基准哈希错误时 probe 在读取路径后立即失败，wrapper exit 1 且不生成 m1-handshake（`DS5-rework1/wrapper-bad-baseline.log`）。不再用 wrapper 0 判绿。
- 更正：DS5 原提交 run1 为 2.1.322/`345996…`，run2/3 已自动更新为 2.1.323/`5064…`；“2.1.322 三连”不成立。实际三连为 2.1.323/`5064…`。部署风险：Claude 自动更新会使 runtime 固定 `claudeSha256` 失效，launcher 会拒绝启动；需在部署/升级时重算或显式固定版本。

### 返工 1 验证

- 新 suite：系统 Node 8/8、Node24 8/8（T1+T2a–f+T3）。
- 修后 warm HTTPS 准入：系统 p95 `63.08ms`（verify 12.28ms、upstream 5.54ms）；Node24 p95 `65.17ms`（verify 8.91ms、upstream 5.21ms）。
- 回归：HTTPS16 16/16、DS3a 26/26、DS1b+private12 25/25、定点六文件 36/36、HTTP19 19/19、TLS9 9/9、listener27 27/27。
- 证据目录：`artifacts/m6-https-e2e/DS5-rework1/`（红/绿/变异、M1 run1–3、wrapper 负例、回归日志）。

## 10. 返工 2（I2/N1/N2 与 ENOENT 调查）

基线 `fd0f0385`；本轮只改测试工具，产品未改。

### I2：recorder 只从身份核验的根追子树

`record-https-processes.ps1` 重写：从 `start.json`/resources 取 daemon 的 PID、CreationDate、CommandLine；每轮先核对当前 daemon 身份，身份不符（PID 复用）立即停止并退出；只从该根 BFS 追踪子进程，子创建时间不得早于父；只登记允许的测试可执行名（Paseo/node/conhost/esbuild/cmd），不再按任意路径子串登记。**返工 3 更正：上一轮“terminal-worker 例外”已删除；脱离子树的 terminal-worker 改由官方 `shutdownServer` 结束，recorder 不再凭任何命令行片段授予资源身份。** stop 仍只信任 resources 并逐条核对身份。

新增 `tests/m6/recorder-to-stop-simulation.ps1`（整链 recorder→resources→stop）：对 fd0f038 红，editor 被 recorder 登记并被 stop 结束（`killed={300099,300001}`）；修复后 `unrelated-editor` 只结束 daemon、`normal-subtree` 结束 `{300001,300002,300003}`、`daemon-pid-reuse` killed=`{}`，editor 从不登记/结束，exit 0。`stop-https-simulation.ps1` 仍绿。真实 M1 三次 stop 后 leftoverPorts=0、leftoverProcs=0。证据 `DS5-rework2/red-i2-recorder-fd0f038.log`、`green-i2-recorder.log`、`recorder-to-stop-result.json`。

### N1：wrapper 旧结果/退出码

`run-https-probe.ps1` 每轮生成 nonce 并写入 `M6_PROBE_NONCE`/`M6_PROBE_RESULT_FILE`；运行前删除旧结果、旧 probe-exit、旧 `.exit.txt`；结果 JSON 必须带同一 nonce；`-ResultFile` 时 probe 退出文件缺失/无效/非零即失败。M1 探针把 nonce 写回 `m1-handshake.json`。

新增 `tests/m6/wrapper-negative-simulation.ps1`：stale result + `process.exit(7)`、错误 nonce 两例。对 fd0f038 两例 wrapper 均 0（红）；修复后均非零（1），exit7 不写 exit hook 也不会被吞。证据 `DS5-rework2/red-n1-wrapper-fd0f038.log`、`green-n1-wrapper.log`、`wrapper-negative-result.json`。M1 三次结果各带唯一 nonce。

### N2：版本基准必填

`https-claude-handshake-probe.mjs` 现在要求 `M6_CLAUDE_BASELINE_VERSION` 为非空字符串，缺省立即 `M6_CLAUDE_VERSION_BASELINE_REQUIRED`；与 SHA 一样不再可选。负例：只给 SHA、不给版本，wrapper 非零且无结果文件（`DS5-rework2/n2-missing-version.log`）。

### ENOENT 调查

- `bin/claude.exe` 是 **hardlink**，目标为 `claude-code/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe`；两者同 size/hash（`5064e6e0…3fd13`），`fsutil hardlink list` 列出两条路径。证据 `DS5-rework2/enoent-investigation.txt`。
- 验收方 1/6 的 ENOENT 发生在 Electron 内置 Node 读取 `bin/claude.exe`；最合理是 Claude 自动更新期间 npm 删除/替换 `bin` 这条硬链接，目标平台文件仍在。探针改用目标路径后 3/3 正常；探针也会从 `bin` 自动解析该目标。
- 产品 launcher：M1 实测 `managed-launcher.mjs` 由 **`node.exe`**（系统 Node）启动，不是 Paseo/Electron Node；它在 `managed-launcher.mjs:20` 调 `verifyLaunchProgram`，后者用 `fs.realpathSync.native` + `fs.readFileSync`（`native-mcp-launch-trust.mjs:91-99`）。因此验收方的 Electron ENOENT **不是**产品 launcher 的同路径复现。但 `deployment.mjs:18` 默认把 `--claude-path` 解析到 `bin/claude.exe` 硬链接，若启动恰好撞上更新器替换该路径，任何 Node 仍可能 ENOENT；未观察到产品侧失败。建议部署/启动侧解析到目标平台路径或对 `MCP_LAUNCH_PROGRAM_INVALID` 做一次重试；本轮不改产品。

### 返工 2 验证

- 默认原 Claude 3 次：当前安装 `2.1.323`，目标路径 SHA256 `5064e6e0…3fd13`，三次同哈希；discover/initialize/tools 200、Connected、无 tools fetch failed；错误 CA 完整时段 0 请求、0 bearer；stop 后 0 端口/0 进程。证据 `DS5-rework2/M1/run1..3`。
- 新 suite 系统 Node 8/8、Node24 8/8；HTTPS16 16/16。
- 产品未改；`git diff fd0f038 HEAD -- stage` 应为空。证据目录 `artifacts/m6-https-e2e/DS5-rework2/`。

## 11. 返工 3（I2 最后一轮）

基线 `a1c9ae4`；只改测试工具，产品未改。

### 删除 terminal-worker 命令行例外，改用官方停止

`record-https-processes.ps1` 已删除扫描全部进程、按 `Paseo.exe`+`--paseo-terminal-worker`+home 登记的第二段逻辑。recorder 现在只从身份核验的 daemon 根 BFS 登记子树；根身份缺失/不符即退出，不再从命令行取得任何资源身份。`start-https.ps1` 的初始 `Record-Tree` 也加执行名过滤（Paseo/node/conhost/esbuild/cmd），避免把用户已有的 Taskmgr 等无关后代写进资源；该问题在返工 3 的 M2 首次 stop 实测暴露，已修并重跑。

脱离子树的 terminal-worker 采用 **A：隔离 daemon 官方停止流程**。新增 `tests/m6/shutdown-https-daemon.mjs`，通过 `DaemonClient.shutdownServer()` 请求 daemon 自行关闭；`stop-https.ps1` 在结束资源前调用它（`logs/official-stop.log`），由 Paseo 自己结束 terminal-worker/launcher/fakeClaude。实测 `stop.json.officialShutdown.status=ok`，M1/M2/M3 stop 后均 0 端口、0 进程。

stop 收尾新增只读残留扫描：命令行含本次 run 根且不在资源中的进程写入 `stop.json.residuals`，不结束；存在残留或监听时 stop 非零退出。

### 测试

- `recorder-to-stop-simulation.ps1` 并入 reviewer 两个伪装 worker 负例（`unrelated-worker-flags`、`unrelated-worker-suffix`）及残留负例：
  - 对 `a1c9ae4` 红：伪装 worker 被 recorder 登记并结束；editor 被结束且 stop 0。
  - 修复后 5/5：伪装 worker 不登记、不结束，stop 非零、`residuals` 列出 `300099`；`residual-command-line` 同样只报告不结束；`normal-subtree` 完整结束；`daemon-pid-reuse` 不登记、不结束、不误报残留。证据 `DS5-rework3/red-i2-a1c9ae4.log`、`green-i2-recorder.log`。
- `stop-https-simulation.ps1`、`wrapper-negative-simulation.ps1` 保持绿。
- 真实 run：M1 正常 CA+错误 CA 1 次、M2 1 次、M3 stop 1 次；均经新 stop 的官方 shutdown 收尾，`officialShutdown.status=ok`，0 残留端口/0 残留进程。证据 `DS5-rework3/M1`、`M2`、`M3-stop`。
- 新 suite：Node24 8/8；系统 Node 首次受负载影响 T3 p95 592.67ms（单次红，fail 未隐藏），重跑 8/8、p95 64.35ms；HTTPS16 16/16。日志 `new-suites-system.log`、`new-suites-system-retry.log`、`new-suites-node24.log`、`https16.log`。
- 产品未改；`git diff a1c9ae4 HEAD -- stage` 为空。证据目录 `artifacts/m6-https-e2e/DS5-rework3/`。

## 12. 返工 4（R1/R2/R3，只修隔离测试工具）

基线 `411868a`；产品未改。新增共用身份模块 `tests/m6/https-process-identity.ps1`，改写 `start-https.ps1`、`record-https-processes.ps1`、`stop-https.ps1`、`shutdown-https-daemon.mjs`，并把四个验收负例迁入仓库。

### R1 进程身份：一处实现、两处共用

- `https-process-identity.ps1:13` 读 start.json（缺失/空/解析失败 → `START_MANIFEST_INVALID`）；`:28` 要求 PID、CreationDate、CommandLine 均有值，否则 `ROOT_IDENTITY_MISSING`；`:39` 三项完全一致才通过；`:48` 只从核验根 BFS，子进程 CreationDate 早于父进程即不登记且不从它继续扩展。
- `start-https.ps1:102-112` 先写 start.json（原子替换），再调用共用 `Record-Tree -StartFile` 做初始登记，然后启动 recorder 并补 recorderPid。初始根不再只凭 PID。
- `record-https-processes.ps1:9-14` 每轮先读 start.json、核对 daemonPid，再调用同一模块；任一失败抛原因码并非零退出。start.json 不存在时不再 `continue` 空转。
- start.json 增加 `home`；`prepare-https-runtime.mjs:69` 的 run.json 同步写 `home`。两者只用于 R2 目标核对。

### R2 官方关闭：先核目标，核不过就不发

选择在 `shutdown-https-daemon.mjs` 内实现（`https-shutdown-target.mjs` 为纯校验模块）。`shutdown-https-daemon.mjs:42` 在任何 import/连接之前完成 `evaluateShutdownTarget`，`:45-46` 再核对监听者；拒绝时只写 `SHUTDOWN_TARGET_REJECTED:<原因>` 并 exit 2。

- `https-shutdown-target.mjs:12`：start/run 都存在且可解析、root 都等于本次根、`run.daemonUrl===start.daemonUrl`；协议只允许 `ws:`，主机名严格 `127.0.0.1`，端口等于 start.ports.daemon 且不在 16868/18468/19660/19468/19662；start.home 与 run.home 一致且位于本次根内；根身份三字段齐全。
- `https-shutdown-target.mjs:49`：监听端口只能有一个 PID；从监听进程沿父链回溯到 start.json 记录的 daemon 根，要求根 PID/CreationDate/CommandLine 完全一致、每一级父子 PID 连续、子创建时间不早于父、名称在允许集合内。实际架构中监听者是 daemon-worker（根的子孙），因此“本次 daemon”按已核验根树判定，而不是要求监听 PID 等于根 PID。
- 竞态边界：校验完成到 `shutdownServer()` 发出之间仍有窗口，未消除；以 start/run/端口/home/根树全部通过为前提，未声称把它降为零。

### R3 返回判据

`stop-https.ps1:13-33` 记录 status/reason/detail；`:102` 在残留与端口检查之后，只要官方状态不是 ok 就抛错并非零退出。失败/超时/被 R2 拒绝均如此；`run.json` 缺失或无效记 `failed: RUN_MANIFEST_MISSING/RUN_MANIFEST_INVALID` 并同样非零。本地按 R1 核验资源的清理照旧执行，不改变非零结果。

### 负例：先红后绿

新负例全部用函数替身/无网络 stub，不碰真实进程、不连网络。对 411868a（临时副本 `red-411868a/`）与修后仓库各跑一次：

| 测试 | 411868a（红） | 修后（绿） | 覆盖 |
|---|---|---|---|
| `simulate-missing-root.ps1` | exit 1；4/4 未通过（缺字段登记了 300002；空字段/缺文件/坏文件未按原因码拒绝） | exit 0；4/4 | 缺字段、空字段、start.json 缺失、解析失败 |
| `simulate-initial-record-tree.ps1` | exit 1；2/3 未通过（复用根加入 300099；早于父的 300098/300099 被加入） | exit 0；3/3 | 根 PID 复用、子创建早于父、正常子树 |
| `test-shutdown-target.py` | exit 1；13 个负例全部 exit 0 且调用 stub shutdown | exit 0；14/14 | 16868、另四个禁用端口、非 loopback、localhost、IPv6、协议、端口不一致、home 不一致/越界、监听者非本次 daemon、正例 |
| `simulate-official-failure.ps1` | exit 1；failed/timeout/rejected 均 stop 0 | exit 0；4/4 | failed、timeout、rejected 均非零；ok 正例 0 |

原有用例保持绿：`recorder-to-stop-simulation.ps1` 5/5、`stop-https-simulation.ps1` 2/2、`wrapper-negative-simulation.ps1` 2/2。`review-recorder-spoof.ps1` 不在本仓库，未迁入。

### 变异辨错

| 变异 | 结果 |
|---|---|
| 身份比较接受空值（`accept-empty/`） | `simulate-missing-root` 红：missing-field 登记了 300002、原因码不符；empty-field 原因码不符 |
| 去掉子进程创建时间检查（`remove-child-time/`） | `simulate-initial-record-tree` 红：child-before-parent 加入 300098/300099 |
| 去掉 R2 第 2 条（协议/主机/端口/禁用端口，`remove-r2-condition2/`） | `test-shutdown-target` 红：5 个禁用端口、非 loopback、localhost、IPv6、wss、端口不一致共 10 例失败 |

### 真实 run（默认设置，负例全绿后）

开场 Claude `2.1.323 (Claude Code)`，SHA256 `5064e6e0572dca86257363ca04d48653eef20ef27f1bd04b504ed7199ed3fd13`。未设置 `MCP_PROTOCOL_NEGOTIATION`、`MCP_TIMEOUT`、`MCP_CONNECT_TIMEOUT_MS`；每轮 start→probe→stop。

- M1 `ds5r4-m1-200409`（`-WrongCa`）：normal 5 个请求，discover/initialize/tools 均 200 且 bearer 正确、Claude Connected；错误 CA 完整时段 0 请求、0 bearer、无 Connected；probe exit 0；stop exit 0，official=ok，residuals=0。
- M2 `ds5r4-m2-200457`：探针 25/25；probe exit 0；stop exit 0，official=ok，residuals=0。
- M3 stop `ds5r4-m3stop-200744`：探针 6/6、receipts=4、unknown=0、binding 仍 running；probe exit 0；stop exit 0，official=ok，residuals=0。
- 首次 M3（`ds5r4-m3stop-200634`）在 `nativeRunStatus` 断言处失败（rows 为空），且 `run-https-probe.ps1` 因 Start-Process 的 ExitCode 为空把失败报成 0；重跑改为直接 `Start-Process -Wait` 取真实退出码后通过。首次 M1（`ds5r4-m1-195853`）因当时 R2 要求监听 PID 等于根 PID 被拒（实际监听者是 daemon-worker），补“监听者到已核验根的父链”判定后重跑通过。两次失败 run 的残留进程已按记录身份人工清理，未新增按命令行结束规则。
- 清理复核：所有 `ds5r4-*` run 的端口 0 监听、0 匹配进程；16868 前后监听列表不变。证据 `cleanup-check.json`、`port16868-now.json`。

### 静态与回归

- PowerShell 逐文件 `ScriptBlock.Create` 7/7；改动 mjs `node --check` 4/4；`git -c core.whitespace=cr-at-eol diff --check 411868a` exit 0。
- 新 suite（admission+discover）系统 Node 8/8、固定 Node24 8/8；HTTPS coordinator 16/16。T3 p95 系统 92.19ms、Node24 92.62ms。
- `git diff 411868a HEAD -- stage` 为空。

### 剩余边界

- R2 校验与发送之间的竞态窗口仍在，未消除。
- 监听者判定覆盖“已核验根的任何后代”，因为实际 listener 是 daemon-worker；父链最多 4 跳、逐跳创建时间不早于父、不得断/环，根身份仍按 start.json 三项严格核对。
- `run.json` 缺失/无效 → official `failed: RUN_MANIFEST_MISSING/RUN_MANIFEST_INVALID`，stop 非零（补充轮已按裁定 2 修改）。
- recorder 在官方关闭使 daemon 退出后会以 `ROOT_IDENTITY_MISMATCH` 非零退出；这是 R1 的预期行为，stop 不把 recorder 退出码作为残留判据。
- 未验层沿用前几轮：真实模型/UI、launcher 启动原 Claude 完整会话、Electron 全产品链、长时并发、证书轮换、旧会话迁移。

证据目录：`artifacts/m6-https-e2e/DS5-rework4/`（红/绿/变异/真实 run 日志、cleanup-check、syntax）。

### 12.1 补充（裁定落地与预检修复）

基线 `f106ae8`；产品未改。

**裁定 1：监听者父链**。新增 `https-process-identity.ps1` 的 `Test-M6ListenerChain`，helper 的 PowerShell 调用端点只调用该函数；条件：从监听 PID 沿 ParentProcessId 回溯到 start.json 记录的根，最多 4 跳，逐跳子 CreationDate 不早于父，父 PID 为 0（到顶仍未遇根）→ `LISTENER_NOT_DAEMON`，父不存在 → `LISTENER_CHAIN_BROKEN`，重复 PID → `LISTENER_CHAIN_CYCLE`，超跳数 → `LISTENER_CHAIN_TOO_DEEP`，根三项不符 → `LISTENER_IDENTITY_MISMATCH`。新增 `simulate-listener-chain.ps1` 7/7（正常链、时间倒置、断链、环、超深、根身份不符、监听者缺失）；对 f106ae8 因函数不存在 exit 1（红）。`test-shutdown-target.py` 的“监听者非本次 daemon”仍 exit 2 且不调用 stub；该 case 接受 LISTENER_* 原因码（宿主父链随环境不同）。

**裁定 2：删除 skipped**。`stop-https.ps1` 的 official 初值改为 `failed: RUN_MANIFEST_MISSING`；run.json 缺失或解析失败即为 failed（INVALID），不启动 helper，但 R1 核验过的本地清理照常，最终非零。`stop-https-simulation.ps1` 2/2 改为断言非零 + `RUN_MANIFEST_MISSING` 且仍验证清理；`recorder-to-stop-simulation.ps1` 5/5 中无残留 case 改断言 official failed 原因；`simulate-official-failure.ps1` 新增 `run-missing`（5/5），对 f106ae8 该 case exit 0/skipped（红），修后 exit 1/failed RUN_MANIFEST_MISSING。

**预检：probe 退出码**。`run-https-probe.ps1:27-36` 仅在退出码文件有效或进程 ExitCode 为整数时继续；两者都拿不到 → 抛 `PROBE_EXIT_UNKNOWN`，不再 `exit $null`。`wrapper-negative-simulation.ps1` 新增替身 case（Start-Process 替身 ExitCode=$null、不写退出码文件、不传 ResultFile）3/3；对 f106ae8 该 case exit 0（红），修后 exit 1。为让 M1/M2/M3 各探针经 wrapper 仍有有效退出码，给 `native-mcp-probe/stop/takeover/preverify/coordinator-restart/unavailable` 六个 mjs 增加 `M6_PROBE_EXIT_FILE` 退出钩子。

**重跑（均经 `run-https-probe.ps1` 包装）**：
- M1 `ds5r4b-m1f-203331`（`-WrongCa`，最终代码）：probe exit 0，normal 5 请求、错误 CA 0 请求/0 bearer；stop exit 0，official=ok，residuals=0（前一版 `ds5r4b-m1-202652` 同样通过）。
- M3 stop `ds5r4b-m3stop-202859`：probe exit 0、6/6、receipts=4、unknown=0；stop exit 0，official=ok，residuals=0。
- 首次 M3 `ds5r4b-m3stop-202738`：probe exit 0，official=ok，但 stop 在 residual 扫描发现 terminal-worker/launcher/fakeClaude 尚未退完（44552/6048/42868），按 R3 非零；已在 stop 的 official=ok 后加最多 15s 等 daemon 根退出再本地清理，重跑通过。该等待不结束任何未授权进程，残留仍只报告。

**人工清理清单**（仅按 CommandLine 含对应 run 根且重新核对 PID 后 `Stop-Process -Id <pid> -Force`；未结束 run 根之外进程，未结束/探测 16868 上的进程）：
- run `ds5r4-m1-195853`：43600 node.exe（2026-11-13T03:59:15.8957940Z，fake-claude.mjs，已结束）；28952 Paseo.exe（03:59:00.4876220Z，terminal-worker，已结束）；3900 node.exe（03:59:14.6886010Z，managed-launcher，检查时已自行退出，未执行 Stop-Process）。
- run `ds5r4b-m3stop-202738`：42868 node.exe（04:28:00.1424440Z，fake-claude.mjs，已结束）；44552 Paseo.exe（04:27:45.1523990Z，terminal-worker，已结束）；6048 node.exe（04:27:58.9108450Z，managed-launcher，检查时已自行退出）。
- 清理后复核：两个根 0 匹配进程、0 监听；`ds5r4b-*` 全部 0 监听/0 进程；16868 监听列表仍为 3 条。

**检查**：PS 语法 8/8、改动 mjs `node --check` 8/8；`git -c core.whitespace=cr-at-eol diff --check f106ae8 HEAD` exit 0；`git diff 411868a HEAD -- stage` 0 bytes；新 suite 系统 Node 8/8、Node24 8/8；HTTPS16 16/16。证据 `artifacts/m6-https-e2e/DS5-rework4b/`。

**补充边界**：父链上限 4 跳是固定值，较长但合法的链会被拒（当前实际链 3 节点）；official=ok 后等 daemon 根最多 15s，不保证所有子进程在窗口内退完；probe 契约只接受整数退出码，非整数/空值一律 `PROBE_EXIT_UNKNOWN`。

### 12.2 N4（ExitCode 类型判定收口）

基线 `c10952c`；只改 `tests/m6/run-https-probe.ps1` 与 `tests/m6/wrapper-negative-simulation.ps1`，无 mjs 改动，未跑真实 start/stop。

- 旧行为：`$probe.ExitCode` 只判非 null，随后 `[int]$rawExit`，`0.4`、`$false`、`'0'` 均变成 0；无退出码文件/ResultFile 时 wrapper 假绿。
- 现行为（`run-https-probe.ps1:27-44`）：ExitCode 必须是 `sbyte/byte/int16/uint16/int32/uint32/int64/uint64` 之一且在 Int32 范围内才采用；`$null`、小数、布尔、字符串（空白或数字）一律无效 → `PROBE_EXIT_UNKNOWN`。退出码文件仍先过 `^\d+$`，再用 `[bigint]` 解析并核 Int32 范围；超范围同样 `PROBE_EXIT_UNKNOWN`，不静默截断。判定用 `-is` 与数值比较，不用 `-as [int]`/`[int]` 强转或 try/catch 吞异常。
- `wrapper-negative-simulation.ps1` 由“exit-unknown”扩展为 10 例：原 3 例（stale-exit7、nonce-mismatch、exit-unknown）+ 新增 fraction(0.4)、boolean(`$false`)、string-number(`'0'`)、string-blank(`' '`)、file-overflow(99999999999)，对照 int 0→0、int 7→7。修后 10/10，exit 0。
- 对 c10952c 红（`wrapper-negative-red-c10952c.log`，exit 1）：fraction/boolean/string-number 均 exit 0；file-overflow exit 1 但无 `PROBE_EXIT_UNKNOWN`（转换异常），四例均判失败；string-blank 在基线已被 catch 成 unknown，不属本轮回归；对照 0/7 通过。
- 其余模拟：recorder-to-stop 5/5、stop-https 2/2、listener-chain 7/7、official-failure 5/5，均 exit 0。PS 语法 `run-https-probe.ps1`、`wrapper-negative-simulation.ps1` 均通过；`git -c core.whitespace=cr-at-eol diff --check c10952c` exit 0；`git diff 411868a -- stage` 0 bytes。
- 边界：进程 ExitCode 为 `uint32/uint64` 且超过 Int32 max 时按 unknown 拒绝（不截断）；退出码文件负值因 `^\d+$` 仍按 invalid 拒绝；只有实际整数值会被 `exit`。

证据：`artifacts/m6-https-e2e/DS5-rework4c/`。

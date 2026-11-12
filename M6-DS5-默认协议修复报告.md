# M6-DS5 默认协议修复报告

状态：DONE（所有判据通过；未覆盖边界见 §7）
工作树：`C:/Users/程环宇/.paseo/worktrees/1qvms7fx/terminal-native-ds3b2-https-e2e-1112`
初始 HEAD：`0f0a47f`（clean）
提交：DS5a `bf3732e`；DS5b 为本报告所在提交（最终 HEAD 见 git log）
产品改动：`stage/terminal-chat/native-mcp-transport.mjs`、`stage/terminal-chat/native-mcp-private-config.mjs`；未改 registry-tls、HTTPS listener、launcher、coordinator.mjs、managed-bridge、managed-owner、takeover-worker。`git diff --stat 0f0a47f -- stage` 仅上述两个产品文件。

环境：系统 Node `v26.13.0`；固定 Node24 `D:/CCSwitch/paseo-qq/work/reviews/sol-feishu-baseline/runtime/node-v24.22.2-win-x64/node.exe`（`v24.22.2`）；隔离 daemon `0.16.0-beta.2`；原 Claude `2.1.322`（SHA256 `345996b4…beb298`）。原 Claude 只在 B 方法白名单环境跑 `mcp list`，无真实凭据、不调模型。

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

| 运行 | discover | initialize | tools/list | Connected | 无 tools fetch failed | 错误 CA 请求/bearer | 请求数 |
|---|---|---|---|---|---|---|---|
| run1 | 200 | 200 | 200 | true | true | 0 / 0 | 5 |
| run2 | 200 | 200 | 200 | true | true | 0 / 0 | 5 |
| run3 | 200 | 200 | 200 | true | true | 0 / 0 | 5 |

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

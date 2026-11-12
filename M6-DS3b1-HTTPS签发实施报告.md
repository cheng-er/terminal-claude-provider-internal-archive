# M6-DS3b-1 HTTPS 签发实施报告

状态：DONE。基线/父提交 `88dbed9efc3292b80708c69c5a95ef36876c24e0`（DS1b 876a398 + DS3a 15d1d25 集成合并），分支 `terminal-native-ds3a-coordinator-tls-1112`；独立本地提交，未 push、未合其他树、未改历史。

本段只做 coordinator 真正签发 HTTPS run 配置、三处读取期望、签发失败降级与 HTTPS 路由生命周期。DS3b-2 的隔离 runtime 生成、探针改造、真实端到端实测仍属下一段。

## 1. 结论

- `prepareRun` 在 `tls()` 有值时以 listener 实际 origin 签发 HTTPS run：`localUrl=tls.origin+routePath`，`createRunConfig` 带 `{origin,tlsRef,assertRegistryOwner}`；origin 不从 runtime/请求/旧 job 拼接。`tls()` 为空时保留旧 HTTP 分支仅供旧单测。
- `getRunSnapshot` 的 `verifyRunConfig`、`existingRun` 的 `readRunAuth`、`prepareRun` 的 `readRunAuth` 三处全部带 `https:{origin,tlsRef}`；漏任一处即 HTTPS 模式失败（已用三个独立变异证明）。
- `managed-owner.start` 与 takeover 的 `switch`/`prepareLaunch` 两处 prepareRun 失败按 `blockedRunCodes` 降级：记 `mcpAvailability`/notice、清 `nativeMcpLaunchContext`、继续启动/切换；`NATIVE_RUN_SEND_UNRESOLVED`、`NATIVE_RUN_RECEIPT_CORRUPT`、未知错误仍阻断。
- formal open/refresh、pending 许可、unknown 阻断、issuedOpen 单调等门槛未改。
- 已验模块未改：stage 仅 3 个白名单产品文件；DS3a 的 `coordinator.mjs`、`managed-bridge.mjs` 及 registry-tls/listener/transport/run-guard/private-config/launcher/launch-trust/context 等 hash 与 88dbed9 一致。

## 2. 接口与裁定落实

### 2.1 prepareRun / 三处期望

`native-mcp-coordinator.mjs:25-26` 新增 `tlsState()`（只复制 `origin/tlsRef/assertRegistryOwner`）和 `readExpectation(tls)`（只产出 `{https:{origin,tlsRef}}`）。

- `:40` getRunSnapshot：`verifyRunConfig(..., {expectedOwner, ...readExpectation(tlsState()), lease})`。
- `:70` existingRun：`readRunAuth(..., {expectedOwner, ...readExpectation(tlsState()), lease})`。
- `:115-117` prepareRun：`localUrl=tls.origin+routePath`；`createRunConfig({..., localUrl, https:tls, lease})`；`readRunAuth(..., {expectedOwner, ...readExpectation(tls), lease})`。
- `tls()` 为空时走原 HTTP URL/无 https 期望，仅旧 HTTP 单测使用；coordinator 产品路径只在完整 HTTPS runtime 下创建 mcp。

### 2.2 签发失败降级

- `managed-owner.mjs:52` 新增 `mcpDegradable(error)`：`blockedRunCodes` 减去 `NATIVE_RUN_SEND_UNRESOLVED`/`NATIVE_RUN_RECEIPT_CORRUPT`；`acceptMcp` 复用。
- `managed-owner.mjs:325-328` `start` 的 prepareRun 失败：可降级错误则 `delete b.nativeMcpLaunchContext`、`setMcpAvailability`、记 `managed-mcp-unavailable`，继续 buildLaunchSpec/createTerminal；未知/receipt 错误仍抛出，不启动。
- `takeover-worker.mjs:213-218` `switch`、`:267-272` `prepareLaunch` 同样降级：清 binding/spec 的 `nativeMcpLaunchContext`、写 availability、继续 takeover；`prepareLaunch` 的既有 `spec.nativeMcpLaunchContext` 代际不符仍按原 gate 阻断（不降级），避免旧授权被当作签发失败放过。
- 不加 job/context 字段；无 `--mcp-config` 时 managed-launcher 原逻辑不注入，终端照常启动。

### 2.3 不改门槛

formal open/refresh、pending 只获启动许可、unknown 阻断、issuedOpen 单调、ownerAlive/listenerAlive、DS3a 状态文件/终态闩锁均未改。

## 3. 失败模式与测试（G1–G9）

新 suite：`tests/m6-mcp-https-coordinator.test.mjs`（9 tests）；fixture：`tests/m6-mcp-https-coordinator-fixture.mjs`（进程内真实 TLS store/listener + fake upstream + 随机 loopback 端口；不启动真实 daemon/Claude）。

| 组 | 测试（行号） | 覆盖与结果 |
|---|---|---|
| G1 | `G1 prepareRun signs an HTTPS run ...`（:16） | run record `transport:'https'`、origin/tlsRef 与 listener/tls() 一致；config URL=`origin+route`、bearer；独立 `verifyRunConfig` + 真实 TLS 客户端 + 该 run CA 完成 initialize/tools/list；pass |
| G2 | G1 的 getRunSnapshot、G2/G4 的 existingRun、G1 的 prepareRun | 三处 https 期望均生效；三个变异分别使 G1 503、G2 `MCP_PRIVATE_HTTPS_EXPECTED`、G1 `MCP_PRIVATE_HTTPS_EXPECTED` |
| G3 | `G3 HTTP namespace ...`（:54） | 同一 HTTPS bearer 走 HTTP hook 端口 `/native-mcp/...` 404、handler 0 次；旧 HTTP run record + https 期望得 `MCP_PRIVATE_LEGACY_HTTP` |
| G4 | `G2/G4 formal refresh ...`（:38） | 同 physical refresh 保留 runConfig/route/secret/CA，新 openGeneration 生效；旧 formal intent 被拒 |
| G5 | `G5 a pending HTTPS target ...`（:70） | pending prepareRun 后、binding commit 前 route 503；commit+`observeBinding` 后 200 |
| G6 | `G6 an in-flight HTTPS flow ...`（:82） | 在途 HTTPS 请求被 mcp.close/listener.close 结算；receipt complete/unknown；不假报空闲 |
| G7 | `G7 a restarted coordinator ...`（:95） | 同 tlsRef/端口重启后旧 route/bearer 503；新 formal open+prepare 后新 route 200 |
| G8 | `G8 managed-owner start ...`（:109） | blocked prepareRun 降级：createTerminal 调用、无 nativeMcpLaunchContext、mcpAvailability/notice、job 无 nativeMcpRunConfig；receipt/unknown 仍阻断 |
| G8 | `G8 takeover prepareLaunch ...`（:127） | blocked 降级并清 context；receipt/send-unresolved/unknown 仍抛出 |
| G8 | `G8 takeover switch ...`（:142） | blocked prepareRun 降级、binding 无 context、availability 持久化 |
| G9 | 既有 `mcp-admission-period.test.mjs`、`mcp-issued.test.mjs`、`mcp-refresh-cycles.test.mjs` | issued 推进/写失败撤权、unknown 阻断、period 撤权保持；回归 36/36 |

红（88dbed9 初始产品，短路径副本）：新 suite **0 pass / 9 fail**；G1/G2/G3/G5/G6/G7 在 `authFor/readRunAuth` 拿到 `MCP_PRIVATE_LEGACY_HTTP`（旧产品仍签发 HTTP），G8 start/takeover 直接抛 `MCP_UPSTREAM_UNAVAILABLE`。日志 `red-new-suite-on-88dbed9.log`。

变异（自有副本，只改一处，未改实施树）：

| 变异 | 测试 | 结果 | 证据 |
|---|---|---|---|
| 删 getRunSnapshot https 期望 | G1 | 0/1 fail；请求 503 | `mut-no-get-snapshot-https.log` |
| 删 existingRun https 期望 | G2/G4 | 0/1 fail；`MCP_PRIVATE_HTTPS_EXPECTED` | `mut-no-existing-run-https.log` |
| 删 prepareRun readRunAuth https 期望 | G1 | 0/1 fail；`MCP_PRIVATE_HTTPS_EXPECTED` | `mut-no-prepare-run-auth-https.log` |

## 4. 验证

| 项目 | exit/计数/时间 | 证据 |
|---|---|---|
| 新 HTTPS suite / 系统 Node | 0；9 tests / 9 pass / 0 fail / 0 skip / 0 cancel；97.00s | `green-system.log` |
| 新 HTTPS suite / 固定 Node24 | 0；9/9；95.59s | `green-node24.log` |
| DS3a 回归 | 0；26/26；110.10s | `ds3a-regression.log` |
| DS1b 两 suite + private12 | 0；25/25；93.54s（13+12） | `ds1b-private12.log` |
| 定点回归六文件 | 0；36/36；84.30s | `regression-targeted.log` |
| HTTP19 | 0；19/19；3.30s | `http19.log` |
| 语法/空白 | `node --check` 3 产品 + 2 测试文件 exit 0；`git -c core.whitespace=cr-at-eol diff --check` exit 0 | `hashes.json` |

## 5. 改动位置

- `stage/terminal-chat/native-mcp-coordinator.mjs:25-26,40,70,115-117`：tls 读取口、三处 https 期望、HTTPS localUrl/createRunConfig。
- `stage/terminal-chat/managed-owner.mjs:52,60,325-328`：degradable 判定；start prepareRun 降级。
- `stage/terminal-chat/takeover-worker.mjs:204,213-218,223-224,267-272`：switch/prepareLaunch 降级与 context 清理。
- `tests/m6-mcp-https-coordinator.test.mjs`：G1–G9 9 项。
- `tests/m6-mcp-https-coordinator-fixture.mjs`：真实 store/listener/fake upstream 夹具。
- `tests/m6/mcp-coordinator.test.mjs`：删除（旧 HTTP 7 项由新 HTTPS suite 替代）。
- `M6-MCP必要路径验收工具清单.md` §3d：本段命令、前置、超时、清理与旧测试处置。

## 6. 已验模块与白名单

`git diff --name-status 88dbed9 -- stage` 仅：

- `M stage/terminal-chat/managed-owner.mjs`
- `M stage/terminal-chat/native-mcp-coordinator.mjs`
- `M stage/terminal-chat/takeover-worker.mjs`

`hashes.json` 对 74 个 stage `.mjs` 逐一对比 88dbed9；18 个相关已验模块（含 DS3a 的 `coordinator.mjs`、`managed-bridge.mjs`、registry-tls、listener、transport、run-guard、hook-request-target、hook-server、private-config、managed-launcher、launch-trust、context、admission、open、refresh、coordinator-lease、managed-boot、hook-interactions）hash 全部相等。

## 7. 旧测试处置

| 文件 | 处置 |
|---|---|
| `tests/m6/mcp-coordinator.test.mjs` | 删除；旧 HTTP 7 项不再运行，由 `tests/m6-mcp-https-coordinator.test.mjs` 的 G1–G9 替代 |
| `tests/m6/mcp-takeover-recovery.test.mjs` | 保留 legacy 工厂级测试（无 https 期望，8/8），不属于 coordinator 产品路径；本轮回归通过 |
| `tests/m6/mcp-overlap.integrated-ebb9.mjs`、`tests/m6/lifecycle-1596-common.mjs` | 保留历史证据脚本，未改、未运行、不计入 |

## 8. 残余风险与范围外

1. 新 suite 用进程内真实 listener + fake upstream，不启动真实 daemon/Claude；真实端到端、隔离 runtime 生成与探针改造属 DS3b-2。
2. 降级仅覆盖 `blockedRunCodes`（减 receipt/send-unresolved）；`MCP_TLS_*` 等未列入的错误仍按原 gate 阻断，需主会话确认是否扩大。
3. `takeover prepareLaunch` 的既有 `spec.nativeMcpLaunchContext` 代际不符仍阻断，不作为 prepareRun 降级；`switch` 的 `else if` stale context 分支同样保留。
4. G6/G7 为进程内 HTTPS 生命周期；真实 Claude/daemon 的进程级重启与在途结算未实测。
5. 未改用户 CA/env/配置；未触碰禁用端口或历史 PID 30336。
6. 旧 HTTP 测试删除后，历史 0/7 只作证据，不再计入回归；`mcp-takeover-recovery` 等 legacy 测试不证明 HTTPS 产品路径。

## 9. 证据

`artifacts/m6-ds3b1-https-run/`：`green-system.log`、`green-node24.log`、`red-new-suite-on-88dbed9.log`、三个 `mut-*.log`、`ds3a-regression.log`、`ds1b-private12.log`、`regression-targeted.log`、`http19.log`、`hashes.json`、`manifest.json`、`evidence-sha256.json`。

# M6-MCP 必要路径验收工具清单

组合树：`C:/Users/程环宇/.paseo/worktrees/1qvms7fx/terminal-native-ds-mcp-integration-1112`
基线 HEAD：`d283350930c2637d47733d92544f95b6423f10fe`
组合产品 HEAD：`240cf49fc110023b3c45c6a6f1825fc2a3e6988a`
Node：`v26.13.0`
本清单只整理**现存**材料测试、HTTP 边界和 listener 测试的命令与证据，供下一段 HTTPS 接线复用；本段未新建空框架，未把历史未跑项写成通过。

## 0. 本段组合检查（已实跑）

| 检查 | 命令 | 结果 | 证据 |
|---|---|---|---|
| 工作树干净 | `git status --porcelain=v1`（开工前后） | 空 | 本报告 |
| 产品字节 | `Get-FileHash -Algorithm SHA256` 六文件 | 6/6 与任务单期望逐字匹配 | `artifacts/m6-ds-integration-base/verification.json` |
| stage 差异范围 | `git diff --name-status d283350 -- stage` | 仅 A `hook-request-target.mjs`、M `hook-server.mjs`、A `native-mcp-tls-listener.mjs`，共 272 insertions | 同上 |
| 语法 | `node --check` 五项产品 | 5/5 exit 0；`native-mcp-private-config.mjs` 本段未变，只核 SHA | 同上 |
| 空白 | `git -c core.whitespace=cr-at-eol diff --check d283350`；`git diff --check` | 均 exit 0 | 同上 |
| HTTP 19 项 | `node --test --test-timeout=45000 tests/r3/m5-3-http.test.mjs tests/r3/m5-3b-multi.test.mjs tests/m6-http-namespace.test.mjs` | exit 0；tests 19 / pass 19 / fail 0 / cancelled 0 / skipped 0 / duration 3282.0442 ms | `artifacts/m6-ds-integration-base/http-19.log`（首次 ENOENT 环境失败原样保留在 `http-19-attempt1-enoent.log`） |

运行前置：`tests/r3/tmp` 是 `.gitignore` 忽略的运行时父目录，必须存在；本段只在本地创建该目录，未改测试。首次运行为此报 `ENOENT mkdtemp`，不是断言失败。

## 1. 材料测试（DS1a 私密 store / registry TLS）

| 项目 | 精确命令 | 历史结果（已验，不在本段重跑） | 证据 |
|---|---|---|---|
| TLS 九项 | `node --test --test-timeout=45000 tests/m6-mcp-registry-tls.test.mjs` | 9 tests / 9 pass / 0 fail，exit 0 | `artifacts/m6-ds-tls-store/green-new-tests-tap.log`；索引 `evidence-index.md` |
| 私密配置十二项 | `node --test --test-timeout=45000 tests/m6-mcp-private-config.test.mjs` | 12 tests / 12 pass / 0 fail，exit 0 | `artifacts/m6-ds-tls-store/green-private-tap.log` |
| 返工1（末次 owner await 后复核） | `node --test --test-timeout=45000 tests/m6-mcp-registry-tls-rework1.test.mjs` | 8 tests / 8 pass / 0 fail，exit 0（原 TLS 9/9 同轮绿） | `rework1-main-short-tap.log`、`rework1-green-short-tap.log`、`rework1-evidence-index.md` |
| 返工2（keyRoot 生成前拦截） | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-registry-tls-rework2.test.mjs` | 7 tests / 7 pass / 0 fail，exit 0 | `rework2-green-tap.log`、`rework2-r2a.json`、`rework2-command-exits.json` |
| 返工3（不复制含密钥源到 decoy） | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-registry-tls-rework2.test.mjs` | 8 tests / 8 pass / 0 fail，exit 0 | `rework3-green-tap.log`、`rework3-r2b-green.json`、`rework3-command-exits.json` |

边界说明：

- 上述历史证据分别在 `74517c7`、`2620d74`、`303b098` 等固定基线上取得，本组合树未重跑；不能把历史日志当成对 `240cf49` 的新鲜验证。
- DS1a 报告记录 identity 19 项在 Node v26 + 中文空格路径下有 5 个既有失败（基线同样失败），与本路径产品无关；本段按任务单未重跑。
- 材料测试只证明 store/TLS 原语；不证明 coordinator 已接线、证书已安装或原版 Claude 已使用该材料。

## 2. HTTP 边界

| 项目 | 精确命令 | 结果 | 证据 |
|---|---|---|---|
| 原 hook HTTP 基线 | `node --test --test-timeout=45000 tests/r3/m5-3-http.test.mjs tests/r3/m5-3b-multi.test.mjs` | 历史基线 11 pass / 0 fail，exit 0 | `artifacts/m6-ds-http-boundary/baseline-r3-http.log` |
| 新边界测试 | `node --test --test-timeout=45000 tests/m6-http-namespace.test.mjs` | 历史红 1 pass / 7 fail，exit 1；修后 8 pass / 0 fail，exit 0 | `red-new-tests.log`、`green-new-tests.log` |
| 三文件联合（本段已实跑） | `node --test --test-timeout=45000 tests/r3/m5-3-http.test.mjs tests/r3/m5-3b-multi.test.mjs tests/m6-http-namespace.test.mjs` | exit 0；19 pass / 0 fail / 0 skipped / 0 cancelled | `artifacts/m6-ds-integration-base/http-19.log`；历史同轮 `artifacts/m6-ds-http-boundary/final-three-files.log` |
| 旧 HTTP MCP 边界后对照 | `node --test --test-timeout=45000 tests/m6/mcp-coordinator.test.mjs` | 基线 7/7 通过；边界后 0 pass / 7 fail，实际 404 | `baseline-mcp-coordinator.log`、`old-http-mcp-test-after-boundary.log` |

边界说明：

- `hook-request-target.mjs` 只对精确的 `/native-mcp/`、`/native-cli/` 命名空间前缀前置拒绝（400/404），不读 body/Authorization；`/native-mcpish`、`/native-mcp-other` 等 lookalike 不等于被拒绝，仍按原路由规则处理。原 `/terminal-chat/*` 路由与校验保持。
- **旧 HTTP MCP 路径现被切断**：`mcp-coordinator.test.mjs` 的 7 项旧断言按设计得到 404，不能把该失败当成产品回归，也不能据此宣称原 MCP 可用。本段按任务单未重跑旧 7 项。
- HTTP 边界只覆盖 hook HTTP 入口；不覆盖 HTTPS listener、coordinator 转发或真实 MCP 业务。

## 3. HTTPS listener

| 项目 | 精确命令 | 历史结果（已验，不在本段重跑） | 证据 |
|---|---|---|---|
| listener 正式 suite | `node --test --test-timeout=45000 tests/m6-mcp-tls-listener.test.mjs` | 27 tests / 27 pass / 0 fail / 0 skip / 0 cancel，exit 0 | `artifacts/m6-ds-https-listener/rework1-green-suite.log` |
| listener 返工1定点探针 | `node --test --test-timeout=45000 tests/m6-mcp-tls-listener-rework1-probe.mjs` | 11 tests / 11 pass / 0 fail，exit 0 | `artifacts/m6-ds-https-listener/rework1-green-probe.log`、`rework1-facts-v26.13.0.json` |
| Electron 生命周期定点 | Node v24.20.0 / Electron 44.2.0 下运行同探针 | 6 tests / 6 pass，exit 0 | `rework1-electron-lifecycle.log`、`rework1-facts-v24.20.0.json` |

边界说明：

- listener 测试使用 `127.0.0.1:0` 随机 loopback 端口，不绑定固定端口；测试只启动自有 HTTPS server，不启动 daemon、真实 Claude 或真实 MCP。
- 已验范围是 listener 主机本身：TLS 下限、错 CA/SAN、Host/Origin/forwarded/路径/方法/body、EADDRINUSE、close gate、keepalive 503、真实 C settlement、server error、物理 close。尚未接入 coordinator 的启动/路由。

## 3b. DS1b HTTPS run 配置与 launcher 启动信任

前置：系统 Node `v26.13.0`；已验 pinned OpenSSL；受保护短根 `.m6tls`（`M6_TLS_SHORT_ROOT=1`）或自有 `artifacts/m6-ds-tls-store/run-*`；不启动 daemon/真实 Claude/模型/监听端口。测试 fixture 只清理自己的 `runRoot`，新证据只写 `artifacts/m6-ds-https-run/`。

| 项目 | 精确命令 | 结果 | 证据 |
|---|---|---|---|
| 新两 suite 红（HEAD 产品） | `node --test --test-timeout=45000 tests/m6-mcp-https-run.test.mjs`；`node --test --test-timeout=45000 tests/m6-mcp-https-launch.test.mjs` | 分别 4/4 fail、5/5 fail；exit 1 | `artifacts/m6-ds-https-run/run-red.log`、`launch-red.log` |
| 新两 suite 绿（联合） | `node --test --test-timeout=45000 tests/m6-mcp-https-run.test.mjs tests/m6-mcp-https-launch.test.mjs` | 9 tests / 9 pass / 0 fail / 0 skip / 0 cancel；exit 0；69.39s | `artifacts/m6-ds-https-run/final-green.log` |
| 旧 private12 回归 | `node --test --test-timeout=45000 tests/m6-mcp-private-config.test.mjs` | 12 tests / 12 pass / 0 fail；exit 0；36.75s | `artifacts/m6-ds-https-run/private12-green.log` |

层级：只覆盖 run 记录/公开 CA 副本、verify/readAuth/revoke、原 launcher 的 program/hash/CA env 与末次 context 复核；不覆盖 coordinator 启动 listener、真实 Claude、业务 MCP 或部署。每 test 45s，单次运行外控 240s；失败注入仅在本 fixture 内替换 `fs.readFileSync` 并在 finally 还原，产品无测试故障开关。

## 3c. DS3a coordinator TLS 接线（本段新增）

前置：系统 Node `v26.13.0` 与固定 Node24 `D:/CCSwitch/paseo-qq/work/reviews/sol-feishu-baseline/runtime/node-v24.22.2-win-x64/node.exe`（SHA256 `1c331340fa6cac5e4294725959070a143fa0507195a78ad77eed7943f719aac9`）；pinned OpenSSL `C:/Program Files/Git/usr/bin/openssl.exe`（SHA256 `063e62dcc027fc5dbb1343de631f02a9291f8b1df0b4e37012e49a03d525aad4`）；Windows 当前用户。不启动真实 daemon/Claude/模型；不占用 `16868/18468/19660/19468/19662`；coordinator 的 daemon 连接由测试 fake SDK preload 提供；监听端口由测试用 `net.listen(0)` 临时分配；不读写真实 runtime、用户 CA、环境变量。

**长路径前置（返工 1 起必须）**：本 suite 的 TLS fixture 在长路径下会因 OpenSSL `File name too long` 失败。所有新 suite 命令都必须在测试子进程环境设 `M6_TLS_SHORT_ROOT=1`（短根为 cwd 下 `.m6tls`）；该变量只传给本次测试子进程，不改用户环境。命令示例：`M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs`。

| 项目 | 精确命令（cwd 树根） | 结果 | 证据 |
|---|---|---|---|
| 新 suite 红（aefdda4 原产品） | 在 aefdda4 的短路径副本中 `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 --test-name-pattern='F1 coordinator|F2 an incomplete|F3 invalid TLS policy|F4 prepareRun|F5 graceful close|F6 a running' tests/m6-mcp-coordinator-tls.test.mjs` | 0 pass / 6 fail；失败均为行为性（等待 `mcp-listening`/`mcp-disabled`/`mcp-unavailable` 超时；`prepareRun` 缺拒绝），无 `ERR_MODULE_NOT_FOUND` | `artifacts/m6-ds3a-coordinator-tls/red-baseline-subset.log` |
| 新 suite 绿（系统 Node） | `node --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 17 tests / 17 pass / 0 fail / 0 skip / 0 cancel；exit 0；89.44s | `artifacts/m6-ds3a-coordinator-tls/green-final-system.log` |
| 新 suite 绿（固定 Node24） | `& 'D:/CCSwitch/paseo-qq/work/reviews/sol-feishu-baseline/runtime/node-v24.22.2-win-x64/node.exe' --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 17 tests / 17 pass / 0 fail；exit 0；88.34s | `green-final-node24.log` |
| 定点回归 | `node --test --test-timeout=45000 tests/m6/coordinator-flow.test.mjs tests/m6/mcp-admission-period.test.mjs tests/m6/mcp-issued.test.mjs tests/m6/mcp-refresh-cycles.test.mjs tests/m6/mcp-open-publication.test.mjs tests/m6/mcp-takeover-recovery.test.mjs` | 36 tests / 36 pass / 0 fail；exit 0；90.24s | `regression-targeted-final2.log`；首次 35/36 的 Windows `EPERM rename` 瞬态见 `regression-targeted-final.log`，单文件重跑 7/7 见 `regression-admission-period-retry.log` |
| HTTP19 | 先 `New-Item -ItemType Directory -Force tests/r3/tmp`，再 `node --test --test-timeout=45000 tests/r3/m5-3-http.test.mjs tests/r3/m5-3b-multi.test.mjs tests/m6-http-namespace.test.mjs` | 19 tests / 19 pass / 0 fail；exit 0；3.32s | `http19-final.log` |
| 旧 HTTP MCP 7 项（已由 DS3b-1 替代） | `tests/m6/mcp-coordinator.test.mjs` 已删除；新 HTTPS suite 见 §3d | 历史 0/7 仅存 `old-mcp-coordinator-expected-red.log`；不再计入回归 | 同左 |

### 3c-1 返工 1（显式 `native-mcp-status.json`）

R1 删除了 bridge 读 coordinator ndjson 的 `mcpListenerStatus`，改为 coordinator 用 `atomicJson` 覆盖写 `native-mcp-status.json`（`version/pid/token/state/code/at`），bridge 只在状态文件 pid/token 与当前 lease 一致时采信；`available` 后 `readReadyMcpContext` 失败也降级。R2 新增 listenerAlive gate、逐缺字段、状态文件六种边界、完整 runtime bootstrap/server-error 后的真实 ManagedBridge open 回归。返工后新 suite 为 24 tests。

| 项目 | 精确命令（cwd 树根） | 结果 | 证据 |
|---|---|---|---|
| 返工 1 新 suite 绿（系统 Node） | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 24 tests / 24 pass / 0 fail / 0 skip / 0 cancel；exit 0；96.19s | `artifacts/m6-ds3a-coordinator-tls/rework1/green-system.log` |
| 返工 1 新 suite 绿（固定 Node24） | `M6_TLS_SHORT_ROOT=1 & '<node24>' --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 24 tests / 24 pass / 0 fail；exit 0；96.72s | `rework1/green-node24.log` |
| R1/R2 红（0c03506 原产品） | 在 0c03506 短路径副本中 `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 --test-name-pattern='R1 a running server error|R2 status file' tests/m6-mcp-coordinator-tls.test.mjs` | 0 pass / 2 fail；exit 1；server-error open 27.20s 后 `MCP_UPSTREAM_UNAVAILABLE`，状态文件测试 10.05s 未采信显式状态 | `rework1/red-r1-status-on-0c03506.log` |
| listenerAlive 变异 | 在自有 mut 副本删除 `&&listenerAlive()` 后同命令 `--test-name-pattern='R2 listenerAlive'` | 0 pass / 1 fail；exit 1；`Missing expected rejection` | `rework1/mut-listener-gate.log` |
| 返工 1 定点回归 | 同 §3c 六文件命令 | 36 tests / 36 pass / 0 fail；exit 0；88.13s | `rework1/regression-targeted.log` |
| 返工 1 HTTP19 | 同 §3c HTTP19 命令（先建 `tests/r3/tmp`） | 19 tests / 19 pass / 0 fail；exit 0；3.30s | `rework1/http19.log` |

### 3c-2 返工 2（R4 状态发布串行化与终态闩锁）

R4 修复：coordinator 内维护一条状态发布链，前一次 `atomicJson` 完成后才写下一次，并每轮取最新期望状态；`unavailable`/`disabled` 进入终态闩锁，之后 `available`/`starting` 一律跳过；主循环 `mcp.connecting()/connected()` 前检查 `mcpCurrent()`（未关闭、闩锁未触发、listener 仍就绪、未停止），`connected` 后若已失效立即 `invalidate`，防止 ready context 复活。新增 `tests/m6-mcp-coordinator-tls-slow-status.mjs` 只延迟 available 的 temp rename 1600ms，用于复现独验时序。

| 项目 | 精确命令（cwd 树根） | 结果 | 证据 |
|---|---|---|---|
| 返工 2 新 suite 绿（系统 Node） | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 25 tests / 25 pass / 0 fail / 0 skip / 0 cancel；exit 0；103.25s | `artifacts/m6-ds3a-coordinator-tls/rework2/green-system.log` |
| 返工 2 新 suite 绿（固定 Node24） | `M6_TLS_SHORT_ROOT=1 & '<node24>' --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 25 tests / 25 pass / 0 fail；exit 0；102.93s | `rework2/green-node24.log` |
| R4 红（9fa6956 原产品） | 在 9fa6956 短路径副本中 `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 --test-name-pattern='R4 a delayed' tests/m6-mcp-coordinator-tls.test.mjs` | 0 pass / 1 fail；exit 1；最终状态被 late available 覆盖为 `available` | `rework2/red-r4-on-9fa6956.log` |
| 返工 2 定点回归 | 同 §3c 六文件命令 | 36 tests / 36 pass / 0 fail；exit 0；86.37s | `rework2/regression-targeted.log` |
| 返工 2 HTTP19 | 同 §3c HTTP19 命令（先建 `tests/r3/tmp`） | 19 tests / 19 pass / 0 fail；exit 0；3.28s | `rework2/http19.log` |
| 语法/空白 | `node --check` coordinator + 两个测试 seam；`git -c core.whitespace=cr-at-eol diff --check` | 均 exit 0 | `rework2/hashes.json` |

### 3c-3 返工 3（R5 early-listener 测试，仅测试）

R5 只补测试，不改产品：新增 `tests/m6-mcp-coordinator-tls-early-listener.mjs`，在真实 listener 已 `listen`、尚未从 `startNativeMcpTlsListener` 返回 coordinator 时触发 `server.emit('error')`；新增 `R5 a listener server error before the listener returns locks MCP unavailable and prevents open issuance`，断言最终 status `unavailable`、context 非 ready、真实 `ManagedBridge.open` 有限时间完成且不签 open。

| 项目 | 精确命令（cwd 树根） | 结果 | 证据 |
|---|---|---|---|
| 返工 3 新 suite 绿（系统 Node） | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 26 tests / 26 pass / 0 fail / 0 skip / 0 cancel；exit 0；111.36s | `artifacts/m6-ds3a-coordinator-tls/rework3/green-system.log` |
| 返工 3 新 suite 绿（固定 Node24） | `M6_TLS_SHORT_ROOT=1 & '<node24>' --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 26 tests / 26 pass / 0 fail；exit 0；110.37s | `rework3/green-node24.log` |
| 删终态闩锁变异 / R5 | 自有 mut 副本删除 `if(state==='unavailable'||state==='disabled')mcpStatusTerminal=...;` 后 `--test-name-pattern='R5 a listener'` | 0/1 fail；exit 1；最终 status 停留 available | `rework3/mut-no-latch.log` |
| 删串行链变异 / R4 | 自有 mut 副本用逐次 `atomicJson` 替换发布链后 `--test-name-pattern='R4 a delayed'` | 0/1 fail；exit 1；最终 status 停留 available | `rework3/mut-no-serial.log` |
| 返工 3 定点回归 | 同 §3c 六文件命令 | 36/36 pass；exit 0；85.06s | `rework3/regression-targeted.log` |
| 返工 3 HTTP19 | 同 §3c HTTP19 命令（先建 `tests/r3/tmp`） | 19/19 pass；exit 0；3.30s | `rework3/http19.log` |

本段 **stage 无改动**（`git diff --name-status 8a4085c -- stage` 为空）；只新增测试 seam 和测试。证据见 `rework3/manifest.json`、`hashes.json`、`evidence-sha256.json`。

边界与清理：

- 每个 case 在 `artifacts/m6-ds3a-coordinator-tls/<case>-<uuid>/`；TLS 材料由 `tests/m6-mcp-registry-tls-fixtures.mjs` 生成，测试只删除本次自有的 `run-*` 根；短根 `.m6tls` 在测试后由执行者按本次绝对路径清理。子进程在 `t.after` 中 kill/await；不写、不复制私钥到证据。
- 故障注入只在 `tests/m6-mcp-coordinator-tls-preload.mjs` 的子进程内替换（首次 `coordinator.lock` 读、`https.createServer` 的 server error、`mcp.close` 失败），子进程退出即消失；产品无测试故障开关。
- 覆盖 F1 监听/TLS/HTTP hooks、F2 旧/不全 runtime 与 open 降级、F3 五类 bootstrap 失败、F4 锁丢失与 prepareRun 谓词、F5 关闭顺序/在途结算/结算失败、F6 运行中 server-error、F7 同 ref/端口重启。未覆盖 prepareRun HTTPS URL、三处 `https` 期望、真实 Claude、业务 MCP 与部署（DS3b）。

## 3d. DS3b-1 coordinator HTTPS run 签发（本段新增）

前置：同 DS3a 的系统 Node `v26.13.0`、固定 Node24（SHA256 同 §3c）、pinned OpenSSL、Windows 当前用户；不启动真实 daemon/Claude/模型；daemon 连接用 fake；新 suite 用进程内真实 HTTPS listener、真实 TLS store 与 fake upstream，不监听固定端口；`M6_TLS_SHORT_ROOT=1` 必须设在测试子进程。

| 项目 | 精确命令（cwd 树根） | 结果 | 证据 |
|---|---|---|---|
| 新 HTTPS suite 绿（系统 Node） | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-https-coordinator.test.mjs` | 9 tests / 9 pass / 0 fail / 0 skip / 0 cancel；exit 0；97.00s | `artifacts/m6-ds3b1-https-run/green-system.log` |
| 新 HTTPS suite 绿（固定 Node24） | `M6_TLS_SHORT_ROOT=1 & '<node24>' --test --test-timeout=45000 tests/m6-mcp-https-coordinator.test.mjs` | 9/9；exit 0；95.59s | `green-node24.log` |
| 红（88dbed9 原产品） | 在 88dbed9 短路径副本中同命令 | 0 pass / 9 fail；exit 1；G1 等拿到 `MCP_PRIVATE_LEGACY_HTTP`，G8 start 直接抛 `MCP_UPSTREAM_UNAVAILABLE` | `red-new-suite-on-88dbed9.log` |
| 去 getRunSnapshot https 期望 | 自有 mut 副本删该处 `readExpectation(tlsState())` 后 G1 | 0/1 fail，exit 1；请求 503 | `mut-no-get-snapshot-https.log` |
| 去 existingRun https 期望 | 自有 mut 副本删该处后 G2/G4 | 0/1 fail，exit 1；`MCP_PRIVATE_HTTPS_EXPECTED` | `mut-no-existing-run-https.log` |
| 去 prepareRun readRunAuth https 期望 | 自有 mut 副本删该处后 G1 | 0/1 fail，exit 1；`MCP_PRIVATE_HTTPS_EXPECTED` | `mut-no-prepare-run-auth-https.log` |
| DS3a 回归 | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 26/26 pass；exit 0；110.10s | `ds3a-regression.log` |
| DS1b + private12 | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-https-run.test.mjs tests/m6-mcp-https-launch.test.mjs tests/m6-mcp-private-config.test.mjs` | 25/25 pass；exit 0；93.54s（13+12） | `ds1b-private12.log` |
| 定点回归六文件 | 同 §3c 六文件命令 | 36/36 pass；exit 0；84.30s | `regression-targeted.log` |
| HTTP19 | 同 §3c HTTP19 命令（先建 `tests/r3/tmp`） | 19/19 pass；exit 0；3.30s | `http19.log` |

旧测试处置：

| 文件 | 处置 |
|---|---|
| `tests/m6/mcp-coordinator.test.mjs` | 删除；旧 HTTP 7 项由 `tests/m6-mcp-https-coordinator.test.mjs` 的 G1–G9 替代，不再计入 |
| `tests/m6/mcp-takeover-recovery.test.mjs` | 保留为 legacy 工厂级测试（无 https 期望，8/8），不属于 coordinator 产品路径；本轮回归通过 |
| `tests/m6/mcp-overlap.integrated-ebb9.mjs`、`tests/m6/lifecycle-1596-common.mjs` | 保留为历史证据脚本，未改、未运行、不计入 |

清理：新 suite 的每个 case 在 `artifacts/m6-ds3b1-https-run/<case>-<uuid>/`，TLS 自有 `run-*` 根由 fixture 删除；短根 `.m6tls` 由执行者按本次绝对路径清理；不写/不复制私钥；不触碰禁用端口或历史 PID 30336。

### 3d-1 返工 1（R1 迁移 / R2 close 辨错 / 扩大 prepareRun 降级）

| 项目 | 精确命令（cwd 树根） | 结果 | 证据 |
|---|---|---|---|
| 返工 1 新 HTTPS suite 绿（系统 Node） | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-https-coordinator.test.mjs` | 13 tests / 13 pass / 0 fail / 0 skip / 0 cancel；exit 0；149.90s | `artifacts/m6-ds3b1-https-run/rework1/green-system.log` |
| 返工 1 新 HTTPS suite 绿（固定 Node24） | 同命令 + Node24 | 13/13；exit 0；152.95s | `rework1/green-node24.log` |
| R1 迁移测试（99b8a43） | `--test-name-pattern='G4/G5/G7 migrated'` 在 99b8a43 短路径副本 | 1/1 pass；产品已满足，补测试保护 | `rework1/r1-migrated-on-99b8a43.log` |
| R1 辨错变异 | 副本删 `existingRun` https 期望后同 pattern | 0/1 fail；`MCP_PRIVATE_HTTPS_EXPECTED` | `rework1/mut-r1-existing-run-https.log` |
| R2 close 变异 | 副本让 `mcp.close` 清理后必抛；G6 正常关闭 | 0/1 fail；`independent close failure` | `rework1/mut-close-after-cleanup.log` |
| 99b8a43 扩大降级红 | 99b8a43 副本 `--test-name-pattern='G8 expanded'` | 0/1 fail；旧产品无 `mcpRunDegradable` | `rework1/red-g8-expanded-on-99b8a43.log` |
| DS3a 回归 | 同 §3d DS3a 命令 | 26/26；exit 0；111.64s | `rework1/ds3a-regression.log` |
| DS1b + private12 | 同 §3d DS1b 命令 | 25/25；exit 0；93.10s | `rework1/ds1b-private12.log` |
| 定点回归六文件 | 同 §3c 六文件命令 | 36/36；exit 0；86.99s | `rework1/regression-targeted.log` |
| HTTP19 | 同 §3c HTTP19 命令（先建 `tests/r3/tmp`） | 19/19；exit 0；3.29s | `rework1/http19.log` |

说明：R1 的旧 7 项→新断言映射见实施报告「返工 1」表；R2 的 fixture close 已传播 mcp.close/listener.close，`dispose` 仅供 `t.after` 尽力清理。扩大降级由 `ManagedOwner.mcpRunDegradable` 承担，acceptMcp 的 `mcpDegradable` 不变。

### 3d-2 返工 2（N1 共享引用 / R1-7 锁替换 / R2 结算写失败 / switch 矩阵）

| 项目 | 精确命令（cwd 树根） | 结果 | 证据 |
|---|---|---|---|
| 返工 2 新 HTTPS suite 绿（系统 Node） | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-https-coordinator.test.mjs` | 16 tests / 16 pass / 0 fail / 0 skip / 0 cancel；exit 0；173.92s | `artifacts/m6-ds3b1-https-run/rework2/green-system.log` |
| 返工 2 新 HTTPS suite 绿（固定 Node24） | 同命令 + Node24 | 16/16；exit 0；176.19s | `rework2/green-node24.log` |
| N1 正例红（985e45b） | `--test-name-pattern='G8 expanded'` 在 985e45b 副本 | 0/1 fail（重复成员） | `rework2/red-n1-duplicate-shared-on-985e45b.log` |
| R1-7 产品已满足（985e45b） | `--test-name-pattern='G7 replacing the coordinator lock'` | 1/1 pass | `rework2/r1-7-lock-on-985e45b.log` |
| R1-7 辨错变异 | 副本删除 `getRunSnapshot` pid/token 条件后同 pattern | 0/1 fail；200 !== 503 | `rework2/mut-r1-7-lock-check.log` |
| R2 结算写失败辨错变异 | 副本让 `native-run-guard` settlement save 吞异常；G6 settlement pattern | 0/1 fail；Missing expected rejection | `rework2/mut-r2-settlement-swallow.log` |
| DS3a 回归 | 同 §3d DS3a 命令 | 26/26；exit 0；108.42s | `rework2/ds3a-regression.log` |
| DS1b + private12 | 同 §3d DS1b 命令 | 25/25；exit 0；92.09s | `rework2/ds1b-private12.log` |
| 定点回归六文件 | 同 §3c 六文件命令 | 36/36；exit 0；84.33s | `rework2/regression-targeted.log` |
| HTTP19 | 同 §3c HTTP19 命令（先建 `tests/r3/tmp`） | 19/19；exit 0；3.28s | `rework2/http19.log` |

说明：N1 只拒绝递归路径上的真实环，重复成员/共享 cause 属降级正例；R1-7 为真实 HTTPS 请求期锁核对，R2-补充为精确 `attemptId` 的 settlement 写 EIO。switch 矩阵 11 项见测试 `G8 switch degradation matrix ...`。

## 3e. DS3b-2 隔离 HTTPS 端到端实证（本段新增）

前置：系统 Node `v26.13.0`；pinned OpenSSL `C:/Program Files/Git/usr/bin/openssl.exe`（SHA256 `063e62dcc027fc5dbb1343de631f02a9291f8b1df0b4e37012e49a03d525aad4`）；Paseo `0.16.0-beta.2`；Windows 当前用户；不设置 `NODE_EXTRA_CA_CERTS`；不监听/连接 `16868/18468/19660/19468/19662`。所有 run 根在 `artifacts/m6-https/<runId>/`，证据在 `artifacts/m6-https-e2e/`。

| 对象 | 精确命令（cwd 树根） | 结果 | 证据 |
|---|---|---|---|
| M0 隔离环境自检 | `& tests/m6/selfcheck-https.ps1` | exit 0；自检 daemon 起停；本次端口停后无监听；16868 监听 PID 前后一致 | `artifacts/m6-https-e2e/M0/` |
| M0 材料/runtime | 由 `start-https.ps1` 调用 `node tests/m6/prepare-https-runtime.mjs --root <root> --daemonPort <p> --hookPort <p> --httpsPort <p>` | CA+leaf 1 天；CA 私钥签后删除；`registryTls.provision` 在自持 `coordinator.lock` 下通过；runtime 写默认文件 | `M0/evidence-prepare.json`、`M1/evidence/prepare.json`、`M2/evidence/prepare.json` |
| M1 原 Claude 无模型握手 | `& tests/m6/start-https.ps1 -RunId m1final-... -WrongCa`；`& tests/m6/run-https-probe.ps1 -Root <root> -Script tests/m6/https-claude-handshake-probe.mjs -Name claude-handshake -TimeoutSec 360` | 5 个正常请求（initialize/tools/list 200，携带正确 bearer）；Claude 输出 `Connected`；错误 CA 0 请求、0 bearer、无 Connected；原程序 SHA 与期望一致 | `artifacts/m6-https-e2e/M1/` |
| M2 launcher/PTY 业务链 | `& tests/m6/start-https.ps1 -RunId m2final-...`；`& tests/m6/run-https-probe.ps1 -Root <root> -Script tests/m6/native-mcp-probe.mjs -Name native-mcp-probe -TimeoutSec 360` | 25 项断言全通过；HTTPS initialize/tools/list；官方 create/send 与完成回报；同 physical refresh 保持 route/ref/CA；HTTP `/native-mcp/...` 404 且无 HTTPS handler 调用；launcher 子 env 仅一个 `NODE_EXTRA_CA_CERTS` 指向本 run CA | `artifacts/m6-https-e2e/M2/` |
| M3 takeover pending | `& tests/m6/start-https.ps1 -RunId m3take-...`；`& tests/m6/run-https-probe.ps1 -Root <root> -Script tests/m6/native-mcp-takeover-probe.mjs -Name takeover -TimeoutSec 300` | 13 项通过；pending route 503、零 business receipt | `artifacts/m6-https-e2e/M3/takeover/` |
| M3 preverify | `& tests/m6/start-https.ps1 -RunId m3pre-... -LauncherGate`；`& tests/m6/run-https-probe.ps1 -Root <root> -Script tests/m6/native-mcp-preverify-probe.mjs -Name preverify -TimeoutSec 300` | 9 项通过；旧 job `MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH`、零 child、零 receipt | `artifacts/m6-https-e2e/M3/preverify/` |
| M3 coordinator 重启 | `& tests/m6/start-https.ps1 -RunId m3restart-...`；`& tests/m6/run-https-probe.ps1 -Root <root> -Script tests/m6/native-mcp-coordinator-restart-probe.mjs -Name coordinator-restart -TimeoutSec 300` | 8 项通过；旧 coordinator 退出、旧 route ECONNREFUSED、同 tlsRef/端口新 formal open 后 MCP 恢复 | `artifacts/m6-https-e2e/M3/restart/` |
| M3 stop | `& tests/m6/start-https.ps1 -RunId m3stop-...`；`& tests/m6/run-https-probe.ps1 -Root <root> -Script tests/m6/native-mcp-stop-probe.mjs -Name coordinator-stop -TimeoutSec 300` | 6 项通过；coordinator 退出、listener/端口关闭、binding 仍 running、receipt 字节未变 | `artifacts/m6-https-e2e/M3/stop/` |
| M3 MCP 不可用降级 | `& tests/m6/start-https.ps1 -RunId m3unavail-... -OccupyHttpsPort`；`& tests/m6/run-https-probe.ps1 -Root <root> -Script tests/m6/native-mcp-unavailable-probe.mjs -Name mcp-unavailable -TimeoutSec 300` | 4 项通过；status `unavailable/EADDRINUSE`；终端照常 running；无 `--mcp-config`；有 `mcp-control-unavailable` notice | `artifacts/m6-https-e2e/M3/unavailable/` |

清理：每个 run 用 `& tests/m6/stop-https.ps1 -Root <root>` 结束；只按 `resources.json` + 创建时间/命令行身份结束本次进程，并只读比对 16868。run 根和证据保留；不写/不复制私钥、bearer、完整 config。回归日志在 `artifacts/m6-https-e2e/regression/`。

环境注记（不是产品改动）：

- Electron Node 24.20 的 `NODE_EXTRA_CA_CERTS` 加载器在本机中文路径上失败（`OPENSSL_internal:No such process`）。`terminal-mcp-client.mjs` 仍要求该 env 指向 run 的 `ca.pem`，但显式读取同一文件并传给 `https.request`，`rejectUnauthorized:true` 不关校验。
- 原 Claude 2.1.322 默认先发 `server/discover`（协议 `2026-07-28`）；隔离 daemon `0.16.0-beta.2` 不支持该方法，400 会留下 unknown receipt 并阻断后续 initialize。M1 用 `MCP_PROTOCOL_NEGOTIATION=legacy` 让真实客户端直接走 initialize；`MCP_TIMEOUT/MCP_CONNECT_TIMEOUT_MS=30000` 仅为本机隔离 daemon 的请求延迟留出余量。隔离白名单未放宽。
- M3 stop 运行中无 unknown receipt（0 个）；unknown 结算语义由 DS3a F5 套件覆盖，本段未伪造 unknown。

## 4. 上游 261 项联合基线（仅引用，不在本段重跑）

- 命令入口：`node tests/m6/run-integrated-ebb9.mjs`；实际 Node 参数含 `--test-timeout=45000 --test-concurrency=6 --test-reporter=tap`。
- 结果：261/261，fail/skipped/cancelled 0，exit 0，78.32 秒；证据 `artifacts/m6/integrated-ebb9/joint.log`、`joint-result.json`，见 `M6-已审合并验证.md:19`。
- 该基线为 `ebb9d79` 的已审 A/B 合并验证，与本组合树 `240cf49` 不同；不能把 261 当成对本组合的全量验收。

## 5. 明确未覆盖（下一段补工具，本段不建空框架）

| 层 | 当前未覆盖内容 | 现状 |
|---|---|---|
| coordinator 接线 | listener 启动/停止、`mcp.handle` 路由、共享 hook server 挂载、transport 与 coordinator 的组装 | DS3a 已接 bootstrap、HTTPS listener 生命周期、锁丢失撤权、关闭顺序与不可用降级（见 §3c）；prepareRun HTTPS URL、三处 `https` 期望、真实端到端仍未接线（DS3b） |
| 启动信任 | 证书/私钥生成后的部署、用户 CA/trust root、环境变量/配置写入、启动时信任失败路径 | 本段 DS1b 只做 run 公开 CA 副本与原 launcher 消费；部署、用户信任库和一般 CA 兼容未验证；不得改用户 CA/env/配置 |
| 原版 Claude | 真实 Claude 进程、`--mcp-config`/逐 run 配置注入、同名服务器优先级冲突、真实终端会话 | 树内已有原 Claude 无模型 MCP 证据（如 261 联合基线），但与本组合 `240cf49` 未实跑；本段测试用系统 Node `.exe` + 无模型子 fixture，不能等同真实 Claude 产品 |
| 业务层 | 真实 MCP initialize/tools/call、上游鉴权与 bearer、工具业务语义、长请求/断线结算、模型与 UI 路径 | 未验证；不能宣称 MCP 产品可用 |
| 部署 | 安装包、daemon、迁移、默认入口切换 | 未做；本组合**不能独立部署**：旧 HTTP 路径已被 404 切断，HTTPS 尚未接线 |

## 6. 下一段建议补的验收工具（待建立，不在本清单冒充已验）

1. coordinator + listener + transport 的组合启动/停止测试：真实随机 loopback，核对监听、路由、gate、关闭与资源回收。
2. 启动信任负例：材料缺失/ACL 扩大/证书不受信/端口占用，确认显式失败且不回落旧 HTTP。
3. 原版 Claude 端到端：受控 fakeClaude 先覆盖配置注入与路由，再评估真实 Claude；同名服务器冲突必须显式阻断。
4. 业务层：initialize/tools/list/call、上游鉴权失败、长请求与断线 unknown、结算失败仍关闭。
5. 旧 HTTP 7 项的替换/迁移方案：由主会话裁定，不能在接线时静默改旧断言凑绿。

## 7. 复跑约束

- 不启动 daemon/Claude/模型/浏览器；不使用 `16868/18468/19660/19468/19662`，不触碰历史 PID 30336。
- 仅自有随机 loopback；私钥/证书正文不入日志/git；不读活跃 runtime，不改用户 CA/env/配置。
- 局部测试外控 120 秒；只清理自己创建且有身份账本的 ChildProcess/临时目录。
- 先确认 `tests/r3/tmp` 存在；若缺失，只创建该 gitignored 运行目录，不改测试。

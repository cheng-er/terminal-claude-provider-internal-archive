# M6-DS3b2 HTTPS 端到端实证报告

状态：DONE_WITH_CONCERNS（各层判据均通过；M1 客户端协议/超时与 Electron CA 路径有限定，见 §6）
工作树：`C:/Users/程环宇/.paseo/worktrees/1qvms7fx/terminal-native-ds3b2-https-e2e-1112`
分支：`terminal-native-ds3b2-https-e2e-1112`
初始 HEAD：`79b2caf6cddfe191da8cfb3e0840aff83b52ffc9`（clean）
最终提交：M0 `de8580f`、M1 `0279f2c`、M2 `3574183`、M3 为本报告所在提交
产品未改：`git diff --stat 79b2caf -- stage` 为空；本段只新增/修改 `tests/m6/` 与证据/文档。

环境：系统 Node `v26.13.0`；pinned OpenSSL `C:/Program Files/Git/usr/bin/openssl.exe`（SHA256 `063e62dcc027fc5dbb1343de631f02a9291f8b1df0b4e37012e49a03d525aad4`）；Paseo `0.16.0-beta.2`；原 Claude `2.1.322`，SHA256 `345996b4bdbae21d817f750fae2f34cbf8d81224a5444c78136091d121beb298`（与期望逐字一致）。

## 1. 结论

| 层 | 结果 | 判据/实际 |
|---|---|---|
| M0 隔离环境与工具 | 通过 | 隔离 daemon 起停；本次端口停后无监听；真实 Paseo `16868` 监听 PID 前后一致（`42080/5596/42080`）；TLS 材料由 pinned OpenSSL 生成，CA 私钥签后删除；`registryTls.provision` 在自持 `coordinator.lock` 下通过并释放 |
| M1 原 Claude 无模型 HTTPS 握手 | 通过（带限定） | 正常 CA：listener 观察到 5 个带正确 bearer 的请求，含 `initialize`、`tools/list`（均 200），Claude 输出 `Connected`；错误 CA：0 请求、0 bearer、无 `Connected`；原 Claude SHA 匹配。Claude 同时打印 `tools fetch failed — Request timed out`，按 M1 判据不阻断，见 §6 |
| M2 launcher/PTY + fakeClaude 业务链 | 通过 | 25 项断言全通过；HTTPS initialize/tools/list、官方 create/send、完成回报、父子身份、一次 physical 启动、同 physical refresh 保持 route/ref/CA；HTTP `/native-mcp/...` 404 且 HTTPS handler 零新增请求；launcher 子 env 仅一个 `NODE_EXTRA_CA_CERTS` 指向本 run CA |
| M3 生命周期 | 通过 | takeover pending 503/零 receipt；preverify `MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH`/零 child/零 receipt；coordinator 重启旧 route 不可用、同 tlsRef/端口新 formal open 后恢复；stop 后 listener/端口关闭、binding 仍 running、receipt 字节未变；HTTPS 端口占用时终端照常启动、无 `--mcp-config`、有不可用 notice |

## 2. M0：隔离环境与工具

`tests/m6/prepare-https-runtime.mjs` 是本次唯一的材料生成与 runtime 写入入口：

- 在受保护根 `<run>/pki` 生成 1 天 CA 与 `IP:127.0.0.1` leaf；生成前/后逐次实核 ACL（owner/protected/单条 FullControl）。
- CA 私钥在签完 leaf 后立即删除；leaf 私钥、CSR、临时 PEM 在 provision 后删除，不进入证据。
- 用产品 `createNativeMcpPrivateStore(...).registryTls.provision` 写入隔离 registry；provision 期间脚本以自身 `pid/token` 独占 `<registry>/coordinator.lock`，`assertRegistryOwner` 核同一 `pid/token`，结束后释放锁。
- 写默认 `registry/terminal-chat-runtime.json`，含 `nativeMcpPrivateRoot/nativeMcpHttpsPort/nativeMcpTlsRef/nativeMcpTlsVerification/claudePath/claudeSha256` 及原 `start.ps1` 字段。`claudePath` 指向实际 `job.program`（`node.exe`），`claudeSha256` 按该文件计算。

`tests/m6/start-https.ps1` 每次新建 `artifacts/m6-https/<runId>/`；daemon/hook/HTTPS 端口运行时分配，断言不在 `16868/18468/19660/19468/19662`；清 `PASEO_*` 与 `NODE_EXTRA_CA_CERTS`；只用 `Paseo.exe ... daemon run --home <隔离根>/home`；providers 只开 `terminal-claude`（bridge + fakeClaude），关 relay/usage/语音。`resources.json` 记录进程 PID/父 PID/创建时间/命令行；`stop-https.ps1` 只对清单与 `start.json` 中身份一致（创建时间 + 命令行）的进程结束，并只读比对 16868。

M0 自检：`& tests/m6/selfcheck-https.ps1`，exit 0。证据：`artifacts/m6-https-e2e/M0/`（`selfcheck.json`、`start.json`、`stop.json`、`resources.json`、`run.json`、`evidence-prepare.json`、`start.log`、`stop.log`）。自检端口 `1360/1361/1362`；起后 daemon 监听 1360，停后本次进程与端口全部消失；16868 前后一致。

## 3. M1：原 Claude 无模型 HTTPS 握手

命令：

```powershell
& tests/m6/start-https.ps1 -RunId m1final-125735 -WrongCa
& tests/m6/run-https-probe.ps1 -Root artifacts/m6-https/m1final-125735 -Script tests/m6/https-claude-handshake-probe.mjs -Name claude-handshake -TimeoutSec 360
```

环境按 B 方法白名单隔离（`HOME/APPDATA/LOCALAPPDATA/CLAUDE_CONFIG_DIR/...`、离线占位 `ANTHROPIC_API_KEY`、`ANTHROPIC_BASE_URL=http://127.0.0.1:9`、`CLAUDE_CODE_CERT_STORE=bundled`、`NODE_EXTRA_CA_CERTS` 指向本次 CA/错误 CA）。只跑 `claude mcp list`，不调模型。

实际结果（`artifacts/m6-https-e2e/M1/`）：

- 正常 CA：listener observer 记录 5 个请求，bearer SHA256 全部一致：`initialize` 200、`notifications/initialized` 202、GET 405、`tools/list` 200、`notifications/cancelled` 200；Claude stdout 含 `paseo: https://127.0.0.1:12272/native-mcp/... (HTTP) - ✓ Connected`，同时含 `tools fetch failed — Request timed out`。
- 错误 CA（另生成无关 CA）：0 个 HTTP 请求、0 个 bearer；Claude stdout 无 `Connected`，报 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`。
- 原 Claude 程序身份：DS3b-2 原提交 run1 为 `2.1.322`/`345996…beb298`，与当时期望一致；run2/run3 期间该安装文件已自动更新为 `2.1.323`/`5064e6e0…3fd13`，因此**不能声称指定 2.1.322 连续三次**。进程 exit 0 不作为判据，判据是服务端 observer 与 stdout。返工 1 已按当前安装版本重跑（见 §9）。
- 证据：`M1/evidence/m1-handshake.json`、`M1/logs/https-requests.ndjson`、`M1/logs/claude-handshake.stdout.log`、`M1/evidence/prepare.json`、`M1/evidence/wrong-ca.pem`（只含公开 CA）。

限定：原 Claude（DS3b-2 期间 run1 为 2.1.322，run2/run3 已自动更新为 2.1.323）默认先发 `server/discover`（协议 `2026-07-28`）；隔离 daemon `0.16.0-beta.2` 不支持该方法，返回 400 并留下 `UNVERIFIED_RPC_TERMINAL` unknown receipt，后续 `initialize` 因 `NATIVE_RUN_SEND_UNRESOLVED` 得到 503。本次 M1 通过 `MCP_PROTOCOL_NEGOTIATION=legacy` 绕过，`MCP_TIMEOUT/MCP_CONNECT_TIMEOUT_MS=30000` 仅为本机隔离 daemon 的请求延迟留余量；该 legacy 绕过已由 DS5/返工 1 的产品修复取代（见 §9）。隔离白名单未放宽。

## 4. M2：隔离 daemon + launcher/PTY + fakeClaude 业务链

命令：

```powershell
& tests/m6/start-https.ps1 -RunId m2final-125827
& tests/m6/run-https-probe.ps1 -Root artifacts/m6-https/m2final-125827 -Script tests/m6/native-mcp-probe.mjs -Name native-mcp-probe -TimeoutSec 360
```

结果：`M2/logs/native-mcp-results.json` 共 25 项，全部 `passed:true`；`M2/logs/native-mcp-probe.stdout.log` 同步。关键点：

- 正式 open 后 launcher 按 HTTPS 模式核 program/hash/CA，加载 `privateRoot/<ref.id>/config.json` 启动 fakeClaude；`process.ndjson` 中该 run 只有一次 `started-process`，`mcpConfigPresent=true`，`nodeExtraCaCertsKeys=1`，`nodeExtraCaCertsMatchesRunCa=true`。
- fakeClaude 的 MCP client 经 HTTPS 完成 `initialize`/`tools/list`；observer 记录 4 个带正确 bearer 的请求；`nativeRunStatus` 4 条 receipt 全部 `channel=mcp`、`phase=complete`。
- 官方工具 `send_agent_prompt`、`create_agent` 均走通；child 来源保留 parent 身份，completion 唤醒 parent。
- HTTP hook 端口 `/native-mcp/...` 返回 404，且 observer 中 HTTPS request 数未增加（零 handler 调用）。
- 同 physical formal refresh：`runId` 不变、`runConfig` 深度相等、route/secret/CA 路径与 hash 不变。
- 证据：`M2/logs/`、`M2/start.json`、`M2/stop.json`、`M2/resources.json`、`M2/run.json`、`M2/evidence/prepare.json`。

## 5. M3：生命周期

| 场景 | 命令（均已实跑） | 结果 | 证据 |
|---|---|---|---|
| takeover pending | `start-https.ps1 -RunId m3take-125113`；`run-https-probe.ps1 ... -Script native-mcp-takeover-probe.mjs -Name takeover` | 13/13 通过；pending route 503，零 business receipt，目标同一 physical 提交后 MCP 正常 | `M3/takeover/` |
| preverify | `start-https.ps1 -RunId m3pre-125234 -LauncherGate`；`... native-mcp-preverify-probe.mjs -Name preverify` | 9/9 通过；旧 job `MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH`，零 child、零 receipt，显式 failed takeover 保留 | `M3/preverify/` |
| coordinator 重启 | `start-https.ps1 -RunId m3restart-125356`；`... native-mcp-coordinator-restart-probe.mjs -Name coordinator-restart` | 8/8 通过；旧 coordinator 退出、旧 route `ECONNREFUSED`；新 lease 不同、同 tlsRef/端口，新 formal open 后 MCP 恢复；8 条 receipt | `M3/restart/` |
| stop | `start-https.ps1 -RunId m3stop-125618`；`... native-mcp-stop-probe.mjs -Name coordinator-stop` | 6/6 通过；coordinator 退出、listener/端口关闭；binding 仍 `running`；4 条 receipt 文件字节未变；unknown=0 | `M3/stop/` |
| MCP 不可用降级 | `start-https.ps1 -RunId m3unavail-125520 -OccupyHttpsPort`；`... native-mcp-unavailable-probe.mjs -Name mcp-unavailable` | 4/4 通过；status `unavailable/EADDRINUSE`；终端 `running`；`--mcp-config` 未传；notice `mcp-control-unavailable` | `M3/unavailable/` |

stop 场景本次运行没有 unknown receipt（unknown=0），所以“unknown 原样保留”未在真实进程链中实际出现；unknown 结算/保留语义由已验 DS3a F5 套件覆盖，本段未伪造。

## 6. 风险与未验层

已验范围：隔离 registry TLS store、coordinator HTTPS bootstrap/listener、launcher HTTPS program/hash/CA、原 Claude `mcp list` 握手、fakeClaude 业务 MCP、takeover/preverify/refresh/restart/stop/unavailable。

未验层（不作为已验）：

1. 真实模型与 UI；`mcp list` 不调模型，未证明模型/UI 路径。
2. launcher 启动**原 Claude** 的完整终端会话（本段 launcher 启动的是 fakeClaude；原 Claude 只作为独立 MCP 客户端）。
3. Electron 内置 Node 24.20 作为产品运行时；本段系统 Node/ Paseo Electron Node 混合使用，未做产品内 Electron 全链。
4. 长时间运行、并发/压力、断线重连下的真实 MCP 工具调用。
5. 证书到期与轮换；本段材料 1 天，过期即 MCP 不可用，未做轮换。
6. 旧会话/旧 HTTP run 迁移；本段只覆盖新 HTTPS run 与既有 session 的 refresh/takeover。

额外风险/限定：

- Electron Node 24.20 的 `NODE_EXTRA_CA_CERTS` 加载器在本机中文路径上失败（`OPENSSL_internal:No such process`）。`terminal-mcp-client.mjs` 仍要求该 env 指向本 run `ca.pem`，但显式读取同一文件并传给 `https.request`，`rejectUnauthorized:true`；不是关闭校验，也不是把 CA 写到系统信任库。
- M1 的 `MCP_PROTOCOL_NEGOTIATION=legacy` 与 30s 客户端超时见 §3；`tools fetch failed — Request timed out` 说明真实 Claude 的 tools 内容抓取未完成，M2 的 SDK 客户端已独立证明 `tools/list` 返回 40 个工具。
- M1 错误 CA 场景 0 请求、0 bearer；不证明真实 Claude 在所有代理/证书存储配置下的行为。

## 7. 验证命令与结果

| 检查 | 命令 | 结果 |
|---|---|---|
| 语法（新增/改动 JS） | `node --check` 14 个文件 | 14/14 exit 0 |
| 语法（PowerShell） | `[ScriptBlock]::Create((Get-Content -Raw ...))` 4 个脚本 | 4/4 ok |
| 空白 | `git -c core.whitespace=cr-at-eol diff --check` | exit 0（提交前 cached 同命令也 0） |
| 产品范围 | `git diff --stat 79b2caf -- stage` | 空 |
| HTTPS coordinator 回归 | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-https-coordinator.test.mjs` | 16/16 pass，exit 0 |
| DS3a coordinator TLS 回归 | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 26/26 pass，exit 0 |
| DS1b + private12 | `M6_TLS_SHORT_ROOT=1 node --test ... tests/m6-mcp-https-run.test.mjs tests/m6-mcp-https-launch.test.mjs tests/m6-mcp-private-config.test.mjs` | 25/25 pass，exit 0 |
| 定点六文件 | `M6_TLS_SHORT_ROOT=1 node --test ... tests/m6/coordinator-flow.test.mjs tests/m6/mcp-admission-period.test.mjs tests/m6/mcp-issued.test.mjs tests/m6/mcp-refresh-cycles.test.mjs tests/m6/mcp-open-publication.test.mjs tests/m6/mcp-takeover-recovery.test.mjs` | 36/36 pass，exit 0 |
| HTTP19 | `M6_TLS_SHORT_ROOT=1 node --test ... tests/r3/m5-3-http.test.mjs tests/r3/m5-3b-multi.test.mjs tests/m6-http-namespace.test.mjs` | 19/19 pass，exit 0 |

回归原始日志：`artifacts/m6-https-e2e/regression/*.log`。`summary.json` 的 summary 字段因 PowerShell TAP 解析为空，以各日志尾部 `tests/pass/fail` 为准（见上表）。

## 8. 证据与清理

- `artifacts/m6-https-e2e/M0`、`M1`、`M2`、`M3/{takeover,preverify,restart,stop,unavailable}`、`regression/` 均已 `git add -f`。
- 未提交私钥、bearer、完整 config 或响应正文；`M1/evidence/wrong-ca.pem` 只是公开 CA 证书。证据敏感模式扫描（`PRIVATE KEY`、`Bearer <token>`、`"secret"`、`bodyText`）均无命中。
- run 根 `artifacts/m6-https/*` 保留为本地运行现场；stop 只结束 `resources.json`/`start.json` 身份一致的进程，并按创建时间 + 命令行核对；未监听/连接禁用端口，未触碰真实 Paseo 16868 与历史 PID 30336。
- 测试材料 1 天有效；过期后只能 MCP 不可用，轮换另段处理。

## 9. 返工 1：验收 I1/I2/I3 对 M1 证据的更正

- **版本更正**：DS3b-2 原提交的 run1 是 2.1.322/SHA `345996…`，run2/run3 已是 2.1.323/SHA `5064e6e0…3fd13`；原报告“2.1.322 三连”不成立，已在上文 §3 修正。DS5 返工 1 以当前安装的 2.1.323 为基准重跑三次，三次哈希一致（`5064e6e0…3fd13`），正常 CA 均 observe discover→initialize→tools/list、Connected、无 `tools fetch failed`；错误 CA 完整时段 0 请求、0 bearer（见 `M6-DS5-默认协议修复报告.md` §9 与 `artifacts/m6-https-e2e/DS5-rework1/M1/run1..3`）。
- **路径/退出码修复**：探针不再写死原 Claude 路径，改读 `start.json.claudeRealPath`；`run-https-probe.ps1` 接收 `-ResultFile` 并读取 `M6_PROBE_EXIT_FILE`，结果缺失/真实退出非 0 即失败。验收方 ENOENT 的原因是探针写死路径，已消除；负例 `wrapper-missing-result.log` 证明 wrapper 不再用 0 判绿。
- **缓存与 stop**：I1 已把 ACL 证明绑定到实际读取身份（命中/填充竞态 T2e/T2f）；I2 stop 只从核对 CreationDate/CommandLine 的资源根扩展，不再按命令行子串授予结束权限，并加 PID 复用模拟测试。详见 `M6-DS5-默认协议修复报告.md` §9。
- **部署风险**：Claude 自动更新会使 runtime 固定 `claudeSha256` 失效；需在部署/升级时重算或显式固定版本。

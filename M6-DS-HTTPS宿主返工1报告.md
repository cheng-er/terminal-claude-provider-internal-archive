# M6-DS-HTTPS宿主返工1报告

**状态：DONE_WITH_CONCERNS（F1–F5 已修，交原 Sol 复验；不是产品 MCP 整体通过，未部署/迁移/改默认入口）**

- 固定基线/独立验收对象：`394c3aa3f9bafdb5afb840be59840871c2cd2a64`。
- 实施 commit：`8a40d1e`（仅 listener、同前缀 tests/fixture、独立探针与 rework1 证据；报告与 F5 措辞另随文档 commit）。
- 固定 C：`stage/terminal-chat/native-mcp-transport.mjs` SHA256 `3a05fbbff5bdee06dfede9354a0a3c90746fee68dc42c9d40ba945c8f94cc548`，未改。
- 验收来源：`review-DS-https-394c3aa/review.md` F1–F5 与 `review-probes/probe.mjs` P1/P2/P3/P4/P9；只读该目录，未改审查文件。

## 1. F1–F5 对照

| 项 | 原红事实（固定 394c3aa） | 本轮修正 | 新绿证据 |
|---|---|---|---|
| F1 runtime server error | P1：callback=1，release 后 `serverClosed=false`、`clientDestroyed=false`、`listening=false`，需再 close | error 直接 `beginShutdown('server-error')`，与显式 close 共用收口：settlement 成功/失败后销毁自有 socket、等实际 close；auto Promise 挂 catch 防 unhandled；后续 close 返回同一 Promise 并保留原错误 | F1 两测：settlement 成功/失败均无需调用者 close；close 观察 runtime/聚合错误；无 unhandled |
| F2 同步重入 | P2：`samePromise=false`、`innerSettledBeforeGateRelease=true`、`clientDestroyed=true` | 先发布稳定 `shutdownPromise` 与 `settlementPromise`，再执行任何用户 callback；重入得到同一 pending Promise | F2 三测：同步重入同 Promise、gate 未释放不毁连接；EIO/string/undefined 只一次 callback；返回自身 close Promise 明确拒绝为 `MCP_TLS_LISTENER_UNAVAILABLE_CYCLE`，不假完成 |
| F3 物理 close | P3 throw/callback：close reject 原错误但 `listening=true`、`actualClose=false`；P9：主码正确但真实监听仍存在 | 仅以真实 `close` 事件 + `server.listening===false` 判 closed；创建时保存 `https.Server.prototype.close`，实例 close throw/callback error 时只做一次原生补救；2×1000ms 有界确认，仍不 closed 则 `MCP_TLS_LISTENER_CLOSE_UNCONFIRMED`；startup 失败保留主错误并附 `cleanupError`/`resourceUnclosed` | P3 throw/callback 均 `sameError=true`、`actualClose=true`、`listening=false`；P9 主码不变、`listening=false`、port 可重绑；F3 回归逐项复验 |
| F4 实际生成根 ACL | P4：`private/certs` 的 `AreAccessRulesProtected=false`，仅祖先 `private` 为 true | 取消 `private/certs` 子目录；直接把 `privateRoot` 设为实际 certs 生成根，先由原 `createNativeMcpPrivateStore` init 保护，再用真实 Get-Acl 核 `protected`/owner SID，之后才执行任何 OpenSSL keyout；失败路径 finally 只清已核根 | P4 `certs.protected=true`、当前 SID owner；F4 回归断言 `D:P`、owner SID 一致；`tls-material.json` 记录 `actualCertsRootProtected=true` |
| F5 文档措辞 | 原报告“未开 session ticket”易被理解为禁用恢复 | 改为“未新增 session ticket 管理或 CA 环境扩展；标准 Node 默认 TLS 行为（含默认会话恢复）仍适用”；未改 TLS 功能 | P10 `sessionResumed=true`；报告两处措辞已修正 |

## 2. 关闭/清理顺序（F1/F3 实施顺序）

1. `stopAccepting()` 先同步关 gate，并调用实例 `server.close` 请求停止新连接；保留已核 `closeIdleConnections` 实例适配，旧 keepalive 仍可得到 503。
2. 立即发布 `shutdownPromise`，再发布 `settlementPromise`，之后才调用 `onUnavailable(reason)`；同步重入直接拿同一 pending Promise。
3. 等 settlement 成功或失败；失败不吞，记录后继续收口。
4. 只销毁本宿主 socket 集合中的连接。
5. 等真实 `close` 事件且 `server.listening===false`；若实例 close throw/回调错误或 1000ms 内无事件，用保存的 `https.Server.prototype.close` 做**一次**补救，再等 1000ms。
6. 仍无真实 close 事件则记 `MCP_TLS_LISTENER_CLOSE_UNCONFIRMED`；close/startup 失败用原错误/`AggregateError` 暴露，不以 Promise 拒绝冒充物理关闭。
7. startup address mismatch：不再调用 onUnavailable；撤 runtime error handler，走同一 close/救援/确认路径，主错误码保留，cleanup 诊断附在 `cleanupError`，未收口时 `resourceUnclosed=true`。

## 3. 验证与证据

| 检查 | 结果 | 证据 |
|---|---|---|
| 独立探针红（固定 394c3aa） | 11 tests，5 pass，6 fail；P1/P2/P3×2/P4/P9 失败，exit 1 | `artifacts/m6-ds-https-listener/rework1-red-probe.log`、`rework1-red-facts-v26.13.0.json` |
| 独立探针绿 | 11 tests，11 pass，0 fail，exit 0；P1/P2/P3/P4/P9 全绿，P5–P8/P10 保持 | `rework1-green-probe.log`、`rework1-facts-v26.13.0.json` |
| 正式 suite 最终 | 27 tests，27 pass，0 fail/skip/cancel，exit 0（原 18 + F1×2/F2×3/F3×3/F4×1） | `rework1-green-suite.log` |
| Electron 生命周期/keepalive 定点 | Node v24.20.0 / Electron 44.2.0；P1/P2/P3×2/P7/P9 共 6 tests，6 pass，exit 0 | `rework1-electron-lifecycle.log`、`rework1-facts-v24.20.0.json` |
| 语法 | 4 个新增/修改 JS `node --check` exit 0 | 本报告命令记录 |
| 材料 | OpenSSL 固定 SHA 匹配；实际 certs 根 protected/owner 核验；`existsAfter:false`；PEM/私钥未入报告/git | `tls-material.json`、`tls-material-cleanup.json`、`rework1-facts-*.json` |

命令：
```text
node --test --test-timeout=45000 tests/m6-mcp-tls-listener.test.mjs
node --test --test-timeout=45000 tests/m6-mcp-tls-listener-rework1-probe.mjs
ELECTRON_RUN_AS_NODE=1 C:/Program Files/Paseo/Paseo.exe --test --test-timeout=45000 --test-name-pattern="^P[12379] " tests/m6-mcp-tls-listener-rework1-probe.mjs
node --check stage/terminal-chat/native-mcp-tls-listener.mjs
node --check tests/m6-mcp-tls-listener.test.mjs
node --check tests/m6-mcp-tls-listener-fixture.mjs
node --check tests/m6-mcp-tls-listener-rework1-probe.mjs
git -c core.whitespace=cr-at-eol diff --check
```

## 4. 哈希、范围与资源

- 固定 C：`3a05fbbff5bdee06dfede9354a0a3c90746fee68dc42c9d40ba945c8f94cc548`。
- 修改 listener：`8e1c71aafe3912fadbd0f5755f590ad4cf81699f1735d5b967de372fe18ae354`。
- test：`5fef9ee3ae02988ef9940325222d862b7fb42c1502692edf24f543b2dd4062b4`；fixture：`e7666ddb945d5d3526b3e5df884eee11a88077ef2d950ea859381fc53b19b9fd`；probe：`76799b32972889d80b8319fc155e79665c00ae9c108b0b6e5844466e60cf9c06`。
- OpenSSL：`063E62DCC027FC5DBB1343DE631F02A9291F8B1DF0B4E37012E49A03D525AAD4`。
- 仅改本 listener、同前缀 test/fixture、新增独立探针/rework1 证据/报告；未改 A/B/C/store/guard/launcher/runtime/安装包/配置；未接 coordinator、未新增 MCP 工具/adapter/active 表。
- 未启动 daemon/Claude/模型/真实 cap/浏览器；仅自有随机 loopback 与固定 OpenSSL/Electron 子进程；未使用禁用端口；测试后临时根 0、子进程自然退出。
- `closeIdleConnections` 实例适配保留；未删除、未扩大重构。

## 5. 剩余边界（交复验）

1. 仍是独立 listener + 真实 C 字节 + fake admission 组合，不是 B store/coordinator/产品入口接线。
2. F2 直接返回自身 close Promise 已明确拒绝为 cycle；任意自造 thenable 深层循环仍属调用方契约边界，未用短超时假释放。
3. F3 的物理确认使用真实 close 事件 + 两次 1000ms 有界等待和一次保存的原生 close 补救；若标准操作仍无法关闭，close 明确拒绝/附 `resourceUnclosed`，不声称成功。
4. F4 只保护实际测试 certs 根；未写用户 CA/信任库，未改产品 ACL。
5. F5 仅文档措辞；未禁用 TLS 会话恢复，标准 Node 默认行为仍适用。

## 6. 关键位置

- `stage/terminal-chat/native-mcp-tls-listener.mjs:32` — 入口/校验。
- `...:56` — 有界物理 close 等待；`:67` — 一次原生 close 补救；`:84` — 实例 close 请求与错误记录。
- `...:102` — 先发布 settlement Promise 再调用 onUnavailable；`:119` — 真实 close 事件/补救确认；`:127` — 统一收口；`:141` — 先发布 shutdown Promise；`:149` — close 入口。
- `...:179` — runtime server error 自动 beginShutdown；`:216` — startup cleanup 主错误/诊断保留。
- `tests/m6-mcp-tls-listener.test.mjs:523` — F1；`:586` — F2 重入；`:613` — F2 EIO/非 Error/undefined；`:640` — F2 cycle；`:654` — F3 throw/callback；`:686` — F3 startup；`:719` — F4 ACL。
- `tests/m6-mcp-tls-listener-fixture.mjs:159` — 实际 ACL 读取；`:183` — 实际 certs 根先 init 再生成；`:228` — 根校验删除。
- `tests/m6-mcp-tls-listener-rework1-probe.mjs` — 独立验收探针适配副本（仅改导入/事实路径）。

完成暂停，交原 Sol 复验；不接下一段、不改运行树。

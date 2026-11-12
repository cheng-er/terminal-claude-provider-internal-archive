# M6-DS-HTTPS宿主实施报告

**状态：DONE_WITH_CONCERNS（独立待 Sol 验收；不是产品 MCP 整体通过，未部署、未迁移、未改默认入口）**

> 返工1（F1–F5，基线 `394c3aa`）见 `M6-DS-HTTPS宿主返工1报告.md`；本页保留首轮交付记录，F5 措辞及已被返工取代的生命周期/清理描述已按复验更新。

- 工作树：`C:/Users/程环宇/.paseo/worktrees/1qvms7fx/terminal-native-ds-https-listener-1112`
- 固定基线：`a31836bec476aa112392696bd638979e03b54989`，开工 HEAD/status 核验一致且干净。
- 实施 commit：`6432d17`（仅新增本报告之外的模块、测试、证据；本报告随后的文档 commit 单独记录）。
- 固定 C transport：`7e27d1c` 的 `stage/terminal-chat/native-mcp-transport.mjs`，本树 SHA256 `3a05fbbff5bdee06dfede9354a0a3c90746fee68dc42c9d40ba945c8f94cc548`，提交前后未改。
- 未改 A/B/C 既有产品、测试、guard/store/coordinator/launcher/安装包/配置；未接未交付 store 或 coordinator；未新增 MCP 工具、adapter 或 active 表。

## 1. 稳定 API

```js
startNativeMcpTlsListener({
  port,          // 整数 1..65535，固定 127.0.0.1，无 0 生产参数
  tls: {keyPem, certPem}, // 可信内存材料；防御复制，仅取这两字段
  handleRequest, // 既有 C handler；true=已处理，false=404
  onUnavailable, // 可信停止闭包；close/不可恢复 server error 时恰好一次
}) -> Promise<frozen {origin, stopAccepting, close}>
```

- 只在真实 `listen` 成功且 `server.address().port === port` 后生成 `origin = https://127.0.0.1:<port>`；无 HTTP fallback、redirect、随机换端口。
- 绑定失败保留原错误（`EADDRINUSE` 的 `code`/`port`），清理本次 server，不返回 origin，不调用 onUnavailable。
- TLS 只喂标准 `https.createServer({key,cert,minVersion:'TLSv1.2',handshakeTimeout:10000})`；缺字段、加密私钥（含 `BEGIN ENCRYPTED PRIVATE KEY`/`Proc-Type: 4,ENCRYPTED`/`DEK-Info`）和无效 key/cert 拒绝。未新增 session ticket 管理或 CA 环境扩展；标准 Node 默认 TLS 行为（含默认会话恢复）仍适用。
- 错误码限定为 `MCP_TLS_LISTENER_INVALID_CONFIG`、`MCP_TLS_LISTENER_INVALID_TLS`、`MCP_TLS_LISTENER_ADDRESS_MISMATCH`；关闭聚合错误为 `MCP_TLS_LISTENER_CLOSE_FAILED`。HTTP 错误响应为空 body，不回显 secret/raw error。

## 2. 请求前置检查与 C 透传

顺序固定为：gate → 真实 TLS socket/协议/loopback/绑定端口 → Host → Origin → 路径 → C handler。检查全部在 C 的鉴权/body/业务之前。

- socket：必须是 `tls.TLSSocket`、`encrypted === true`、`getProtocol()` 为 TLSv1.2/1.3、`localAddress`/`remoteAddress` 实际 loopback、`localPort === boundPort`；不要求 `socket.authorized`，不读 `Forwarded`/`X-Forwarded-*` 作为身份。
- Host：`rawHeaders` 中恰好一个 Host，且精确等于 `127.0.0.1:<port>`；错误 authority/端口、重复 Host 拒绝。
- Origin：无 Origin 允许；有则必须精确等于本 origin；重复 Origin 拒绝。
- 路径：仅接受规范小写前缀 `/native-mcp/` 加 8..128 个 `[a-zA-Z0-9_-]`；不接 `/native-cli`、`/terminal-chat/hooks`、根或其他路径，不接受 query/fragment/percent/dot/反斜线/absolute-form。非 MCP 前缀固定 404，MCP 前缀但形状异常固定 400，均空 body。
- GET/POST/DELETE 等 MCP 方法原样交 C 判断，不自制业务响应/握手；错误前置时 C/body/auth 计数为 0。
- `handleRequest` 返回 true 不额外写响应；false 写 404 空 body；抛错时未发头写 500 空 body，已发头销毁响应；不记录 raw error。

## 3. 生命周期

- `stopAccepting()`：同步置 gate 关闭并调用 `server.close()` 停止新 TCP 连接，幂等。之后到达的请求（包括旧 keepalive 上的新 HTTP）先得 503，不触 C。
- Node 26 的 `server.close()` 会调用 `closeIdleConnections()` 关闭空闲 keepalive；为满足“旧 keepalive 新请求 503”的字面语义，本模块只在该 server 实例上把 `closeIdleConnections` 置为 no-op。监听仍由 `server.close()` 停止，连接统一由 `close()` 在 C settlement 后从本宿主 socket 集合销毁。此适配需 Sol 独立确认。
- `close()`：返回同一 Promise；先 `stopAccepting()`，同步立即 `onUnavailable('close')`（不等 server.close 完成），与 server 关闭并行；等 onUnavailable 成功或失败后，才销毁本宿主拥有的 socket，再等 server 实际 closed。onUnavailable 失败不吞，仍清连接/监听器，抛原错误；多重失败抛带原 `cause` 的 `AggregateError`。
- 运行期不可恢复 server error：撤 gate、`onUnavailable('server-error')` 恰好一次，并自动进入与显式 `close()` 相同的收口流程（settlement 后销毁自有 socket、等待实际 close）；后续 `close()` 返回同一 Promise 并以该错误 reject，不产生 unhandled rejection。
- onUnavailable 长期不 settle 时 `close()` 允许等待，不用 `Promise.race` 假释放；测试用门闩证明 pending。
- TLS `handshakeTimeout` 固定 10s，只限握手层；未新增模型/请求短超时。socket error 监听只防止连接错误造成未处理异常，不改变 C 的 settlement 结果。

## 4. 红绿与验证

- 红：`node --test --test-timeout=45000 tests/m6-mcp-tls-listener.test.mjs`，模块缺失 `ERR_MODULE_NOT_FOUND`，exit **1**，fail 1。日志 `artifacts/m6-ds-https-listener/01-red.log`。
- 绿：同一命令最终 **18/18 通过，exit 0，fail/skip/cancelled 0**。日志 `artifacts/m6-ds-https-listener/05-green-final.log`。
- `node --check` 三个新增 JS：exit **0,0,0**；`git diff --check`：exit **0**。
- 固定 C、模块、测试、helper、openssl 的 SHA256 与命令 exit 见 `artifacts/m6-ds-https-listener/verification.json`。
- 场景映射见 `artifacts/m6-ds-https-listener/scenario-map.md`，摘要：

| 场景 | 测试 |
|---|---|
| L1 正常 HTTPS + 真实 C 转发 | `L1 real HTTPS host forwards through the fixed C transport...` |
| L1 TLS 下限 | `L1 minimum TLS1.2 is negotiated and TLS1.1 is rejected` |
| L2 plain/错 CA/错 IP SAN/同端口冒名 | `L2 plain HTTP, wrong CA, wrong IP SAN and a same-port impostor...` |
| L3 Host/Origin/forwarded/路径/方法/body | `L3 host, origin, forwarded headers and path checks...` |
| L4 EADDRINUSE/无 fallback | `L4 EADDRINUSE preserves the original error...` |
| L4 非法配置/材料 | `L4 rejects invalid config and TLS material without listening` |
| L5 在途连接 close gate | `L5 close gate rejects a new request on an active keepalive connection...` |
| L5 空闲 keepalive 503 | `L5 stopAccepting leaves an idle keepalive connection able to receive only a 503` |
| L5 真实 C settlement 门闩 | `L5 real C close remains pending until the original settlement is released` |
| L6 启动错误 + cleanup 错误 | `L6 startup failure preserves the main error when cleanup also fails` |
| L6 onUnavailable EIO | `L6 synchronous EIO still closes sockets/listener...` |
| L6 string/undefined | `L6 string and undefined onUnavailable failures are preserved` |
| L6 C settlement 失败 | `L6 real C settlement failure is not swallowed...` |
| L6 单 callback/并发 server error | `L6 repeated close and stopAccepting share one callback...` |
| L6 运行期 server error | `L6 a server runtime error without an earlier close...` |
| L7 handler false/throw/已发头/断连 | `L7 handler false, throw and throw-after-headers...` / `L7 a client disconnect...` |
| L8 导入无副作用 + C 字节不变 | `L8 import has no listener side effect and the fixed C bytes are unchanged` |

**真实 C 组合说明**：L1/L5/L6 使用本树固定 C 的真实 `createNativeMcpTransport` 字节（SHA256 已核），配最小 fake admission 与真实 loopback HTTP 上游；这证明 listener 与 C 的 handler/close 组合，不证明 B store/coordinator/产品接线，也不冒充产品 MCP 通过。

## 5. 材料、工具与资源

- 仅用 `C:/Program Files/Git/usr/bin/openssl.exe`，实测 SHA256 `063E62DCC027FC5DBB1343DE631F02A9291F8B1DF0B4E37012E49A03D525AAD4`。
- 先用本树 `createNativeMcpPrivateStore` 初始化专用 `privateRoot`（current SID protected DACL），再生成 1 天自有 CA/leaf；SAN 覆盖 `IP:127.0.0.1` 与错误场景 `IP:127.0.0.2`；另生成独立错 CA 与 AES256 无口令私钥用于拒绝测试。
- 材料仅在批准的临时目录；测试后核绝对根前缀并删除，`tls-material-cleanup.json` 记录 `existsAfter:false`。PEM/私钥未写入报告、日志或 git。
- 所有服务只绑 `127.0.0.1` 随机端口；未使用 16868/18468/19660/19468/19662，未启动 daemon/Claude/模型/真实 cap，未下载依赖/开浏览器。测试 runner 退出，无临时根残留。

## 6. Paseo 写法参照与不适用范围

- R1 入口封闭：固定 port/tls/handler/onUnavailable 形状，拒绝缺字段和非法材料；但未照搬 zod，也未对 tls 额外字段做 `.strict()`（防御性只复制两字段，忽略额外字段）。
- R3 薄组合：listener 只包标准 https server 与既有 C handler，不复制 C 的转发/结算，不建第二 adapter。
- R4 生命周期：close 幂等、保留原错误、先撤准入再收口；不照搬子进程/SIGTERM 部分。
- R9 超时：只用标准 `handshakeTimeout=10000`，不引入模型/工具短超时；未使用官方 Windows 进程封装。
- R11 传输/准入分层：listener 不拥有 MCP 准入；Host/Origin/path 是传输前置，run 授权/收据仍由 C 注入。
- R12 稳定错误码/受限证据：`MCP_TLS_LISTENER_*`、空错误 body、不记录 secret/raw error；不照搬 token store/TTL/consume。
- 官方 compiled dist 只作结构参照，未当格式规范；未新增任务系统/MCP 工具/私有文件 store。

## 7. 范围缺口与待 Sol 确认

1. 任务单指定的 `rootterminal-native-1112/M6-A-MCP最小接线清单.md` 第 69 节在本机不存在（该目录不存在，只有 `M6-A-MCP最小接线清单任务.md` 存根）；本实施按“本单精确 API 优先”执行。若 A 清单另有约束，请 Sol 对照。
2. L1 是 listener + 真实 C 字节 + fake admission + 真实 loopback 上游，不是 B store/coordinator 或产品入口接线。
3. Node 26 `closeIdleConnections` 实例覆盖是为满足空闲 keepalive 503 的适配；若验收要求绝不覆盖标准 server 方法，需要主会话裁定替代语义。
4. 运行期 server error 的 onUnavailable reason 固定为 `'server-error'`；原错误通过 close reject 暴露，不放进 callback 参数。
5. `close()` 对可信 onUnavailable 的不 settle 是无限等待（按单要求），调用方必须自行收尾。
6. 未实现 HTTP/2、mTLS/client 证书认证、session ticket 管理/CA 环境扩展、代理/forwarded 权威；均超出本单。标准 Node 默认 TLS 行为（含默认会话恢复）未禁用。
7. 返工1 后启动 cleanup 错误不再被静默忽略：优先保留主错误，同时附加 `cleanupError`/`resourceUnclosed` 诊断，并用一次保存的标准原生 close 做有界补救；runtime close 错误同理由 close reject/聚合暴露。详见 `M6-DS-HTTPS宿主返工1报告.md`。
8. 测试证书仅 1 天且只在临时目录；未写用户 CA/信任库/全局 env。

## 8. 关键位置

- `stage/terminal-chat/native-mcp-tls-listener.mjs:30` — `startNativeMcpTlsListener` 入口与参数校验。
- `...:54` — 标准 `https.createServer`（TLS1.2 下限、10s handshake）。
- `...:58` — 仅本实例抑制 `closeIdleConnections`，保留空闲 keepalive 供 503 收口。
- `...:64-86` — TLS/socket/Host/Origin/path 前置检查与 C handler 调用。
- `...:88-93` — 运行期 server error 撤 gate/onUnavailable 一次。
- `...:129-141` — `stopAccepting` 同步 gate + `server.close`。
- `...:143-159` — `close` 同 Promise、先 onUnavailable、后销毁自有 socket、聚合错误。
- `...:161` — frozen `{origin,stopAccepting,close}`。
- `tests/m6-mcp-tls-listener.test.mjs:57` — L1 真实 C 组合。
- `...:130` — L2 拒绝矩阵。
- `...:158` — L3 前置检查与透传。
- `...:216` / `...:233` — L4 bind/config。
- `...:248` / `...:290` / `...:318` — L5 gate/空闲 keepalive/C settlement。
- `...:365-480` — L6 失败与单 callback。
- `...:483` / `...:507` — L7 handler/断连。
- `...:523` — L8 导入副作用与 C hash。
- `tests/m6-mcp-tls-listener-fixture.mjs:159` — 专用 privateRoot + 1 天证书生成；`:195` — 根校验与删除。

本报告与实现 commit `6432d17` 一起构成 DS-2b 独立候选；完成暂停，交新 Sol 独立验收，不再派活、不接下一段、不改运行树。

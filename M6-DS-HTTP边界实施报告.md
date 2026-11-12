# M6-DS-HTTP 边界实施报告

状态：DONE。DS-2a（hooks HTTP 与 MCP/CLI 命名空间隔离）实现和定向验证完成，等待 6.1 Sol 独立验收；本候选不是可部署的 MCP 产品。

| 四态 | 本线结论 |
|---|---|
| DONE | 边界、定向测试、证据和清理完成，待独立验收。 |
| DONE_WITH_CONCERNS | 不适用。 |
| NEEDS_CONTEXT | 不适用。 |
| BLOCKED | 不适用。 |

## 基线与提交

- 工作树：`C:/Users/程环宇/.paseo/worktrees/1qvms7fx/terminal-native-ds-http-boundary-1112`，branch `terminal-native-ds-http-boundary-1112`。
- 基线：`a31836bec476aa112392696bd638979e03b54989`（开工时 HEAD 与 status 已核；工作树干净）。
- 实现提交：`4c34be4944c5e108428701d40082c91476828e11`（产品代码、测试、证据同一固定提交）。
- 报告单独随文档提交交回；均为本地提交，未 push / merge / 部署。

## 结果

在 `createHookHandler` 最前面、调用 `handleRequest`、读取 body 或访问 `Authorization` 之前完成 request-target 判定：

| 判定 | 条件 | 响应 |
|---|---|---|
| `invalid` | 空/非字符串、非 origin-form、绝对 URL、network-path `//`、反斜线、控制字符/DEL、fragment `#`、path 内任意 `%`（含 `%2f`、`%6e`、`%252f` 及非法 percent）、path 内非可见 ASCII、`.`/`..` dot-segment、重复分隔符、`*`、authority-form | 400，空 body，`Connection: close`，`Cache-Control: no-store` |
| `reserved` | 严格小写的 `/native-mcp`、`/native-cli` 根及 `/` 子路径，带 query 同样命中 | 404，空 body，同样有界收尾 |
| 大小写变体 | `/Native-MCP`、`/NATIVE-CLI/...` 等 | 固定 400，不交扩展 |
| `allowed` | 其余规范 origin-form 路径 | 原流程不变；`handleRequest` 收到未修改的 `req.url` |

- 无 runtime/request 开关；不按 Bearer、callback 返回值、TLS 转发头放行。拒绝发生在 `handleRequest` 之前，`handleRequest` 的返回值无法绕过。
- 查询部分不做路径解码；`/native-mcp?x` 仍按 path 命中；`/safe?next=/native-mcp/x` 和 `/native-mcp-other`、`/native-cli-other` 交原扩展。
- 原 hooks 仍按完整 `req.url` 精确匹配：`/terminal-chat/Stop?x=1` 仍 404；合法 POST、错误 method/shape、未受管 session 无 header 空 200、PermissionRequest/PreToolUse 路由均保持。
- 公开接口未变：`createHookHandler({directory,log,interactions,handleRequest})`、`startHookServer({directory,port,log,handleRequest})` 签名不变；新增同目录纯 helper `hook-request-target.mjs`，只导出 `classifyHookRequestTarget`。

## 原 HTTP MCP 不兼容边界

- coordinator 的 `mcp.handle` 只挂 HTTP `/native-mcp/<uuid>`；本边界先返回 404，因此旧 HTTP MCP 集成有意不可用。本提交不能单独部署，也不能宣称原 MCP 产品通过。
- `tests/m6/mcp-coordinator.test.mjs` 的旧断言（HTTP MCP 期望 200/503）因此失效：基线 7/7 通过；本边界后 7/7 失败，实际状态 404。未修改该测试，也未用裸 C callback 绕过。HTTPS MCP listener 尚未实现，需后续接线。

## 验证与证据

证据目录 `artifacts/m6-ds-http-boundary/`，已随实现提交纳入。所有测试 server 均监听 `127.0.0.1:0`，未使用固定端口，未启动 daemon/模型/真实 MCP/用户配置。

| 命令 | 实际结果 |
|---|---|
| 基线 `node --test --test-timeout=45000 tests/r3/m5-3-http.test.mjs tests/r3/m5-3b-multi.test.mjs`（开工前一次） | exit 0；11 pass / 0 fail / 0 skipped |
| 新测试红：`node --test --test-timeout=45000 tests/m6-http-namespace.test.mjs`（实现前） | exit 1；1 pass / 7 fail（H5 在基线通过，其余失败） |
| 新测试绿：同一新测试（实现后） | exit 0；8 pass / 0 fail / 0 skipped |
| 最终三文件联合：`node --test --test-timeout=45000 tests/r3/m5-3-http.test.mjs tests/r3/m5-3b-multi.test.mjs tests/m6-http-namespace.test.mjs` | exit 0；19 pass / 0 fail / 0 skipped / 0 cancelled，duration 3357.9705 ms |
| 基线旧 MCP：`node --test --test-timeout=45000 tests/m6/mcp-coordinator.test.mjs`（实现前一次） | exit 0；7 pass / 0 fail；58920.2996 ms |
| 边界后旧 MCP：同一命令（一次有界对照） | exit 1；0 pass / 7 fail；失败均为 404 取代 200/503，符合 H7 |
| `node --check` 三个改动/新增 JS | 均 exit 0 |
| `git -c core.whitespace=cr-at-eol diff --cached --check` | exit 0 |

对应日志：`red-new-tests.log`、`green-new-tests.log`、`final-three-files.log`、`baseline-r3-http.log`、`baseline-mcp-coordinator.log`、`old-http-mcp-test-after-boundary.log`、`commands.txt`。

## 失败模式 → 测试映射

| 编号 | 断言 | 测试 |
|---|---|---|
| H1 | 两 namespace 根/子路径/query × GET/POST/DELETE 均 404 空 body；callback 0；目录无变化 | `tests/m6-http-namespace.test.mjs:84` |
| H2 | callback 写标记/throw/返回 handled 均不被调用；fake `Authorization` getter 与 body iterator 访问 0；真实 HTTP 不断 body 仍收到 404 | `tests/m6-http-namespace.test.mjs:100`、`:112` |
| H3 | percent（`%2f`/`%6e`/`%252f`/非法）、反斜线、absolute-form、`//`、dot-segment、fragment、重复分隔、大小写变体 → 400/404，callback 0；handler 单测 + raw HTTP 双覆盖 | `tests/m6-http-namespace.test.mjs:131`、`:154` |
| H4 | `/native-mcp-other`、`/native-cli-other`、`/safe?next=/native-mcp/x` 正常交扩展，URL 原样 | `tests/m6-http-namespace.test.mjs:172` |
| H5 | MessageDisplay/Stop/StopFailure 正常写流；PermissionRequest/AskUserQuestion 达 interactions；Bash PreToolUse 空 200；错误 method/shape、无 header 空 200 且不读 registry；r3 原测试通过 | `tests/m6-http-namespace.test.mjs:183` 及最终联合运行 |
| H6 | 10 次重复拒绝、10 次客户断开无 unhandled；随后正常扩展请求 200；`getConnections` 归零 | `tests/m6-http-namespace.test.mjs:217` |
| H7 | 旧 `mcp-coordinator.test.mjs` HTTP MCP 断言失效已记录，未改测试 | `baseline-mcp-coordinator.log`、`old-http-mcp-test-after-boundary.log` |

HTTP parser 自拒的 raw 控制字符不冒充 handler 覆盖：真实 HTTP 用例只断言 400；产品分类由 H3 直接 handler 单测覆盖，测试内已用 `t.diagnostic` 注明。

## Paseo 参照与不适用范围

参照 `D:/CCSwitch/RemoteAgent/jobs/collab-hardening-1101/m6-native-1111/ds-paseo-style-1112/Paseo原生编码参照.md` 的以下条目，只取结构，不模仿官方 dist 排版：

- R1 入口先封闭再进业务：`classifyHookRequestTarget` 是固定、封闭、无运行时开关的前置判定；不是 zod schema，也不声称官方有同款。
- R3 薄组合：只新增一个同目录纯 helper，`createHookHandler` 保持原工厂和调用方契约，未另起 server/transport/store。
- R4/R9 收口：只采用“失败不挂起、关闭有界”边；拒绝响应 `Connection: close`，测试 finally 先 `closeAllConnections` 再有期限 `close`。本线无子进程/超时/终止树，其余不适用。
- R12 稳定边界与受限证据：固定 400/404、空 body，不回显路径/请求/Authorization；不新增日志字段或错误 taxonomy，允许路径的原异常/日志契约不变。

未套用：R2 capability、R5 prompt/cancel、R6 MCP 配置合成、R7 私有文件/ACL、R8 token store、R10 工具目录、R11 传输/准入；报告第 4 节 C1–C8 检查表以 TLS 私密材料 store 为主，本线不新增其义务。官方编译产物不作为格式规范，hook-server 相邻写法与本任务精确语义优先。

## 源码 SHA256（实现提交内）

```text
c68b459acf4f1b0ebbb342cf83a65d1e790383b174f8af4efaafbbaa6dee3ade  stage/terminal-chat/hook-server.mjs
827a7666186da5fafa7fc2a2f07a367ba7abe51d066ebcba4719a4e63c6769a3  stage/terminal-chat/hook-request-target.mjs
8727a6b67ed99aedad5901ff0f459c1a87d9e048e5507efc0cfedafa2f8fed1c  tests/m6-http-namespace.test.mjs
```

## 资源清理与范围

- 测试临时目录均在 `os.tmpdir()` 下，`finally` 删除；server 先 `closeAllConnections` 再 3 秒期限内 `close`；未监听固定端口、未触碰历史 PID 30336、未 kill 其他进程。
- 未读写其他实施工作树、未读写长期记忆库、未派子智能体、未调用其他模型/CLI、未修改旧测试断言。

## 未决风险 / 需要主会话

1. 本线只做 hooks HTTP 边界；HTTPS MCP listener 未实现。整合前旧 HTTP MCP 明确不可用，不能以本候选单独部署或冒称原 MCP 产品通过。
2. 大小写变体固定 400，是任务允许的二选一；若后续 HTTPS 路由采用大小写不敏感匹配，需要重新对齐口径。
3. path 内任意 `%` 与 path 内非可见 ASCII 均拒绝；query 完全不解码。该保守策略尚无真实 hooks 客户端边界样本，整合时如遇合法非 ASCII path 需显式裁定。
4. 旧 `tests/m6/mcp-coordinator.test.mjs` 仍是 HTTP MCP 预期，后续 HTTPS 接线时需由主会话决定替换或新增测试，不能把当前 7/7 失败当成产品回归。

## 关键位置

- `stage/terminal-chat/hook-server.mjs:6`：有界拒绝 helper，不读 body/Authorization。
- `stage/terminal-chat/hook-server.mjs:20`：扩展前 invalid/reserved 前置判定。
- `stage/terminal-chat/hook-request-target.mjs:9`：规范 origin-form 与 namespace 分类器。
- `tests/m6-http-namespace.test.mjs:84`：H1–H6 定向测试（H1 起）。

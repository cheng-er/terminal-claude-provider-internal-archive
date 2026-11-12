# M6-C 逐run本机MCP传输入口实施

状态：DONE_WITH_CONCERNS。新增独立handler及真实随机loopback合成测试；**不是产品MCP接通、上线许可或整体终验**。A负责实际接线和上游归属，B负责共享准入/持久收据/换代与私密文件。本模块未修改A/B现有文件，不启动真实daemon、模型或UI，不接触16868/18468/19660/19468。

## 稳定接口v1

```js
import {createNativeMcpTransport} from './native-mcp-transport.mjs';
const transport = createNativeMcpTransport({
  routePath, // /native-mcp/<8..128字符不含query的opaque-run-route>
  secret,    // B提供独立随机本地run secret；至少32个可打印ASCII字符
  identity: {agentId, sessionId, runId, epoch}, // sessionId为ACP sid，不是provider session UUID
  adapter: {begin, complete, unknown},
  log,                    // 可选：仅安全事件码/HTTP码/四个身份字段/requestRef
  allowedOrigins: [],     // 默认拒绝所有带Origin的请求；显式精确白名单，不支持通配
  maxRequestBytes: 16777216,
  maxJsonEvidenceBytes: 16777216,
  maxSseEventBytes: 16777216,
});
// 交给共享server的独立路由分派；不匹配时不写响应，返回false。
if (await transport.handle(req, res)) return;
// 然后才调用既有hook等handler。
await transport.close();
```

`handle`返回Promise<boolean>；匹配的请求由本模块处理。`close`拒绝新请求、销毁本模块活跃连接并等待begin/结算完成，**不关闭共享HTTP server**。unknown回调失败时close抛安全错误`code=MCP_SETTLEMENT_FAILED`；A应继续安全关闭listener并保留B的未决证明，不能清空收据当成成功。

### B/A注入签名与硬前提

```ts
begin({
  identity, requestRef,
  httpMethod,              // 明确是HTTP方法
  rpcMethod,               // POST合法单条JSON-RPC方法；GET/DELETE等为null
  signal,                  // 下游断开/handler关闭的AbortSignal
  onReceipt,               // 同步观察函数，参数{receipt, generation}
}): Promise<{
  receipt,                 // 非空opaque引用；建议稳定字符串；同一次begin保持同一引用
  generation,              // 非负安全整数或1..128字符ASCII标识
  upstream: {url, headers} // 仅来自A可信正式配置；不能从客户端/旧run回填
}>

complete({receipt, identity, requestRef, generation, evidence}): Promise<void>
unknown({receipt, identity, requestRef, generation, reason}): Promise<void>
```

1. begin必须在B**同一recovery锁**内验证current、非pending、agent/ACP sid/run/epoch与generation，并先持久化在途凭据；**返回前释放锁**。C随后才发HTTP网络请求，不持该锁等工具/SSE。所有换代写者必须看到在途/unknown，不能只让CLI guard看见。
2. 持久化成功后立即调用`onReceipt({receipt,generation})`，先于其他await/可能抛错。普通返回也携带同一引用；异常可携带`error.receipt/error.generation`作为结构化补充。C会记录所有已通知引用，即使begin后来抛错、下游在begin返回前断开或close，也逐一unknown，不发上游。**若B既没通知也没返回/附带已落盘引用，C无法凭空发现它；B必须自行保留unknown，不能遗忘收据。**
3. begin拒绝码`MCP_RUN_REJECTED`→403；未决/上游不可用及其他错误→安全503。原error/message/stack不输出。适配器Promise须有其自身有限的锁/IO收尾并响应signal；永久不返回的begin不能由C假造已结算，A关闭期限仍须保留未决。
4. complete必须持久化验证结果；若其失败，C调用unknown。unknown再失败，C记录SETTLEMENT_FAILED、保留B原在途状态，close显式失败；不自动重试、删凭据或假装settled。日志函数失败不会改变准入或收据；日志不是持久证明。
5. 可信映射必须是同一agent的loopback HTTP `/mcp/agents`，callerAgentId只出现一次并等于固定agentId。C复制URL/header快照，本请求不追随后续generation或run映射更新。身份只截取四个明确字段，不日志整份job。

## 实现边界

- 路由精确匹配；query、错误Host、非loopback连接、未列入白名单的Origin、错误本地Bearer、重复认证/归属头以及客户端上游/caller覆盖均拒绝。客户端Authorization只认证本地入口；上游Authorization仅用A注入值。cookie、任意扩展头、Location/Set-Cookie等不穿透。secret必须由B按run独立随机生成，本模块不写私密文件，Windows ACL仍归B验证。
- POST在begin前做**有界请求**UTF-8/单条JSON-RPC元数据校验，不解释工具或参数业务；默认16MiB，可明确配置。它不是任意大请求的流式上传器。请求原字节不重序列化，id不改写。响应通过Node pipeline/Transform真实流式背压，不用hook整包响应读取，不设工具短超时。
- 当前stateless协议：GET/DELETE经本地认证与begin归属核对后405，以not-forwarded结算，不访问上游。请求session-id/Last-Event-ID及上游session-id明确拒绝；不创建session、OAuth或跨代恢复。重定向不跟随且不透出Location；压缩响应在identity编码请求之外到来时明确失败，不剥编码后当JSON输出。
- 响应允许必要的Content-Type/Content-Length/MCP-Protocol-Version/Cache-Control/Retry-After；HTTP状态与JSON/SSE原字节保持，**明确拒绝的重定向/session/压缩协议返回502**。不实现工具、finishSubscriptions、消息队列、通知业务或第二套锁。
- 默认pending目标一律由begin拒绝；C没有初始化特许。A/B需以原版Claude测清初始化是否等待commit、被拒后如何恢复；不能把启动许可变成MCP业务许可。

## complete证据含义

| 请求/响应 | 结算条件 |
| --- | --- |
| 有id的JSON请求 | 完整2xx JSON、UTF-8正确、同类型同id、唯一result或合法error；HTTP流结束且下游write finish后，kind=rpc-result/rpc-error |
| 有id的SSE请求 | JSON-RPC frame合法，可含通知/服务端请求，唯一匹配id的result/error；无半截frame/错误id/重复终态，HTTP结束且下游write finish |
| 无id通知 | 仅202且空body为notification-accepted：只是传输接纳，**不是工具完成或agent完成** |
| HTTP结束但无匹配RPC终态、401/5xx、错id、截断、超证据上限、断连、主动abort | unknown；绝不把socket写成功、HTTP结束或abort当作未执行/已取消 |

evidence仅含kind/httpStatus/rpcId/responseBytes（not-forwarded没有RPC字段）；reason为固定安全事件码。JSON证据和单SSE事件默认各16MiB，超限仍保持响应原字节转发，但无法验证时unknown。SSE总流可长时持续，不缓存整条流；支持UTF-8跨块、LF/CRLF/CR、注释及多data行。

下游write finish只是本机HTTP观察，**不能证明Claude应用层已消费结果，也不能提供跨重连业务exactly-once**。C不重试POST；后续客户端重试/换代必须被B的unknown门槛拦住，直到有对账证据。B的真实结算与换代接线仍待A/B集成验证。

## 验证

先新增测试，在模块缺失时失败（`mcp-transport-red.log`，退出1），随后实现。所有服务仅本worktree自有 **127.0.0.1随机端口**，每项测试关闭上下游；合成HTTP上游不是daemon、模型或官方工具实现。

最终 `node --test tests/m6-mcp-transport.test.mjs`：**52/52通过，退出0，失败/跳过0**。同一套件通过Paseo Electron的Node模式再次执行也是 **52/52、退出0**，该命令不启动daemon。两份模块/测试语法检查和差异检查通过。完整日志、版本与数量见 `artifacts/m6-c/mcp-transport-tests.log`、`mcp-transport-electron-tests.log`、`mcp-transport-verification.json`。

覆盖：真实JSON/SSE/2MiB背压、锁释放时序、错误Host/Origin/secret、caller/地址/header覆盖、旧run/pending、GET/DELETE、URL caller不符、401/503/重定向/session、半截HTTP/SSE/错id/重复终态、无id通知、RPC error、UTF-8与证据上限、并发独立收据、换代阻断、结果未知不重发、客户端断开、close期间begin、begin落盘后异常/结构化引用/两引用、complete/unknown双失败、日志不含secret和错误URL、路由fallthrough与关闭后拒绝。

**测试适配器是假适配器**，只用于证明C何时调用begin/complete/unknown、网络何时启动和流结束如何判定。它没有证明B的真实锁/文件收据、A的正式capability引用及恢复/换代已经闭合；不能把52项标成产品MCP已打通。

## 交接与独立版本增量

- A挂载handler、绑定可信上游、管理入口生存期和generation；B提供上述共享准入/持久结算与私密launcher配置。需特别实测pending初始化、旧进程/后代入口撤销、handler重启后unknown恢复、真实finishSubscriptions完成/失败/权限及回放计数。
- 版本支持已独立提交 **83f523f**：精确beta.1/beta.2→组件hash表，迁移/字段组件套件96/96，不包含本handler。beta.1历史证据不变。新读取beta.2的auth/runtime-MCP/三存储组件等hash未变；bootstrap/manager整文件有变，但冻结的当前stateless MCP处理与MCP注入片段逐字相同。未认证其余server变化或真实恢复/通知链。
- 主会话最新转述的A beta.2 paired case：cold/ready/title/config两组保留nativeHandle/custom persistence.metadata，真实turn后converted丢失而legacy保留；unknown两组cold丢。**C未读取该A活跃产物。该实际新增损失继续阻断旧会话迁移，不能用96项组件通过抵消。** 后续仅报现有预检最小识别/实证补充，不改核心、自动搬字段或后台补写。

本提交仅新增native-mcp-transport、独立测试、本报告及mcp-transport-*证据，不修改A/B既有产品/运行数据；原工作区六份field-boundary文件的未提交改动保持原样。所有接口契约与版本独立提交已先发主会话；本次不执行上线。

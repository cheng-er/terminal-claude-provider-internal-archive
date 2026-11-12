# B→A 精确MCP接口 v1（本地候选已实现；尚未整体集成验收）

两个factory、共享收据、Windows私密store与launcher引用验证已在本地候选实现，不能把局部测试当成产品接通。C transport按7e27d1c/v1保持；无新增HTTP登记端点、无控制bearer、无另一存储层。主会话最新裁定采用同ACL机制的per-open私密上游快照。

## 类型

```ts
type Identity={agentId:string,sessionId:string,runId:string,epoch:number};
type OpenOwner={agentId:string,sessionId:string,generation:Generation};
type RunOwner=Identity & {generation:Generation}; // 本地run config generation
type Generation=number|string; // 非负safe integer或 /^[a-zA-Z0-9_.:-]{1,128}$/；严格保留类型
type PrivateRef={version:1,kind:'upstream-open'|'run-config',id:string,generation:Generation};
type Receipt=string; // 同native-send-receipts目录中的attemptId；不是agent身份
type Upstream={url:string,headers:Record<string,string>};
type NativeRunLease=object; // B分发的opaque引用；空对象不能伪造，通过私有WeakMap与scope校验
type MaybePromise<T>=T|Promise<T>;
```

A将正式ACP `params.mcpServers:[{name,type,url,headers:[{name,value}]}]`做纯转换并核验目标。headers转换成普通对象前拒绝大小写重复名，尤其重复Authorization；仅接受A已核对的loopback HTTP `/mcp/agents`，callerAgentId恰一次且等于正式agent。不能从terminal传入任意URL/headers建立可信映射。

## 共享真实adapter（已导出于native-run-guard.mjs）

```ts
createNativeMcpRunAdapter({
 directory:string,
 getRunSnapshot:(identity:Identity,context:{lease:NativeRunLease})=>MaybePromise<null|{
   identity:Identity,generation:Generation,state:'committed'|'pending'|'revoked'
 }>,
 getUpstreamSnapshot:(arg:{identity:Identity,generation:Generation,lease:NativeRunLease})=>MaybePromise<null|{
   generation:Generation,upstream:Upstream
 }>,
 waitMs?:number, // 默认12000，仅取锁等待上限；不race/超时截断已开始的本地IO
}):{
 begin(arg:{identity:Identity,requestRef:string,httpMethod:string,rpcMethod:string|null,
   signal?:AbortSignal,onReceipt:(v:{receipt:Receipt,generation:Generation})=>void
 }):Promise<{receipt:Receipt,generation:Generation,upstream:Upstream}>,
 complete(arg:{receipt:Receipt,identity:Identity,requestRef:string,generation:Generation,
   evidence:{kind:'rpc-result'|'rpc-error'|'notification-accepted'|'not-forwarded',
     httpStatus:number,rpcId?:string|number,responseBytes?:number}}):Promise<void>,
 unknown(arg:{receipt:Receipt,identity:Identity,requestRef:string,generation:Generation,
   reason:string}):Promise<void>
}
```

getRunSnapshot/getUpstreamSnapshot为A可信**本地只读getter**，可同步返回或返回Promise；允许同锁本地JSON/ACL/IO（包括store.locked.readUpstreamSnapshot），禁止HTTP/daemon RPC，不能把普通intent内容当正式open证明。begin在原withNativeRunLease的async callback内顺序await：getRunSnapshot(identity,{lease})→getUpstreamSnapshot({identity,generation,lease})→再次getRunSnapshot(identity,{lease})。三次传同一opaque lease，旧同步getter可忽略新增参数而兼容；不能再包外层锁或跨进程传lease。A须支持成功准入路径两次run只读核验（错误/取消会提前终止），均在异步读取结束前核独立issuedOpen/current binding/当前连接映射，不能把await前缓存当新授权。

首次run返回后立即复制并校验原始identity/generation/state；上游返回后立即核同代并克隆URL/headers；末次run返回后再次复制校验，必须仍为完整同identity、committed、同formal-generation。请求identity/requestRef/方法等也在进入await前复制固定；AbortSignal刻意保持可观测。每次IO结束观察取消，最后一个await后校验signal、原lease及**全部未决/完整active证据**，随后同步落同一native-send-receipts中的channel=mcp/in-flight、fsync、同步onReceipt、放锁，期间不再await。不能只沿用上游异步读取之前的未决检查，因为df8f27a结算超时会在等锁失败的finally撤active。

异常、缺快照、错代/身份/committed、错误lease或落盘前取消均无新receipt；本地IO必须实际完成后才退出lease，不以Promise.race取消/超时提前放锁让旧IO继续。没有新增网络流或模型等待deadline。已落盘后的异常/取消仍保留unknown并回报error.receipt/error.generation。MCP begin成功绝不按CLI admitted语义提前settled。

B仅能复核getter末次返回及signal当时可见的撤权状态；A真实daemon断线事件何时撤销映射/触发signal、以及放锁到HTTP转发之间的物理断线窗口，不能由B本地测试独自证明。A须接即时撤权/取消及真实连接实证，B不会从磁盘/缓存自行恢复授权或为了证明连通性在锁内发RPC。

并发策略：换代/更新/撤销/清理仍阻断**全部未决**。仅该adapter实例内active集合确认的同完整identity/formal-generation MCP in-flight可并发；未知、孤儿（包括同PID重新建adapter）和CLI未决阻断。CLI独立进程目前不能证明该集合中的活跃性，遇未决MCP立即NATIVE_RUN_SEND_UNRESOLVED，写者不启动，既有CLI等待不持锁；这是一项明确候选限制，不能当作原生等价最终通过。A需在集成场景核需求/既有认证通道后给最小解决方案，B未另造HTTP端点。没有仅凭PID或时间放宽准入。

complete/unknown只拿短锁按原receipt+identity+requestRef+generation结算；不因当前run已变而忘记旧凭据。C的证据无需B解释工具业务；complete持久化失败仍保留in-flight，C再unknown；unknown写失败必须抛出并保持原记录，支持C.close的MCP_SETTLEMENT_FAILED。不得自动重发或按父PID/时间删记录。错误码：身份/pending/旧run为MCP_RUN_REJECTED；未决为MCP_RUN_UNRESOLVED；缺上游为MCP_UPSTREAM_UNAVAILABLE。

88220a0后独立修复：active证据包含冻结的完整identity/requestRef/formal-generation，以receipt作键。结算在取锁/读盘之前按完整元组捕获其原请求的撤销资格，finally无论单次/双次锁超时、scope取锁拒绝或读盘失败都撤销该内存活跃证明；不依赖读到row后才matching=true。错误元组不会撤销另一合法请求。落盘in-flight/unknown原样保留，释放锁后新begin仍MCP_RUN_UNRESOLVED；C.close失败仍保留收据。不变更C接口、不添加自动清理或重发。

MCP行显式channel=mcp，完整requestRef/generation/identity绑定；complete结果为mcp-complete及有界transport evidence。unknown幂等但不能被晚到complete或CLI的reconcileNativeSend admission-result/writers-terminated清掉。未提供自动MCP未知对账/清理接口；需要可信新证据的后续显式裁定。

## 同一私密文件/ACL机制（已新增native-mcp-private-config.mjs）

```ts
createNativeMcpPrivateStore({directory:string,privateRoot:string}):Promise<{
 createUpstreamSnapshot(arg:{owner:OpenOwner,upstream:Upstream}):Promise<PrivateRef>,
 readUpstreamSnapshot(ref:PrivateRef,arg:{expectedOpen:OpenOwner}):Promise<{
   owner:OpenOwner,upstream:Upstream
 }>,
 createRunConfig(arg:{owner:RunOwner,serverName:string,localUrl:string,
   existingServerNames:string[]}):Promise<PrivateRef>,
 verifyRunConfig(ref:PrivateRef,arg:{expectedOwner:RunOwner}):Promise<{
   path:string,sha256:string,owner:RunOwner,aclEvidenceId:string
 }>,
 readRunAuth(ref:PrivateRef,arg:{expectedOwner:RunOwner}):Promise<{
   routePath:string,secret:string
 }>,
 revoke(ref:PrivateRef,arg:{expectedOwner:OpenOwner|RunOwner}):Promise<void>
}>;
```

普通ref严格只有version/kind/id/generation；不带URL/header/secret、配置正文或可任意选择的绝对路径。privateRoot由A可信runtime固定，不由客户端/intent选择。私密文件与owner/ACL/摘要清单统一由B模块创建核验；run-config和upstream-open为不同kind，launcher拒绝upstream-open。创建/读取验证/更新/删除在同session guard内；创建与撤销如有未决拒绝。所有目录/文件均验证当前Windows用户SID为owner、仅该SID显式FullControl、关闭继承、无reparse祖先；配置按原始UTF8字节摘要复核。创建安全DACL后才写敏感正文；结构化stdin传给系统PowerShell，不进命令行/env/job/日志。只支持Windows，此机制不隔离同一Windows SID的其他进程或管理员。

普通六个store方法自行拿原recovery锁。store.locked提供同名方法：createUpstreamSnapshot/createRunConfig单参数额外传lease；其余四方法第二options额外传lease。调用者必须从withNativeRunChange(context, async lease=>...)收到该opaque引用并在同异步scope内使用；A现有recoveryLease wrapper保持不变，只把callback的lease向下传。公开引用Object.freeze({})，active/token/身份在WeakMap私有保存，校验AsyncLocalStorage scope与当前机械锁token。无关同PID任务、不同sid、退出scope后的逃逸子任务、token变化都拒绝。普通store方法在同scope重入明确NATIVE_RUN_LOCK_REENTRY，防止嵌套等待。withNativeRunLease仅供B短准入/结算内部机械锁，A写者仍用带全未决检查的withNativeRunChange；不把父lease传子进程。factory只准备同ACL privateRoot，不拿session锁。

A bridge只在新的正式open获得并验证agent/sid/generation+MCP目标后创建upstream-open快照；intent仅保存opaque ref/generation。coordinator在guard内核expectedOpen、文件路径/owner/ACL/当前正式open后读入私密快照，绑定run/epoch到自己的内存。重启须新的正式open刷新；旧文件即使ACL合法也不能自行恢复授权。expectedOpen必须来自A当前正式open证明，不能从待验证文件或旧intent反推。真实upstream优先保留coordinator内存；获批的per-open私密快照是桥接进程边界的唯一落盘机制。

A给launcher/job的是run-config ref与非敏感正式open代次；本地config仅含独立随机run bearer及本机/native-mcp/<route>，无正式upstream/cap。upstream-open ref/内容不进入Claude env、mcp-config、普通launch receipt；更不能把本地run bearer当可信登记许可。无新增登记HTTP接口。readUpstreamSnapshot仅A bridge/coordinator可信调用，readRunAuth仅供coordinator构造C handler；verifyRunConfig只返path/摘要/ACL证据，不返secret。

serverName必须由A明确提供；若与existingServerNames大小写无关冲突拒绝，不静默覆盖paseo，也不默认--strict-mcp-config清掉其他服务器。launcher只在A已核验且与该run一致的ref上追加--mcp-config路径；pending target有启动许可仍不获得业务许可，init特许需另验另裁。

### launcher精确字段与两代次

可信runtime文件（job.runtimeFile）必须有nativeMcpPrivateRoot绝对固定目录。逐run job.nativeMcpRunConfig为run-config Ref，job.nativeMcpOpenGeneration为当前正式open generation。当前managed binding（pending target则durable takeover row.launch）独立持有nativeMcpLaunchContext:{version:1,runConfig:Ref,openGeneration:Generation}。它由A在fresh正式open后按已核可信映射写入，不能从旧intent/snapshot自恢复；A负责bootToken/daemon连接nonce组合及当前正式open权威。

verifiedNativeMcpLaunchConfig(job,()=>assertLaunchBinding(job))在同recovery短锁内重新核current/pending启动授权，完整比较独立context.ref和job.ref、context.openGeneration和job.openGeneration。pending还要求当前source binding的context.openGeneration相同；target context必须已进入原dispatched takeover spec/effect receipt，不能临时只填job。然后用job四元身份及ref本地generation做store.locked.verifyRunConfig。当前context要求MCP而job删ref时也拒绝。无MCP的旧job/binding保持原参数。

ref.generation属于本地run config，adapter begin/receipt generation属于formal open，两者不要求相同。同run的普通正式open刷新保留本地route/secret/ref，A在同guard且无未决时原子更新经新快照核验的上游内存映射和launch context；既有Claude继续原route，无须重读文件。旧launch job仍因旧openGeneration被拒绝。明确轮换本地route/config才新ref，旧ref即使文件还在也失去当前launch context；旧handler撤销由A负责同guard接线。

launcher是独立进程，普通验证要取得自己的锁。A owner/takeover必须让createTerminal先返回、释放父recovery锁，再等SessionStart/子准备；不可父等SessionStart而子等父锁，不可跨进程借父lease。B有合成父子屏障回归，实际统一daemon无锁环仍由A实测，不能由本测试替代。

## 当前已实现与顺序

默认send实现abbefa0，beta.2审计eda5378，部署捕获父进程修复2930c14，spawn阶段测试修复570e288均为既交固定点。MCP factory/store/launcher候选88220a0，结算失败撤活跃证明修复df8f27a；同锁异步读取为本轮兼容增量。A需接fresh正式open快照、全写者gate、可信映射与C handler。真实cap、真实daemon默认send/finishSubscriptions和Claude启动行为仍由A统一集成实证。产品不能使用C fake adapter，不重复C透明传输。

# B→A 精确MCP接口提议 v1（尚未实现；默认send实现已在abbefa0）

本文件用于A并行接线准备，不可把下列未实现factory或C测试假adapter当成产品接通。C transport按7e27d1c/v1保持；无新增HTTP登记端点、无控制bearer、无另一存储层。主会话最新裁定采用同ACL机制的per-open私密上游快照。

## 类型

```ts
type Identity={agentId:string,sessionId:string,runId:string,epoch:number};
type OpenOwner={agentId:string,sessionId:string,generation:Generation};
type RunOwner=Identity & {generation:Generation};
type Generation=number|string; // 非负安全整数，或1..128字符可打印ASCII；严格保留类型
type PrivateRef={version:1,kind:'upstream-open'|'run-config',id:string,generation:Generation};
type Receipt=string; // 同native-send-receipts目录中的attemptId；不是agent身份
type Upstream={url:string,headers:Record<string,string>};
```

A将正式ACP `params.mcpServers:[{name,type,url,headers:[{name,value}]}]`做纯转换并核验目标。headers转换成普通对象前拒绝大小写重复名，尤其重复Authorization；仅接受A已核对的loopback HTTP `/mcp/agents`，callerAgentId恰一次且等于正式agent。不能从terminal传入任意URL/headers建立可信映射。

## 共享真实adapter（计划导出于native-run-guard.mjs）

```ts
createNativeMcpRunAdapter({
 directory:string,
 getRunSnapshot:(identity:Identity)=>null|{
   identity:Identity,generation:Generation,state:'committed'|'pending'|'revoked'
 },
 getUpstreamSnapshot:(arg:{identity:Identity,generation:Generation})=>null|{
   generation:Generation,upstream:Upstream
 },
 waitMs?:number, // 默认12000，只有锁/本地IO，无网络等待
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

getRunSnapshot/getUpstreamSnapshot为A可信**同步内存读取**，不在锁内做HTTP/daemon RPC，也不能把普通intent内容当正式open证明。begin在共享recovery锁内核current、非pending、完整identity和固定generation；落同一native-send-receipts中的channel=mcp/in-flight记录后立即同步onReceipt，再释放锁返回不可变副本。抛错若已落盘，error.receipt/error.generation可得且原记录自行保留unknown。MCP begin成功绝不按CLI admitted语义提前settled。

并发策略：换代/更新/撤销/清理仍阻断**全部未决**；unknown或孤儿CLI一律阻断新准入。已知同identity/generation的MCP in-flight可并发，CLI短准入不应被同run的长MCP响应长期堵住。要相应拆开“准入短锁”和withNativeRunChange的全未决检查；不能直接调用当前withNativeRunChange后偷偷跳过所有未决。

complete/unknown只拿短锁按原receipt+identity+requestRef+generation结算；不因当前run已变而忘记旧凭据。C的证据无需B解释工具业务；complete持久化失败仍保留in-flight，C再unknown；unknown写失败必须抛出并保持原记录，支持C.close的MCP_SETTLEMENT_FAILED。不得自动重发或按父PID/时间删记录。错误码：身份/pending/旧run为MCP_RUN_REJECTED；未决为MCP_RUN_UNRESOLVED；缺上游为MCP_UPSTREAM_UNAVAILABLE。

## 同一私密文件/ACL机制（计划新增native-mcp-private-config.mjs）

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

普通ref严格只有version/kind/id/generation；不带URL/header/secret、配置正文或可任意选择的绝对路径。privateRoot由A可信runtime固定，不由客户端/intent选择。私密文件与owner/ACL/摘要清单统一由B模块创建核验；run-config和upstream-open为不同kind，launcher拒绝upstream-open。创建/读取验证/更新/删除在同session guard内；更新删除如有未决拒绝。不会用0600冒充Windows ACL，B将实证owner SID、禁继承DACL、可读主体、文件路径及摘要。

A bridge只在新的正式open获得并验证agent/sid/generation+MCP目标后创建upstream-open快照；intent仅保存opaque ref/generation。coordinator在guard内核expectedOpen、文件路径/owner/ACL/当前正式open后读入私密快照，绑定run/epoch到自己的内存。重启须新的正式open刷新；旧文件即使ACL合法也不能自行恢复授权。expectedOpen必须来自A当前正式open证明，不能从待验证文件或旧intent反推。真实upstream优先保留coordinator内存；获批的per-open私密快照是桥接进程边界的唯一落盘机制。

A给launcher/job的只有run-config ref；本地config仅含独立随机run bearer及本机/native-mcp/<route>，无正式upstream/cap。upstream-open ref/内容不进入Claude env、mcp-config、普通launch receipt；更不能把本地run bearer当可信登记许可。无新增登记HTTP接口。readUpstreamSnapshot仅A bridge/coordinator可信调用，readRunAuth仅供coordinator构造C handler；verifyRunConfig只返path/摘要/ACL证据，不返secret。

serverName必须由A明确提供；若与existingServerNames冲突拒绝，不静默覆盖paseo，也不默认--strict-mcp-config清掉其他服务器。launcher只在A已核验且与该run一致的ref上追加--mcp-config路径；pending target有启动许可仍不获得业务许可，init特许需另验另裁。

## 当前已实现与顺序

已实现：默认send私有IPC观察、withNativeAdmissionRecord、现有未知/换代guard；代码abbefa0。beta.2审计与50/50离线联合证据另交增量。以上两个MCP factory及私密ACL创建/验证/撤销API**均是固定签名提议，尚未实现**；B下一阶段实现，A可据此准备正式open转换、可信内存映射和C handler挂载。产品不能使用C fake adapter，不重复C透明传输。

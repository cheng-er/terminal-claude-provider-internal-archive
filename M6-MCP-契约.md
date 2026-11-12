# M6 原版 Claude 逐 run MCP 透传契约

2026-11-11 PT。此页保留方案演进证据；末节为当前已裁定契约与实现边界，不能将前面的早期提议当成产品通过。launch-spec/managed-launcher 由 B 负责，A 不并行修改。日志 UTC 跨日不改变本轮 PT 日期。

## 已验证边界

- 官方 session.open.config.mcpServers.paseo 是 daemon 生成的配置，URL 携带当前 callerAgentId，Bearer 是进程级 capability。C 的源码核对表明，HTTP 鉴权本身没有 agent/run 参数，caller query 在鉴权后读取，不能把 query 等同于服务端身份绑定。实际隔离无密码 daemon 中，原 A+cap、同 cap 改为自有 B query、无 cap+正确自有 A 三组均 initialize HTTP 200、tools/call HTTP 200，create_agent 成功，parent 归属分别匹配 query。证据 artifacts/m6/mcp-boundary-results.json。SDK 的 GET 405 仅表示不支持可选 SSE，不是认证失败。本结论限本轮自有合成会话。
- 隔离 daemon 默认 daemon.mcp.injectIntoAgents=false。fixture 显式启用该隔离配置后才能取得正式配置，不能把“缺配置”当成用户全局 MCP 服务器。
- 官方 ACP adapter 把该配置传入原 bridge 的 session/new/load.params.mcpServers。A 已严格转换到 ManagedBridge 内存，拒绝重复服务/header/caller及错误类型/目标；尚未通过私密快照交coordinator或转交原版 Claude。
- 本轮 fixture 仅将当前 parent 的正式配置经 127.0.0.1:19662 单向 POST 交给同一测试驱动的内存 Map，并由 fixture 核对 query 与当前 open 的 agentId 一致。这是 fixture 自检，不能据此声称服务端已做 agent/run 绑定。无 GET 读取接口，无 token/URL/header 落盘或日志。结束后清空 Map 并关闭 receiver。已通过实际 send/create 的完成、失败、权限和两次历史回放检查。
- 早期裸请求的 -32601 出现在 MCP 注入未启用时，尚不能归因于鉴权拒绝。此前契约对此作出了错误推断，现已撤回。
- CLI send 自身使用 sendAgentMessage 与 waitForFinish。它与原生 MCP finishSubscriptions 的后台通知登记是两个入口，需分别验收。

## 提议的数据路径

1. A 在 ManagedBridge.new/load 接收该次正式 open 经 ACP 转换的 mcpServers。仅接受当前 daemon 给定配置，严格核对 agentId、ACP sid、当前正式连接 generation、隔离目标实例。
2. 私密配置与普通 intent 分离。intent/job 只保留当前 run 的私密配置引用及非敏感版本/归属信息，不存原始 header、token 或完整含鉴权 URL。
3. coordinator 启动/恢复/接管时获取该 binding 的新配置。B LaunchSpec 只接受经 A 核验的引用，生成 run 专属 Claude MCP JSON，并以 --mcp-config 文件路径传给原版 Claude。命令行、日志、收据和报告中只允许出现路径与非敏感归属信息。
4. 配置文件必须置于当前用户私有目录，核实 Windows owner 与 ACL，不能把 mode=0600 当成 Windows ACL 证明。原子写入，禁止共享多个 run 的可覆盖文件。
5. Claude 使用原版交互终端。全局用户配置不修改。真实 CLI 冒烟需核对同名服务器的优先级，冲突应显式阻断，不能静默连到全局配置中的另一个 daemon。

## 换代与恢复

- daemon 重启可能更换 MCP 鉴权，必须以新的正式 session.open 配置刷新。不能用旧 binding 中的原始 capability 填充新 run。
- 新桥接 generation 与旧 ACP sid/原 agentId 的对应由正式恢复链确认。配置不可用时保留队列/绑定并明确报错。
- pending takeover target 可以获得经 operation/epoch/source/target 完整核验的启动配置。切换提交前不能把它当成当前 run 执行发送。
- 未确认旧工作真实退出时不能删除私密配置并假定旧 capability 已撤销。清理文件不等于撤销已被旧进程读取的 Bearer capability。

## 尚未关闭的旧 run 风险

官方 capability 是进程级，caller query 与 terminal run 都未获得已验证的服务端绑定。当前 B 的 CLI/run guard 不能自动覆盖 Claude 直接发出的 MCP HTTP 请求，不能宣称 MCP 已完成 run fencing。产品直接下发 capability 尚未获批准。

主会话已裁定采用 run 专属本机透明入口，可信上游固定 caller，原版 Claude 不持有 daemon cap（此历史措辞已由末节收窄为“未主动注入 env/config”，不保证同用户进程无法读取）。C 独立实现 native-mcp-transport.mjs handler，复用 coordinator listener；B 提供共享准入原语与私有 launcher 配置；A 后续负责真实 guard/恢复/配置映射接线。锁内核验 run 并先落在途，锁外转发，完整响应结算，断连标记 unknown 且不自动重试。只复用官方工具，不复制任务系统。当前尚未集成，不能声称 MCP run fencing 已关闭。

后续裁定允许最小 per-open 私密上游快照来跨 bridge/coordinator 进程：复用 B 同一私密目录/Windows owner ACL，普通 intent 仅 opaque 引用/generation；coordinator 在原 guard 内验证后绑定 run/epoch到内存。没有 HTTP 上游登记端点，数据面 bearer 不作控制许可。快照原子发布，拒绝链接/越界替换、旧代引用；重启先失效，收到本轮正式 open 才重绑，不能凭历史文件存在授权。更新/撤销遵守全未决门槛。B 的 factory/store/lease 接口目前仅提议或未提交候选，待稳定合入后接线，不引用其未提交实现冒充交付。

## 当前裁定与 A 发布检查点（基于 733c6a3）

B 的真实 private store/adapter/launcher 已合入 733c6a3；其随后同锁异步 getter 增量 0fc074c 尚待主会话合入。A 不修改 B guard、store、launcher 或 C transport。当前 A 只完成正式 open 发布、实例写者校验与准入交接封装，coordinator/owner/共享 listener 尚未接入，runtime 未启用 nativeMcpPrivateRoot，不能据定向测试声称产品 MCP 可用。

发行权威复用 `recovery-access/<sid>.json`：

```json
{"accessedAt":0,"issuedOpen":{"version":1,"agentId":"actor","ordinal":1,"generation":"1_lifecycle:boot:connection"}}
```

`issuedOpen` 恰为这四个字段，ordinal 为正 safe integer，只能在正式 open 的原 recovery lease 及全未决门槛内递增；generation 为 `ordinal_lifecycleGeneration:bootToken:connectionNonce`，严格 ASCII/type/总长 128 检查，溢出或超长拒绝，不截断、不回绕。boot/nonce 为公开 freshness 挑战，不能充当认证。每次连接换 nonce；断线或重启先撤可信内存映射，旧文件不能自行续权。

普通 intent 新字段为 `nativeMcpOpen:{version:1,generation,ref}`，ref 仅 B opaque upstream-open 引用（无正式 MCP 时为 null），不含上游 URL/header/cap。bridge 仅在本次真正的 ACP new/load 收到配置后发行并创建私密快照，实例持有自己的 issued tuple；save/requestResume/finishPrompt/定时 touch 在同锁内对独立当前记录校验，不从磁盘读取新 tuple 替旧实例续权。普通 touch 合并保留 issuedOpen；损坏记录不能按缺失重新初始化。

发行记录、私密快照和 intent 并非多文件原子事务。发行前写失败允许此前仍完整有效的实例继续工作；发行推进后的任何失败不回滚、不复用 ordinal、不恢复旧授权。失败的新实例也不得 save 发布半新 intent，必须等待新的正式 open。实际 Windows store 定向验证覆盖正常发布、同连接两次 open 旧实例失权、无 MCP 的 null 标记、发行原子 rename 故障及私密创建后 intent rename 故障；后两者区分了 ordinal 是否已消费。尚需补私密创建/owner context 发布/清理和真实进程退出故障点。

两种代次独立：adapter receipt.generation 为当前正式 open generation；同 physical run 的本地 run-config generation/route/secret/ref 在普通 refresh 保持。binding（pending 为 row.launch）独立记录 `nativeMcpLaunchContext:{version:1,runConfig:ref,openGeneration}`，job 持有 ref + nativeMcpOpenGeneration 并与该独立上下文比对。上游更新、上下文更新、换代与清理都受原全部未决门槛；不能凭 abort 清收据。

A 的 `createMcpAdmissionAdapter` 内部始终调用真实 B adapter：捕获当前 period/map，将 period signal 与 C request signal 合并传 B；B 返回后同步再次比较原 period/map，失败携原 receipt/generation 交 C 标 unknown，无额外 await、重发或自行重复结算。断线应先同步 abort/撤 map，新授权用新 controller。此交接检查只能拒绝新的准入，不能撤回已经转发的副作用；转发后失败不能伪报 canceled/complete。真实 B/C 合成 HTTP 测试已验证结算写失败留下原 in-flight，并由 C.close 明确报 MCP_SETTLEMENT_FAILED；实际 daemon 连接接线仍待完成。

## 真实 coordinator/owner 接线检查点（d804651 后）

现已启用隔离 NativeMcp runtime 并真实走通：正式 open→同 ACL 私密快照→coordinator 原 lease 核 issued/owner→独立 binding/context→逐 run launcher 配置→fakeClaude 原生 PTY 内的官方 MCP SDK→本机 route→原官方工具。上游 cap 未主动注入 Claude env/config，未使用早期 memory receiver；coordinator 仅持受核的引用，每次 begin 同 lease 异步读取 run→upstream→run、ACL与当前 issued，返回前同步核 map/challenge/连接。共享 hook listener 先挂独立 route，不改变原 hook 业务。断线同步 abort period/撤 map，关闭 transport 结算失败也继续关闭共享 server；不得因失败清收据。

acceptOpen 对同 ordinal 仅接受完全同 tuple/ref 的幂等读取；旧 proposal 被拒绝不能误毒化已接受、仍合法的当前 map。此例不适用于 issued 已推进或连接失效：旧授权立即不可用。新版断言有红绿证据。cleanup 撤 map 并保留已有 issuedOpen 的单调计数记录，不能在同有效挑战下删计数复活旧 ref；损坏记录拒绝清理。

同 physical run refresh 保留 local run-config/route/secret/ref，只更新正式 generation 和独立上下文。pending/done takeover 分支也必须在原 lease 内重新读 intent/binding/issued，核正式 agent/provider/persistence 后接新 open，不能被 poll 提前返回绕过。新增可选 prepareLaunch 在原 Takeover CAS 内记录启动上下文；历史 job/row.launch/effect.arg 不为 refresh 改写。

两个实际对照已分开验证：

- **verify 之前刷新**：测试 preload 只暂停自有 launcher 在配置验证前；新 open 后释放，真实 B 报 MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH，目标程序未 spawn、无 MCP 收据，失败 attempt/intent 保留，无自动新 attempt。该故障 fixture 的第一轮仅 provider env 注入未到达 daemon 创建的终端，超时失败保留；改为隔离 daemon 的时间控制 import 后通过。未改变身份、配置内容或验证结果。
- **verify 之后、SessionStart 之前刷新**：真实目标进程暂停；pending route 503 且无业务收据。双登记/SessionStart、operation/epoch/source/target及原私密 config owner 校验后，在同 guard 内将该 physical target 的原 ref 绑定当前正式 generation，再落 current binding，最后允许业务准入。未改历史 job hash/row.launch/effect.arg；只启动一个目标。visible done 分支随后再次 refresh 保留同 run/ref，原 local config 继续工作，重复 poll 不再切换。

以上时间控制 preload 仅为受控负例；最终环境已用无 LauncherGate 的正常启动恢复，真实 CLI 默认/拒绝/unknown/终端子环境重验通过。尚未关闭的产品边界仍包括长 MCP 与独立同 run CLI 的并行准入、实际 MCP 在途断线/原物理终端跨重启恢复、真实模型/UI及传统终端全路径；不能据本检查点宣称原生整体等价。

## 1596 审查返工后的生命周期与安全边界

本机制保障受管正常通道的身份、代次、准入和重试正确性，不构成 agent/run 安全沙箱。不防同一 Windows 用户权限下主动读取私密根或发任意 HTTP 的进程，包括被管 Claude 的工具。owner/protected DACL 针对其他用户；未主动把 daemon cap 注入 Claude env/config，不代表同用户 Claude 无法读取该 cap。撤回任何由“私密文件”推导出的同用户强隔离保证；本轮不引入新 OS 账户或全内存 IPC。

MCP 授权失败只阻断本机工具业务、新启动和换代；无未决时仍处理归档、真实物理停止及终端结束观察。binding 的 `mcpAvailability` 独立于物理 `state`，通知以 `source=native-mcp-control` 标识；恢复仅清本模块字段，不覆盖权限/停止错误。真实断线立即撤 map，普通已连接 sid 的本地错误聚合可见且不换全局 nonce。unknown/corrupt 收据仍走原全未决门槛，不能以生命周期修复为由豁免。

`refreshAgent` 只在原 recovery lease 外调用。原锁内核 agent/provider/persistence、当前 challenge 和未决；按 sid+boot/nonce 单 flight，RPC 超时不释放未返回调用以重发，失败持续可见。RPC 应答不能授权，须实际正式 open 新发行 issuedOpen，再核快照/绑定。停止/归档取消调度；旧回执不能续权。

接管恢复先核持久 applied/dispatch 效果与唯一实际 target、原 job/permit/双登记，再原 switch guard 内消费已发生效果并重绑新 formal generation；不为已 applied 的旧 launch 再求旧 prepareLaunch。未派发旧 job 仍拒绝，不确定 dispatched 仍阻断不重发；历史 job/row.launch/receipt.arg 不改，当前 binding 写成前 route 不可业务准入。

停止请求在持锁 caller 内只校验 opaque lease 并登记；tick 的 finally 在外锁释放后取新锁执行。新锁内重读并核 agent/sid/run/epoch/terminal 与归档/重启请求，旧 run 不得停止新 run。drain 对尚未启动队列明确交接，不遗留永不 resolve 的 stops；全未决 gate 保持。

登记债务：同步 PowerShell ACL/进程检查会产生明显停顿；当前私密记录与 route 尚无完整回收机制。二者本轮不改缓存策略、不自动删文件，需后续测量与保留未决语义的回收设计。普通非受管终端完整发送仍未验收。

## 返工2状态与传统固定绑定补充

恢复baseline只来自原lease内刚通过acceptOpen的issued/owner/challenge，内部verifiedOpen返回不可变证明；proposal、迟到ack或generation大小不是证明。同代失败不重置；成功后新失效可排下一周期，原RPC未完仍单flight。超时/取消的晚回执不改failed/cancelled，stop/close清next；旧finally只处理仍归自己的合法entry。UI不把done/failed/cancelled说成正在恢复，unknown gate不松。

传统session的readonly是固定绑定标记；现代new/load同返唯一readonly的configOptions，标签“绑定现有终端（模型在终端设置）”。正确绑定session/configId的同值才确认，其余模型/选项/session/mode拒绝，零终端指令。managed目录/配置不变。正式beta2 adapter schema及new/load/配置已验证；传统完整发送仍待验收，详M6-A-返工2报告.md。

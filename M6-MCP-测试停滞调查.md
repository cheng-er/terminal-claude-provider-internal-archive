# M6 MCP transport 测试停滞调查

## 结论与范围

**首次联合停滞的触发根因未确认，未修复产品；后续已按裁定修复两条已证 fixture 清理缺陷，见末节。**初查时固定提交 `733c6a306f7b355d15699263b4bd0b8d6d0677d4` 的 C 模块及 52 测试与本工作区内容一致。静态检查与自有隔离副本的有限故障注入确认两条 fixture 失败路径会留下 listener 或让清理永远等门闩；它们能解释同类症状，但没有原进程栈/活动资源证据将其中一条绑定到首次停滞。重复通过不能证明首次故障已修复。

诊断阶段未改正式测试；后续获批仅改本线正式测试、诊断证据和报告，产品 transport 保持原字节。始终未改 A/B 产品或运行目录，未操作原 34888/1728 进程。仅只读主会话指定冻结日志、Git 固定提交，自有 Node 进程使用 `127.0.0.1` 的随机高端口，无 daemon/模型/UI。遵守 `M6-C-测试停滞续接.md` 与补充5。本报告不是独立验收。

## 已知现场证据

- 主会话提供首次 parent34888 → child1728 仅 transport 留存、数分钟未退出；身份核验后由主会话停止，原联合 exit -1。C 不重新核杀进程。
- 指定 `joint-733c6a3-beta2.log` 只有其他文件结果，没有可定位到某个 transport 子测试的输出；无法据此认定“卡在第一个测试”。文件结果输出的聚合/缓冲也可能隐藏该文件已发生的失败。
- 指定独立日志：52/52，失败/跳过/取消0，666ms。
- 指定有界联合日志：`--test-timeout=45000 --test-reporter=tap`，18套298/298，失败/跳过/取消0，exit0（exit由主会话提供），30057ms。首次故障未复现。
- 三份只读日志的长度/hash留于 `artifacts/m6-c/mcp-transport-hang-log-manifest.json`；没有复制或改写原日志。

## 静态路径与证据等级

| 位置 | 发现 | 本轮证据 |
| --- | --- | --- |
| `tests/m6-mcp-transport.test.mjs:18-36` | upper 已监听，lower 启动及 transport 构造仍可能失败，而 `t.after` 尚未注册；发生 setup 错误会泄漏 upper | 第二次监听前注入错误后，测试报 EACCES/not ok，但进程保留 TCPServerWrap，1600ms仍未退出；确认 fixture 弱点 |
| 同文件`:36,76-89` | teardown 先等 transport.close，之后才 closeAllConnections；begin 的 gate 没有 finally/取消释放，若 gate.resolve 前失败，close 等 handle 完成，handle 等 begin，begin 等 gate，形成闭环 | 已进入 begin 后注入断言失败，两监听仍存活，未输出测试终态，1600ms仍未退出；确认 fixture 弱点 |
| 同文件`:37-40,62,78-105` | HTTP helper 无总期限；started/opened/deferred、drain 等待无独立期限；settled 只有限轮询且到期直接返回，不能给出命名的未结算诊断 | 静态确认无界等待点；未观察自然触发，不认定事件丢失或产品死锁 |
| 同文件`:14-16` | EADDRINUSE 最多重试30次，不是无限重试；失败 listen 的 listening 回调未在 error 时主动移除。随机监听区间与 Windows 动态端口区间重叠，碰撞/排除可能性需现场错误证明 | 注入一次 EADDRINUSE 后首测成功退出；不能据此称随机端口分配是原根因，也不能证明监听失败不会泄漏 |
| `native-mcp-transport.mjs:68,71,88,114` | close 会等待所有已创建 receipt 的 begin/结算回调完成；注入适配器永久不返回就无法自行假造结算 | 这是既定收据安全契约；本轮没有真实适配器停滞证据，不给产品长流加短超时 |

事件顺序检查：started/opened 使用保留 resolve 状态的 Promise，故先 resolve 后 await 不丢信号；`write(false)` 后同一同步栈安装 drain listener，本轮没有发现可证明的正常 drain 丢事件。`once(res,'drain')` 对 close 无显式竞速退出仍是诊断边界，不能当作已证本次触发。

## 有界隔离实验

命令：`node artifacts/m6-c/mcp-transport-hang-investigate.mjs`，Node **v26.13.0**，脚本退出 **0**。仅四个有界实验，不做并发压力循环；源码从固定 Git 提交生成到自有 `artifacts/m6-c/mcp-transport-hang-snapshot`，不读取 A 活跃目录。每次子进程 `--test-isolation=none`，只有一个自有进程；控制器超时只停止该自有进程，避免停止父进程后留下测试子进程。

| 实验 | 结果 | 意义 |
| --- | --- | --- |
| 正常首测 | 1/1通过，exit0，140ms，控制器期限5000ms | 正常对照，不是52项复验或故障修复证据 |
| 第二 listener 前注入 EACCES | 子测试已失败但留下1个监听 Server；1600ms控制器期限后SIGTERM，exitCode=null，1640ms | 确认 setup 失败仍可不退出；没有制造“通过” |
| begin 已进入、gate释放前注入断言失败 | 2个监听 Server存活、无测试终态；1600ms控制器期限后SIGTERM，exitCode=null，1648ms | 确认 teardown 可吞没原错误的可见性并停滞；不是实际产品bug复现 |
| 一次 EADDRINUSE 后重试 | 1/1通过，exit0，137ms，控制器期限5000ms | 仅反证“一次端口冲突必然停滞” |

精确 SHA256、退出/信号/期限/耗时：`mcp-transport-hang-results.json`。完整四份日志：`mcp-transport-hang-baseline.log`、`-lower-bind-failure.log`、`-body-fails-with-pending-begin.log`、`-one-bind-retry.log`。SIGTERM 的两项是预期负例，脚本 exit0 表示负例与对照符合预期，不表示被注入的测试通过。私有 `_getActiveHandles()` 仅用于本轮隔离诊断；不作为产品接口。

## 09bb8db 时提交的最小诊断增强建议（当时未实施）

1. 保留主会话有界 runner/TAP。另保存 transport 的 start/body-end/cleanup-start/cleanup-end 命名阶段与超时活动资源类型；日志不包含请求正文、凭据或上游 URL。不能把有界重跑成功记作首次故障已消除。
2. fixture 在首个资源启动前注册清理，覆盖构造失败与第二 bind 失败；listen 错误时移除该次 listening/error 回调，并记录失败阶段和错误码。仍限定随机高端口，不改固定端口、不把其他错误当冲突重试。
3. 测试门闩在 finally/清理中释放；请求/事件等待加命名期限并在到期终止自有请求，保留原失败。清理先释放测试门闩、终止自有连接，再有界等 transport.close/server.close；超时必须明确失败，不能忽略未完成 Promise 假装清理成功。只添加 Promise.race 而不清理资源不足以解决泄漏。
4. 上述仅测试可靠性变化，应先用本报告两条注入负例验证“仍失败且能退出”，再原52项及联合测试验收；不删断言、不放宽业务结果、不通过短超时假造 product complete/unknown。正式源文件修复等待主会话裁定。

实际触发因素（真实 bind 错误、请求未结束、门闩所依赖条件、异步回调异常或其他竞争）仍待下一次有阶段/资源快照的失败定位。现阶段无依据扩大为产品修复或更多压力复跑。

## 后续裁定：已证 fixture 清理修复

主会话审阅 `09bb8db` 后，在指定续接单新增《补充裁定：09bb8db 后测试清理修复》，批准仅修改 `tests/m6-mcp-transport.test.mjs`、必要本线诊断/证据及本报告。本轮不再读 A 活跃目录，不运行 A 全套，不修改 transport/B adapter/长流或收据契约。

最小正式测试变化：首个 listener 前注册所有已创建资源的清理；失败 listen 移除本次 error/listening 回调；三处 gate 在 finally 释放；HTTP、started/opened、drain、close 和结算等待采用命名的 **15000ms 测试期限**，超时失败而非默许通过。HTTP到期销毁自有请求，drain遇close/error或超时撤销事件监听；settled到期明确失败。teardown在测试finally释放gate后，先销毁自有客户端/socket并开始关闭所有server，再有界等待transport.close及server.close，收集并报告关闭错误。并发用例finally只接收已经在正常路径await验证的原请求结果以保留其他原失败，不把它当作业务通过。既有业务断言未删除/放宽；107处assert调用的种类/数量前后一致，且人工复核最终diff。仅“已关闭/从未监听”的server.close允许ERR_SERVER_NOT_RUNNING作为清理完成，其他错误不吞掉。

两条原注入位置、错误文本均保留；`09bb8db` 的红日志及其控制器kill结果不改写。新脚本 `artifacts/m6-c/mcp-transport-cleanup-verify.mjs` 从本线修复源码生成自有副本，外部控制器仅兜底并单独记录controllerKill，**不会把控制器exit0或注入测试失败当成正常测试通过**。beforeExit只读探针核对网络资源/handle为空；没有通过强制process.exit清场。

命令：`node artifacts/m6-c/mcp-transport-cleanup-verify.mjs`，脚本exit **0**；先两条注入负例，再每运行时恰好一次正常52项（未再重复）。

| 修复后检查 | 结果 |
| --- | --- |
| 同第二bind前EACCES负例 | 原 `INJECTED_SECOND_LISTENER_FAILURE` / EACCES可见；自然exit **1**，无signal，121ms；网络resources/handles均空，controllerKill=false |
| 同begin已进入、gate.resolve前失败负例 | 原 `INJECTED_ASSERTION_BEFORE_GATE_RELEASE`可见；自然exit **1**，无signal，123ms；网络resources/handles均空，controllerKill=false |
| Node v26.13.0 正常52项，1次 | **52/52**，fail/skipped/cancelled0，exit0；runner610.9805ms，进程719ms；controllerKill=false |
| Electron Node v24.20.0 正常52项，1次 | **52/52**，fail/skipped/cancelled0，exit0；runner598.381ms，进程682ms；controllerKill=false |
| 静态检查与范围 | 两脚本node --check与git diff --check均exit0；产品transport相对09bb8db diff为空；原六份dirty字段产物未改、未暂存 |

正常运行使用 `--test-isolation=none --test-timeout=45000 --test-reporter=tap`，控制器60000ms；负例为单进程注入，控制器20000ms，两者均没有触发。主会话联合runner的45s/TAP继续保留。

精确 SHA256：

- 本次已验证正式测试：`7392fc64dfeb6e3e37a5aa7dd05f52ca157c2737b52ee73ffdff1450dca16287`。
- 产品transport（未改变，与固定733证据一致）：`3a05fbbff5bdee06dfede9354a0a3c90746fee68dc42c9d40ba945c8f94cc548`。

汇总 `artifacts/m6-c/mcp-transport-cleanup-verification.json`；四份完整日志 `mcp-transport-cleanup-{lower-bind-failure,body-fails-with-pending-begin,node,electron}.log`；断言种类计数 `mcp-transport-cleanup-static.json`。原红证据为 `mcp-transport-hang-{lower-bind-failure,body-fails-with-pending-begin}.log` 与 `-results.json`，历史提交09bb8db。

结论仅限两条已证fixture缺陷：原先外部期限kill，现在保留原失败、自然非零退出、网络资源清空。**首次联合停滞触发原因仍未知，未证明产品已修复或总体集成通过。**本次独立提交后暂停待主会话稳定窗口合入，不扩大复跑。

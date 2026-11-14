# I-1 停止写入白名单（旧代码与 9cbac6f 候选）

范围是：已通过活动会话/收据门、进程只剩经 PID/CreationDate/命令行核实的 coordinator，工具写匹配 stop-request 后，直至该进程退出。没有假定锁消失就已完成全部写入；实际退出也须核实。以下全部从代码只读追到具体 close/drain/log 实现，未修改 stage 产品。

旧代码指本次只读复制的 `D:/CCSwitch/RemoteAgent/terminal-chat`；候选指 `stage/terminal-chat`。两个版本的代码树与本轮实际副本匹配，摘要在 real-cycle.json；辅助模块逐文件 SHA256 在 source-audit.json。

| 确定写入/操作 | 源码位置 | 允许条件 |
|---|---|---|
| 本 PID coordinator 日志追加 stop，随后 log-counters，可能 log-dropped | 旧 coordinator.mjs:157–162；候选 coordinator.mjs:229–243；两版 logging.mjs:59,65–85；文件名 logging.mjs:6–10 | 仅已核实 PID 的文件；原前缀 bytes 完全相等；新 bytes 严格 UTF-8、每行 JSON、完整换行；精确产品字段/消息结构、PID、停止时间窗口；一条 stop 开头，后续仅计数及末尾 dropped；计数事件须已在原日志出现。无变化也可接受。 |
| 本 HTTP hook owner 文件删除 | 两版 hook-server.mjs 的 startHookServer/close（候选:45–50）；两版 hook-interactions.mjs:13–16,51；旧 coordinator.mjs:159，候选:238 | 从预览已存在文件识别单份 interaction-owners/UUID.json，内容必须是精确 owner 结构、pid 匹配，token 与文件名相同、startedAt 在该 CreationDate 到本次请求之间、persisted processCreated=null。原 bytes 的哈希不变且只允许删除。别的 owner/修改内容/多份候选均拒绝。 |
| native-mcp-status.json 写终止态 | 仅候选 coordinator.mjs:24,37–57,231 | 原 status 属于该 PID 和 lock token；最终精确为 version=1、相同 pid/token、unavailable/MCP_COORDINATOR_STOPPED、合法本次停止时间；其他字段/状态不允许。只接受既存文件转换。 |
| native-mcp-context.json 失效发布（可能多次同值写入） | 仅候选 coordinator.mjs:232,235；native-mcp-coordinator.mjs:81,131–134；native-mcp-context.mjs:21–37 | 原 context 的 PID/bootToken 对应被停 owner/lock。最终只允许 ready=false、connectionNonce=null；其余字段完全等于原 JSON，既存文件才能转换。 |
| coordinator.lock 删除、心跳更新时间 | 旧 coordinator.mjs:70,161；候选:124,241 | 原产品锁已通过 PID、CreationDate、命令行和 token 核实；工具等待进程与锁都消失，随后以工具独占 lease 控制。锁 bytes 不进入 registryTree 比较；工具锁按原有 journal 全字段恢复规则处理。 |
| stop-request.json | 旧 coordinator.mjs:88、候选:144 仅读；由工具写入/撤回 | 产品不改此文件。工具 writeOp 先记 before/after、备份、CAS 写入，回退按原 op 撤回；不是给外部 writer 的豁免。 |

未放行的停止相关异步写入及理由：

- ManagedOwner.drain 会等 takeover/stop jobs，并可能 handoff/persist：旧 managed-owner.mjs:22–29,48–53；候选:31–40,127–134；takeover-worker.mjs:23。会话/停止尚未收尾时不应切换；若仍有 binding/terminal-writes/takeover 变化，一律 STALE_REGISTRY。没有把整个 managed/terminal-writes 目录加入豁免。
- HookInteractions.close 会取消在途 HTTP request，其完成可能写 interaction mailbox/answer 或 interaction-settled 日志（两版 hook-interactions.mjs:30–51）。必须先结束审批/请求；这些变化不在稳定、确定的无活动停止白名单内，继续严格拒绝。
- native MCP transport.close 会终止活跃请求并进行 unknown/complete 收据结算（native-mcp-transport.mjs:68–72,99–114）。预先要求收据全部 complete；停止时仍有收据/上下文等其他写入即拒绝，没有删收据绕门。
- logger flush 可能轮换本日志或裁剪其他 PID 的旧日志（两版 logging.mjs:23–49,55,79）。按裁定不允许轮换、前缀变更或其他 PID 日志变化，因此仍拒绝；不因其“来自产品”就广泛放行。
- 循环在读 stop-request 之前可能执行 retention，或在一次尚未结束的 tick 中写 registration/bindings/streams。它们同样不获豁免；必须先静止会话，出现并发变化就保留证据、重新审阅恢复。

实现不重新拍照后无条件继续：从 reviewed registry map 派生新 map，只替换逐项证明过的白名单哈希/删除项；在工具 lease 内检查全树等于派生 map，此后 apply guards 继续严格比较该 map。journal.coordinatorStops 保存精确 owner、requestedAt/exitedAt、elapsedMs、每项 before/after/appendBytes；原 bytes 保存在受保护 objects。apply 的一致快照取已验证停止态，完整回退保留新 registry 的一致保护快照，再恢复原快照；允许的 append 不被静默截掉，所有阶段均可从 journal/保护对象复核。

首次真实尝试发现 HookInteractions owner 删除，工具正确报 STALE_REGISTRY，未切代码；补定向红测和本表的精确删除规则后，在新独占根重跑。该失败及回退原 journal 在 failed-first-real.json。没有隐去失败或用辅助 stop-owner 预停主循环。

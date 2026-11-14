# N-1 日志轮换只读核实与裁定

本轮未修改 engine 或 stage，也未扩大停止写入白名单。旧代码 `D:/CCSwitch/RemoteAgent/terminal-chat/logging.mjs` 与候选 `stage/terminal-chat/logging.mjs` 的下列流程相同：

- `logging.mjs:14`：默认 maxBytes=5*1024*1024、maxFiles=50。
- `:45–49`：第一次 pump 时才读取既存文件 size，随后用自身写入量维护 size。
- `:55`：下一个日志项会跨过 5MB 时调用 rotate。
- `:35–43`：删除已有 `.1`、把当前日志改名为 `.1`；原 size 已超过阈值时还会裁掉归档前部，再创建空当前文件并 prune。
- `:23–33,79`：按同角色文件数/mtime 裁剪旧日志，可能删的是其他 PID 文件。
- `:83–85`：停止 flushCounts 还会追加计数和可能的 dropped 行。因此停机时足以跨阈值；其他 PID 的删除也不能证明属于本次 owner。

轮换是确定产品行为，但违反先前裁定的“原前缀不变、仅本 PID 纯追加”条件。保留拒绝比允许改名、截断、覆盖 `.1`、删除其他 PID 更窄。本轮不将这些变化列入豁免；有活动审批/stop handoff、收据或其他异步写入也继续严格拒绝，按返工1审计处理。

实际构造：先通过正常工具部署 rotation 独占 case，创建真实 coordinator 的 Windows 进程但暂挂其首次执行线程。核 PID/CreationDate/完整命令行后，在该 PID 对应日志预置合法产品格式（明确标 synthetic fixture）的行，再恢复线程。没有注入 preload、改产品代码或调试内存。预留恰好两条真实启动日志大小，使第一次工具回退前剩余 2 字节。首次 WebSocket 连接由本轮自有静默 TCP peer 保持，工具写 stop-request 后该自有 peer 关闭连接，实际 coordinator 的 error/stop/flush 触发真实 rotate。父子控制与清理均只操作本轮精确身份，不强停产品。

工具第一次回退报 STALE_REGISTRY，原前缀已经移到 `.1`，hook 数为0、coordinator 已退出。保留这两份日志和原 journal 后，显式重新 preview、取新 review hash、再执行回退成功；没有自动以新快照放行同一次失败操作。结果、前后哈希及两次 journal 在 `rotation-result.json`；5MB 归档用 `rotation-archive-recipe.json` 提供可逐字节重建的精确配方和 SHA256。

使用后的主循环与此构造分开：主循环确实启动副本 daemon、创建3个受管 fake 对话，完成提示/后台通知/实际中断并归档，完全退出副本 daemon，再由工具停止仍活的 coordinator 回退；没有提前辅助停它。回退后旧 ACP 新建 fake 的发送、接收、实际中断通过。rotation case 只用于可控阈值和 N-3 失败恢复验证，不冒充真实模型或负载测试。

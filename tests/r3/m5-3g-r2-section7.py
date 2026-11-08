from pathlib import Path
p=Path('m5/M5-3g-实施报告.md');s=p.read_text(encoding='utf-8');s=s.replace('## 7. 部署/回滚增量（返工 1 更新）','## 7. 部署/回滚增量（返工 2 更新）')
needle='   - `<terminalId>.json` 与 `runs/<runId>.json` 同步保存 `pendingSessionStart`'
s=s.replace(needle,'   - 返工 2 新增：两份登记的 `cwd` 固定为本 run 启动目录，`hookCwd` 记录最新有效 hook 当前目录，不作身份判断。launcher 从 job.cwd 注入 `TERMINAL_CHAT_LAUNCH_CWD`，LaunchSpec schema 和恢复参数不变；无 env 时按已核对 run/agent/ACP/workspace 的 LaunchSpec、匹配 managed 记录，最后首条登记的 cwd 取值。同 run 已有新格式登记保持 cwd 不变。旧登记缺 hookCwd 时，登记 cwd 只检查绝对路径格式，身份使用严格核对的 managed/takeover 源；新代码不为旧数据做批量重写，首个有效 hook 有权威来源时会自然保存两个目录。回滚备份须保留这两个字段，不能把 hookCwd 写回 managed/source/LaunchSpec。\n'+needle)
needle='可在新代码下、已确认当前 UUID 后再完成一轮不换会话的正常接管→退出→切回隐藏，使新操作的 source/currentVisible/restoredSource 一致；'
s=s.replace(needle,'回滚前对每个接管期间曾切换会话的对话（包括后来又切回原 UUID 的对话），在新代码下、已确认当前 UUID 后再完成一轮不换会话的正常接管→退出→切回隐藏，使新操作的 source/currentVisible/restoredSource 一致；')
needle='6. `sessionStart.resumeEvidence`'
s=s.replace(needle,'   - N-a 工作量：清点这些对话为 n 个，就需要 n 轮；每个对话手动 `/take-over`、可见终端 `/exit`、对话 `/restart-terminal` 各 1 次，约 3n 次操作，另启动 n 个可见 run 和 n 个隐藏 run。耗时受每个终端退出、登记及恢复等待影响；unknown/失败需要另行人工处理，不承诺固定分钟数。preflight 仍是必要检查，不能代替按历史 sessions/操作记录清点全部曾换会话的对话。\n   - N-a 实跑证据：`logs/m5-3g-r2-session-scenes.json` 的 `rollbackRefresh.before/after`。初始完成记录 source=A、currentVisible/restoredSource=B；真实 0.15.2 原生界面再走一轮不换 UUID 的接管→退出→隐藏恢复后，三个字段都为 B，operation 已变化，并保留 previousOperation 指向旧操作。脚本对三个 UUID 相等逐项断言，完整原始记录保留，未手改这三个字段。\n6. `sessionStart.resumeEvidence`')
p.write_text(s,encoding='utf-8')

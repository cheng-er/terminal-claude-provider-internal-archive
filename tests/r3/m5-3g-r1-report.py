from pathlib import Path
import json
root=Path(__file__).resolve().parents[2];logs=root/'logs'
proof=json.loads((logs/'m5-3g-r1-final-proof.json').read_text(encoding='utf-8-sig'));audit=json.loads((logs/'m5-3g-r1-final-audit.json').read_text(encoding='utf-8-sig'))
assert proof['treeHash']==audit['treeHash'];assert proof['health']['listenerCount']==0 and proof['health']['remainingOwnedCount']==0
text=f'''
## 返工 1

本节替代前文受影响的最终哈希、测试结果及第 8 节关于候选卡住的旧风险描述；第 7 节已直接更新。起点核对通过：265 文件，treeHash `3bd775e8013ca7c1e95a566fc19d742272a33820bafde3bbc617f58c18e2c867`，清单 `logs/m5-3g-r1-start-code-sha256.json`。验收报告 2 条 Important、1 条 Minor 均确认属实并处理。本轮未部署，未读写记忆库、生产状态或用户级配置；review/probe 仅读取，复现脚本复制到 tests 后运行。未运行 vendor-sync 成功路径；仅沿用主会话批准的 M7 不存在源目录拒绝路径（退出 42，不写文件）。

### 处理与设计

- **I-1**：`activeVisibleManagedRun()` 要求活动 done 接管记录、未退出/未恢复、target terminal/run 与 managed 当前 run/agent 对应，并且受管终端可见且 ownerSuppressed。只有这个范围启用候选、同 run 的退休 UUID 校验与两项佐证；其他路径保留线上 newRun、clear 例外、懒 transcript 与 userPromptSeen 规则。传统 A→clear→B→resume A 的 resume 后按线上建新 run，退出后新进程 resume A 也照常接受。`legacy-reselect.mjs` 两组共 16 步，逐项比较 written、sessionId、ended、reason、run 关系、pending；只归一化随机 run ID，输出一致，后续 UserPromptSubmit 归属 A。另用 mock SDK 下的实际 ACP bridge 子进程加载传统 run，断言回选后的 prompt 作为 user_message_chunk 正常显示，再验证正常退出后的新进程 resume A 建立新 run。原始输出见 final-legacy-online/stage.log，对照 JSON 为 `m5-3g-r1-legacy-compare.json`。
- **I-2 跟随与退出独立**：缺佐证作为 pending 返回，保持当前确认 UUID；其他跟随异常在本 ACP 边界记录，继续显式重启和退出观察。仍严格核对 terminal/run/agent/ACP/workspace/cwd，不因候选放松整体身份。显式 stop 仅在活动受管可见候选、原登记 endReason 为 clear/resume 时，允许继续按实际画面执行正常 `/exit`；没有改变可见终端禁止强关、unknown 保守处理的规则。
- **第二项佐证二选一**：第一项必须是实际收到的 `SessionStart.source === "resume"`。第二项可为同文件 identity 不变且 offset 增长，或候选开始之后同 run、同候选 UUID 的 SessionEnd。后者记录候选 startId/runId/sessionId；已具备 SessionEnd 时不再依赖 transcript stat 成功。测试覆盖无新增写入直接退出，以及注入 EACCES 时仍按 SessionEnd 确认。真实进程退出继续单独依赖 launcher 回执，不把 SessionEnd 当作进程退出。
- **未确认的收尾与交付**：候选 source 缺失/非 resume 也仅保留为待核验，不能提升绑定；本 run 退出时恢复此前已确认 UUID。清候选前先写 `takeover.sessionFallbackNotice` 的独立事件 ID，bridge 显示后才写 `sessionFallbackNoticeAck`，隐藏恢复和其他状态提示的 ack 不会吞掉该说明。文案为“终端最后切换的会话未能确认，已恢复到此前会话。请接管终端后重新切换。”同事件 load 新 bridge 不重弹，新事件同文案仍显示。
- **候选日志去重**：将 errorCode 写回两份 pending 登记，同一候选/错误状态只记一次；补测连续 5 次 poll、重新创建 worker、UserPromptSubmit 后仍不刷屏。原生未确认场景额外跨多个 coordinator poll 检查只出现 1 条，随后 restart 正常恢复。
- **N-1**：第 7 节列明登记、takeover、managed、bindings、intents 的文件和新增字段、查询及正常清理步骤。preflight 新增 pending 与 currentVisible/restoredSource 对原 source 的 UUID 不一致阻断；已完成接管也检查，避免旧线上 takeover.mjs:99-101 拒绝再次接管。正 fixture 退出 0；负 fixture 5 条阻断记录（根登记、run 登记、两个 UUID 都变、仅 currentVisible 变、仅 restoredSource 变）退出 1，文件字节与 mtime 不变。未清理审计字段或手填 ack 绕关。
- **恢复参数**：本次未修改 LaunchSpec schema；仍使用既有 `--resume <当前已确认 UUID>`。新佐证确认 A 时恢复 A；佐证不全时恢复 B 并交付说明。原 source 不覆盖。R-B 原来的 notice/operation ID、活动命令交付权、先显示后 ack 逻辑保留，正常结果一次的 N-2/R3-M1 回归通过。

### 最终验证

所有下列最终 runner 日志第一行均记录最终 treeHash 和 cwd，末行退出码及 codeChanged=false。目录为 `m5/tests/r3`；日志表内省略 `m5/logs/m5-3g-r1-` 前缀。TAP 以实际计数统计；原生脚本按 JSON checks/完成断言计数，没有把 runner 的 -1 当通过数。

| 验证 / 日志 | 退出码 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| 命令 A 全量（含新增 11 项）/ final-A.log | 0 | 495 | 0 | 0 |
| 命令 B 原命令 / final-B.log | 0 | 77 | 0 | 0 |
| 规则比对 / final-rules.log | 0 | 10 | 0 | 0 |
| 新增定向（已计入 A）/ final-fixes.log | 0 | 11 | 0 | 0 |
| 传统回选后真实 ACP prompt 投影 / final-legacy-prompt.log | 0 | 1 | 0 | 0 |
| 验收 stuck-reselect 脚本副本 / final-review-repro.log | 0 | 2 | 0 | 0 |
| legacy 脚本线上/stage 逐项对照 / final-legacy-online.log、final-legacy-stage.log | 0 / 0 | 2 组一致 | 0 | 0 |
| 原生换会话 / final-sessions.log、session-scenes.json | 0 | 5 回归 + 2 新增 | 0 | 0 |
| 原生提示交接 / final-notices.log、notice-scenes.json | 0 | 5 | 0 | 0 |
| 原生接管 / final-takeover.log、takeover-scenes.json | 0 | 9 | 0 | 0 |
| 原生可见超时 / final-visible-timeout.log | 0 | 1 | 0 | 0 |
| exitdraft / final-exitdraft.log | 0 | 1 | 0 | 0 |
| native-recovery / final-native-recovery.log | 0 | 1 | 0 | 0 |
| preflight 正反 fixture（已计入新增） | 0 / 1（符合预期） | 2 | 0 | 0 |
| 相对线上变化的模块语法 / syntax.log | 0 | 10 | 0 | 0 |
| 最终汇总 / proof.log、final-proof.json | 0 | 全部证据断言 | 0 | 0 |
| 清理 / cleanup.log、health.log、health.json | 0 | 监听 0，自起运行时残留 0 | 0 | 0 |

新增原生两场景：① A→clear→B→resume A，无 transcript 新写入→/exit，登记 resumeEvidence.kind=session-end，隐藏 job 使用 --resume A；② 回选 A 的 source 缺失且 transcript 不增长，保持确认 B，连续 poll 只有一条错误，/restart-terminal 正常退出且隐藏 job 使用 --resume B，说明在对话恰好 1 次。两场景检查原 A transcript 在退出前后大小不变；B 先有真实 fixture 消息，确保恢复 B 的文件存在。五个原有换会话场景均验证同进程/terminal、换会话启动数 0、旧 hook 不夺绑定、新 UUID 消息及隐藏恢复。R-B 五项保留 cancel、实际强关后断 ACP、新 bridge load、同事件不重弹/同文案新事件及显式重试；正常 forced/timeout 的提示次数仍各 1。

开发过程证据与失败不混入最终计数：开发早期还修正了默认参数、异步 ack 等 fixture 断言，以及旧测试仍期待 poll 抛错的断言，修正后按新契约重跑通过；初始 red 为 1/8 通过、7 失败；SessionEnd 与 transcript 查询独立的新增红测 0/1。首次原生脚本在 managed/bindings 两份投影写入之间过早断言，改为等待两份已提交；后一次 fake 切换后渲染仍留旧 /resume 输入导致保守超时，修正 fake 先清输入再切换，并保留 `session-fixture-failure.json`。快速连续两次切换的红测也为 0/1，修正后分别覆盖 pending/增长/SessionEnd 三种佐证状态：先校验中间 B 的 SessionStart，候选不足时仍投影 B，确认回到 A 时推进 generation/startId。命令 B 一次为 76/77，既有 N5 不可写日志回放的 digest 与同次基准不同（3946 条更新相同、退出 0、未超时、ACL 已还原）；失败日志及 performance JSON 保留，未放宽断言，收尾后的空闲环境重跑完整原命令通过。该偶发差异未作超出证据的根因结论。

### 最终清单、差异与收尾

最终 stage：**265 文件，treeHash `{audit['treeHash']}`**。清单已更新到 `logs/m5-3g-final-code-sha256.json`；本轮审计/完整 diff 为 `logs/m5-3g-r1-final-audit.json`、`logs/m5-3g-r1-final-diff.patch`。相对返工起点修改 7 文件：bridge、hook/register、managed-bridge、managed-owner、takeover-state、takeover-worker、tools/rollback-preflight；新增/删除均 0。

相对线上 85bbeed4，新增 managed-notice.mjs；修改上述 7 文件及 registration.mjs、takeover.mjs；删除 0。vendor 逐文件哈希不变，线上仍 264 文件、`85bbeed4d8eba92532579176ae33bd6977da034f96e828d0ebae2461c3fc4e57`。最终 diff 复核了候选作用范围、源身份不变、两项佐证、仅 lifecycle 允许退出、无可见强关、持久提示先显示后 ack、preflight 阻断与无 vendor 改动。

隔离证据见 isolation.json、daemon.ndjson：Paseo 0.15.2，12 个内置 provider 禁用，plugins/usage 关闭，禁止事件 0。收尾使用本 job 的绝对运行时路径及 PID/CreationDate 核验，只停止本任务进程。原健康脚本按 m5 路径过宽，误把主会话的 paseo-dispatch --prompt-file 等待进程计作残留；已缩小为运行时路径与本轮 PID 回执，调用方进程保留为 externalTaskCallers，不终止。health.json 证明 6960、18460 无监听，自起运行时进程为 0。

### 已知风险与主会话事项

- 未启动真 Claude。真实 CLI 的 SessionStart.source、clear/resume/正常退出 SessionEnd.reason、SessionEnd 相对 SessionStart 的送达时序、回选后无 transcript 写入即退出、文件 identity 与懒创建行为，仍须真 Claude 验证；fake 只验证约定的形态与闭环，不能作为版本实测结论。
- hook 没有 CLI 递增序号。source=resume 加同 run 的后续候选 SessionEnd，仍无法完全排除迟到的旧 resume/SessionEnd 恰好进入同一窗口；transcript 增长方案也不能排除其他写入者。严格 run/terminal/agent/workspace 校验、候选 startId 和保守回退缩小风险，并未消除它。
- stdout 成功回调是“已提交显示”的现有证据，不等于原生历史事务提交；R-B 的原残余风险继续披露。命令 B 的一次摘要差异已保留，最终原断言通过，未修改其历史回放实现。
- 生产部署、回滚与真 Claude 验收未执行。部署/回滚仅给增量，详见更新后的第 7 节；尤其完成隐藏恢复但 UUID 不同的记录仍阻断旧代码回滚。

结论：DONE_WITH_CONCERNS。需要主会话：按最终清单与本轮证据独立复验，决定上线；真 Claude 验证另行授权。生成时间：{proof['at']}。
'''
p=root/'M5-3g-实施报告.md';old=p.read_text(encoding='utf-8');assert '\n## 返工 1\n' not in old;p.write_text(old+text,encoding='utf-8')
print(audit['treeHash'])

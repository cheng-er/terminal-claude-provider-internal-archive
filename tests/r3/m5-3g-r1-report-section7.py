from pathlib import Path
p=Path('m5/M5-3g-实施报告.md');s=p.read_text(encoding='utf-8');a=s.index('## 7. 部署/回滚增量');b=s.index('## 8. 风险及需真 Claude 确认',a)
replacement='''## 7. 部署/回滚增量（返工 1 更新）

沿用 `M5-3f-实施报告.md` 返工 3 第 6、7 节及返工 4/5 的直接修订；本节只列 M5-3g 增量。本轮没有部署或生产回滚。

1. 整包须包含新增 `managed-notice.mjs`，coordinator 与所有 bridge 一同换代。vendor 保持 0.15.2 原字节，不执行同步；部署后按最终清单复算。无用户级配置增量。
2. 新字段的文件位置（均相对实际 registry，而不是代码目录）：
   - `<terminalId>.json` 与 `runs/<runId>.json` 同步保存 `pendingSessionStart`：`sessionId/transcriptPath/source/startId/generation/fromSessionId/snapshot`，可选 `userPromptSeen/ended/endReason/endEvidence/errorCode`。`snapshot` 是文件 identity/offset；`endEvidence` 是候选 SessionStart 后收到的同 run/UUID SessionEnd，含 `sessionId/runId/startId`。`errorCode` 用于跨 poll/进程去重。仅活动受管可见接管 run 使用候选。
   - 两份登记的 `sessionStart` 保存 `sessionId/startId/generation/source`；确认回选后 `resumeEvidence` 保存 `kind=transcript-growth` 的文件 identity/startOffset/endOffset，或 `kind=session-end` 的 sessionId/runId/startId。`sessions[].userPromptSeen` 属于各 UUID。
   - `takeover/<ACP session>.json` 保留原 `source`，另存 `currentVisible`（当前身份及 previousSessionId/startId/generation）、`recovery.fromSource/sessionId/restoringSource/restoredSource`；候选未确认时，`sessionFallbackNotice` 保存 `id/startId/text`。
   - `managed/<ACP session>.json` 的 `claudeSessionId/transcriptPath` 与 `bindings.json.bindings[terminalId].claudeSessionId/lastStartId` 是当前已确认选择的投影。managed 的 `notice/pendingRestartNotice` 含 `id/operationId/kind/text/runId`；`lastVisibleRestartRequest` 关联显式操作。
   - `intents/<ACP session>.json`（归档后可能在 `intents-done/`）保存 `noticeAck/takeoverNoticeAck/sessionFallbackNoticeAck`、restart/resume 请求 ID。ack 必须来自显示后的回执，不能手工预填。
3. 回滚前先按原流程冻结入口、备份完整代码、registry、transcript 和附件，并保存 PID/CreationDate、实际终端及 launcher 退出证据。先用新代码里的只读命令 `node tools/rollback-preflight.mjs <实际 registry>` 检查。输出逐条文件、身份和 reasons；`closeTimeout/unfinishedTakeover/badJson` 必须全零、`safe=true`、退出 0。新脚本把两份登记的顶层 `pendingSessionStart`，以及 `currentVisible.sessionId` 或 `recovery.restoredSource.sessionId` 与 `source.sessionId` 不一致，都计入阻断；即使接管已完成也阻断。新增正反 fixture 验证退出 0/1 且文件字节及 mtime 完全不变。
4. 清理候选必须在新代码下走正常闭环：可以补齐 source=resume 加同文件新增写入，或加候选后的同 run/UUID SessionEnd；无法确认时正常退出/显式 `/restart-terminal`，由新代码保留已确认 UUID、持久化一次说明并清除两份登记的顶层候选。先确认对话收到说明及相应 ack，再回滚。clear/resume SessionEnd 本身不证明进程退出，仍核对同 run/agent 的 launcher exit 回执与现场。unknown 不强杀、不改记录凑通过。
5. **完成隐藏恢复仍不代表可回滚**：若当前/恢复 UUID 与原 source 不同，旧线上 `takeover.mjs:99-101` 在同一 ACP 下一次接管时，会按旧 source UUID 检查并报 `Restored hidden source identity changed`。本轮 preflight 明确阻断此状态，不能只换旧代码。可在新代码下、已确认当前 UUID 后再完成一轮不换会话的正常接管→退出→切回隐藏，使新操作的 source/currentVisible/restoredSource 一致；先保留上一操作记录备份和 previousOperation 审计链，再复跑 preflight。若不能完成，保持新代码并交人工收尾；不得删除或覆盖 source/currentVisible/restoredSource 绕过阻断。
6. `sessionStart.resumeEvidence`、历史 `beforeStart`、已 ack 的通知与 operation 字段是审计记录，不要求逐字段删除。pending 候选由新代码确认或收尾清除；通知通过对话实际显示后 ack。未显示的 fallback 说明须先在新 bridge load 后交付，单靠 preflight 不足以证明提示已显示。最后再按 M5-3f 的完整停机/回滚程序还原整包备份，移除新增 `managed-notice.mjs`，保留状态与所有证据。preflight 只读，不代替终端/PID/进程收尾核验。

'''
s=s[:a]+replacement+s[b:];p.write_text(s,encoding='utf-8')

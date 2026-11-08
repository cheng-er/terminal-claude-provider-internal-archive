from pathlib import Path
import json,difflib
root=Path('m5');audit=json.loads((root/'logs/m5-3g-final-audit.json').read_text(encoding='utf-8'));proof=json.loads((root/'logs/m5-3g-final-proof.json').read_text(encoding='utf-8'));report=root/'M5-3g-实施报告.md';s=report.read_text(encoding='utf-8-sig')
s=s.replace('4f4723deaec4295cbbb4b39bd1d09b031060c66e6fd20ce054ed36c5031ed414',audit['treeHash']).replace('（16 项）','（17 项）')
s=s.replace('- `managed-owner.mjs:65-66`', '- `bridge.mjs:151` 按每个 UUID 独立使用 userPromptSeen：回选 A 时，A 的 prompt 不会撤销此前空 B 的合法懒 transcript 许可；修复原生截图中额外的 ENOENT 提示，并新增回归。\n- `managed-owner.mjs:65-66`')
verification='''最终 A/B 保留原全量文件集，新测试纳入 A。完整 argv 在各日志第 2 行；首行 treeHash/cwd，末行退出码/计数。以下全部在最终代码上退出 0、codeChanged=false，无失败/跳过。

| 命令/场景（tests/r3 下；日志在 m5/logs） | 退出码 | 通过 | 失败 | 跳过 |
| --- | --- | --- | --- | --- |
| node m5-3g-suite.mjs final-A / m5-3g-final-A.log | 0 | 484 | 0 | 0 |
| 命令 B 原 13 文件 / m5-3g-final-B.log | 0 | 77 | 0 | 0 |
| m5-3-rules.test.mjs + stage3a/vendor.test.mjs / m5-3g-rules.log | 0 | 10 | 0 | 0 |
| 新单测独立验证 / m5-3g-empty-session-proof.log（已含 A 内） | 0 | 24 | 0 | 0 |
| node m5-3g-session-scenes.mjs / m5-3g-final-sessions.log | 0 | 5 | 0 | 0 |
| node m5-3g-notice-scenes.mjs / m5-3g-notice-native-load-proof.log | 0 | 5 | 0 | 0 |
| node m5-3g-takeover-scenes.mjs / m5-3g-final-takeover.log | 0 | 9 | 0 | 0 |
| node m5-3g-visible-timeout.mjs / m5-3g-final-visible-timeout.log | 0 | 1 | 0 | 0 |
| node m5-3g-exitdraft.mjs / m5-3g-final-exitdraft.log | 0 | 1 | 0 | 0 |
| node m5-3g-native-recovery.mjs / m5-3g-final-native-recovery.log | 0 | 1 | 0 | 0 |
| 9 份产品变更模块 node --check / m5-3g-syntax.log | 0 | 9 | 0 | 0 |
| node m5-3g-proof.mjs / m5-3g-final-proof.json | 0 | 汇总证据断言 | 0 | 0 |
| 清理及健康 / m5-3g-cleanup.log、m5-3g-health.log | 0 | 监听 0、自起残留 0 | 0 | 0 |

A/B 合计 561 项；规则 10 项为重复口径复核，不重复加数。场景计数 5/5/9/1/1/1 来自 JSON/checks 或完整完成断言，没有把 runner 的 TAP -1 或“0 个测试”当通过。

R-A 原生五项逐项是 clear/end-window、clear/start-window、resume/end-window、resume/start-window、A→clear→B→resume A。每项都验证新消息进入选中 transcript、正常退出后恢复当前 UUID、原 source 保留、managed/binding 更新、迟到旧 hook 不夺回、同 PID/terminal、换会话新增启动数 0。第五项先在只有 source 时停留 1 秒并保持 B，物理终端写入后两项证据齐备才转 A。单测额外逐项覆盖非 resume+增长、source 缺失+增长、resume 无增长、文件替换、六类身份不符、单项失败不影响兄弟会话，以及旧空 UUID 的懒文件许可。

R-B 五项使用真实 coordinator/launcher/原生 ACP provider：落盘后 cancel 并实际强关；同文字的新事件及显式重试；实际强关后最终回复前按 PID/CreationDate 断 ACP；可见超时后 load 新 bridge；ack 后仍可显式恢复。两次断 ACP 的进程回执见 m5-3g-notice-scenes.json。**Paseo refresh 会重建原生时间线**：测试保存刷新前指定提示恰好 1 次的时间线，再确认已 ack 事件在刷新后的新 bridge 里出现 0 次；未 ack 的断线事件在新 bridge 里出现 1 次。未把 refresh 当成保留历史的普通重开；直接 ACP load 单测另覆盖跨 bridge 持久去重。

N-2/R3-M1 原生正常路径仍通过：native-recovery 强关说明在整条时间线恰好 1 次，可见 timeout 中文也恰好 1 次。exitdraft 仅补 1 次 CR；native-recovery 对旧 run 新增按键为 0；二者均一次重启、UUID 不变、恢复消息送达一次、之后可再接管。最终回选截图 tests/r3/shots/m5-3g/g-clear-then-resume-original-chat.png 已查看，无 ENOENT 警告。

隔离证据：m5-3g-isolation.json、m5-3g-daemon.ndjson，daemon 0.15.2、12 个内置 provider 禁用、plugins/usage 关闭、禁止事件 0。按 start.ps1 -PreserveConfig 启动；Claude 仅 Node fake。通用启动脚本日志为辅助，最终安全证明已存本轮前缀。收尾见 m5-3g-health.json、m5-3g-cleanup-targets.json：6960/18460 无监听，自起运行时进程残留 0。

开发期失败保留且未混入最终通过数：takeover-existing（137/148，旧退出 fixture 且运行中修改，codeChanged=true）；exploratory-A（472/478，修正非受管首登记条件、旧压制断言/退出 fixture/升级清单）；reselect-proof（22/23，harness 非原子写入，改 atomic rename）；exploratory-reselect-A（482/483，既有 100ms tick 计时并发触发，未放宽断言，原断言最终重跑通过）。session-scenes/session-scenes-retry 是导航及终端焦点时序失败，采用既有输入节奏后重跑。首次 notice 脚本误以为 refresh 保留时间线；第二次又证实被杀 ACP 不会靠直接发消息自动 load；最终显式 refresh/load 并按正确时间线语义断言。原生截图额外发现空 UUID 的 ENOENT，已修正 per-session userPromptSeen、补测试并全量复跑。隔离审计首次误用精确 listening 文案，后按实际文案前缀核验通过，仅涉及测试审计。
'''
s=s.replace('（本节由最终证据汇总补齐。）',verification)
s=s.replace('需要主会话：独立验收本报告和最终证据后决定部署；真 Claude 验证另行授权。','结论：DONE_WITH_CONCERNS。R-A/R-B、要求的新增与回归、收尾均已完成；顾虑限于已披露的真 CLI 未验证及残余窗口。\n\n需要主会话：独立验收本报告和最终证据后决定部署；真 Claude 验证另行授权。\n\n生成时间：'+proof['at']+'。')
report.write_text(s,encoding='utf-8')
parts=[]
for r in audit['changed']:
 p=r['path'];a=Path('../../terminal-chat')/p;b=root/'stage/terminal-chat'/p;parts.extend(difflib.unified_diff(a.read_text(encoding='utf-8').splitlines(True) if a.exists() else [],b.read_text(encoding='utf-8').splitlines(True),fromfile='online/'+p,tofile='stage/'+p))
(root/'logs/m5-3g-final-diff.patch').write_text(''.join(parts),encoding='utf-8')
print(json.dumps({'report':str(report),'lines':len(s.splitlines()),'treeHash':audit['treeHash']},ensure_ascii=False))

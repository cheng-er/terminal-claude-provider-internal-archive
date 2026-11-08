import fs from 'node:fs';import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..'),logs=root+'/logs',p=JSON.parse(fs.readFileSync(logs+'/m5-3f-r1-final-proof.json','utf8')),file=root+'/M5-3f-实施报告.md';
if(fs.readFileSync(file,'utf8').includes('\n## 返工 1\n'))throw Error('Rework report already exists; inspect before replacing');
const elapsed=p.repros.map(x=>x.name+' '+x.firstRestartMs+' ms').join('；');
const section=`

## 返工 1

状态：DONE_WITH_CONCERNS。完成返工单 I-1、M-1 和部署说明；只修改 stage 的 4 个既有文件，没有部署线上，没有用户级配置变化。本节结论及哈希覆盖原报告对应内容；其余边界不变。

### 修改前的复现与修复

- I-1：新增回归先跑旧代码，复现「停旧隐藏终端后同一请求不能启动新终端」「相同文字的新失败不再提示」；原有 unknown 单测增加精确提示断言后也失败。managed-owner 在已准备的 takeover 隐藏恢复中不再于 stop 时消耗 lastRestartRequest，而在后续 start 分支消费；仍沿用身份复核、原 sessionId、LaunchSpec 和先停后启。
- 原生复跑又抓到停终端期间本轮 terminal 列表过期：终端实际已停，旧快照却让恢复消耗请求并报「仍有活终端」。恢复 ready + archived 现在在同一 recovery lease 内重新查询列表；若旧终端仍被列出，保留同一请求等待下一轮，不报失败、不新建重复终端。回归同时覆盖过期 tick 快照、新查询仍有旧终端、随后消失三个阶段；修前失败见 logs/m5-3f-r1-stale-terminal-red.log，原生失败证据保存在 logs/m5-3f-r1-native-before-stale-terminal-fix.log。
- 已有 exit-text 或 close 记录时，失败提示精确改为：**接管中断，无法确认终端状态。请输入 /restart-terminal 恢复对话（会保留上下文）。** 回执缺失仍为 unknown，不盲重发。桥接提示用 operation + epoch + 事件阶段构成事件 ID；同事件 revision 变化不重发，新 epoch 的同文失败会再提示。
- M-1：测试在 save(writing) 后确定性创建接管 gate，修前磁盘 writing、内存 queued；修后在终端 lease 内、尚未粘贴时回退为 queued，并允许仅此次回退穿过新 gate 落盘。迁移使用同一终端 lease，不会被旧队列覆盖；普通 save 仍受 gate 限制。
- 换代补充：原接管场景发现 launcher 退出窗口留下空的 .exit.json.tmp，owner.cleanup 把未提交临时文件当 JSON，导致新 coordinator 每轮失败。清理扫描现只读 .json 正式记录，不删除或解析临时文件。新增回归先以 Unexpected end of JSON input 失败，再通过，证据 logs/m5-3f-r1-temp-red.log 与最终 A。原失败场景记录保存在 logs/m5-3f-r1-takeover-before-temp-fix.log。A 另有一次启动时隔离 web 未停的端口冲突，保存在 logs/m5-3f-r1-final-A-port-busy.log；最终在端口空闲后完整重跑。
- 失败证据：logs/m5-3f-r1-red-corrected.log，132 项中 128 通过、4 失败，退出 1，失败分别对应上述首次恢复、磁盘回退、提示事件和精确文案。修后同组 132/0/0，退出 0，见 logs/m5-3f-r1-green.log。

### 新代码验证结果

验收脚本原件只读。unknown、unknown2 的副本只把端口改为 6960、输出移到本方 logs，业务步骤未改；两份都只用第一次 /restart-terminal 恢复，不进入 unknown2 的第二次补救。另加真实 Paseo 浏览器界面：模拟崩溃并注入 pending exit-text、缺失回执 → 看见精确提示 → 点击原生发送按钮只发一次 /restart-terminal → 恢复后从界面发消息并确认 delivered。

三次首次恢复耗时：${elapsed}。均保持原 Claude UUID，旧进程 exit 早于新 run ready；新启动只有一个 --add-dir，--resume 为原 UUID；历史 U ctx 保留，恢复后消息只投递一次。冻结期间普通消息未投递；重试 /take-over 再失败会再次提示正确恢复入口；显式重启前 /exit 提交数为 0。

| 命令/证据（工作目录 tests/r3） | 退出码 | 通过 | 失败 | 跳过 |
|---|---:|---:|---:|---:|
| node m5-3f-r1-suite.mjs r1-final-A，命令 A 原全量加新增测试 | 0 | 439 | 0 | 0 |
| 命令 B 原 13 份回归，完整命令在 logs/m5-3f-r1-final-B.log 第二行 | 0 | 77 | 0 | 0 |
| node m5-3f-r1-unknown.mjs | 0 | 1 复现场景 | 0 | 0 |
| node m5-3f-r1-unknown2.mjs | 0 | 1 复现场景 | 0 | 0 |
| node m5-3f-r1-native-unknown.mjs | 0 | 1 原生恢复场景 | 0 | 0 |
| node m5-3f-r1-takeover-scenes.mjs，原接管场景全部重跑 | 0 | 9 场景断言 | 0 | 0 |
| node m5-3f-r1-control-scenes.mjs，原取消/坏卡片场景重跑 | 0 | 4 场景断言 | 0 | 0 |

所有最终命令日志首行均为本轮最终 treeHash，末行 codeChanged=false。非 TAP 的 -1 不是测试数，场景数按实际 JSON 和最终 proof 断言。完整日志、JSON 和检查结果前缀为 logs/m5-3f-r1-*；最终汇总 logs/m5-3f-r1-final-proof.json 对上述结果、同 UUID、启动参数、先停后启、投递次数和残留检查做严格断言。

界面截图：tests/r3/shots/m5-3f/r1-unknown-notice.png、r1-once-recovered.png、r1-after-recovery-delivered.png。已查看提示与送达两张：提示完整可读；只见一条 /restart-terminal，随后「终端 Claude 已就绪」，下一条消息显示「已送达」。截图 SHA-256 在 proof 中。

测试脚本调试记录保留：unknown-before-web（启动顺序）、unknown-empty-lock/native-empty-lock（coordinator 换代时短暂空锁文件）、native-before-composer-fix/native-before-button（Enter 被菜单截获或未提交）、native-button-encoding（测试脚本中文 selector 编码）、takeover-profile-busy（误并发共用浏览器 profile）。最终改用观察到的原生发送按钮、原生脚本仅对空 coordinator.lock 做瞬态处理，并串行跑界面；产品代码未因这些脚本问题追加修改。第一次原生脚本未捕获的 promise 拒绝留下的自起浏览器已按路径/PID/创建时间核验清理；后续 promise 改为直接 await。一次尝试结束旧测试 PID 时身份核验未通过，未执行停止，随即确认该进程已经自行退出。

### treeHash、差异与收尾

- 返工前 262 文件：${p.beforeHash}。
- 返工后 **${p.files} 文件，treeHash ${p.treeHash}**。清单已更新到指定 logs/m5-3f-final-code-sha256.json；本轮审计 logs/m5-3f-r1-final-audit.json。
- 本轮只改 bridge.mjs、delivery.mjs、managed-owner.mjs、takeover.mjs；新增 0、删除 0，vendor 不变。对线上完整差异仍为原来的新增 8、修改 15；最终 patch 为 logs/m5-3f-final-diff.patch。stage3b 已验收原件、review/probe、线上代码/state 均未修改。
- 线上只读复算仍为 b1ce79c9648a099129f89a872e2a1c5bf157daf4c79daff3484c576525aa5361；未改用户级配置。隔离证明 logs/m5-3f-r1-isolation.json：12 个内建 provider 禁用，plugins/usage 关闭，禁止事件 0。仅假 Claude。
- 6960、18460 监听均为 0，自起进程残留为 0。证据 logs/m5-3f-r1-health.json、m5-3f-r1-cleanup.json；停止前核验了本方 home/registry/profile、PID/创建时间和 coordinator token。

### 部署说明（交主会话执行）

1. **升级已有受管对话**：等当前回合结束、暂停新消息，先备份线上代码与完整 registry，保留 managed、delivery、takeover、takeover-effects、takeover-run-gates、interaction-corrupt 及原 transcript。按既有部署流程换代码后，coordinator 和已有对话的 bridge **都必须换代**。coordinator 使用当前锁 token 的 stop-request；bridge 需通过重启 Paseo 或确认会重启 ACP 进程的对话重开操作换代，并核对旧 PID 已退出、新 bridge 进程及 /take-over 命令列表。仅覆盖文件、只重启 coordinator、关闭浏览器页签都不能证明旧 bridge 已换代。旧 bridge 没有 /take-over；不要让升级前仍活着的 bridge 承担该功能。保留 ACP ID、原 Claude UUID 与恢复记录，随后在同一对话核验上下文和启动参数。没有用户配置改动清单需要批准。
2. **回滚前检查接管记录**：用当前新代码停止接收新接管，逐一只读解析 registry/takeover/*.json，并关联 managed、登记、终端和回执核对。state 不是 done 且没有 hiddenRestartCompleted/inPlaceRestored 的记录、done 但 pendingVisibleExit=true、preparing-hidden-restart 或 hiddenRestartReady 尚未 completed，都算未收尾；坏 JSON 也按未收尾处理。不能只看文件存在与否或 lastRestartRequest。
3. **有未完成记录时**：保持新 coordinator/bridge，在新代码下完成接管或执行一次 /restart-terminal，等原 UUID 的隐藏 run running、hiddenRestartCompleted=true、旧终端结束、队列结算；就地恢复则核验 inPlaceRestored 和可正常发消息。对于已完成但仍活着的可见 run，也先显式 /restart-terminal 切回隐藏或归档并确认退出，避免旧版不认识接管生命周期。若身份/回执仍无法判明，保留现场并阻止回滚，交维护者核验，不能删记录、伪造 applied 或靠反复发 Esc/回车放行。全部核验后再停止新 coordinator 和 bridge、备份现场并回滚代码；旧版 owner 不识别接管 gate，不能带着活动或未判明的接管记录直接回滚。

### 已知风险

- 真实 Claude 按约束未运行；真实菜单、CLI 恢复及升级/回滚生产演练未验证。以上部署顺序是本轮代码核对及隔离恢复证据形成的操作说明。
- 本轮已修复「已有 exit-text、源隐藏终端还活着、缺失回执」的单次恢复；对无法证明可见启动结果的 unknown launch 等身份不充分场景，仍保守冻结，需维护者核验，不以盲重放消除 unknown。
- 原报告中的跨 UUID 手动 /resume 全生命周期、控制记录/墓碑淘汰策略不在本轮变更内；原生版本不匹配提示的 vendor 升级也未扩范围处理。

需要主会话：按返工单独立复验，再决定部署；上线和回滚时执行上述双进程换代与未完成记录检查。
`;
fs.appendFileSync(file,section,'utf8');console.log(JSON.stringify({report:file,treeHash:p.treeHash,appended:'返工 1'}));

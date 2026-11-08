import fs from 'node:fs';import path from 'node:path';const root=path.resolve(import.meta.dirname,'../..'),logs=root+'/logs',proof=JSON.parse(fs.readFileSync(logs+'/m5-3f-r2-final-proof.json','utf8')),file=root+'/M5-3f-实施报告.md';
if(fs.readFileSync(file,'utf8').includes('\n## 返工 2\n'))throw Error('Rework 2 section already exists');
const elapsed=proof.scenes.filter(s=>s.restartMs).map(s=>s.name+' '+s.restartMs+' ms').join('；');
const text=`

## 返工 2

状态：DONE_WITH_CONCERNS。完成 R1-I1、R1-M1、R1-M2、retiring lock 用例调整、Paseo 0.15.1 vendor 同步与 title-update-error 排查修复。仅改 stage、测试/日志和新授权的 probe/source-0.15.1；未部署线上、未改用户级配置、未改旧 probe/source 或 review/stage3b 原件，未读写 Obsidian，未运行真 Claude、其他 AI CLI 或模型服务。

### 1. 每项处理

1. **R1-I1**：新增 exit-draft.mjs，共用结构化草稿解析和稳定检查。Enter 前最多观察 3000 ms，要求连续 3 次画面正好为 /exit，且没有 busy/menu；中间画面不再立刻判错。接管适配器仍核对本 operation 的 exit-text done，身份/epoch 仍逐次核对；缺回执仍为 unknown。
   用户明确发 /restart-terminal 时，intent 记录 restartExplicit；只允许本次显式请求关闭受管隐藏终端，改选项、归档、可见/传统终端不获此权限。exact /exit 只补一次 Enter；补完后不再重复粘贴或发送 Esc。10 秒内仍不退出，或 3 秒后草稿仍未知，复核 agent/ACP/run/Claude UUID、managed 记录及实际 workspace 后调用 Paseo killTerminal，随后用原 UUID 和 LaunchSpec 恢复。未知草稿不写任何按键。说明在新 run 登记 running 后发布，并保留在最终回复：**终端没有正常退出，已关闭并重开（保留上下文）。**
2. **R1-M1**：completeHiddenRestart 清掉 failure/notice；rolledBack 状态不再显示旧 failure。每次实际失败产生独立 failure.id，事件 ID 由 operation/事件阶段/失败 ID 构成，不含 epoch。发送事件的确认写入 intent.takeoverNoticeAck，新的 bridge 读取确认后不重放；新的失败仍可再次提示。真实 bridge 子进程重启回归验证了同事件不重放、新失败可显示、恢复后旧提示消失。
3. **R1-M2**：恢复前刷新终端列表显式检查 response.error 和 terminals 数组，并捕获本次查询异常；只记录 managed-terminal-refresh-skipped、跳过当前会话，本轮继续处理其他会话，不进入 coordinator 的断网退避。用返回 error 的恢复会话加可正常启动的兄弟会话验证。
4. **偶发用例**：r4-fixes 的 M-d 从固定 500 ms 改为 5 秒内每 50 ms 轮询，直到锁 PID 等于 child.pid；同时断言子进程还活着。没有修改 coordinator 拿锁行为。
5. **vendor**：使用完整路径 C:/Program Files/Paseo/Paseo.exe，ELECTRON_RUN_AS_NODE=1，执行 stage/terminal-chat/vendor-sync.mjs，退出 0。读取当前 app.asar，同步 10 个依赖包、198 个 SDK 闭包文件及纯规则；日志 m5-3f-r2-vendor-sync.stdout.log/.stderr.log。新增只读源码副本 probe/source-0.15.1，共 651 文件，逐文件 SHA-256 在 m5-3f-r2-source-0.15.1-sha256.json。rules-only 的默认源码路径和版本改为跟随目标 VERSION.json，避免再次写回 0.15.0 来源标记。规则比对改为读取新副本。
6. **title-update-error**：只读核查线上两条 bridge 日志和终端登记，二者均为传统终端，非本轮探测注册。336d4f15 的错误早于绑定 createdAt 231 ms，2f11f60a 早 40 ms；日志均是 session/new。0.15.1 服务端 session.js:5901 明确把未知 agent 返回为 null，client/daemon-client.js:1879 也明确允许 null；这一行为在两个版本中逐字节相同。确定的根因是 TitleSync 无条件解构可为空的返回值；结合时间，更符合创建尚未可查询的窗口（这是推断，没有删除事件证据，不能断言用户删了对话）。现在空值安静返回“尚未应用”，bridge 保留 pendingTitle 后续重试；不误锁为手动标题、不丢掉待更新标题。真实查询错误仍抛出并记录。证据 m5-3f-r2-title-evidence.json；回归覆盖 null→可查询→成功更新，以及 offline 错误仍暴露。

### 2. 0.15.0 → 0.15.1 差异表

| 相关部分 | 对比文件/结果 | 本方适配结论 |
|---|---|---|
| ACP 权限与取消 | providers/acp-agent.js，整文件 SHA-256 相同 | 权限回复、取消接口无版本适配改动 |
| usage 与 compaction | providers/claude/agent.js，整文件相同 | 原生算法与 metadata 解析保持一致 |
| thinking | 同一 claude/agent.js，加 provider-notices.js，均相同 | 校验、next-turn 与 setter 无变化 |
| task-state | providers/claude/task-state.js 相同 | 无需改状态规则 |
| 模型清单 | providers/claude/model-manifest.js 相同，SHA-256 abaf0d9e67e667c6133bec7c1897e43c38fd2a76599d317a14022f01f8350ca2 | 模型、容量与取值不变 |
| daemon client 接口 | dist/daemon-client.js、dist/index.js 均逐字节相同 | fetchAgent nullable、终端关闭等签名未变；null 防护属于修复既有调用假设 |
| vendored SDK/纯规则代码 | 所有被同步的 .js/.mjs 与返工前哈希相同 | 无额外接口迁移代码 |
| 版本与来源元数据 | vendor/VERSION.json、NOTICE、client/protocol/relay 三份 package.json 更新到 0.15.1 | 版本提示消除；5 个本轮真实 bridge 均记录 vendor-version-match，无 mismatch |

完整比较在 m5-3f-r2-upstream.json，7 个相关主文件全部 equal；m5-3f-r2-upstream.patch 为空是“没有文本差异”，不是漏跑。同步后规则比对 10/0/0；每一份 vendor 文件都通过 VERSION.json SHA-256 核验。结论：相关 upstream 逻辑没有变化，不需额外兼容改造；本轮功能修复和 nullable 防护如上。

### 3. 验证与证据

修改前新增 4 个用例全部按预期失败：中间草稿 Enter、标题 null、终端 refresh error、epoch 导致重复提示，见 m5-3f-r2-red.log。修后通过；最终 A 还覆盖 exact exit、未知草稿、Enter 后不退出、身份改变拒绝、可见终端不强关、非显式请求不强关，共 10 个新增用例。桥接提示用例包含真实子进程重启。所有最终命令均 codeChanged=false，完整命令在日志第二行，首行为同一最终 treeHash。

| 命令/日志（tests/r3；日志前缀 m5-3f-r2-） | 退出码 | 通过 | 失败 | 跳过 |
|---|---:|---:|---:|---:|
| 同步前：before-vendor-A / before-vendor-B | 0 / 0 | 449 / 77 | 0 | 0 |
| node m5-3f-r2-suite.mjs r2-final-A | 0 | 449 | 0 | 0 |
| final-B：原 13 份回归 | 0 | 77 | 0 | 0 |
| rules：新副本规则比对 | 0 | 10 | 0 | 0 |
| notice-reload：真实 bridge 重启不重放 | 0 | 1 | 0 | 0 |
| unknown / unknown2 | 0 / 0 | 各 1 场景 | 0 | 0 |
| exitdraft：验收脚本副本加恢复后投递/再接管断言 | 0 | 1 场景 | 0 | 0 |
| native-recovery：未知草稿、原生发送按钮、恢复后再接管 | 0 | 1 场景 | 0 | 0 |
| takeover：原接管 9 项，含扩展 T7 恢复 | 0 | 9 场景断言 | 0 | 0 |

恢复耗时：${elapsed}。exitdraft 对原隐藏 run 只新增一个 CR，/exit 提交 1 次；没有额外正文或 Esc。原生未知草稿场景对原 run 新增按键 0，使用关闭终端 API。两者都只发一次 /restart-terminal、同一 Claude UUID、恢复消息提交 1 次，随后 /take-over 再成功；原 transcript 中 X ctx 保留。T7 先验证 coordinator 换代后接管续做，再只发一次 /restart-terminal、消息提交 1 次并再次接管。新 run --resume 均为原 UUID，--add-dir 只有一份。

恢复成功后的输出不再含旧失败提示，failure 已清空；真实 bridge 重新启动后同一失败事件不重放，实际新失败仍提示。最终汇总 m5-3f-r2-final-proof.json 严格验证日志、次数、上下文、参数、vendor 全文件哈希、源码副本、版本匹配和收尾状态。

截图在 tests/r3/shots/m5-3f/r2-native-failed.png、r2-native-recovered.png、r2-native-delivered.png、r2-native-retakeover.png。已查看 recovered/delivered：最终回复能直接看到指定关闭说明与“已就绪”，下一条消息显示“已送达”，没有新的失败提示；哈希在 proof 中。

测试调整说明：升级 dry-run 的精确清单增加 exit-draft 和 3 份包元数据，vendorChanges 由 8 改为 11；原回滚字节还原断言保留。A/B 使用 --test-concurrency=4，完整文件集与业务断言保留，避免 Windows 高并发冷启动挤压旧短等待。曾出现 HTTP abort 等待超时、B 读取正在首次写入的 bindings.json，以及旧预期文件清单失败，原日志分别保存在 A-fixture-list-and-http-timing、B-empty-initial-bindings 等文件，最终均完整重跑通过，未吞掉产品错误。

假 CLI 的 mode(draft) 原来只改变显示、不改变真实输入缓冲区，导致 /exit 画面收到 CR 却提交空字符串。修正本方 fake-claude.mjs 的该模拟语义后，exitdraft 证明只补一次 CR 即真实提交 /exit；review 原件不改。首次原生恢复已成功但说明被后续回复折叠，日志保存在 native-recovery-before-final-recovery-ui；最终回复现包含指定说明，原生重跑通过。以上修正均在最终场景、A/B 和 proof 之前完成。

### 4. 哈希、差异、配置与收尾

- 返工前：262 文件，${proof.beforeHash}。
- 最终：**${proof.files} 文件，treeHash ${proof.treeHash}**。指定清单已更新：logs/m5-3f-final-code-sha256.json；本轮审计 m5-3f-r2-final-audit.json，最终差异 m5-3f-final-diff.patch。
- 相对返工 1：新增 exit-draft.mjs；修改 bridge、managed-bridge、managed-owner、takeover-worker、takeover、title-sync、vendor-sync 七份模块，以及上述 5 份 vendor 元数据，共新增 1、修改 12、删除 0。对线上总差异新增 9、修改 22；24 份改动模块语法检查通过。
- 线上仍为 **${proof.onlineHash}**，线上代码/state 没有写入。用户级配置变化清单：**无**。新增 restartExplicit、takeoverNoticeAck、failure.id 和待完成提示都是内部会话状态，未写用户 Claude/Paseo 设置。
- 收尾 6960、18460 监听均 0，自起进程残留 0；证据 m5-3f-r2-health.json、m5-3f-r2-cleanup.json。停止前核验本方 home/registry/profile、PID/创建时间、coordinator token。隔离验证：12 个内建 provider 禁用，plugins/usage 关闭，禁止事件 0。

### 5. 部署与回滚说明

1. 升级前暂停新消息、等当前回合结束，完整备份代码与 registry（含 managed、delivery、takeover*、transcript、损坏证据和附件）。整包部署新模块与 0.15.1 vendor；coordinator 和所有已有 bridge 都要换代，核对旧 PID 退出、新 PID/代码哈希及 vendor-version-match。只覆盖文件或只重启 coordinator 不够；关闭浏览器页签也不能证明 ACP 已换代。旧 bridge 不认识 /take-over 或 restartExplicit；主会话应通过重启 Paseo，或经核实会重启 ACP 的对话重开方式换代，保留原 ACP/Claude UUID。
2. **回滚前必须排除 close-timeout**：逐个读取 managed/*.json，close-timeout 数量必须为 0；同时核对关联实际终端、run 和回执。隐藏受管会话先在新代码下明确发一次 /restart-terminal，等新隐藏 run running、原 UUID/上下文核验成功；可见/传统终端按实际身份人工收尾。身份无法确认、API 查询失败或尚在等待关闭时不回滚，不能删记录、伪造回执或向未知草稿补键。
3. 继续按返工 1 的检查逐个解析 takeover/*.json：非 done 且未 inPlaceRestored/hiddenRestartCompleted、done 但 pendingVisibleExit、preparing-hidden-restart、hiddenRestartReady 未完成、坏 JSON 均属于未收尾；有活动可见 run 也先在新代码切回隐藏或归档确认退出。全部收尾并保留备份后，再停止新 coordinator/bridge 并回滚整包代码/vendor。旧 owner 不认识这些 gate，不能带着 close-timeout 或未完成接管直接回滚。

### 6. 已知风险及交回

- 按约束只用假 Claude；真实 CLI 的动态菜单/提示、真实 /exit、生产升级与回滚未演练。Paseo 原生界面和关闭终端接口已在隔离 0.15.1 环境实测。
- 关闭只授权给明确 /restart-terminal 的受管隐藏终端；身份不符、无法确认的可见启动结果仍保守冻结并交维护者核验，不能以盲重放消除 unknown。
- 之前的跨 UUID 手动 /resume 生命周期、接管墓碑淘汰、孤立 launch 临时文件清理策略未扩范围；旧 probe/source 保留原样。title 缺失原因的创建窗口解释为时间证据支持的推断，没有删除事件证据。

需要主会话：独立复验 stage 与最终证据后决定部署；上线核对双进程换代和 0.15.1 版本匹配，回滚前把 close-timeout 及未完成接管清到零。本节结论覆盖前两节对应问题与哈希。生成时间：${proof.at}。
`;
fs.appendFileSync(file,text,'utf8');console.log(JSON.stringify({appended:'返工 2',report:file,treeHash:proof.treeHash}));

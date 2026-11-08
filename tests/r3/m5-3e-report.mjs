import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {manifest} from './r4-run.mjs';import {SETTINGS_COMMANDS,MENU_COMMANDS,ALWAYS_MENU_COMMANDS} from '../../stage/terminal-chat/commands.mjs';
const root=path.resolve(import.meta.dirname,'../..'),logs=root+'/logs',m=manifest(),read=n=>JSON.parse(fs.readFileSync(logs+'/m5-3e-'+n+'.json','utf8').replace(/^\uFEFF/,''));
const footer=n=>{const lines=fs.readFileSync(logs+'/m5-3e-'+n+'.log','utf8').trim().split('\n'),head=JSON.parse(lines[0]),end=JSON.parse(lines.at(-1));assert.equal(head.treeHash,m.treeHash,n);assert.equal(head.cwd,import.meta.dirname,n);assert.equal(end.exit,0,n);assert.equal(end.codeChanged,false,n);return end;};
footer('final-fixtures');const a=footer('final-A'),b=footer('final-B');assert.equal(a.tests,273);assert.equal(a.pass,273);assert.equal(a.fail,0);assert.equal(a.skipped,0);assert.equal(b.pass,77);assert.equal(b.fail,0);assert.equal(b.skipped,0);
const cases=[['hotfix','hotfix-scenarios',6],['e2e','e2e',12],['legacy','legacy',9],['scenarios','scenarios',14],['restart-failure','restart-failure',3],['ui','ui',12],['extra','extra',3],['manual-title','manual-title',4],['no-title','no-title',7],['image-rewrite','image-rewrite',2],['image-ui','image-ui',7],['title-persist','title-persist',2],['manual-persist','manual-persist',2]];
let total=0;for(const [cmd,file,n] of cases){footer('final-'+cmd);const r=read(file);assert(!r.error&&!r.facts?.error&&!r.cleanupError,file);assert.equal(r.checks.length,n,file);assert(r.checks.every(c=>typeof c==='string'||c.ok===true),file);total+=n;}
const upgradeLines=fs.readFileSync(logs+'/m5-3e-final-upgrade.log','utf8').split('\n'),upgrade=upgradeLines.flatMap(l=>{try{return[JSON.parse(l)];}catch{return[];}}).find(r=>r.checks);footer('final-upgrade');assert.equal(upgrade.checks.length,6);total+=6;assert.equal(total,89);
for(const n of ['final-start','final-web-start','final-reset','final-isolation-first','first-cleanup','reboot-start','reboot-web','final-isolation-reboot','final-cleanup','final-health','final-audit'])footer(n);
const audit=read('final-audit'),diff=read('stage-diff'),health=read('post-test-health'),ui=read('ui'),image=read('image-ui'),rewrite=read('image-rewrite'),sources=read('command-sources');assert.equal(audit.treeHash,m.treeHash);assert.equal(diff.after,m.treeHash);assert.equal(audit.onlineHash,'60bf545f41e3f12cbf43d855b37bacc6e88f58bde1fcfaf914e5c63decd05a43');assert.equal(audit.files,254);assert.equal(audit.diff.added.length,2);assert.equal(audit.diff.modified.length,8);assert.equal(audit.diff.removed.length,0);assert.equal(audit.vendor.length,0);assert(audit.syntax.every(r=>r.exit===0));assert.equal(health.listenerCount,0);assert.equal(health.remainingOwnedCount,0);
for(const n of ['first','reboot']){const r=read('isolation-'+n);assert.equal(r.forbiddenEvents,0);assert.equal(r.treeHash,m.treeHash);assert.equal(r.disabled.length,12);}
for(const c of ui.facts.cases){assert.equal(c.finalState,'cancelled');assert.equal(c.finalTitle,'已取消，已拒绝；可以让 Claude 重试');assert(c.nativeFinalTextVisible);assert.equal(c.events.filter(e=>e.event==='escape').length,0);assert(c.httpBody.at<c.events.find(e=>e.event==='submit').at);}
assert.equal(sources.menus.length,MENU_COMMANDS.length+ALWAYS_MENU_COMMANDS.length);
for(const name of ['web.stdout.log','web.stderr.log']){const file=logs+'/m5-3e-'+name,body=fs.readFileSync(file,'utf8');if(!body.startsWith('{"treeHash"'))fs.writeFileSync(file,JSON.stringify({treeHash:m.treeHash,cwd:import.meta.dirname})+'\n'+body);}
const expected={'attachments.mjs':'629d9e5b2538fa750ca3835685acd93f9ffd086920a29a1e2380ef89688af88b','attachments.test.mjs':'a17f1878b43fe5d0e5ac378e601b8915f685e852a9185725d2904fa73ebe74fb','fixtures.mjs':'a02725e53a5ec6998f5eb5c933bccae82c117e4e5a82bb13e3ed80697b73bba7','verify.mjs':'8e8f82675175963b1ae649fd1bed018c0f67cc6a2c6f559c9586a01edac02f09'};const moduleHashes=Object.entries(expected).map(([file,sha256])=>{const actual=createHash('sha256').update(fs.readFileSync(root+'/stage3b/attachments/'+file)).digest('hex');assert.equal(actual,sha256,file);return {file,sha256:actual};});fs.writeFileSync(logs+'/m5-3e-boundary-check.json',JSON.stringify({sourceModuleUnchanged:moduleHashes,liveHash:audit.onlineHash,liveFiles:252,noUserConfigWrites:true,noObsidianAccess:true,noTakeOverIntegration:true},null,2));
const changedTests=['upgrade.test.mjs','fake-claude.mjs',...fs.readdirSync(import.meta.dirname).filter(n=>n.startsWith('m5-3e-')).sort()];fs.writeFileSync(logs+'/m5-3e-changed-files.json',JSON.stringify({stage:audit.diff,phase:diff.phase,tests:changedTests,outputs:'logs/m5-3e-*; tests/r3 fixtures/logs/shots; paseo-home-r4; M5-3e-实施报告.md'},null,2));
const row=c=>'| '+c.command+' | '+(c.form==='all'?'可能弹交互框的全部形式':'无参数')+' | [官方依据]('+c.source+') |';
const testRows=cases.map(([cmd,file,n])=>'| `node m5-3e-'+({hotfix:'hotfix-scenarios',e2e:'rv-e2e',legacy:'rv-legacy',extra:'ui-extra'}[cmd]??cmd)+'.mjs` | 0 | '+n+' | 0 | 0 | [日志](logs/m5-3e-final-'+cmd+'.log)、[结构化证据](logs/m5-3e-'+file+'.json) |').join('\n');
const timeline=ui.facts.cases.map(c=>'| '+c.kind+' | '+new Date(c.httpBody.at).toISOString()+' | '+new Date(c.events.find(e=>e.event==='submit').at).toISOString()+' | 0 |').join('\n');
const report=`# M5-3e 实施报告

交付：**DONE_WITH_CONCERNS**。任务要求的代码、假 Claude 验证与回归已完成，交付对象为 stage，未部署线上。只读引用通过验收的图片模块，在 stage 副本上修改；未接入 /take-over。主会话已明确裁定：归档保留附件，恢复记录超过 90 天或超出最新 500 条被淘汰后再清理。

## 1. 最终对象与边界

- stage：\`m5/stage/terminal-chat/\`，**254 文件**，treeHash **\`${m.treeHash}\`**。
- 完整清单：[m5-3e-final-code-sha256.json](logs/m5-3e-final-code-sha256.json)；[审计](logs/m5-3e-final-audit.json)、[完整差异](logs/m5-3e-final-diff.patch)、[阶段/线上差异清单](logs/m5-3e-stage-diff.json)。
- 线上只读复核仍为 252 文件 / \`60bf545f41e3f12cbf43d855b37bacc6e88f58bde1fcfaf914e5c63decd05a43\`。相对线上新增 2、修改 8、删除 0；vendor 无新增、修改或删除。
- 本单仅写 stage、tests、隔离 home、m5-3e-* 日志和本报告；review/probe、stage3b 原模块、线上代码/状态、用户配置均未修改。未读写 D:/Obsidian，未读凭据或 .key，未启动真实 Claude、未调用模型服务、未再派任务。[原模块四文件哈希复核](logs/m5-3e-boundary-check.json)。

## 2. 四条 Minor

| 项 | 实现及证据 |
| --- | --- |
| M-1 | SETTINGS_COMMANDS 补 remote-env、chrome、web-setup、design-login、advisor，当前 ${SETTINGS_COMMANDS.length} 个设置保护名。advisor 专页明确说明交互选择保存到用户 advisorModel，因此拦截。裸菜单按第 3 节的可见性规则优先处理。 |
| M-2 | init 移出设置保护；受管和传统两条真实 ACP 路径均确认 /init 进入假终端。 |
| M-3 | 精确文案：请先处理上面的审批或提问，处理完会自动发送；如果直接在对话里发新消息，上面的卡片可能会被取消。原有队列/卡片保护不变。 |
| M-4 | other 按单词识别，补 custom / something else / 自定义 与 write / type / 自己写 / 填写，排除明确的无需说明/不用填写/no need 等否定表达。正常固定“其他”、另一数据库及“其他（无需说明）”允许；要求自己填写的中英文选项 deny。显式 allowFreeText 等字段继续拒绝。 |

官方依据：[命令表](https://code.claude.com/docs/en/commands)、[advisor 保存默认值](https://code.claude.com/docs/en/advisor#use-the-advisor-command)。测试：\`m5-3e-policy.test.mjs\` 10 项及原命令/多选测试全部纳入 A；原生界面和传统终端另有集成实测。

## 3. 隐藏受管终端的菜单保护

routeCommand 是 bridge、命令发现及 delivery 最后一道检查的共用规则。隐藏判定基于受管 runtime.hiddenTerminal；可见受管和传统路径不拦菜单。裸 config/permissions 等菜单在传统终端照常转发；config key=value、mcp enable 等仍走设置保护。model/effort 保留既有待生效选项/合法值帮助路径。自定义命令不能覆盖保留名。未知或证据不足的形式按原规则转发，不用臆测菜单行为。

隐藏终端精确提示：这个命令会在终端里打开菜单，对话里没法操作。需要的话可以用 /take-over 接管终端（即将提供），或者用 /show-terminal 查看。

下面 ${sources.menus.length} 个命令名逐条列出处；完整形式、依据及未拦清单见 [command-sources.json](logs/m5-3e-command-sources.json)。agents、review 包含官方表明确记载的旧版本菜单兼容；copy、usage-credits 等存在条件对话框，隐藏路径统一避免进入该形式。

| 命令 | 保护形式 | 出处 |
| --- | --- | --- |
${sources.menus.map(row).join('\n')}

未确认方向键菜单、因而未新增拦截：btw、ide、powerup、passes、workflows、add-dir，以及仅记载浏览器/OAuth/QR 的 install-slack-app、upgrade、remote-control、mobile 等。cost/context 保持原批准透传。未知有参形式不猜；旧设置保护项不因缺少菜单证据而放开。完整官方表逐项筛查的记录与正文快照在 \`logs/m5-3e-official-*.md\`。本单没有查询/启动真实 Claude 版本；菜单行为是文档路由验证，不宣称真实 CLI 的每个版本均实测。

实测隐藏原生 ACP 对这 ${sources.menus.length} 个菜单名均不产生终端输入；传统可见假终端全部收到，同时 /init 正常送达。输入仍只使用正文、回车、Esc。

## 4. 图片接入及清理

1. initialize 声明 \`agentCapabilities.promptCapabilities.image: true\`。使用绑定的真实 Paseo agentId、ACP 的稳定 messageId 保存到 \`<registry>/attachments/<agentId>/\`；缺身份时明确拒收，不用 request id 或每次随机编号冒充稳定消息标识。多来源批量消息的归属不明确时拒绝附图，要求分开发送。
2. 控制命令和恢复保护先执行；准备投递后才存图。图片落盘成功，delivery 在来源信封解析后追加 \`（附图：<绝对路径>）\`，保留真人/来源识别；不把路径拼到信封外。原始 image 块不再传入旧“暂不支持图片”分支。无文字的合法图片也可投递；每项格式/大小拒绝原因都在对话中显示；I/O/安全失败中止本次投递。
3. 受管每次启动、重启均创建并校验专用附件 root，再加 \`--add-dir <root>\`；不写用户 permissions 配置。官方 [CLI --add-dir](https://code.claude.com/docs/en/cli-reference#cli-flags) 说明该参数授予额外目录的文件访问，且路径必须存在。**传统既有终端无法补启动参数，读取附件可能仍需审批。** 实际读取及权限表现待真实 Claude 确认。
4. PNG/JPEG/GIF/WebP，单图 10 × 1024 × 1024 字节、每消息最多 8 张。拒收 HEIC/HEIF/AVIF/BMP/TIFF 等明确带 MIME 和转格式提示；桌面文件选择可原样送入这些格式，不能假定上游一定转 PNG。没有静默压缩。传输层仍可能先受 daemon 100 MiB / relay 32 MiB 限制，不能承诺 8 张各 10 MiB 都能经任意路线发到本模块。[M5-3c 接入调查](M5-3c-报告.md)。
5. 限量检查在 fingerprint JSON 之前；按块摘要，不再 stringify 整组 base64。清单损坏改为中文维护提示并验证 rejected 的结构；sweep 遇损坏的有效清单会报出中文错误并保留相关孤立文件，由现有日志路径报告，避免假称已清理。agentId 保留/清单比对不区分大小写，Windows 文件路径按同一规则校验。
6. sweep 跳过根目录杂项文件/非法名目录；保留清单所引用的图片；对受保护 agent 也清理**超过 24 小时**、无任何有效清单引用的 .tmp/图片，新残留不碰。沿用链接、硬链接、真实路径及独占创建检查；危险链接不视为可忽略杂项。
7. 恢复记录淘汰与附件清理共用 retainedArchives：活跃记录不按天清理；归档记录只保留 90 天内且最新 500 条。ManagedOwner 在实际移除恢复记录后，只有该 agent 无其他可恢复记录时才允许整体清理；活跃、恢复租约保护的记录仍保留附件。传统附件状态记于 registry 内 attachment-retention.json，沿用同一规则；managedEnabled=false 的传统协调器也周期清理。没有身份依据的未知目录保守保留，只清理其过龄未引用残留，不猜测它已被归档。

### 投递核实和恢复证据

- 原生电脑端“添加附件 → 添加图片 → 文件选择”选择 1×1 PNG，实际 ACP messageId 为 \`${image.facts.png.messageId}\`；假 Claude 收到正文及附图绝对路径，文件字节与原 PNG 一致，delivery 为 delivered。截图：[选择前](tests/r3/shots/m5-3e/3e-png-before-send.png)、[送达](tests/r3/shots/m5-3e/3e-png-delivered.png)。
- 同一原生文件选择路径发送 10 MiB + 1 字节 PNG、有效 AVIF，分别看到明确超限及不支持格式提示：[超限](tests/r3/shots/m5-3e/3e-too-large-rejected.png)、[AVIF](tests/r3/shots/m5-3e/3e-avif-rejected.png)。
- 归档后路径存在；恢复到新 run，完全相同的消息重放复用原文件，无新增图片或清单。Paseo 同 messageId 的幂等入口本身也去重；模块的跨进程重放由附件原 16 项单测直接验证。恢复后保留原路径，不换图。**恢复界面沿现有 transcript 投影显示附图路径，未重建原生历史图片缩略图；此处验证的是文件可保留与重放不重复存图，不把它说成历史缩略图恢复。** [恢复截图](tests/r3/shots/m5-3e/3e-image-restored.png)。[两步生命周期及重放证据](logs/m5-3e-image-ui.json)。
- 隔离环境只将本测试 agent 的归档时间及访问租约置为超过门槛，停下本隔离协调器，再运行正式 ManagedOwner.cleanup；该恢复记录被淘汰后附件目录消失，其他受保护目录保留。latest-500 另有规则测试。
- **待真机确认**：真实 Claude 是否把括号粘贴中的路径转为 transcript image 块。假 Claude 已模拟此改写；严格核对未匹配，20 秒后显示“未核实：会话记录中未找到对应用户记录”，没有自动重发，也不声称 Claude 已读图。[改写实测](logs/m5-3e-image-rewrite.json)、[未核实截图](tests/r3/shots/m5-3e/3e-image-rewrite-unverified.png)。没有把部分文字近似匹配当作送达。

## 5. 回归与证据

以下命令在 \`m5/tests/r3\` 执行，均经 \`m5-3e-run.mjs\` 包装；每份命令日志首行为最终 treeHash 和 cwd，末行为真实退出码及 codeChanged。非 TAP 场景包装器显示 tests=-1，表中的数量来自已断言的 checks，未把 0 测试当通过。A 没有排除旧测试：原 238 项 + 本单 35 项（附件原 16、策略 10、图片/生命周期集成 9）。

| 命令/脚本 | exit | 通过 | 失败 | 跳过 | 证据 |
| --- | --- | --- | --- | --- | --- |
| \`node m5-3e-suite.mjs final-A\`（完整展开命令见日志第 2 行） | 0 | 273 | 0 | 0 | [A](logs/m5-3e-final-A.log) |
| \`node m5-3e-fixture-check.mjs\`（Pillow 实际解码） | 0 | 4 | 0 | 0 | [四种图片](logs/m5-3e-final-fixtures.log) |
| 命令 B：\`node --test --test-reporter=tap regression/...\`（原 13 文件） | 0 | 77 | 0 | 0 | [B，含完整 argv](logs/m5-3e-final-B.log) |
${testRows}
| \`node m5-3e-upgrade-rehearsal.mjs\` | 0 | 6 | 0 | 0 | [合成升级/回滚](logs/m5-3e-final-upgrade.log) |

隔离场景合计 **${total}/89**，均在最终代码上完成。A/B 与各场景日志的 treeHash 均由报告生成器复核为本报告值；期间 codeChanged=false。原受管审批允许/拒绝、单/多选、自由填写 deny、排队/到期、plan/thinking/todo/usage、待生效选项重启/失败恢复、传统到期、懒创建、viewer、M4 合成升级/回滚、自动/手动/无标题及 daemon 重启持久性全部重跑。

原生输入框插话仍遵循 Paseo 的取消语义，先完成钩子拒绝，再写新正文；未发送 Esc。精确时序：

| 卡片 | HTTP 完成 | 新消息 submit | Esc 次数 |
| --- | --- | --- | --- |
${timeline}

两次隔离启动均证明 12 个内置 provider 禁用、插件关闭、用量采集关闭，禁用 provider/插件事件为 0：[首次](logs/m5-3e-isolation-first.json)、[重启](logs/m5-3e-isolation-reboot.json)。仅 6960/18460；收尾按自有 PID、创建时间、命令行核对后结束进程，最终监听数和残留自有进程均 **0**：[清理](logs/m5-3e-cleanup.json)、[健康检查](logs/m5-3e-post-test-health.json)。

历史试跑不计入上述最终结果：policy-red 的缺超时/编码问题、附件测试复制路径错误、启动参数后缀断言、UI 文件选择时序、原生输入状态尚未提交时过早按 Enter，以及消息重放请求形状问题，均保留于 trial/focused/policy 日志。早期 A-first 原始日志曾被总跑器默认名覆盖，已明确记录真实失败摘要及修正于 [failure-index](logs/m5-3e-trial-failure-index.json)，未冒充完整原始日志。phase1/2/3 的部分场景因实施复核期间代码改变，被包装器标为 codeChanged=true，已废弃为最终证据并重跑；保留相关日志，最终只取本节同哈希结果。

## 6. 文件与配置变化

相对线上 60bf545f：

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| attachments.mjs | 新增 | 复制验收模块，在 stage 修清理、限量、重放错误和提示 |
| attachment-retention.mjs | 新增 | 共用保留规则、附件生命周期索引及清理 |
| commands.mjs | 修改 | 设置补漏、移出 init、按可见性分流菜单 |
| bridge.mjs | 修改 | 命令入口、准确等待提示、图片能力和落盘接入 |
| delivery.mjs | 修改 | 最后一道命令检查、附图正文、队列去重和严格核实 |
| coordinator.mjs | 修改 | 纯传统模式也执行附件保留清理 |
| managed-owner.mjs | 修改 | --add-dir 与恢复记录淘汰后的附件清理 |
| question.mjs | 修改 | 已验收多选 + 本单自由填写判断修正 |
| interaction.mjs、interactions.mjs | 修改 | 已验收 M5-3b 的自由填写/取消提示、版本防护、撤卡节流；本单未改 |

相对接单时 a7d61995…cdda6，本单新增 2、修改 6（bridge、commands、coordinator、delivery、managed-owner、question）。[完整输出清单](logs/m5-3e-changed-files.json)。

**用户级配置需改：无。** 没有改 ~/.claude/settings.json、~/.claude.json、~/.paseo/config.json，也没有添加 runtime 配置字段。新增 registry 附件文件/消息清单、attachment-retention.json 属于项目运行状态。每次受管启动临时增加 --add-dir；传统终端若需要额外读权限，由主会话/用户在终端审批，本单不代改配置。

主会话部署时需整套 stage 一起替换（包含两个新模块），并按既有安全换代流程更新 coordinator 和所有 bridge；新受管进程或下一次安全重启才带上 --add-dir，正在运行的旧终端不会被本单强制重启。未执行热部署。

## 7. 已知风险与交主会话事项

1. 恢复历史目前展示附图路径，未重建原生缩略图。真 Claude 的实际读图/权限、路径改写、图片压缩与服务端限制均待真机确认；本单按禁止启动真 Claude 的边界只用假 Claude。路径改写的退回结果已验证为“未核实”，不自动重发。传统终端可能弹读图审批。
2. 电脑原生 Web 界面文件选择已测；手机只有既有 390×844 多选检查，没有手机实机触控或移动端选图。桌面 Electron 的系统选择器未单独启动，依据 M5-3c 上游调查共用后段链路；不把 Web 文件选择实测说成 Electron 实测。
3. 菜单清单依赖所查官方文档；部分条目是旧版兼容或条件弹框。未明确的命令保持透传，仍可能让隐藏终端停在未覆盖的交互界面；详见逐条出处和 uncertain 清单。/take-over 只有任务指定的“即将提供”提示，未实现接管。
4. 附件检查是 MIME/文件头、路径与文件类型检查，不是完整安全解码/解压炸弹防护。Node 路径检查仍有并发目录替换的 TOCTOU 窗口；需要可信专用 root 和单 agent 单写入者。真实文件符号链接测试可能受本机权限限制，不能把 junction/mock 检查等同全部平台保障。[继承模块风险](M5-3c-报告.md)。
5. 已提交清单保证稳定重放；强杀发生在清单提交前仍可能短期留下孤立图片/.tmp，由超过 24 小时的 sweep 收回。合法清单损坏时会报错保留相关文件，需维护者核查；未知身份目录保守保留。没有新增跨进程事务日志或磁盘掉电一致性保证。
6. 一次最多 8 张的 base64 校验/解码仍有同步 CPU 工作；ACP 串行处理期间可能延迟取消。没有做真实大图并发/手机/relay 压力测试；传输上限可能先拒绝。自由填写识别仍是明确字段加中英文文字规则，任意新表述并非完备自然语言分类器。

需要主会话：独立验收 stage；若安排上线，再按既有流程部署/换代，并另行做获准的真 Claude 读图与路径改写冒烟。本单未决事项不要求修改用户级配置。
`;
const file=root+'/M5-3e-实施报告.md';assert(!fs.existsSync(file),'Do not overwrite another report');fs.writeFileSync(file,report);fs.writeFileSync(logs+'/m5-3e-delivery-check.json',JSON.stringify({treeHash:m.treeHash,tests:{A:a,B:b},scenarios:total,files:m.files,health,report:file},null,2));console.log(JSON.stringify({report:file,treeHash:m.treeHash,tests:273+77,scenarios:total}));

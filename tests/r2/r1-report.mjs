import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
const root=import.meta.dirname,stage=root+'/../../stage/terminal-chat',online=path.resolve(root,'../../../terminal-chat');
const read=f=>{const b=fs.readFileSync(root+'/'+f);return (b[0]===255&&b[1]===254?b.toString('utf16le'):b.toString('utf8')).replace(/^\uFEFF/,'');};
const json=f=>JSON.parse(read(f));const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const manifest=[];function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=path.join(d,e.name);if(e.isDirectory())walk(f);else if(e.isFile()){if(/\.key$|\.credentials\.json$/i.test(e.name))throw Error('Forbidden filename');const file=path.relative(stage,f).replaceAll('\\','/'),prior=path.join(online,file);manifest.push({file,sha256:hash(f),change:!fs.existsSync(prior)?'新增':hash(prior)===hash(f)?'相同':'修改'});}}}walk(stage);manifest.sort((a,b)=>a.file.localeCompare(b.file));fs.writeFileSync(root+'/logs/final-code-sha256.json',JSON.stringify(manifest,null,2));
const scenarios=['native-ui','stream-ui','sources-ui','crash-ui','daemon-ui','extra-ui','http-failure-ui','final-ui','fast-five-ui','source-replay-check','combined-upgrade'];const results=scenarios.map(n=>{try{const r=json('logs/r1-'+n+'.json');return {name:n,pass:r.checks.filter(x=>x.passed).length,fail:r.checks.filter(x=>!x.passed).length,error:r.error??null};}catch{return {name:n,error:'未运行'};}});
const final=json('logs/r1-final-ui.json'),stream=json('logs/r1-stream-ui.json'),fault=json('logs/r1-http-failure-ui.json');let resource,cleanup;try{resource=json('logs/r1-resources.json');}catch{}try{cleanup=json('logs/cleanup.json');}catch{}
const stats=[];for(const phase of ['idle','queued','stream']){try{const r=json('logs/r1-resource-'+phase+'.json');for(const label of [...new Set(r.samples.map(x=>x.label))]){const values=r.samples.filter(x=>x.label===label),sum=k=>values.reduce((a,x)=>a+x[k],0);stats.push({phase,label,pid:values[0].pid,intervals:values.length,seconds:r.actualSeconds,cpu:sum('cpuPercent')/values.length,cpuMax:Math.max(...values.map(x=>x.cpuPercent)),memory:sum('privateMiB')/values.length,memoryMax:Math.max(...values.map(x=>x.privateMiB))});}}catch{}}
const matchingResource=!!resource?.codeSha&&Object.entries(resource.codeSha).every(([file,digest])=>hash(stage+'/'+file)===digest);fs.writeFileSync(root+'/logs/r1-resource-summary.json',JSON.stringify({matchingFinalCode:matchingResource,stats},null,2));
const idle=stats.filter(x=>x.phase==='idle'&&x.label!=='coordinator');const cpuIdlePass=idle.length===3&&idle.every(x=>x.cpu<=1);const streamPass=stats.filter(x=>x.phase==='stream').every(x=>x.cpu<=5);
const matrix=[
['G1','通过','最终 UI 新用户 ID 唯一、reload 全历史唯一；daemon 重启回放也唯一。'],
['G2','通过','忙态结构单测；最终 20 次前台替换及智能体 steer/interrupt 均送达，假终端日志保留 busy/queued_command。'],
['G3','通过（保留未改部分证据）','原 ui.json 的菜单、确认、草稿、详细、空白 UI；最终 delivery 单测全部画面；返工 native-ui 菜单取消。'],
['G4','通过','注入时钟测试 30 分钟 TTL，未真实空等 30 分钟。'],
['G5','通过','原 UI/最终单测证明 ended/shell 不写；extra-ui 退出工作卡收尾。'],
['G6','通过','最终单测两次截图夹入菜单；新增取消期间旧截图返回 ended 不覆写 cancelled。'],
['G7','通过','真实强杀 verifying 与 writing 两个阶段；恢复后不重发，20 秒后未核实；写入中观察证明见 r1-kill-writing.json。'],
['G8','按补充 2 语义验证','fast-five-ui：连续 5 次提交不等送达，未写的被替换取消，已写子序列有序且不重复，最后一条送达；不再承诺被替换的未写消息也送达。'],
['G9','通过','真实 MCP tools/call、带 PASEO_AGENT_ID 的 Paseo CLI、真实 schedule 单次触发；allow 有标头且一次提交，block 三路都不写。'],
['G10','通过','两个假智能体经真实 agent-message 交替回信，第 13 条触发同源保护；真人恢复。单测另覆盖总量/暂停到期。'],
['G11','通过','最终控制字符/图片/长度单测；20000 只算清洗后的正文，不含来源标头。'],
['G12','通过','原 capture 双终端不变；extra-ui 两个同 cwd 终端同时输出无串台。'],
['G13','通过','真人替换 20 次、智能体 steer/interrupt 不误 Esc；点击停止一次 Esc、菜单不发；最终单测 idle/menu/2 秒冷却。'],
['G14','通过','最终 M3 77 项（含 2 个性能回归）通过，保留原日志/就绪/生命周期/回放测试。'],
['G15','通过','20 批原生 UI 延迟、最终全文无重复、reload 一份；daemon 回放基础链路另由 G1/G24 验证。流式专属 daemon 重启未单独重复。'],
['G16','通过','拒绝连接与延迟 3 秒响应：每批实际耗时已测，1 秒超时；两种界面完整且一份。'],
['G17','通过','单测和 UI：乱序、重复、空 final、缺中间批次；人为非前缀实时保留流式、reload 用全文，均一份。'],
['G18','通过','extra-ui 同 cwd 两终端并发，分别断言完整文字及无对方标记。'],
['G19','通过','extra-ui 直接终端工作卡 Stop、StopFailure、真实 fake Esc 无 Stop、SessionEnd 退出四路终态；15 秒更新规则见 activity 单测/日志。'],
['G20',matchingResource?'已采样最终代码':'采样仍待最终代码核对','3 个桥接和 coordinator，idle/queued/stream 各 24 区间；原始文件和摘要如下。'],
['G21','通过','30 秒期间保持原生运行/停止；流式与用户提交同 turnId；final-ui 核对原生 attentionReason=finished 及新时间戳并截图。'],
['G22','通过','20 次 cancel→prompt 最大 3ms（native-ui）；600ms 判定窗口。新 ID 与 reload 全历史卡片分开断言唯一。'],
['G23','通过','native-ui 原生停止、单 Esc、菜单不发；final 单测空闲及两秒冷却。'],
['G24','通过已列场景','桥接在已送达前台、writing、verifying 时强杀；daemon 按官方 CLI 优雅停止/重启，均无前台残留或重发。该 daemon stop 也结束了测试终端，未冒充“终端进程存活的 daemon 崩溃”测试。'],
['G25','通过','前台只有原生运行状态，直接终端发起只有工作卡；extra-ui 的直接轮次不打开前台。']];
const report=`# M4 返工 1 实施报告

状态：**DONE_WITH_CONCERNS**（隔离实现与验证完成；回放元数据限制、覆盖边界见下）。生成时间 ${new Date().toISOString()}。未上线。原 BLOCKED 报告留存 logs/实施报告-返工前.md；本报告替代其当前状态。

## 结果与四段状态

① 队列、核实、去重及 ACP 前台生命周期已实现；② 停止窗口、Esc、来源限流已实现；③ 回归、升级/降级及资源验证已实施；④ HTTP 流式、非前缀裁定、工作卡与原生失败已实现并用假 Claude 通过下列测试。没有用任何真实 Claude 做发送测试。

**重要语义**：新前台替换旧前台时，未写消息取消；已经写入的继续核实，绝不重发。取消/替换前冻结该轮卡片：未写“已取消”，写入中/待核实“已写入终端，结果见对话记录”。以后只更新持久队列与记录映射，不改旧卡片。普通完成/失败也关闭卡片生命周期。reload 仅重放冻结快照，解决原先缓存旧状态在新轮重复显示的问题。

**回放限制**：Paseo refresh/load 会重建时间线。当前冻结快照恢复后 ID 和数量唯一，但原始原生 turnId 不保留（logs/r1-history-turns.json：69 张历史卡片均无 turnId）。实时卡片始终在所属前台内更新，结束后不再被其他前台更新；“reload 后仍保留原始 turnId”没有做到，也没有修改 Paseo 程序绕过。若主会话把裁定中的“同一个 turnId”解释为跨 reload 也必须保留，这一条需要 Paseo 的回放接口支持，不能将本版视为严格满足该更强要求。

## 六条裁定及复核修复

1. 删除跨轮 pendingDeliveryUpdates 缓存；DeliveryQueue 保存 cardSnapshot/cardClosed，Activity 结束前关闭名下卡片；新干净 r1-beta 对话和 reload 全历史分别检查。
2. 流式前缀补齐；非前缀不抛异常、不补发，警告只有计数、两边长度、首个差异位置，没有正文。回放延后到记录读取后，以记录全文和同一个 stream ID 输出。授权样本另复制到 fixtures/m2-23507897.jsonl：16 批、901 字符/字节与助手记录相同，两个 message ID 不同；logs/r1-real-alignment.json。
3. StopFailure 对 session/prompt 返回 JSON-RPC -32001，message 带错误类型，data.type=StopFailure。UI status=error，截图 shots/r1-stopfailure.png 已人工查看。
4. 20000 上限只计算清洗后正文的 Unicode 码点，不计来源标头。
5. 已存在 allowedHttpHookUrls 时追加缺少的三个精确 URL；不解析通配符；不存在该项时不新增。回退只移除本轮追加项，未外改时字节一致。
6. 流式映射先写临时文件再 rename 原子替换。

附加的必要修复：旧 M3 agent 无 TERMINAL_CHAT_RUNTIME 时读取部署位置的同级 runtime；截图返回后复查队列状态和活动对象身份，防止旧截图取消/结束新状态；Stop/StopFailure 在全文处理后收尾，正文缺批期间暂存工作/工具卡更新，避免它们把同一条正文切成两段；新终态更新删除同 ID 的旧暂存卡片。两个竞态的红测见 logs/r1-races-red.log（2 失败），修后最终单测通过。

## G 项矩阵

|项|结论|证据和边界|
|---|---|---|
${matrix.map(x=>'|'+x.join('|')+'|').join('\n')}

## 测试命令、计数和截图

工作目录均为本 m4；不要在生产目录或对真实 Claude 运行这些发送脚本。测试中所有 shell/SDK/HTTP 目标都是隔离环境。

- node --test r1-fixes.test.mjs delivery.test.mjs activity.test.mjs streaming.test.mjs http-deployment.test.mjs upgrade.test.mjs：退出 0，**28 通过、0 失败、0 跳过**，logs/r1-final-unit.log。
- PowerShell 将 regression/*.test.mjs 文件全列表传给 node --test：退出 0，**77 通过、0 失败、0 跳过**，logs/r1-final-regression.log。F11 的只读/立即结束旧断言按补充 2 改为取消结束 pending 前台，其余沿用；performance 两项包含 26MB 五并发回放及真实拒写日志目录，ACL 已恢复。
- UI/组合脚本命令均为 node r1-<名称>.mjs，表内“检查”不是 node:test 测试数；没有跳过项，错误会令脚本退出 1。

|名称|退出码|通过检查|失败检查|错误|
|---|---:|---:|---:|---|
${results.map(x=>`|${x.name}|${x.error||x.fail?1:0}|${x.pass??0}|${x.fail??0}|${x.error??'无'}|`).join('\n')}

截图主要位置：shots/native-working-start.png、native-working-15s.png、native-complete.png、r1-reload-unique.png；r1-stream-0/9/19.png；r1-stopfailure.png；r1-source-MCP/CLI/schedule.png、r1-sources-blocked.png、r1-loop-rate-protection.png；r1-crashed-foreground.png、r1-crash-unverified.png、r1-writing-crash-recovered.png、r1-after-daemon-restart.png；r1-concurrent-r1-gamma/delta.png、r1-nonprefix-live/reload.png、r1-direct-*-working/ended.png；r1-http-refused.png、r1-http-timeout.png、r1-completion-attention.png、r1-final-reload.png、r1-fast-five.png。

原生完成提醒由 agent attentionReason/attentionTimestamp 加 UI 截图证明；没有声称操作系统桌面通知权限/声音已经验收。

## 延迟、频率与资源

最终发送 20 次（前台替换场景）：中位数 **${final.median?.toFixed(3)}ms**，最大 **${final.max?.toFixed(3)}ms**，目标中位数 ≤2000ms；原始 logs/r1-final-ui.json。MessageDisplay UI 20 批：中位数 **${stream.median?.toFixed(3)}ms**，最大 **${stream.max?.toFixed(3)}ms**，目标中位数 ≤500ms；原始 logs/r1-stream-ui.json。

G16 拒绝连接额外等待 ${fault.refused.map(x=>x.elapsedMs.toFixed(3)).join('/')}ms；3 秒慢响应被 1 秒 timeout 截断，实际 ${fault.slow.map(x=>x.elapsedMs.toFixed(3)).join('/')}ms。慢响应故意延迟的是 HTTP response end，接收端仍先落流水；不是“晚 3 秒才落流水”的另一种故障。此边界记录在这里，不把未测场景写成通过。

资源采样：Win32_Process 的 KernelModeTime+UserModeTime 差（100ns）除 Stopwatch 实际秒数 ×100，单核口径；PrivatePageCount/MiB；每次核对 PID 和 CreationDate。3 个桥接（delta 对照，epsilon/zeta 活跃）及 coordinator，每阶段 24 个区间，名义每 5 秒一次；原始 logs/r1-resource-idle/queued/stream.json，汇总 logs/r1-resource-summary.json。最终采样代码哈希与 stage 匹配：**${matchingResource}**。预验轮次单独留在 logs/resources-pre-final 和 logs/resources-pre-race-fix，不拿来代替最终数据。

|阶段|进程|PID|区间数|窗口秒|平均单核 CPU %|区间最大 CPU %|私有平均/峰值 MiB|
|---|---|---:|---:|---:|---:|---:|---:|
${stats.map(x=>`|${x.phase}|${x.label}|${x.pid}|${x.intervals}|${x.seconds.toFixed(2)}|${x.cpu.toFixed(3)}|${x.cpuMax.toFixed(3)}|${x.memory.toFixed(2)} / ${x.memoryMax.toFixed(2)}|`).join('\n')}

M3 历史空闲均值约 0.116–0.271%（../m3/实施报告.md 的资源表），本次三个桥接空闲 ≤1%：${cpuIdlePass}；流式四进程平均 ≤5%：${streamPass}。本次是三桥接及协调器、每 100ms 双终端流式；不是复刻 M3 六个 UI 标签/每 3 秒文本的相同负载，比较采用相同公式并展示原数值，不宣称统计等价。队列为空且无活动时 delivery/activity 不截屏；仍保留 M3 的文件变化扫描及 coordinator 轮询，不把“不截屏”写成完全没有任何定时器。

## 验收判据 1–11

|判据|结论|
|---|---|
|1 关卡三个问题|空闲无 stop；活跃新真人消息 cancel→prompt；智能体 steer/interrupt 同样替换。旧 no-Esc 结论已废，600ms 新规则已验。源码 ../m2/logs/source-acp-agent.ts:1985、2548、2560、3364；日志 gate-ui、r1-native-ui、r1-final-ui。|
|2 状态截图|原 queued-menu/delivered/unverified、智能体标头及返工停止、作废、冻结终态截图均保留。|
|3 发送 20 次|最终中位数/最大值及原始值见上表。|
|4 G1–G14|矩阵逐项列证据，补充 2 改写的 G8 语义单列，不沿用旧立即 end_turn 的验收结论。|
|5 升降级字节一致|unit 与组合部署演练均通过；logs/upgrade-evidence.json、r1-combined-upgrade.json 有前后树哈希及 fixture 路径。|
|6 空闲/排队资源|原始采样、公式、PID/创建时间及均值峰值在上节；不要混用预验数据。|
|7 合规|10 个测试终端均 fake-claude.mjs；唯一真实会话文件只读复制，未发任何消息；写入位置见下。|
|8 流式/工作卡连续截图|r1-stream-0/9/19 与 r1-direct-*-working/ended。|
|9 G15–G20|矩阵及延迟/资源原始文件齐全；流式专属 daemon 重启未另测，按矩阵披露。|
|10 HTTP 失败语义|官方文档及副本行号、G16 三批两类实测见下。|
|11 HTTP 只读合规|127.0.0.1 监听、落盘后空 200、timeout=1、仅允许 PASEO_TERMINAL_ID header 插值；不读登录凭证。|

## 文档依据

已在线复核 [官方 Hooks reference](https://code.claude.com/docs/en/hooks#http-response-handling)。原文短引：“Connection failure: non-blocking error”；“Timeout: the hook is canceled”。副本 ../m2/logs/source-hooks.md:1028–1038；空正文 2xx 为成功在 1033；header/allowedEnvVars 约 497–498；MessageDisplay 约 1603；StopFailure 的 error 是类型，约 2842。本文只应用本钩子的继续/只读处理，不设置 onFailure:block。

## 升级、回退与 reload

脚本只交付，**未对正式目标 apply**。最终 code+hooks+coordinator 组合演练目录见 logs/r1-combined-upgrade.json：从线上代码只读复制 → upgrade → deploy 两次 → 启动安装目录的 coordinator → HTTP 空 200/流水验证 → 停止自有 coordinator → rollback 钩子和配置 → downgrade → 比对整棵原始哈希树 → 启动/停止降级后的 coordinator，全部在 m4 内。

升级/降级默认 dry-run，--apply 才写；target/backup 必须绝对路径，拒绝重叠、文件树符号链接、升级后未审查的外改。vendor 相同不替换。用法：

    node upgrade.mjs --target <代码绝对目录> --backup <全新备份绝对目录>
    node upgrade.mjs --target <同一代码目录> --backup <同一备份目录> --apply
    node downgrade.mjs --target <同一代码目录> --backup <同一备份目录>
    node downgrade.mjs --target <同一代码目录> --backup <同一备份目录> --apply

主会话以后部署的顺序：代码 dry-run/备份/upgrade → 从实际安装目录运行 deploy.mjs，显式 --settings、--config、--state、--url、--hook-port，先预览再 apply → 受控重启本功能 coordinator 使监听生效 → reload-bound.mjs --registry <登记绝对目录> --url <本机 WS URL>（默认只列；--apply 刷新）。reload-bound 核对 terminal/run 标签，只处理本功能绑定。回退先用升级版 rollback.mjs 撤回自己的钩子/配置，再 downgrade 代码并重载进程。不要从 stage 路径向正式配置 apply，否则 hook command 会固定到 stage。

升级中断 manifest.status=prepared 时明确拒绝重跑，错误提示包含手动恢复：先保留部分安装目录供审查；校验 backup/files 与 manifest.original；按审核过的计划还原完整原文件树，只移除计划内新增文件；逐项核对 original 哈希后，用新 backup 目录开下一轮。测试证明拒绝时不改变任何目标字节，不伪称支持自动续装。

## 文件清单与 SHA256

完整 ${manifest.length} 个 stage 文件（含未变 vendor）的哈希在 logs/final-code-sha256.json；以下为相对只读线上目录的差异：

|../stage/terminal-chat 下文件|类别|SHA256|
|---|---|---|
${manifest.filter(x=>x.change!=='相同').map(x=>`|${x.file}|${x.change}|${x.sha256}|`).join('\n')}

最终打包复核发现回归探针留下空的 registry/delivery/undefined.json，已移至 logs/r1-regression-empty-queue-artifact.json 留证，不纳入交付代码。\n\n主要作业脚本：r1-*-ui.mjs、r1-fixes.test.mjs、sample-r1.ps1、r1-resources.mjs、r1-combined-upgrade.mjs、upgrade.mjs、downgrade.mjs、upgrade-lib.mjs、reload-bound.mjs、cleanup.ps1。patch-r1*.mjs/patch-resource-final.mjs 是已经执行的一次性编辑记录，不是部署入口，不要重复执行。start.ps1 默认重写隔离配置，重启演练用 -PreserveConfig；setup 脚本会创建新假终端，不应盲目覆盖已有 fixture 身份。

## 合规和清理

终端清单：alpha、beta、native-alpha、native-beta、r1-alpha、r1-beta、r1-gamma、r1-delta、r1-epsilon、r1-zeta，均运行 m4/fake-claude.mjs；具体 terminalId 在 fixture/terminal-*.json，程序 argv/PID 在各 logs/fake-*.ndjson 的 ready 记录。gate-agent.mjs 是假 ACP 探针。G9 的 MCP/CLI/schedule 与循环都只指向这些假 agent。

所有产品终端写入只有 bridge.mjs:141 的 SDK 适配器，由 delivery.mjs 的 bracketed paste、一次回车及单 Esc 三处调用（最终精确行号另见 logs/r1-write-sites.txt）。只用官方 vendored SDK 读写绑定终端；没有 Ctrl+C、真实 Claude 调用、Anthropic API、凭证读取或 Claude 程序修改。只监听 6960 和 18460；Edge 用隔离 profile/CDP pipe。没有操作 16868、用户级配置或 D:/Obsidian；production terminal-chat 与 supervision 只读。

清理状态：${cleanup?`${cleanup.at}，监听 ${cleanup.listenerCount}、自有残留 ${cleanup.remainingOwnedCount}、停止 ${cleanup.stoppedCount} 个进程`:'待最终 cleanup'}。只有本轮结束后的 logs/cleanup.json 才是最终清理证明；旧报告中的清理时间不可替代本轮。清理按自有 PID、创建时间及命令路径核对，保留 stage、fixture、日志、截图。

## 未决边界 / 需要主会话

- 需要主会话确认上述 **reload 不保留原始 turnId** 的平台限制是否符合裁定；若要求跨 reload 的原生 turnId 严格不变，需要 Paseo 提供相应回放能力。实时轮次所有权、冻结终态与回放 ID 唯一已经验证。
- 流式专属守护进程重启、终端仍存活的 daemon 崩溃、前台未写队列中崩溃的卡片展示没有单独端到端覆盖；不要将已有 writing/verifying/已送达强杀与优雅重启证据扩大到这些场景。
- 本次没有上线、没有真实 Claude 发送实测。主会话在决定部署前应审阅上述覆盖边界；正式端口、用户配置和服务管理由主会话处理。
`;
fs.writeFileSync(root+'/实施报告.md',report);console.log(JSON.stringify({report:root+'/实施报告.md',checks:results,resourceMatchesFinal:matchingResource,resourceRows:stats.length,cleanupAt:cleanup?.at}));

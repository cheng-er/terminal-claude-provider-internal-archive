import fs from 'node:fs';import path from 'node:path';
process.chdir(import.meta.dirname);const audit=JSON.parse(fs.readFileSync('../logs/m5-0-final-audit.json')),diff=JSON.parse(fs.readFileSync('../logs/m5-0-vendor-diff.json'));
const specs=[['M4 单测','unit-final'],['M3 完整回归','regression-final'],['M4 harness 检查','harness-check']];const rows=[];for(const [label,n]of specs){const file='logs/r4-'+n+'.log',s=fs.readFileSync(file,'utf8');rows.push({label,command:JSON.parse(s.match(/^command=(.*)$/m)[1]).join(' '),exit:Number(s.match(/^exit=(\d+)/m)[1]),pass:Number(s.match(/# pass (\d+)/)[1]),fail:Number(s.match(/# fail (\d+)/)[1]),skipped:Number(s.match(/# skipped (\d+)/)[1]),log:'tests/'+file});}
for(const n of ['r1-native-ui','r1-stream-ui','r1-fast-five-ui','r1-daemon-ui']){const e=JSON.parse(fs.readFileSync('logs/'+n+'.json')),s=fs.readFileSync('logs/r4-'+n+'.log','utf8');rows.push({label:n,command:'node '+n+'.mjs',exit:Number(s.match(/^exit=(\d+)/m)[1]),pass:e.checks.filter(x=>x.passed).length,fail:e.checks.filter(x=>!x.passed).length,skipped:0,log:'tests/logs/r4-'+n+'.log'});}
const cleanup=JSON.parse(fs.readFileSync('../logs/m5-0-cleanup.json','utf8').replace(/^\uFEFF/,''));fs.writeFileSync('../logs/m5-0-results-final.json',JSON.stringify(rows,null,2));
const report=`# M5-0 报告

结论：副本 vendor 已同步到 Paseo 0.15.0；规定回归与四项界面脚本完成，未上线。启动时存在下述记忆库只读边界偏差，完整披露。

## 副本与版本

- 基线来自 D:\\CCSwitch\\RemoteAgent\\terminal-chat，完整复制至 m5/stage/terminal-chat。
- 复制后 221 文件，treeHash：e6d97969d734b0ce828d9aa2f581d28bf3e2e873d5a1d88df093d7876bf4e8ae，与任务单完全一致。证据：logs/m5-0-baseline.json。
- 命令：设置 ELECTRON_RUN_AS_NODE=1，执行 \"C:\\Program Files\\Paseo\\Paseo.exe\" \"D:\\CCSwitch\\RemoteAgent\\jobs\\collab-hardening-1101\\m5\\stage\\terminal-chat\\vendor-sync.mjs\"，退出 0。日志：logs/m5-0-vendor-sync.log。同步 9 个包、198 个依赖文件（不含 VERSION.json），12,615,259 字节。仅有 fs.Stats 的 DEP0180 弃用警告。
- 最终 ${audit.finalFiles} 文件，treeHash：${audit.finalTreeHash}。完整清单：logs/m5-0-final-code-sha256.json。
- 收尾逐文件复核线上原 221 文件哈希均与初始一致：${audit.onlineBaselineUnchanged}；未写线上 terminal-chat、terminal-chat-state 或 m4。

## vendor 差异及接口

新增 0、删除 0、改动 4：
${diff.changed.map(x=>'- '+x).join('\n')}

VERSION.json 的 paseoVersion 从 0.15.0-beta.1 改为 0.15.0；syncedAt 从 ${audit.versions.beforeSyncedAt} 改为 ${audit.versions.afterSyncedAt}；client/protocol/relay 包版本及其 package.json 的 SHA256 更新。sourcePath、入口、9 个包集合、198 个依赖文件集合和 excludedOptionalPeers=[] 不变。client 的 protocol/relay 依赖版本同步从 0.15.0-beta.1 改为 0.15.0，另两包只改 version。

完整 diff：logs/m5-0-vendor.diff；差异清单：logs/m5-0-vendor-diff.json。sdk.mjs 直接动态 import 的 DaemonClient（dist/daemon-client.js）与 createPaseoApi（dist/index.js）源码 SHA256 不变；所有运行时 JS 字节不变，故 export 和函数签名无变化。三个 package.json 的 exports 字段逐项比较一致。没有业务源码改动。审计：logs/m5-0-final-audit.json。

隔离 coordinator 实际记录 vendor-version-match，vendor=0.15.0、daemon=0.15.0、override=false；见 tests/fixture/registry/terminal-chat-coordinator-11908.ndjson 第 2 行。

## 最终测试结果

工作目录均为 m5/tests。日志保留完整命令、输出、treeHash、退出码。单测数与界面检查数分别统计；harness 原始脚本只提供观测，其 15 项断言由 harness-check 统一计数。

|测试|命令|退出码|通过|失败|跳过|日志（相对 m5）|
|---|---|---:|---:|---:|---:|---|
${rows.map(r=>`|${r.label}|\`${r.command}\`|${r.exit}|${r.pass}|${r.fail}|${r.skipped}|${r.log}|`).join('\n')}
|清理|powershell -NoProfile -ExecutionPolicy Bypass -File m5-cleanup.ps1|0|2（端口/进程检查）|0|0|logs/m5-0-cleanup.json|

M4 合计 71 通过、0 失败、0 跳过；M3 合计 77/0/0；界面合计 30/0/0。结构化结果：logs/m5-0-results-final.json。

为生成本次 harness 证据，重新运行 node r4-harness/{g8-window3,interrupt-record,shell-real,reload-order,reload2,unbound,coord-idle,classify2}.mjs，以及 node r4-harness/activity-real.mjs 0 和 76，均退出 0。各日志在 tests/logs/r4-同名.log，活动回放分别为 r4-activity-real-0.log / r4-activity-real-76.log。并未复用 M4 旧运行结果。

## 测试适配、首轮失败与截图

- 只在 tests 中修改原脚本副本：stage 路径指向 ../stage/terminal-chat（嵌套脚本相应加一层）；6958/18458 改为 6960/18460；home 指向 m5/paseo-home；日志、样本、浏览器 profile 和 fixture 均位于允许目录。保留原 m4 文件不改。升级测试的线上只读源路径增加一层相对路径。
- 首轮单测：退出 1，55 通过 / 1 失败 / 0 跳过，tests/logs/r4-unit.log。失败为 real code copy 升降级用例：旧断言要求 vendorChanges=0，本任务的精确差异为 4。副本将断言改为 vendorChanges=4 并增加精确四文件列表断言，保留重复升级、重复降级、完整原字节恢复及拒绝外部改动等断言；随后 56 项全部通过。不是产品接口失败，也没有修改业务代码。
- 首轮 M3 回归：退出 1，65 通过 / 2 文件加载失败 / 0 跳过（共 67），tests/logs/r4-regression.log。原因是尚未复制 regression/review 下的离线样本，r5-performance 与 r5-real 报 ENOENT。复制 M4 已有样本到副本后，原断言不变，77 项全部通过。
- 界面 4 脚本业务断言未改。截图均在 tests/shots；人工查看 native-working-15s.png，确认 15 秒时仍有工作计时与停止按钮；查看 r1-fast-five.png，确认旧卡固定中性暂停说明、最新卡“已送达”。四脚本的结构化明细在 tests/logs/r1-*-ui.json。
- stream 实测延迟及 daemon 重启回放等待时间见对应 JSON；不把回放等待时间当实时延迟。

## 隔离、清理及边界

- 只启动隔离 Paseo、假 Claude（复制自 m4/fake-claude.mjs）和专用 headless Edge；只向本任务创建的假终端关联 agent 发送测试消息。未向真 Claude 发消息，未读取凭证或调用 Anthropic API，未修改用户级配置。
- 隔离监听 127.0.0.1:6960，静态服务/钩子 18460；home=m5/paseo-home。未操作 6960、18460、16868 或用户终端。
- daemon 重启脚本核对监听 PID、隔离 home 祖先链和创建时间；最终清理仅匹配本任务路径及其后代，执行停止前再次核对 PID 与 CreationDate。清单：logs/m5-0-cleanup-targets.json。收尾 listenerCount=${cleanup.listenerCount}、remainingOwnedCount=${cleanup.remainingOwnedCount}，停止 ${cleanup.stoppedCount} 个本任务进程。
- 开场偏差：在读到任务单禁读条款前，首个工具调用同批读取了 D:\\Obsidian\\AIMemory\\02_Profile.md 与 00_Index.md（按全局开场要求）。输出因默认编码出现乱码；识别任务单约束后未重读，也未再访问或写入 D:\\Obsidian。未读取协作制度或其他记忆页面。未派子智能体、未使用其他 AI CLI/模型代办。

## 未决事项

没有发现 vendor 接口兼容性回归。真 Claude 端到端行为未验证（任务单禁止），本报告证明的是规定假 Claude/离线回放/真实隔离 Paseo 范围。未上线；后续上线仍由主会话处理。开场只读边界偏差已如实披露。
`;
fs.writeFileSync('../M5-0-报告.md',report);console.log(JSON.stringify({rows,cleanup,report:'../M5-0-报告.md'}));

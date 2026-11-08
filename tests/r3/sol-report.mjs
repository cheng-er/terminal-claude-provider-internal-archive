import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {manifest} from './r4-run.mjs';
const root=import.meta.dirname,base=path.resolve(root,'../..'),logDir=base+'/logs',m=manifest();
const rows=[['unit','命令 A + sol-rework.test.mjs',99],['m3','命令 B（13 个文件）',77],['upgrade','node upgrade-rehearsal.mjs',6],['smoke','node m5-smoke.mjs',3],['e2e','node rv-e2e.mjs（含原生界面）',12],['retry','node retry-ui.mjs（含原生界面）',3],['legacy','node rv-legacy.mjs',5],['timeout','node m5-timeout.mjs',3],['scenarios','node sol-scenarios.mjs（N-1/N-4）',5]];
for(const [name,,count]of rows){const text=fs.readFileSync(logDir+'/m5-2-r4-final-'+name+'.log','utf8'),head=JSON.parse(text.split('\n')[0]);assert.equal(head.treeHash,m.treeHash,name);assert.equal(head.cwd,root,name);assert(text.includes('\nexit=0\ncodeChanged=false'),name);if(['unit','m3'].includes(name)){assert(text.includes('# pass '+count));assert(text.includes('# fail 0'));assert(text.includes('# skipped 0'));}}
for(const name of ['start','web','reset','audit','cleanup']){const text=fs.readFileSync(logDir+'/m5-2-r4-final-'+name+'.log','utf8');assert.equal(JSON.parse(text.split('\n')[0]).treeHash,m.treeHash);assert(text.includes('\nexit=0\ncodeChanged=false'),name);}
const cleanup=JSON.parse(fs.readFileSync(logDir+'/m5-2-r4-cleanup.json','utf8').replace(/^\uFEFF/,''));assert.equal(cleanup.listenerCount,0);assert.equal(cleanup.remainingOwnedCount,0);
const scenario=JSON.parse(fs.readFileSync(logDir+'/m5-2-r4-scenarios.json','utf8'));assert.equal(scenario.checks.length,5);assert(!scenario.facts.error);
const audit=JSON.parse(fs.readFileSync(logDir+'/m5-2-r4-code-audit.json','utf8'));assert.equal(audit.treeHash,m.treeHash);
const inventory=JSON.parse(fs.readFileSync(logDir+'/m5-2-r4-fixture-deletion-inventory.json','utf8').replace(/^\uFEFF/,''));
const section=`
### 修前证据与修后结果

本节覆盖返工 1 中“7 天终态清理”的旧裁定：未归档恢复记录不按天数清理；仅已归档记录按 90 天/最新 500 条处理。未改线上目录、stage3a、review、vendor 或用户配置；没有读写 D:\\Obsidian，没有派子任务，没有启动真实 Claude。

|问题|修前证据|修后结果|
|---|---|---|
|N-1|review/logs/r1-cleanup-open.json：unboundAtOpen=false、recordsRemovedByCleanup=true、resumedOriginalClaude=false。新增 6 个回归在原代码上 0/6（m5-2-r4-red.log）。|stopped/start-failed 等未归档记录无限期保留；已归档按时间倒序保留 90 天或最新 500 条，超额删除最旧。200 天未归档、8 天归档、91 天归档及 502 条容量场景均验证。真实 ACP 打开→清理→消息仍恢复原 UUID：${scenario.facts.resume.original}。恢复缺失时逐字提示任务单指定说明，普通消息启动数不变，只有 /restart-terminal 新开且不带 --resume。|
|N-2|bridge 原先直接展示 JSON；改回 effective 仍提示下次生效。新增提示回归修前失败。|提示按模型/思考强度/权限模式列出选值与当前值；无待生效改动的同值 set 不提示；撤销 pending 时显示“已取消待生效的改动”。单测与原生界面均验证，无终端输入。|
|N-3|上述删除前清单共 ${inventory.length} 份线上副本、${inventory.reduce((n,r)=>n+r.fileCount,0)} 个文件、${inventory.reduce((n,r)=>n+r.bytes,0)} 字节，含 Claude settings 备份路径。|先写清单与报告再删除四目录；upgrade-rehearsal 以只读 stage0 代码和测试自己生成的最小 M4 配置/owned journal 演练，完全不读线上 state、用户 settings 或备份。最终 fixture 中线上副本、Claude settings 备份及凭证类文件均为 0。|
|N-4|managed-owner 原逻辑一次空 agent 即 unlink intent，未退出后台终端；新增回归在第一条缺失观察后即失败。|成功查询连续两次缺失且间隔至少 10 秒才退出；网络/daemon 异常清除缺失计时，不计作缺失。真实删除繁忙 agent 用时 ${scenario.facts.deletion.elapsed}ms，假 Claude 日志索引 Esc=${scenario.facts.deletion.escape}、/exit=${scenario.facts.deletion.exit}、退出=${scenario.facts.deletion.ended}；终端消失后才移走 intent。|

访问保护：新增 recovery-access.mjs，共用 recovery-<sid> 文件租约串行化 bridge.open/save 和清理的最终删除。open 立即写访问时间，binding 每 10 秒续期；30 秒内访问的恢复记录及仍有活终端的记录跳过清理。删除前在锁内重读记录，发生变化也跳过。访问保护可暂时使归档数超过 500，后续每 6 小时清理再次检查。大文件 launch/archive 回执、intents-done 明细、旧 binding 仍按 7 天清理，不牵连精简 managed 恢复记录。查询缺失的计时仅保存在本次 owner 内，重启后重新确认，避免误判。

### 最终版本验证

统一 cwd：\`${root}\`；执行形式：\`node sol-run.mjs final-<名称> <程序> <参数>\`。每份命令日志第一行同时含 treeHash/cwd，保留完整输出、退出码及 codeChanged=false。TAP 共 176/176；另有组合场景显式断言 37/37，均无失败、无跳过。

|范围/命令|退出码|通过/失败/跳过|日志（logs/）|
|---|---:|---|---|
${rows.map(([name,cmd,count])=>'|'+cmd+'|0|'+count+'/0/0|m5-2-r4-final-'+name+'.log|').join('\n')}
|start.ps1 -PreserveConfig / m5-start-web.ps1|0|启动及隔离安全断言通过|m5-2-r4-final-start.log / final-web.log|
|sol-reset-runtime.mjs|0|retry 后恢复纯假程序及 coordinator runtime|m5-2-r4-final-reset.log|
|sol-final-audit.mjs|0|生产改动白名单、vendor 不变、fixture、隔离日志通过|m5-2-r4-final-audit.log|
|sol-cleanup.ps1|0|6960/18460 监听 0，自有残留 0|m5-2-r4-final-cleanup.log|

命令 A 精确参数沿用返工 1 的 19 个测试文件，末尾增加 sol-rework.test.mjs；完整命令记录在 final-unit.log 第 2 行。命令 B 的 13 个文件不变，精确参数见 final-m3.log 第 2 行。单测在 18460 停止时运行。隔离启动使用 tests/r3/start.ps1，home=paseo-home-r4，registry=tests/r3/sol-registry，模型可执行程序始终为 node.exe + fake-claude.mjs（retry 时为离线 fail-once.mjs）。daemon 各轮启动均有 M5 isolation enforced，Loaded plugin / pluginId / 内置 provider:claude 日志均为 0；preload 只扩展接受 r4 隔离路径，未带进生产。

界面截图：tests/r3/shots/m5-r3-revert-options.png 展示可读选项及撤销提示；m5-r3-start-failed.png 与 m5-r3-retry-ready.png 展示启动失败/重试。最终 e2e、retry 均在上述最终 hash 上生成。首次最终重跑前只修正文档中一处旧 M4 提示描述，然后完整重跑本表，未用旧 hash 的通过结果替代。

保留的失败和解释：red 为预期 0/6；初轮单测 98/99 是升级文件白名单未列入新增 recovery-access.mjs，已保留原断言并补齐列表；首次 fixture 清单脚本因 Windows PowerShell UTF-8 编码解析失败，未执行删除，补 BOM 后先登记再删除；首次 e2e 旧浏览器 profile 连接缓存不匹配本轮 workspace，改用独立 r4 profile；第一次 timeout/场景失败是 retry 的故障注入 runtime 被 coordinator 缓存，恢复文件后仍需 token 正常停机再启动，现由 sol-reset-runtime 明确完成；第二轮 reset 等待锁完全消失，但活跃 bridge 会接续创建新锁，已改为等待旧 token 消失/交接，单独复跑 reset 及 cleanup 通过，失败日志保留为 m5-2-r4-reset-before-token-fix.log；缺失恢复场景最初等待 load 通知进入 daemon timeline，ACP 已发出但 load 阶段通知未持久化，改为发送普通消息后验证精确可见提示与启动数不变，保留 raw ACP load 提示测试。所有最终代码测试均另有上述通过日志。

### 最终清单、差异和边界

最终代码 ${m.files} 文件，treeHash：\`${m.treeHash}\`。

清单：logs/m5-2-final-code-sha256.json；差异：logs/m5-2-r4-final.diff；核查：logs/m5-2-r4-code-audit.json。相对返工 1 只改 MANAGED.md、bridge.mjs、managed-bridge.mjs、managed-owner.mjs，新增 recovery-access.mjs；vendor 所有字节不变。最终自查覆盖缺失恢复拒绝启动、显式 restart、访问保护、归档次序、选项撤销，未发现新增阻塞问题。

收尾先按 token 正常停止自有 coordinator，再使用隔离 daemon lifecycle RPC 正常停止 daemon；其余自有进程按 PID/CreationDate 复核后结束。进程清单与最终收据：logs/m5-2-r4-cleanup-targets.json、logs/m5-2-r4-cleanup.json（listenerCount=0、remainingOwnedCount=0）。未操作 16868/6962/6963 或用户终端。

已知边界：仅使用假 Claude，真实官方 TUI、真实 --resume transcript 和真实权限/hook 行为未验证（任务明确禁止）；返工 1 已披露的历史插件证据缺口、U-2/U-4 不在本次 N-1～N-4 范围，保持原裁定。本轮无新增未决风险。需要主会话：无；未部署线上。
`;
fs.appendFileSync(base+'/M5-2-实施报告.md','\n'+section);
console.log(JSON.stringify({report:base+'/M5-2-实施报告.md',treeHash:m.treeHash,totalPassed:213,cleanup}));

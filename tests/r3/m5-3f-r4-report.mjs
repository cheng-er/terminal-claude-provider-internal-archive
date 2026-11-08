import fs from 'node:fs';import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..'),p=JSON.parse(fs.readFileSync(root+'/logs/m5-3f-r4-final-proof.json')),report=root+'/M5-3f-实施报告.md';if(fs.readFileSync(report,'utf8').includes('\n## 返工 4'))throw Error('Already appended');
const text=`

## 返工 4：修复 r3 的四条次要意见

结论：DONE_WITH_CONCERNS。R3-M1～M4 已处理，仅修改 stage 和本方测试/说明；未部署、不改用户级配置、未读写记忆库、未派子智能体，只用假 Claude。

### 1. 起点和行为边界

开工先核对 264 文件、treeHash 6c3c5039ea831f5181bde3093d14f907236e1ad15fbfb3afcf4232f48116c04a，符合起点。Paseo.exe ProductVersion=0.15.2.0。**没有对真 stage 执行 vendor-sync，所有 vendor 文件逐字节不变**，syncedAt 仍 ${p.syncedAt}；报告及清单验证均以这个事实为断言。managed-owner、takeover/worker、exit-draft、LaunchSpec、unknown 恢复和 N-2 路径均未改。

### 2. 四项处理

- **R3-M1**：可见 close-timeout 的 pollManaged 不显示超时状态文本，最终 /restart-terminal 回复保留原中文提示。仍确认 durable notice 的 ack，保持后续显式重试可以执行。隔离实测整个 assistant timeline 中指定句子恰好 **1 次**，没有 System Error，原可见终端仍在、新增写入 0；用户清草稿并退出后，重启回隐藏，原 UUID 不变，后续消息送达一次。
- **R3-M2**：实际证据位置由代码核实：interactions.mjs:26 的 cleanupInteractions 将坏卡片复制到 **interaction-corrupt/<run>/<UUID>-<file>**；coordinator.mjs:76 将坏 bindings 重命名为根 **bindings.json.corrupt-<UUID>**。检索 stage 非 vendor 模块的 corrupt/quarantine/evidence 写入位置，未发现其他独立损坏证据目录；attachments.mjs:252 的 corrupt 注释是拒绝清理，不会写隔离目录。preflight 仅将上述已知位置的普通文件列入 quarantinedEvidence，不解析、不计 badJson；活动目录的坏 JSON 和不安全符号路径仍阻止 safe。证据逐条列出、count 可非零；safe 只看 closeTimeout/unfinishedTakeover/badJson。旧正反 fixture 保留；新正 fixture 含坏证据 3 份，quarantinedEvidence=3、badJson=0、exit 0；新负 fixture 同样保留 3 份证据，再加活动 interactions 坏 JSON 与 managed close-timeout，badJson=1、closeTimeout=1、exit 1。递归比较字节及 mtime 完全不变。
- **R3-M3**：选择**两段式预览/显式应用**，审阅前目标目录不被修改。预览把目标完整复制进 tests/r3/fixture/vendor-preview-*/candidate，只对 candidate 跑 Electron vendor-sync。源码提取从实际同步结果 VERSION.json 的 packages/sourcePath 和 files 推导：每个 node_modules 文件必须找到清单中的所属包、和 ASAR 原件哈希一致，否则失败；全 vendor 文件（包括根纯规则、NOTICE、VERSION.json）逐项生成差异，不再只比 8 个文件。server 是纯规则的生成源，另外只读提取该包并比对完整 server 源码，保留权限/取消等旧审查范围。当前清单有 9 个 SDK 包：@getpaseo/client、@getpaseo/protocol、@getpaseo/relay、zod、tweetnacl、base64-js、@noble/curves、@noble/hashes、@noble/ciphers；此前 protocol 之外遗漏提取的就是其余这些同步依赖。server 纯规则生成源单独保留，不另手写 SDK 包清单。预览还在第二临时副本从提取源重生纯规则并逐份核对哈希。
  预览完成输出 awaiting-review、review.json、diff.json/.patch 和 reviewHash，停在这里。只有显式 --apply-to-stage、--preview、--review-hash 与审阅材料吻合，且目标/候选完整哈希未变化时才替换 vendor；原 vendor 留在同一预览工作目录的 previous-vendor。材料、候选或目标有变化就拒绝。选择此方案是为了让差异失败时目标从未被修改，不依赖事后人工恢复。
- **R3-M4**：**第 6、7 节已按返工 4 更新**，直接替换了返工 3 中对应段落：第 6 节第 5、6 步给出 500 ms 文件轮询、每秒终端列表刷新、每阶段最多 30 秒及桥接最长 40 秒；exit 与 archived/retired 异步落盘不能在最初 1～2 秒误判。第 7 步明确传统登记没有 PID/创建时间字段（hook/register.mjs:41），采用同 run/session/startId 的 event=SessionEnd、ended=true、endReason 非 clear、时间戳，加终端列表无旧 ID、旧 binding 归档作为证据；查不到就是不能确认。第 8 步及回滚第 7 节补充保留已隔离证据、只要求三项阻断计数全零；任何身份变化、读错、超时都暂停部署/回滚，不改状态蒙混过关。

### 3. 升级脚本以后怎么运行（替代返工 3 的直接同步流程）

在 tests/r3 下先运行预览，TARGET 指定待发布副本，FROM/TO 必须与该副本和本机 ASAR 版本一致。这里使用占位符，**本轮没有对真 stage 执行这些命令**：

\`\`\`powershell
node paseo-vendor-upgrade.mjs FROM TO m5-3f-rN-preview --stage TARGET
# 停下，人工查看 stdout 给出的 review.json、diff.json、diff.patch；不通过就不执行下一步。
node paseo-vendor-upgrade.mjs FROM TO m5-3f-rN-apply --stage TARGET --apply-to-stage --preview REVIEW_JSON --review-hash REVIEW_HASH
\`\`\`

--from-source 可指定上次已审阅的源码副本，默认 probe/source-FROM；保留本次预览工作目录中的 source，供下次使用，旧 probe 副本不覆盖。两段均先核对实装版本。第二段不再跑 vendor-sync，而是应用已经审过且哈希未变的候选 vendor。应用后必须重新算 treeHash，并跑 A/B、规则、恢复及接管场景；不能沿用预览前的哈希。日志参数、退出码、stdout/stderr 按前缀保留。

本轮仅在 fixture/r4-upgrade-*/stage-copy 测试 0.15.2 → 0.15.2 的真实同步预览与应用；copy 内 syncedAt 更新，真 stage 完整哈希不变。失败覆盖：目标版本 99.99.99 不符、错误审阅 hash、审阅后 patch 被改动，均非零且目标副本字节不变。正确 hash 的 apply 退出 0，应用副本 vendor 与候选逐字节相同。每个实际同步文件都有 diff row，每个 raw SDK 文件都有 extracted source，包集合逐项等于实际 manifest（包括 protocol）。证据 logs/m5-3f-r4-upgrade-fixture.json，五次调用退出码依次 1/0/1/1/0。

### 4. 最终验证

| 命令/场景（tests/r3 下，完整 argv 见同前缀日志） | 退出码 | 通过 | 失败 | 跳过 |
| --- | --- | --- | --- | --- |
| node m5-3f-r4-suite.mjs r4-final-A | 0 | 456 | 0 | 0 |
| 命令 B 原 13 文件 | 0 | 77 | 0 | 0 |
| 规则比对 m5-3-rules.test.mjs + stage3a/vendor.test.mjs | 0 | 10 | 0 | 0 |
| 原 r3-fixes 4 项 + 新 preflight 2 项 + 升级流程 1 项（均在 A 内） | 0 | 7 | 0 | 0 |
| m5-3f-r4-exitdraft.mjs | 0 | 1 | 0 | 0 |
| m5-3f-r4-native-recovery.mjs | 0 | 1 | 0 | 0 |
| m5-3f-r4-takeover-scenes.mjs | 0 | 9 | 0 | 0 |
| m5-3f-r4-visible-timeout.mjs | 0 | 1 | 0 | 0 |
| m5-3f-r4-proof.mjs | 0 | 汇总断言 | 0 | 0 |

A/B 保留原文件集，新增 3 个测试，无失败无跳过，使用 --test-concurrency=4。可见超时单测现在断言整条 timeline 恰好一次，并让轮询先有机会看到 close-timeout；运行时实测再验证一次。旧 preflight 正反例和新隔离证据正反例都通过，只读性断言保留。r4-red.log 保留证据隔离修正前的预期失败；最终测试未改恢复逻辑以迎合用例。

exitdraft ${p.scenes[0].restartMs} ms 恢复，仅补一次 CR；native-recovery ${p.scenes[1].restartMs} ms 恢复，旧 run 新增按键 0。二者均只发一次重启，原 UUID 不变、恢复消息一次、再次接管成功；N-2 强关说明仍只出现一次。原接管 9 项和扩展 T7 通过。可见超时场景还真实核对了随后正常退出的 exit 文件与旧 binding retired 标记，回隐藏后消息送达一次。4 个本轮 agent 的 bridge 日志共 ${p.versionMatches} 条 vendor-version-match（0.15.2/0.15.2），没有 mismatch。隔离内建 provider 12 个禁用，plugins/usage 关闭，禁止事件 0。

### 5. 最终文件与收尾

- 最终 **${p.files} 文件，treeHash ${p.treeHash}**；相对起点仅修改 bridge.mjs、tools/rollback-preflight.mjs 两份，新增/删除 0；vendor（含 syncedAt）全部逐字节不变。
- 清单 logs/m5-3f-final-code-sha256.json 已更新；本轮审计 m5-3f-r4-final-audit.json、最终汇总 m5-3f-r4-final-proof.json；完整差异 m5-3f-final-diff.patch。
- 线上仍 ${p.onlineHash}；线上代码/state、用户级设置未改，配置变化清单：无。
- 收尾 ${p.health.at}：6960/18460 无监听，自起进程残留 0。停止前核对 PID/创建时间、专用 home/registry/profile 与 coordinator token；证据 m5-3f-r4-health.json、r4-cleanup.json。所有本轮命令日志 m5-3f-r4-*，运行期代码哈希均不变。

### 6. 已知风险和交回

仅假 Claude；真实 CLI、生产部署和回滚未演练。传统终端的 SessionEnd 收尾说明根据实际字段和 coordinator 逻辑补齐，本轮未另起传统终端界面演练。两段升级流程本轮只测同版本再同步，未来实际小版本差异仍须人工审阅、按新哈希全量验证；预览目录为可审材料，使用后由维护者保留/清理。只读 preflight 不查询 Paseo、不自动修复状态，不能替代终端退出证据。原 title 创建窗口推断及更早遗留风险未扩大处理范围。

需要主会话：独立复验后决定部署；使用更新后的第 6、7 节，核实 Paseo 仍为 0.15.2，coordinator 与全部 bridge 换代。生成时间 ${p.at}。
`;
fs.appendFileSync(report,text,'utf8');console.log(JSON.stringify({report,treeHash:p.treeHash,appended:true}));

# M6-C 旧 ACP 对话迁移与回退

本交付是只读离线预检与操作准备，不是可运行的生产迁移器。`productionReady` 永远为 false，CLI 有效计划退出 2；输入错误退出 1。无 apply、cleanup、daemon、网络或自动创建 agent。正常 fixture 的 `eligibleForRehearsal=true` 只表示满足本工具的归一化输入契约。

## 已核实的兼容障碍

安装包 Paseo server 版本为 **0.16.0-beta.1**。只读通过 Electron Node 模式读取安装包源码，未启动 daemon。摘录见 `artifacts/m6-c/official-source-evidence.txt`，包内相对位置如下：

- `server/dist/server/server/agent/plugin-provider.js:780` 的 resumeSession 在 open 前调用 decodePersistence，history 为 replay。
- 同文件 `:1660` 正式持久化写出 `sessionId=plugin:<JSON>`，同时附加 `metadata.pluginProviderPersistence`；`:1670` 优先解析该 metadata，否则 sessionId 必须以 plugin: 开头。旧裸 ACP 字符串被拒绝。
- 同文件 `:851` provider sessionId 为新 UUID，不能作为旧 ACP 或 agentId。
- `agent-storage.js:30` 的 handle schema 接受 metadata；`:39` 的 record.id 独立存储。`agent-manager.js:1070` / `:1112` 刷新时复用 agentId，先关闭旧 session 再 resume/register。说明保持 agentId 在数据模型上可行，**不等于存在已验证的跨 provider 原子迁移入口**。
- 本工作区 `stage/terminal-chat/managed-bridge.mjs:45` 仅在 `agent.persistence.sessionId===this.sid` 时启动 coordinator。`managed-owner.mjs:146` 在该字段与 intent.acpSessionId 不同或 provider 不是 terminal-claude 时删除 intent。即使先用 metadata 保留旧 sessionId，正式插件下一次持久化仍会编码它。两处必须纳入 A/B 的兼容适配；否则存在恢复失效及 intent 丢失风险。C 没有修改它们。

## 显式输入与运行

`sourceRegistry` 是 **C 的归一化离线索引文件**，不是线上 registry 目录，也不是官方 agent-storage 文件格式。不得把线上存储直接喂入；本轮只用合成 fixture。补充1增加产品格式冻结快照导出模式，见文末；未做部署环境完整导出校验前不能把 eligibleForRehearsal 当成安全结论。

索引格式为 `{v:1,format:"m6-offline-inventory",agents:[...]}`。每项必填 agentId/acpSessionId/claudeSessionId/runId/terminalId、正整数 generation/epoch、idle/stopped/closed 状态、旧 handle，以及 binding。binding 的 agentId/sessionId(Claude)/runId/terminalId/generation/epoch 必须逐项对应。五类身份各自必须唯一；合法历史代次由后续导出器另行表示，不能把旧代次伪装为当前记录。

每项 files 必含相对索引目录的 timeline/queue/replay/approvals JSON 路径。timeline 为数组；queue 使用现有 DeliveryQueue 的 `{v:1,terminalId,runId,entries}`，replay 为 `{v:1,entries}`，approvals 为归一化 `{id,state}` 数组。示例位于 `artifacts/m6-c/sample`。路径越界、符号链接、缺失或损坏文件、凭据字段均阻断；工具不回显原始内容或异常路径。

config 为离线转换参数，**不是最终 Paseo 产品配置**：providerId、persistenceVersion、sessionKey、handleMode(metadata/plugin-id)、targetPaseoVersion 必填。version 指向只含实际包版本的 JSON；candidate 指向明确的候选文件，计算该文件字节 SHA-256。若正式交付是多文件目录，需先制作经审核的不可变候选包；当前文件 hash 不代表整个安装目录。

```powershell
$sample = Join-Path (Get-Location) 'artifacts/m6-c/sample'
node stage/terminal-chat/native-migration-cli.mjs `
  --sourceRegistry (Join-Path $sample registry.json) `
  --candidate (Join-Path $sample candidate.json) `
  --version (Join-Path $sample version.json) `
  --config (Join-Path $sample config.json)
# 预期退出 2，PRODUCTION_ADAPTER_UNVERIFIED；stdout 为 JSON。
```

输出含稳定源快照 hash（索引、配置、版本、被引用文件的字节 hash）、独立候选 hash、映射清单和问题。可再次传 `--expectedSourceHash <前值> --expectedCandidateHash <前值>` 检出变化。读取结束再核对一次已读文件，但这不是停写锁，不能消除检查后到操作间的竞态。

`proposedHandle` 仅是待审查的协议建议片段，不能整条替换原 handle；真实适配器必须保留原有无关 metadata/nativeHandle、record.id、labels、workspace、时间戳与历史，并检测 provider/config/runtimeInfo 的一致性。本工具不生成备份、不复制任何原始配置或正文；输出不是完整恢复备份。

## 队列与历史规则

| 状态 | 切换前要求 |
| --- | --- |
| queued | 停止新入队；由唯一旧写者排空并核对 receipt，或保留稳定消息 ID 交经验证的暂停交接；当前工具一律阻断 |
| writing / verifying | 写入结果不确定，停止切换；核对原 transcript、偏移与 receipt，禁止重发 |
| unverified | 人工核对原消息结果，不能按“没送达”重试 |
| delivered / expired / cancelled | 原样保留记录、recordMap、receipt 与去重索引；可进入离线清单 |
| 未结算审批 / active session | 在原会话结算或明确暂停后重做快照；不自动接受或取消审批 |

timeline、delivery-replay、消息去重索引和完成通知 ack 必须随映射保留。历史回放只能作为 replay；不能新增用户消息、turn completion 或完成通知。当前 policy 表达约束，不会执行桥接投递，也没有证明产品端已满足这些约束。

## 后续部署顺序（本轮未执行）

1. A 定标注册/provider/config 与 persistence 协议；B 验证可信 PASEO_AGENT_ID、旧 ACP 恢复、Claude session/run/terminal/代次保持，以及上面的两处原始 sessionId 比较。主会话审查原生存储导出和受支持的更新入口；没有入口就保持阻断，不能直接改真实 agent 存储。
2. 停止新消息进入，记录正在运行和审批中的会话；按上表结算并排空。取得覆盖旧 bridge/coordinator/daemon 的独占停写证明，确认后台维护/清理也停止。不得仅以 idle 推断无写者。
3. 在授权后从停写状态形成独立快照。备份程序版本及不可变候选包、agent records、bindings/history、managed/intents/intents-done、runs/registration、delivery/delivery-replay/recordMap、timeline/transcript 和通知 ack；按实际导出器清单核全文件。凭据、env、launchEnv、认证配置不入备份；敏感字段的恢复依赖原有独立凭据渠道，不能以脱敏备份覆盖完整配置。备份目录必须新建且拒绝覆盖，逐文件记录 hash，验证还原能力。**C 未提供此生产备份/还原实现，缺失即阻断。**
4. 对同一快照运行预检，保存 manifest，复查实际包版本和候选包 hash；提交源 hash 复检。任何变化重做快照。使用审核过的适配器在停写锁内更新原 agent 的 handle 及一致的 provider/config 字段，保留全部其他数据。禁止创建替代 agent 或删除旧会话。
5. 保持旧写者停止，仅启动新写者。先只读核对 agentId 与全部映射/历史/队列数量、原消息 ID、通知 ack，再经授权做隔离生命周期/恢复验收。任何丢失、重复、不确定投递或错误立即停止新写者，保留证据。

## 回退顺序（本轮未执行）

1. 停止新入队和新写者，确认实际终端停止/写入完成；停止未确认时不能启动旧写者。保留新侧失败后的所有记录，不做 cleanup。
2. 比较切换前后消息/receipt/transcript。新侧产生任何投递、审批或用户输入时，禁止盲目覆盖旧快照；先由主会话核对增量和稳定消息 ID，形成不会重发的合并方案。无法证明结果时继续阻断。
3. 核对备份 hash 与精确旧版本，恢复匹配的旧程序和旧 handle/provider/config 映射，同时恢复对应 bindings、队列去重/receipt、历史及 ack。缺文件、hash 不符或还原失败即停止，不改用空配置或新建会话兜底。无凭据备份不能直接当作完整用户配置覆盖。
4. 只启动旧写者，复核原 agentId/ACP/Claude/run/terminal/generation/epoch 及消息去重。新侧始终停止；保留新旧证据供复盘，回退成功也不自动清理。

## 尚未验证

没有真实 registry/凭据访问、真实模型、daemon、网络调用、真实上线、真实备份或恢复。没有测试文件删除/清理失败后的事务恢复，因为工具根本不提供任何写入/删除/cleanup；CLI 拒绝 cleanup 的无副作用性已测。这些不是已通过的生产故障注入。多文件候选包、原生存储覆盖率、生产锁、官方迁移 API、通知去重和实际桥接恢复均待 A/B 与主会话验证。

## 补充1：直接检查产品格式冻结快照

新增入口仍是只读 CLI：

```powershell
$frozen = Join-Path (Get-Location) 'artifacts/m6-c/export-sample'
node stage/terminal-chat/native-migration-cli.mjs `
  --snapshotRoot $frozen --snapshotManifest (Join-Path $frozen snapshot.json) `
  --candidate (Join-Path $frozen candidate.json) `
  --version (Join-Path $frozen version.json) `
  --config (Join-Path $frozen config.json)
# 退出2；stdout 是完整盘点、问题、projections、patches 与六项具体生产门槛。
```

snapshot.json 只描述冻结副本布局：`{v:1,productVersion:"0.16.0-beta.1",registry:"registry",agents:"agents",timelines:{agentId:"相对路径"},transcriptMap:{原绝对路径:"冻结副本相对路径"}}`。所有输入都必须显式位于 snapshotRoot 内。agents 使用官方存储的根目录/项目子目录 JSON 文件；registry 是实际产品目录格式。timelines 是官方 timeline store 的 rows 导出文件，不是归一化空数组占位。缺失 rows 或 ledger 阻断；不自动创建。

目录只读枚举两次并比较全量文件 hash，新建/消失文件也会触发变化；可传 `--expectedSnapshotHash <前值>` 和 `--expectedCandidateHash <前值>` 复核。输出重定向到**冻结根目录外**，否则下次会被当作新增未知源文件。导出器用内存元数据投影调用旧 preflight，输出含源文件引用/hash，无正文、标题或 launchEnv。传统 epoch 明确为 null；generation 来自真实 registration，managed epoch 来自 managed 记录，交叉关联不一致直接阻断。

patches 只给出原 record 中两处 handle 变更，包含 beforeByteHash、before/afterSemanticHash、preservedFieldsHash、plannedWriteRef。它们不是备份或执行授权。使用元数据和 plugin: 双表示，与官方持久化格式一致；保留原 metadata 的其他键与 nativeHandle。provider 变更不在该叶子计划内。旧根布局可能使官方 upsert 迁移文件目录，必须单独审阅并覆盖清理失败，当前阻断。

**受支持路径的边界：**已核对的公共 updateAgent 不改 handle；公共 resumeAgent 在服务器端传 undefined agentId，会走新 ID 分配，不能用于本次保留旧 ID。版本锁定的官方内部 AgentStorage.upsert 可以写完整原始 record，但不等于稳定公开迁移 API。必须先停 daemon 和所有 registry 写者并持有进程外独占锁，记录源 hash，保持原文件布局；从**原始 JSON**克隆、只合并计划叶子，不能从 storage.get 的裁剪结果重建原件。仅合成目录已验证即时落盘字段保留，实际使用仍需主会话裁定。

后续如批准离线执行，应在前述部署步骤3完成可恢复原件备份后才运行官方组件；在同一独占边界内校验精确版本、候选/source hash、record 文件路径和其他字段 hash。所有写入等待完成后核对磁盘结果，保留旧原件引用；任一错误停止，不运行清理或启动另一写者。回退先停新写者，确认无新投递增量，再恢复同版本程序及精确原件；恢复后的再持久化和回放通知去重必须独立验收。六项 productionGates 没有被本工具消除，offlineChecksPassed 仅表示此冻结快照的已实现检查通过。

## 补充2：测试专用迁移与原件回退

运行 `node --test tests/m6-migration-rehearsal.test.mjs`。测试仅在自身创建、有所有权标识的 artifacts/m6-c/rehearsal-fixtures/case-* 内演练，没有公开 apply/rollback CLI。官方内部组件锁定0.16.0-beta.1及三份源码hash；根、源、目标、备份和版本文件均显式约束在同一自有根。演练 backup 可以含自造占位环境字段，不能把这一许可用于真实凭据备份。

完整 manifest 先记录所有源文件hash与每个目标的前后字节hash，原件备份以wx拒绝覆盖。备份未完成不写源；每次 upsert 前复核全量 hash，写后核对计划精确字节及未改文件。回退在写第一件前验证全部备份与全部目标，遇到计划外更改立即阻断；恢复的是原字节。部分完成或退出后只允许显式恢复，不能自动重发消息或重建agent。演练锁不代表生产停写，进程退出恢复也不代表断电持久性保证。

当前迁移 decoder 比官方优先级更严格：metadata、plugin:编码和旧裸sid相互矛盾时直接阻断；patch规划独立验证来源sid，不能静默改写冲突。A当前契约version1/data.sessionId以外的版本明确阻断。官方storage不接受BOM原件，因此导出也明确阻断该格式。

冷加载后官方get/setTitle/upsert裁剪未知字段已实测，生产gate已细化为OFFICIAL_RELOAD_REWRITE_UNKNOWN_FIELD_LOSS_REQUIRES_REVIEW。即时upsert字段一致与原字节回退通过，仍不能据此推断daemon恢复后的字段保留或replay通知去重；交主会话与A按实施报告末节的合成输入及明确计数期望继续验证。

## 补充3：字段边界审阅

运行 `node --test tests/m6-migration-fields.test.mjs`，测试在自有标识根内创建旧/转换handle两组，执行相同官方cold/get→setTitle→cold/get→applySnapshot组件链。输出只含字段路径、分类、hash。合成未知字段的两组相同裁剪与迁移额外损失分开列出；含实际未解释损失时仍阻断，无未知字段合法组无非目标损失不代表真实daemon已验收。

冻结快照的snapshot.json可增加 `fieldReviews:{agentId:"审阅收据相对路径"}`。export只读校验收据格式、源码版本/hash及原record字节hash，不自行加载官方server。缺收据显示required并保留生产字段审阅门槛；损失收据输出FIELD_LOSS_REQUIRES_REVIEW，源不符输出FIELD_REVIEW_SOURCE_MISMATCH。离线收据不清除真实daemon字段保留门槛，也不授权apply。

执行前按实施报告补充3的裁定表逐字段核对。仅允许两处handle目标及精确有据的兼容折叠/serialization规则；其他损失保留原件交主会话。尤其需A检查真实provider重新describePersistence后是否仍保留nativeHandle和自定义metadata，本轮组件适配输入未覆盖该过程。

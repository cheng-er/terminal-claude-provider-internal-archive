# M6-C 实施报告

状态：DONE_WITH_CONCERNS。原交付提交 3bf7a38；补充1已增加产品格式冻结快照导出和完整字段保护的 handle patch 计划，见下方增量章节。生产迁移仍阻断，不宣称整体通过。基线 5ad8bdd，工作区 terminal-native-migration-1111。本地提交不推送。

## 交付

- `stage/terminal-chat/native-migration.mjs:13`：对照官方源码的 metadata/plugin: 两种 handle 解码与旧字符串拒绝；`:20`：显式绝对路径输入、稳定 hash、五类唯一身份/绑定/代次/队列/审批/文件校验；`:93`：离线就绪与生产阻断分离。
- `stage/terminal-chat/native-migration-cli.mjs:1`：stdout JSON，输入错误退出 1，所有有效预检计划退出 2；无 apply/cleanup，不写文件。
- `tests/m6-migration.test.mjs:24`：31 项合成测试。`artifacts/m6-c/sample` 为可审阅示例，`sample-plan.json` / `cli-plan.json` 是完整预检结果。
- `M6-C-迁移与回退.md:1`：输入契约、现有桥接障碍、部署/回退顺序和待验项。

复用 `deployment.mjs` 的纯 hash；没有复用其 options，因为会猜用户目录；也没有使用 atomic/apply/rollback 或 recovery-access 的落盘/lease 方法。managed-notice 与 delivery 只作为 ack/队列语义参考，没有启动其运行时。没有更改产品现有文件或其他工作区。

## 验证及证据

命令：`node --test tests/m6-migration.test.mjs`。最新退出 **0**，测试 **31**，通过 **31**，失败 **0**，跳过 **0**；日志 `artifacts/m6-c/tests.log`，汇总 `verification.json`。首次测试在新增模块前因模块不存在而失败（退出 1，`red.log`）；这是新契约缺实现的基线，不是已复现的生产 bug。

两份新模块 `node --check` 均退出 **0**。示例 CLI 的退出 **2** 是预期的生产阻断，`productionReady=false`，`eligibleForRehearsal=true`，唯一问题为 PRODUCTION_ADAPTER_UNVERIFIED。未知 cleanup 参数退出 **1**，目录与源文件不变。

覆盖正常及重复执行、五类重复身份、缺绑定、generation/epoch 冲突、active session、缺文件、损坏 JSON、待审批、队列身份不符、路径越界、凭据字段、无效配置/版本、未知投递状态、handle 冲突、缺历史、目录读取错误、queued/writing/verifying/unverified、结算记录、源/候选变化、两种编码与元数据优先级。测试不会连接模型或线上服务。生成的随机 fixture 留在 artifacts 下，不做清理；提交只选稳定示例和证据。

实际安装包版本 **0.16.0-beta.1** 已从包内 server/package.json 只读核对。官方源码摘录见 `artifacts/m6-c/official-source-evidence.txt`；本地解码 helper 是离线镜像校验，不是运行官方 provider 的集成验收。未重新运行不相关全量测试。

## 必须交主会话处理

1. 官方 decodePersistence 会拒绝裸 ACP sessionId。metadata.pluginProviderPersistence 与 plugin: 编码是协议可用路径；旧 agentId 在存储与刷新路径中可保持，但尚无已验证的生产原子迁移入口。handle 建议片段不能直接覆盖真实记录。
2. **`managed-bridge.mjs:45` / `managed-owner.mjs:146` 直接比较持久化 sessionId 与 ACP sid；后者不匹配时删除 intent。** 正式插件保存后写 plugin: 编码，必须由 A/B 在各自授权范围兼容，否则 C 继续阻断。未触碰这两处。
3. sourceRegistry 是 C 的归一化离线格式，不是原生 registry parser。需要主会话确定导出适配、文件覆盖率、最终 provider/config/handle 形态及可信身份来源。本工具参数不能作为生产安全证明。
4. 当前只做计划，没有备份、迁移、清理或回退执行功能。真实备份完整性/凭据排除、生产停写锁、故障恢复与清理失败注入、多文件候选包、桥接历史/消息/通知无重复均未验证。操作文档明确这些门槛，缺失时不允许上线。

任务单允许独立只读 inventory/plan，并允许产出阻断器；本次按此边界交付。全部实际写入均是本工作区白名单源码/文档和 artifacts 下自有合成 fixture/证据，没有读写真实 registry、凭据、用户配置或线上端口，没有发送会话消息。

## 补充1：产品格式导出与 patch 计划

本节更新上面的原交付限制：现在已实现冻结快照导出，不再要求人工拼最终清单。`native-migration-export.mjs:30` 显式读取本工作区合成快照；版本只支持已核对的 **0.16.0-beta.1**。枚举整个快照，逐文件记录类型/引用/字节 hash，连接原始 agent record、bindings/history、managed、runs、terminal registration、delivery/replay、interaction 和 transcript/timeline 来源。未知文件、版本、孤儿队列/绑定、缺文件、身份/文件名冲突均阻断，不按空数据兜底。保留 sourceStates、runInventory、历史绑定与原始记录引用。

`native-migration.mjs:20` 新增内存只读 IO 接口，供导出器直接调用现有预检，不落盘归一化临时文件。传统绑定 epoch=null，以真实 runId 表示进程代次，不编造 managed epoch；旧 session 的已结算消息允许匹配 registration.sessions 里的历史 Claude session，避免把正常 clear 历史误判成错绑。

`native-migration-export.mjs:13` 生成两处 handle 叶子 patch：编码 sessionId 和 metadata.pluginProviderPersistence，保留原始 nativeHandle、自定义 metadata、record 所有其他字段。计划包含源字节 hash、变更前后语义 hash、未改字段 hash、原/目标文件引用与回退原件引用。**不输出整条 record、launchEnv、标题或正文，不提供 apply。** 非同 provider 重映射、旧根目录文件需要 relocation 时另行阻断。

新增测试实际调用产品 `hook/register.register`、`DeliveryQueue.save/saveArchive`，并用已安装官方 **AgentStorage.upsert** 和 **InMemoryAgentTimelineStore** 写出合成 agent 文件及 timeline rows。不是人工手写最终归一化清单。测试还在另一个自有目录用官方 upsert 重演 leaf patch，直接读回磁盘 JSON，与含未知字段、nativeHandle、metadata、launchEnv 占位字段的预期记录逐字段相等；同时证实官方 parseStoredAgentRecord 会裁剪未知字段。未运行 daemon、模型或 A 的活跃数据。

最新联合验证：`node --test tests/m6-migration.test.mjs tests/m6-migration-export.test.mjs`，**退出0；57/57通过，失败0、跳过0**（原31＋新增26）。`export-combined-tests.log` / `export-verification.json` 保存完整日志和退出码。三模块语法检查、CLI 产品快照模式及差异检查见同一汇总。新增首次测试缺实现的失败记录为 `export-red.log`。早期18项日志 `export-tests.log` 只是中间证据，最终以57项联合日志为准。

稳定合成快照 `artifacts/m6-c/export-sample` 含12个文件，已移除 launchEnv 占位字段；输出 `export-plan.json` 盘点1个 agent、1个 binding、1个 run、1份 transcript，未知文件0，offlineChecksPassed=true，productionReady=false。原始样例中的文本仅为测试占位内容，输出计划不包含正文或凭据。快照移动时通过显式 transcriptMap 映射冻结副本，禁止追读原绝对路径。

## 补充1：更新入口核实与剩余门槛

官方证据：`artifacts/m6-c/export-official-evidence.txt`。

- `client/daemon-client.js:2212` 的 updateAgent 仅发 name/labels；metadata 更新不接收 persistence。`:2379` 的 resumeAgent 发 handle/overrides，服务端 `session.js:3676` 调 manager 时 agentId 参数为 **undefined**；manager `:923` / `:928` 此时走 idFactory。故不能调用该公共请求冒充旧 agent 的 handle 更新。未发现可直接保留指定旧 agentId 的公共更新入口，不宣称已证明所有潜在接口都不存在。
- 官方导出的内部 `AgentStorage.upsert`（`:228` / `:253`）可将**原始完整 record 的叶子合并结果**写回；不是稳定公开的迁移 API。不能用 `storage.get()` / parser 返回值替代原件：`:79` 的旧字段折叠与`:89` 的 schema 会丢未知字段。源码`:424` 计算目标目录，旧布局可能 relocation，`:263` 吞掉旧文件清理错误；本工具对 relocation 另报具体阻断，未执行或模拟为成功。
- 即时磁盘字段保留已经合成验证；daemon 恢复后的再持久化字段保留、历史回放/通知去重未验证。补充模式使用六项具体 productionGates（独占离线存储所有者、原件备份/回退、bridge端到端适配、未确认公共更新入口、恢复后字段保留、回放通知去重），不使用原独立归一化模式的硬编码 PRODUCTION_ADAPTER_UNVERIFIED 作为唯一理由。
- 仍需主会话决定：是否批准后续仅离线使用版本锁定的官方内部存储组件；停 daemon/bridge/coordinator/清理写者的互斥证明；不含凭据且可恢复完整字段的备份方案；恢复后兼容性及无重复验收。A 的 managed-bridge/owner 修复未重复修改，也未据此假定已经通过。
- timeline 输入是**官方 timeline store 导出的 rows 文件**，不是伪称已读所有部署环境的 durable DB；其实际持久化位置与完整导出路径由主会话提供冻结副本。附件、通知、launch 等已知目录只保留引用与 hash，不宣称已完成语义恢复验证；未知/孤儿对象保留问题清单。缺少文件不是空历史或空队列。

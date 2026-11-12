# M6-C 实施报告

状态：DONE_WITH_CONCERNS。前序提交 3bf7a38、4d1ae20；补充2完成自有合成 fixture 的备份、迁移、故障恢复与原字节回退演练，并修复身份冲突门槛，见末尾增量章节。生产迁移仍阻断，不宣称整体通过。基线 5ad8bdd，工作区 terminal-native-migration-1111。本地提交不推送。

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

## 补充2：确认缺陷与隔离演练

修复主会话确认的冲突：原 decoder 忠实采用官方 metadata 优先级，会掩盖 metadata 与 encoded/裸 sid 的矛盾；独立 planHandlePatch 也没有验证请求 sid 是否来自原件。现在 `native-migration.mjs:13` 严格比较所有存在的表示，矛盾输出 PERSISTENCE_IDENTITY_CONFLICT；`native-migration-export.mjs:13` 在生成 patch 前独立核对来源身份与版本，不能以改写另一方自动修复。目标协议锁定 A 当前的 version=1、data.sessionId；其他契约明确阻断。只读核对 A 的 provider-persistence.mjs，并以7种正常/冲突/无效版本输入交叉探针，**7/7语义一致**；证据 `decoder-agreement.json` 保存 A 源码 hash，未修改 A 文件。

先补三项失败红测（`conflict-red.log`，退出1），再修复并联合通过60项。演练还发现官方 agent-storage 的 JSON.parse 不接受 BOM，而旧导出器容忍 BOM；已增加失败红测 `storage-format-red.log` 后用 OFFICIAL_STORAGE_BOM_UNSUPPORTED 明确阻断。畸形数字 sid 也改为问题清单，不让类型错误中断整个盘点。以上仅修改确认缺陷和明确版本门槛，没有增加产品 apply。

新增 **tests/helpers/m6-migration-rehearsal.mjs**，仅可操作其自身生成的 `artifacts/m6-c/rehearsal-fixtures/case-*` 根：显式传全部路径和所有权 nonce，拒绝越界、无标识、错误所有者、重复目标、junction/symlink、错误版本与 relocation。它没有命令行入口，不是生产 API。官方组件运行于 Electron Node 模式，固定 **0.16.0-beta.1** 并逐次校验 agent-storage / atomic-file / agent-projections 的 SHA-256；只写合成目录，不启动 daemon/模型。

演练步骤：新建独占 fixture lock → 全量 source 文件字节 hash → 不覆盖的原件备份与不可变完整 manifest → 逐件核对备份 hash 并写 backups-complete 标记 → 每件写前重核整个 source 文件集合及 hash → 官方 upsert 合并原始完整 record 的叶子 patch → 核对精确目标字节、agentId、所有其他字段、路径及未改文件。回退先验证**全部**备份和**全部**目标；仅允许当前字节等于原件或计划迁移结果，未知外部变更即停止，再恢复备份原字节。CRLF/缩进/尾换行均还原，不用反向 JSON 序列化代替原件。源/备份/manifest 异常不吞错误，不自动“尽量继续”。

新增23项演练测试：正常往返、备份先于写入且不可覆盖、备份未完成、写前其他文件/目标/candidate 改变、实际官方原子 rename 注入 EIO、两条记录部分完成、中途真实子进程退出码73（rename完成但journal receipt未写）、回退目标被外部改变、备份/manifest 损坏、回退中断后恢复、进程内和跨进程互斥、错误所有权/版本/路径/布局/重复目标、junction 拒绝、BOM 拒绝、官方冷加载后未知字段丢失，以及写入错误同时遇到journal落盘失败时保留两项错误并恢复。失败均显式抛出，需独立 recover/rollback 调用；不自动覆盖外部改动。重复执行迁移/回退无额外源写入。

最新验证：`node --test tests/m6-migration.test.mjs tests/m6-migration-export.test.mjs tests/m6-migration-rehearsal.test.mjs`，**退出0，85/85通过，失败0、跳过0**（31原预检＋31导出/缺陷测试＋23演练）。完整日志 `artifacts/m6-c/rehearsal-combined-tests.log`，退出码、静态检查和CLI结果 `rehearsal-verification.json`。示例CLI仍退出2，productionReady=false。`rehearsal-manifest.json` 与 `rehearsal-roundtrip-evidence.json` 给出两条记录的源/迁移/备份/还原 hash；原始备份只留在测试生成的自有 fixture 内，不在报告展示正文或环境字段。所有占位字段均为测试自造，未访问真实凭据。

## 补充2：恢复后字段保留与 A 的最小后续验证

**已知会丢，不能宣称已保持：**实测官方组件冷加载 `initialize → readRecordFile → parseStoredAgentRecord` 后，`get()` 的 unknownFutureField 已不存在；调用官方 `setTitle → upsert` 后磁盘该字段也不存在，agentId仍相同。该写入被回退器识别为计划外目标更改并拒绝覆盖。`rehearsal-official-chain.txt` 给出定点证据：storage `:413-417` 解析、`:210-212` get、`:328-335` setTitle；manager `:3346-3354` persistSnapshot→storage.applySnapshot；storage `:304-325` 构造新 record→queueRecordMutation→writeRecord；projection `:23-56` 只重建显式字段。生产 gate 从“恢复后保留未验证”细化为 **OFFICIAL_RELOAD_REWRITE_UNKNOWN_FIELD_LOSS_REQUIRES_REVIEW**。没有修改官方组件或擅自把未知字段迁到其他位置。

实际 daemon 恢复链仍未运行。A 后续最小验证（仅其已批准的隔离 daemon、合成 provider）：

1. 冻结含固定旧 agentId、nativeHandle、自定义 metadata、unknownFutureField 与合法旧字段的合成记录；保存原件/hash。按其授权方式恢复同一 agent，分别在 ready、一次配置/标题变更、合成 turn 完成、停机后读取磁盘原件，比较明确字段白名单外的所有字段及原 agentId。预期为全保留；当前源码/组件测试表明未知字段保留门槛尚不满足，必须由主会话裁定处理方式后才能放行。
2. 输入固定 messageId/clientMessageId、timeline seq/providerMessageId、delivery.recordMap、已结算 receipt、已确认 notice ID；queued/writing/verifying/unverified 与未结算审批必须先阻断。恢复/重启两次，不发送新消息，期望已有消息ID与数量保持、终端 write 次数0、新 user message0、新 completion notice0、receipt/ack 无新增。然后仅由合成 provider 产生一次真实新 turn，期望新增完成通知恰好1次；再次 replay 该历史仍不新增。对比每轮 fetchAgent.activeTurn/status、timeline与notice ledger，不用“看起来正常”作为去重证据。

本轮 lock 是 fixture 中合作调用者的文件wx锁，可拒绝同进程及跨进程并发；死锁恢复核对旧 PID 已退出后才认领。**这不是实际生产停写证明**，不覆盖 daemon/bridge/coordinator/维护写者、PID身份复用处理或恶意写者。测试覆盖进程退出恢复，不覆盖断电/fsync、ACL/mtime还原、真实磁盘故障。生产的无凭据完整备份、实际停写、恢复后字段保留与通知回放仍未通过；六项 productionGates 继续保留，不因85项自测而视为整体验收。

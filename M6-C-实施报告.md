# M6-C 实施报告

状态：DONE_WITH_CONCERNS。完成授权范围内的只读离线 inventory/plan、合成测试及迁移/回退操作准备；生产迁移被明确阻断，不宣称整体通过。基线 5ad8bdd，工作区 terminal-native-migration-1111。本地提交不推送。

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

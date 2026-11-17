# Terminal Claude → Paseo chat（M5-3g / Paseo 0.15.2）

当前安装基线为 M5-3g（B3g），匹配 Paseo 0.15.2。终端 Claude 通过 ACP 接入 Paseo，传统终端与对话优先的受管模式都可使用。new/load 后的就绪屏障等待本次自身实时 idle 状态，再按序放行缓冲；就绪后核对原生时间线的消息/工具身份，补齐回放，超时提示内容可能不完整。当前配置、接管与恢复见 [MANAGED.md](./MANAGED.md)。部署、验证、升级与回退的运维说明单独交付，不随安装包分发。

`hook/register.mjs` 写登记与历史 run，随后按需拉起单例 coordinator。bridge 绑定 `runs/<runId>.json`，结束时冻结会话记录字节边界和文件身份，避免后续进程污染旧对话。登记目录须为非空绝对路径；无效 registry 拒绝写入。传统终端与受管接管的会话切换规则各守原范围。工具按会话/终端边界保留未知状态，晚到结果可以结算；不会单凭运行时长推断失败。

受管模式可以在对话投递消息，呈现审批、单选问题、计划、思考和用量。多选、自由输入和畸形问题被拒绝，要求 Claude 改在正文提问。未结算卡片期间的新消息排队；隐藏审批到期拒绝，可见终端到期交还终端。运行中改变选项先保存为 pending，下一条消息前正常退出、用有效选项与当前已确认 UUID 重启，再投递消息。

`/show-terminal` 在隐藏模式打开只读查看器，输入、回车、Esc 都不转发，关闭查看器不影响 Claude；`/take-over` 打开可操作终端。接管后 `/show-terminal` 定位该终端。可见终端退出后，显式 `/restart-terminal` 才恢复隐藏。无法确认退出时冻结并提示处理；显式隐藏恢复允许在正常退出失败后强关源终端，只承诺保留已保存会话记录。可见终端退出超时保留，不自动强关。

接管进程内 `/clear`、`/resume` 后保留原 source 审计身份，恢复使用当前已确认 UUID。回选旧 UUID 需要受校验的 source=resume，加同文件增长或候选后的同 run/UUID SessionEnd 佐证；不足时恢复此前确认会话并持久化说明。clear/resume 的 SessionEnd 本身不证明进程退出。同 run 的 `cwd` 固定为启动目录，`hookCwd` 只记录 hook 当前目录；Bash cd 后不用于身份、标题、启动或恢复，项目命令在启动目录查找。旧登记缺 hookCwd 时按既有兼容规则核对权威启动来源，极端旧记录无来源则保守失败。

复用的 M1 核心是复制件。`registry.mjs`、`changes.mjs`、`order.mjs` 未改；register 增加运行代次、历史登记与异步协调器，reader 增加普通文件检查、归档读取边界与未知记录日志，parser 保留未知工具被晚到结果结算，并按 origin 和开头标签过滤注入。真人正文中间提到标签正常显示。真人 ! 命令的 `<bash-input>` 记录显示为用户消息“! <命令>”，bash-stdout/bash-stderr 仍隐藏。桥接完整首次回放，规范化缓存有界。M1 原目录不改。

日志按进程隔离，不使用日志锁：`terminal-chat-bridge-<agentId或终端号前8位>-<pid>.ndjson`、`terminal-chat-coordinator-<pid>.ndjson`、`terminal-chat-register-<终端号前8位>-<pid>.ndjson`。每文件限 5MiB，轮转只留 `.1` 一份；同目录同角色的本程序日志（含 `.1`）最多保留最近 50 个，按修改时间删除最旧的。只匹配 `terminal-chat-` 前缀、角色/标识/PID 格式的普通文件，保留目录、符号链接及其他文件；旧版 `acp.ndjson`、`coordinator.ndjson`、`register-errors.log` 不自动删除。登记目录内其他元数据仍不清理。

回放热路径只入内存队列，后续异步合并追加，每批约 64KiB；队列上限 4MiB、单条摘要上限 16KiB。ACP 只记方法、id、类型、长度，不写会话全文。超出队列只丢日志并计数，后续行/退出汇总记录丢弃；`log.stats()` 返回尝试、成功写入、丢弃、待记录丢弃、排队字节和停用状态。正常关闭先等待队列及计数写完；强制终止进程时尚未写完的日志不保证保留，会话记录及原生内容不依赖这些诊断日志。写入失败只报一次 stderr 并停用该进程的日志，对话继续，不逐行重试或等待。

协调器将 `TERMINAL_CHAT_LOG_DIR` 设为本次 registry 目录。手动启动 bridge 时可用它指定日志目录；显式设为空字符串可关闭日志。兼容旧 `TERMINAL_CHAT_LOG`，仅取其父目录作为日志目录，不再使用原文件名；两个变量均未设置时不写日志。

相同错误只首次记录，随后计数并在恢复/退出时汇总。守护进程掉线按 0.5、1、2…秒退避，最长 30 秒，连续 10 分钟不可达则退出，下次钩子会再次拉起。损坏的 bindings.json 会改名留证并重建；可用 agent 标签复用现存未归档对话。登记、历史代次及损坏证据保留，不自动删除归档历史。

## 已知限制

登记目录的清理策略本轮不做：终端登记、runs/ 历史代次、bindings 历史及 corrupt 留证持续保留，不会自动清理，需要后续另行制定清理规则。

保留的兼容性限制：M5，SDK chat 的数组形式排队 prompt/缺 origin 仍不支持；M7，协调器崩溃后的锁有 15 秒接管窗口，之后仍需要下一次钩子触发。两项本轮不改。

## SDK 工件与运行

运行期只加载插件根 `sdk/` 内由 `package-lock.json` 构建并提交的 SDK 工件。启动前先校验 `sdk/manifest.json` 的受审阅锚点（固定在 `vendor-version.mjs` 的 SHA-256）、工件实际文件集合与清单一致、每个文件摘要一致，全部通过后才动态导入。缺文件、多文件、改动或清单被重写都会拒绝启动并给出中文原因。不再使用 `vendor/node_modules`，也不再支持通过环境变量覆盖 dist 路径。

首次部署及每次 Paseo 升级后，先运行升级预览并审阅版本、完整 diff 和 reviewHash，再 apply、回归和整包部署。入口及明确命令见统一部署说明。本次文档更新不执行同步。不要直接在安装目录运行同步：

```powershell
# 先按统一部署说明生成独立候选与 review.json，审阅后才 apply。
# 部署后 reload 已打开的对话，并复核正在运行的版本。
```

`vendor-sync.mjs --rules-only` 只维护纯规则，不再抽取 SDK；SDK 由 `tools/build-sdk.mjs` 从 `package-lock.json` 重建并提交。`vendor/VERSION.json` 记录纯规则来源、版本及每个文件的 SHA-256；SDK 文件摘要与包证据在 `sdk/manifest.json`。升级 SDK 属于受审阅变更：重建后运行 `node tools/build-sdk.mjs --check`，并在同一提交里更新 `vendor-version.mjs` 的清单锚点。coordinator 与 bridge 连接后比较 `server_info.version`，记录 `sdk-version-match` / `sdk-version-mismatch`。旧提示可能仍含“运行 vendor-sync”；运维应走预览与审阅流程。磁盘更新不代表现有进程已加载新 SDK。

## 上线与回退

### 纯规则与 SDK 升级

规则抽取由独立候选预览流程管理，安装目录没有作业目录的默认探查快照。需比较纯规则时，显式指定已经核对的只读 source；不要把 provider/query 文件作为运行依赖引入。完整升级同样先预览、审阅，再 apply。

纯规则抽取/路径/边界错误独立退出 **42**，stderr 标记 `PURE_RULE_SYNC_FAILED`；完整同步在临时目录抽取失败时保留旧 vendor，纯规则不会半更新。SDK 重建失败、摘要不符或清单锚点未随受审阅提交更新时退出非零，且不会替换旧工件。其他 SDK 依赖/导入错误保持非零失败。检查退出码、`VERSION.json` 的规则来源哈希和 `sdk/manifest.json` 的清单锚点，随后运行用量/思考规则比对和 A/B 回归；不能跳过规则抽取后宣称 SDK 与规则同步成功。

传统交互钩子默认不写入。显式 `deploy.mjs --interaction-hooks --hook-port 18468 ...` 才将 PermissionRequest、PreToolUse(AskUserQuestion) 追加到现有数组并纳入 owned manifest。保留 attention.sh 等用户项；重复部署幂等，rollback.mjs 从同一 manifest 回退。受管私有 settings 与全局命令使用同一 registrationCommand，HTTP URL 也须使用同一已批准端口 18468；本地测试值 18460 不可用于生产配置。

部署和回退脚本只在隔离的合成副本上测试过，没有在用户级配置执行。以下命令中的路径和 URL 必须由主会话明确填写：

```powershell
node deploy.mjs --settings <settings.json> --config <config.json> --state <backup-manifest.json> --url <local-websocket-url>
# 默认只打印计划；允许真正上线后才加 --apply
node deploy.mjs --settings <settings.json> --config <config.json> --state <backup-manifest.json> --url <local-websocket-url> --apply
node rollback.mjs --settings <settings.json> --config <config.json> --state <backup-manifest.json>
# 默认只打印计划；执行回退才加 --apply
node rollback.mjs --settings <settings.json> --config <config.json> --state <backup-manifest.json> --apply
```

无参数的默认目标是用户的 `.claude/settings.json`、`.paseo/config.json`；本单没有读取或写入这些默认目标。部署须显式 `--url`，不会猜守护进程地址。第一次原始字节备份永久保留在 manifest.original，重复部署不覆盖，也不将它直接作为回退目标。每次上线周期独立记录 cycleOriginal，发现部署后别人改过文件就取消整文件字节恢复资格。回退结构化删除自己的钩子和 provider，保留别人的内容；只有本周期文件一直未被外部修改，才使用本周期快照恢复精确字节。回退完成将 manifest 标为 rolledBack，下一周期从当前配置开始。遇到未认领 provider、他人修改自有 provider 或并发编辑会拒绝覆盖。回退保留备份和历史 registry，并向匹配令牌的协调器提出正常退出请求。

源码核查：`agents.providers` 支持 `daemon.config.reload`，无需重启守护进程；运行中的 agent 仍需 reload 才采用新的启动设置。部署脚本另有显式 `--reload` 选项，通过 SDK 请求热加载，该选项本单未执行。回退脚本只还原磁盘配置，不自动调用热加载；主会话需随后单独热加载或重启。依据为同标签官方源码 `daemon-config-store.ts` 的 `RELOADABLE_PATHS` / `reloadPersisted`，及 `mutable-provider-config-owner.ts` 的注册表更新。禁止把磁盘修改当成运行时已经生效。

## 测试

测试工具、测试说明和验收报告单独交付，不随安装包分发。回归测试应在独立验收工作区使用显式冻结快照、expected hash 和独占 run-root，具体命令见该工作区的测试说明。历史 M3 的 r5-tests/reproduce-reload 仅为历史证据。

历史 R2/R3 中依赖已移除 `vendor/node_modules` 或环境 dist 覆盖的入口已退役，不再作为验收命令；当前 SDK 与插件回归入口是 `tests/m6/`。`tests/support/fake-sdk.mjs` 通过模块 URL 注入假 SDK 供历史 bridge 用例使用，不改变产品加载路径。

隔离服务、浏览器和假终端由当前 runner 管理。历史 `reproduce-reload.mjs` 的 20 轮结果、`r1-idle-clock.cjs` 回收加速及旧原生停止延迟用例只用于追溯，详见对应历史报告；它们不代表本次快照的实测结果，部署脚本不加载测试 bootstrap。

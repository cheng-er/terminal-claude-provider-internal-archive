# Paseo 0.16.2 隔离插件实测

在本 worktree 用 PowerShell 运行 `node deploy/plugin-p1-e2e/smoke.mjs`。每次创建独立的 `D:\CCSwitch\tmp\e2e1-<uuid>`，避开记录中的旧端口，将完整命令及结果追加到任务目录的 `runs/e2e1/smoke-evidence.json`。两次实测按顺序运行。

中断演练用 `node deploy/plugin-p1-e2e/smoke.mjs --pause-after=4`。等 stdout 打出 `step-4-complete`，以本次启动的进程句柄或 PID 和创建时间确认 smoke 身份后结束它。用 `node deploy/plugin-p1-e2e/cleanup.mjs <root>` 收尾。`<root>` 取自该行 JSON，清理命令可对同一路径重复运行。

运行 `node deploy/plugin-p1-e2e/probe-directory-install.mjs` 可测目录型插件。探针以固定提交内容建立隔离副本，记录运行中安装、停用、启用、移除，以及 daemon 停止时尝试安装和重新启动后的列表。证据追加到 `runs/e2e1/dir-install-evidence.json`。

## 接口

| 模块 | 签名 |
|---|---|
| `isolated-env.mjs` | `createIsolatedEnv({root, excludePorts?, production?}) → {root, home, port, cli}` |
| `isolated-env.mjs` | `cli(args, {timeoutMs?}?) → Promise<{status, stdout, stderr, json, timedOut}>` |
| `isolated-env.mjs` | `startDaemon(env) → Promise<{pid, createdAt, listen}>` |
| `isolated-env.mjs` | `stopDaemon(env) → Promise<void>` |
| `isolated-env.mjs` | `destroyIsolatedEnv(env) → Promise<void>` |
| `isolated-env.mjs` | `productionSnapshot(excluded?, protectedBefore?) → {listeners, protectedProcesses, observedProcesses}` |
| `isolated-env.mjs` | `compareProduction(before, after) → {listeners, protectedProcesses, observedProcesses}` |
| `isolated-env.mjs` | `cleanupRoot(root, observe?) → Promise<void>` |
| `isolated-env.mjs` | `validateRoot(root) → string` |
| `isolated-env.mjs` | `childEnv(env) → Object` |
| `isolated-env.mjs` | `configureDaemon(env) → Promise<void>` |
| `local-git-source.mjs` | `extractPluginTree({root, fromRepo, revision}) → string` |
| `local-git-source.mjs` | `makeLocalSource({root, fromRepo, commits: [revision, {readmeAppend}]}) → {url, revisions: [sha1, sha2], pluginPath}` |
| `egress.mjs` | `startEgress(env, childEnvironment) → Promise<void>`, `stopEgress(env) → Promise<ProcessIdentity[]>` |
| `egress.mjs` | `readEgress(env) → {samples, violations}`, `assertEgress(env) → void`, `inspectEgress(sample, tree, allowed?) → {at, processes, tcp, listeners, violations}` |

根目录必须是 `D:\CCSwitch\tmp` 的直接子目录，使用绝对路径，名字为 `e2e1-<uuid>`、`e2e2-<uuid>` 或 `e2e3-<uuid>`。用 `startDaemon` 和 `stopDaemon` 管理生命周期，`env.cli` 用于配置和插件命令。调用 `destroyIsolatedEnv` 可先确认停止再删除。给 `env.observe` 赋函数可接收命令、归属和出站证据。

同一个隔离 home 可以在 `stopDaemon` 确认旧进程树已经退出后再次调用 `startDaemon`。每次启动都写入新的进程身份。

## 安全规则

- 官方绝对路径启动 CLI，每条追加隔离 `--home`。白名单环境不会继承现网配置或 PATH。用户和临时目录在隔离 `profile` 下。官方启动器将隔离 home 传给它创建的 supervisor。
- 端口使用 20000–29999。启动前读回 `daemon.listen`、`daemon.relay.enabled=false` 和 `pluginsEnabled=true`，核对端口仍空闲。
- 核对 PID 锁、start 和 status 的 PID 一致，创建时间晚于发出 start 的时间，监听者属于 supervisor 的进程树，且该树没有保护端口的监听者。记录父链匹配或 Windows 无法取得父链。停止前重复核对并比对启动时身份。
- 优先使用隔离 home 的 `daemon stop`。普通停止失败后，只有当五项全部再次符合，才逐个以 Windows 进程句柄核对创建时间并结束隔离树上的进程。归属核对失败时仅在端点仍可确认隔离的情况下尝试普通停止，随后报错。
- Git 只允许本机 `file:///` 传输。实测不建立 agent 或会话。清理仅删除通过路径校验的本次 UUID 目录。
- 跑前已有的保护端口监听及隔离树之外的 Paseo 安装目录可执行文件所持的监听须保留地址、端口、PID 和创建时间。隔离树不能占用保护端口。保护进程包括这两种监听的属主、Paseo 桌面主进程与它直接带 `--type=` 的子进程，以及这些进程到 `explorer.exe` 的祖先。每个受保护身份都记录所属类别。其余进程和监听只作观察。
- Paseo 命令行只用于本机分类，证据保存进程元数据和分类。清除采集命令自身的临时进程记录后，分别记录监听表、受保护进程和观察进程的前后对照。
- 启动前写入并读回用量、语音、relay、恢复会话和内置 provider 的关闭设置。独立采样器在启动前就绪，记录隔离树的 TCP、监听和可执行路径，采样间隔上限一秒。出现越界连接、监听、可执行路径或采样失效时走普通停止，退出 2。清理前归档 `daemon.log` 和 `egress`。

## E2E-2 阶段实现

当前可在 PowerShell 运行 `node deploy/plugin-p1-e2e/selftest.mjs`。测试使用内存中的 Windows 路径、进程清单、快照和 CLI 桩。路径对照使用产品测试夹具，通过实际 settings import 和协调器停止请求写入验证两个路径。这两种写入均使用内存里的 daemon 状态或清单。

| 模块 | 已实现接口 |
|---|---|
| `isolated-env-ext.mjs` | `validateSpecPaths(env, spec, options?)`、`availablePorts(listeners, excludePorts?)`、`validateDaemonPidLock(env, lock, processes, identities)` |
| `world.mjs` | `prepareTools({root, fromRepo, head, readmeAppend, old})`、`buildR7bWorld({env, tools, variant})`、`migrationSpec(world, {operation, run, overrides?})` |
| `driver.mjs` | `runDeploy(env, {tool, entry, phase, spec, apply, reviewHash, cut, inventory})`、`runForward(world, {spec, tool, cuts, pauses, dailyStart, verify})` |
| `driver-child.mjs` | `buildDriverHooks(options)` 生成可注入产品的依赖和步骤工厂 |
| `snapshot.mjs` | `snapshotWorld(world, {label})`、`compareSnapshots(a, b, {allow}?)`、`worldHash(world, {exclude}?)`、`volatileFiles(world)` |

`worldHash` 按隔离根的文件原字节和目录清单算摘要。零写入核验排除本轮 `spec.evidence`、`spec.backup`、隔离的 `home/daemon.log`、`profile/` 和该世界的实测易变文件。每个世界在 daemon 空闲时相隔 10 秒快照两次，记录变动的文件。常驻采样器的 `egress-samples.jsonl` 属于独立的安全证据。`profile/.paseo` 的不存在检查继续单独执行。preflight 和 preview 同时核对前后文件清单及写入事件，其余位置的产品写入将场景记为产品问题。`compareSnapshots` 的 `allow` 接受 JSON Pointer，允许的差异也会记录。

审计白名单的配置查询只有 `daemon config get agents.providers`，来自 `deploy/plugin-migration.mjs:215`，其 CLI 组装在 `deploy/paseo-plugin-cli.mjs:288–291`。该命令计为只读。发现驱动尝试 `daemon config set` 时拦截并报 `NEEDS_CONTEXT`。

宿主设置路径继承 `deploy/plugin-migration-settings-steps.mjs:24` 的写入规则和产品导出的 `PLUGIN_ID`。协调器停止请求路径来自 `deploy/plugin-migration-quiesce-steps.mjs:63`。未来工具树导出对应函数时优先使用导出函数。维护标记、许可、投影记录和 runtime 已使用导出函数，Claude 设置取 `spec.settings`。

跨世界快照替换根、端口、Git 安装 UUID 和两个提交的值。依隔离根或随机材料变化的 TLS 和事务收据字段，只有在同世界的原文件、前置夹具或事务摘要核对一致时才替换。TLS 私有目录的证据只记录文件名与 SHA256。收窄清单记录每桶删去和保留未知行的数量，被删行只记录身份、桶、可执行路径及命令摘要。

父链在出站采样、隔离归属和清单收窄中使用同一身份校验。父 PID、创建顺序及已知退出时间必须相容，隔离树以登记的创建时间核验其根。八种系统进程不进入隔离树或不可读候选。无创建时间的候选仍按 PID 核对 TCP，且不提供可传递的父链。

收窄清单对官方 `Paseo.exe` 先核验父链未经过本轮、命令行未包含根或 home、进程位于隔离树外且未占用分配端口，以及早于本轮或父链属于另一个仍在运行的 shell 或终端。四项都成立时记录 `basis: [1, 2, 3, 4]`。命令行只计算 SHA256，未知行保留。G1 和 R0b 使用产品原样清单。

驱动对收窄后仍未知的进程再取一次 Windows PID 和创建时间快照。PID 已消失或已换成更新的身份时，删除旧行并记录 `exited-at-inventory`。仍存活或身份不足以判断的行保留，查询失败会中止本次核验。

驱动在执行前通过 IPC 等待父进程确认并登记身份，以便核验立即返回的幂等调用。易变文件的两次空闲快照同时采集内容和修改时间。先观察一次内容未变的 PID 锁更新时间，再据此定位 10 秒窗口。只有两次快照间实测变动的文件加入当轮名单。

在获准的正式起点上使用 Node 24 执行 `node deploy/plugin-p1-e2e/e2e2-run.mjs --reviewed=D:/reviewed/old-world.json`。临时起点试跑参数为 `--through=W0-5`，该入口在 W0-5 后收尾。单世界调试可用 `--only=W0`、`--only=W1` 或 `--only=W1-z`，W1 调试会先建 W0 对照。入口缺少白名单、配置、归属或出站接口时退出 2。运行证据按根目录前缀保存。退出码为 0（全部符合）、3（发现产品问题）、1（脚本失败）和 2（安全停止）。

`--reviewed` 对应的 UTF-8 JSON 文件提供以下字段。缺少受审输入会在建世界前退出 2。

| 字段 | 内容 |
|---|---|
| `revision` | 当前仓库可读取的受审旧世界完整 40 位提交 SHA |
| `cliVersion` | 与机器实际隔离 daemon 相匹配的受审 CLI 版本，例如 `0.17.3` |
| `descriptions` | 受审 CLI 描述的绝对路径数组，包含 `cliVersion` 选中的文件和旧引擎所需的配套描述。0.17.3 摸底旧引擎还读取 `0.17.2` 的描述 |
| `p0` | E2E-3 必需的对象，`A` 和 `B` 分别提供该世界同版 P0 证据文件的绝对路径。每个文件含 `oldPin`（`revision`、`cliVersion`、按版本索引的描述 SHA-256）和 `P0`。E2E-2 输出的 `terminal-snapshots.json` 包含此结构，经核准后可显式选作输入 |

Git 夹具使用白名单环境和绝对 `git.exe`。子进程 PATH 使用根内只含 `node.exe` 的目录。出站采样超过 3 秒至 10 秒记覆盖警告，超过 10 秒及隔离树仍在运行的不可读候选进程按安全停止处理。采样间隔与网络、进程越界分开保存。强制结束必须有本次 spawn 的后代证明和 Windows 句柄核验，归属核验失败走普通停机路径。

r7b 世界生成前先从工具树读取 TLS 程序的固定路径，核对它在同一出站可执行文件白名单中。固定程序超出白名单时，入口以 `NEEDS_CONTEXT` 停在调用 r7b 引擎之前。

全局钩子由受审旧提交的 `stage/terminal-chat/hook-settings.mjs` 生成，入口使用清单中三条 command 与三条 HTTP 钩子的原始条目。生成模块临时从隔离安装目录加载，使 command 指向正式的隔离安装路径。r7b 子进程在候选设置上先跑原版 preflight，通过后发布同一份字节，读回后再跑 preflight。证据保存两次校验结果和发布时的设置 SHA256。描述文件按其声明的版本排他复制到旧工具树，记录源复制前后及副本三方 SHA-256。候选工具树使用自身随提交归档的描述。

每个实跑环境创建前校验 `C:\Program Files\Git\usr\bin\openssl.exe` 的 SHA256，沿用 `7eaff84:deploy/platform.mjs:8–9,77–78` 的精确路径和摘要。`Git\usr\bin` 下的其他 Git 助手只有在同一采样的隔离树中能核对直接父进程为 Git 的 `git.exe`、`sh.exe` 或 `bash.exe` 时准入，证据记子进程和父进程的路径与身份。适用同一非回环连接和监听门槛。

TCP 和监听始终按隔离树与候选 PID 检查。候选身份不可读时，`OpenProcess` 返回进程不存在，或下一帧确认 PID 消失或被新身份复用，都会记录为 `exited-before-inspect`。下一帧仍见到原候选时记录 `coverage-gap` 并退出 2。停止采样前会再取一帧。证据汇总 `exitedBeforeInspectCount`，每条记录包含 PID、父进程、原生错误码和最后观察时间。

额外的监听允许绑定 `127.0.0.1` 或 `::1`。PID 与创建时间须能关联到已核验的隔离 supervisor 树，端口须避开保护名单和本世界的预留端口。预留端口在需要监听的阶段使用显式的预期 PID 与创建时间核对。没有此阶段预期时要求空闲。`additionalListeners` 摘要记录端口、exe、身份和首次、最后观察时间。

preflight 和 preview 的文件事件由隔离根内的 Windows 文件观察器收集，使用 256 KiB 缓冲，并记录重命名前后的路径。丢失路径或缓冲溢出会中止核验。观察器在产品调用前就绪，世界摘要仍独立核对前后的文件内容。

## E2E-3 回退

在获得正式起点后，用 Windows PowerShell 和 Node 24 运行 `node deploy/plugin-p1-e2e/e2e3-run.mjs --reviewed=D:/reviewed/old-world.json`。A0 和 B0 各自与输入指定的同版 P0 逐项比对，各世界仍以自己的起始快照核对回退结果。临时分支用 `--trial`，将证据写入 `runs/e2e3/trial-<时间>`。正式轮写入 `runs/e2e3`，其中 `scenarios.json` 记录 A、B 两个世界的 42 项场景和各项证据。原划分的 r7b 日常启动记作 `R6-start`，新增的 DS 清理链记作 `R6`。整轮限 60 分钟。发现其他 E2E 根时，记录名称并停在建世界前。

| 退出码 | 含义 |
|---|---|
| 0 | 场景与约定一致，允许任务单规定的跳过 |
| 3 | 发现产品行为或场景证据不符合期望，或有未覆盖的场景 |
| 1 | 运行脚本或证据生成失败 |
| 2 | 安全门禁或隔离前提触发停止 |

| 模块 | E2E-3 接口 |
|---|---|
| `driver.mjs` | `wrapActionFactory(factory, cut, checkpoint, select?)`，`runRollback(world, {spec, tool, cuts?, pauses?, reviewHash?, record?}) → {journal, runs}` |
| `driver.mjs` | `runDeploy(env, {…, observeWrites?})`，回退预览自动监视写入，R2 用可选参数同样监视重复 apply |
| `snapshot.mjs` | `snapshotWorld(world, {label, rollback?})`，回退模式补充文件原字节摘要 |
| `rollback-snapshot.mjs` | `compareRollback(before, after, {daemon})`，`mutationCounts(runs)` |
| `measure-hs.mjs` | `cacheObservation(before, after)`，`hitStatistics(rows)` |
| `measure-dg.mjs` | `timingStatistics(values)`，`openBreakdown(pin, refused)` |

驱动将 `kind:'action'` 切点绑定到回退动作。R-C1、R-C2、R-C3 对应 `apply-entry`、`apply-exit`、`verify-entry`。R0b 以本轮创建的空闲 Node 进程触发产品写入者检查。进程的命令参数指向隔离安装树，保持 stdin 等待且无监听。R0c 对中断 journal 复用原 reviewHash，核对原停止点及零写入。夹具无法准备时分别记录 `uncovered` 和原因。目录插件安装要求目标精确匹配本次 spec 的 `liveDirectoryPlugin` 且位于隔离根。回退驱动保持同步的产品写入者检查，按 PID 加创建时间复核候选。

回退快照逐项列出配置差异，既有状态文件以原字节摘要校验。新增状态文件逐个列出。R2 和 R5a 检查输出目录也没有发生写入。R5b 临时改变许可文件的字节后只调用预览，记录实际 blocker，要求进程退出码和顶层 `run.code` 同为 1，仅允许预览证据和临时锁路径写入，产品快照相同且锁及 journal 均不存在。ART 从已钉住的 tar 解包，对每个文件对照字节摘要，列出已安装树的额外文件及其 r7b 起点证据。

M1 以缓存中首个不匹配的祖先判定一次 miss，并记录全部变化的祖先属性。PowerShell 校验保持产品默认。M2 配对记录 10 次 Node 替身 pin 和 10 次真实 bridge open。bridge 在受限子进程中使用隔离运行目录和已核验的 loopback daemon，记录实际入口、父子 PID 和创建时间、IPC 权限拒绝、JSON-RPC 结果及退出复查。计时扣除外部归属采样窗口。测量父进程退出后复查记录过的 System32 控制台辅助进程。

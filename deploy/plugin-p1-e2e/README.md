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
- 两种探针都要求非隔离 TCP 监听表前后完全相同，并核验开跑前受保护的 PID 和创建时间。保护范围包括监听属主、其祖先，以及 Paseo 桌面主进程和它直接带 `--type=` 的 Electron 子进程。祖先追踪到 `explorer.exe` 或缺失的父进程为止。其余进程保留观察记录。
- Paseo 命令行只用于本机分类，证据保存进程元数据和分类。清除采集命令自身的临时进程记录后，分别记录监听表、受保护进程和观察进程的前后对照。
- 启动前写入并读回用量、语音、relay、恢复会话和内置 provider 的关闭设置。独立采样器在启动前就绪，记录隔离树的 TCP、监听和可执行路径，采样间隔上限一秒。出现越界连接、监听、可执行路径或采样失效时走普通停止，退出 2。清理前归档 `daemon.log` 和 `egress`。

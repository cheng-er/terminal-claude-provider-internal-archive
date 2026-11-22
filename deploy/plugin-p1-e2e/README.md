# Paseo 0.16.2 隔离插件实测

在本 worktree 用 PowerShell 运行 `node deploy/plugin-p1-e2e/smoke.mjs`。每次创建独立的 `D:\CCSwitch\tmp\e2e1-<uuid>`，避开记录中的旧端口，将完整命令及结果追加到任务目录的 `runs/e2e1/smoke-evidence.json`。两次实测按顺序运行。

中断演练用 `node deploy/plugin-p1-e2e/smoke.mjs --pause-after=4`。等 stdout 打出 `step-4-complete`，以本次启动的进程句柄或 PID 和创建时间确认 smoke 身份后结束它。用 `node deploy/plugin-p1-e2e/cleanup.mjs <root>` 收尾。`<root>` 取自该行 JSON，清理命令可对同一路径重复运行。

## 接口

| 模块 | 签名 |
|---|---|
| `isolated-env.mjs` | `createIsolatedEnv({root, excludePorts?}) → {root, home, port, cli}` |
| `isolated-env.mjs` | `cli(args, {timeoutMs?}?) → Promise<{status, stdout, stderr, json}>` |
| `isolated-env.mjs` | `startDaemon(env) → Promise<{pid, createdAt, listen}>` |
| `isolated-env.mjs` | `stopDaemon(env) → Promise<void>` |
| `isolated-env.mjs` | `destroyIsolatedEnv(env) → Promise<void>` |
| `local-git-source.mjs` | `makeLocalSource({root, fromRepo, commits: [revision, {readmeAppend}]}) → {url, revisions: [sha1, sha2], pluginPath}` |

调用者先生成 UUID 并传入新目录。用 `startDaemon` 和 `stopDaemon` 管理生命周期，`env.cli` 用于配置和插件命令。调用 `destroyIsolatedEnv` 可先确认停止再删除。给 `env.observe` 赋函数可接收命令和归属证据。

## 安全规则

- 官方绝对路径启动 CLI，每条追加隔离 `--home`。CLI 子进程环境删除 `PASEO_HOME`、`PASEO_HOST`，使用隔离用户目录和临时目录。官方启动器将隔离 home 传给它创建的 supervisor。
- 端口使用 20000–29999。启动前读回 `daemon.listen`、`daemon.relay.enabled=false` 和 `pluginsEnabled=true`，核对端口仍空闲。
- 核对 PID 锁、start 和 status 的 PID 一致，创建时间晚于发出 start 的时间，监听者属于 supervisor 的进程树，且该树没有保护端口的监听者。记录父链匹配或 Windows 无法取得父链。停止前重复核对并比对启动时身份。
- 优先使用隔离 home 的 `daemon stop`。普通停止失败后，只有当五项全部再次符合且 Windows 创建时间相同，才结束指定 supervisor PID。归属核对失败时仅在端点仍可确认隔离的情况下尝试隔离 home 的普通停止，随后报错。
- Git 只允许本机 `file:///` 传输。实测不建立 agent 或会话。清理仅删除通过路径校验的本次 UUID 目录。

# M6-B 实施报告

状态：DONE_WITH_CONCERNS。本线实现和合成验证完成；不代表整个 provider 集成验收通过。

实现提交：08e363d3703216257a40bb22c648489c469ec47f。报告单独随文档提交交回；均为本地提交，未推送。
基线：5ad8bdd。仅修改任务单白名单，无 daemon、真实 Claude/模型或线上操作，无其他工作区写入。

## 结果与身份链

原 buildLaunchSpec 未绑定 PASEO_AGENT_ID，launcher 合并祖先 process.env，可能继承创建者身份；本机当前 shell 也没有可发现的 paseo 命令。

新身份链为 session.open.config.env → runtime.daemonEnv → nativeIdentity 与 binding 精确核对 → launch job → launcher / CLI 子进程。provider sessionId 只用于定位 binding，绝不充当 agentId。构建和恢复不从旧 binding.nativeIdentity 复用身份。祖先 PASEO_AGENT_ID/HOME/HOST 等环境被拒绝污染；权威环境与 launcherEnv 冲突时失败。

终端 Claude 的 PASEO_WORKSPACE_ID 保留 terminalWorkspaceId，供已有 hook 注册和终端活动使用；局部 paseo 命令的子进程将它设回原项目 workspaceId。PASEO_AGENT_ID、PASEO_AGENT_CWD 来自权威环境。终端 ID、活动 token/URL、TERM 和普通 PTY 环境保留。每 run 在 registry/launch/<runId>.bin 生成 paseo.cmd（Windows）或 paseo（POSIX），只给当前终端前置 PATH，不写用户配置。

启动和 CLI 每次读取 registry/managed/<acpSessionId>.json，核对 agent/run/session/workspace/cwd/terminalWorkspace/epoch，旧 run 无法继续用旧入口。校验错误写 launcher exit receipt 并退出非零；CLI 自身错误/退出码继续上报。

## 上层调用契约（必须由 A 集成）

签名保持 buildLaunchSpec({directory,runtime,binding,runId?,sessionId?,effectiveOptions?,visible?,terminalWorkspaceId?})。
新增必填 runtime.daemonEnv 和 runtime.paseoCli；模块另导出 nativeIdentity({binding,daemonEnv,url,runId?})、nativeEnvironment(job,ambient,{cli?})、validateCli(cli)。

```js
// env 必须来自该 agent 的 session.open.config.env。
// owner 若服务多个 agent，逐 agent 传值，不能覆盖共享 runtime 后交叉复用。
const runtimeForAgent = {
  ...runtime,
  daemonEnv: {...open.config.env},
  paseoCli: {program: trustedCliExecutable, args: trustedCliPrefixArgs},
};
const job = await buildLaunchSpec({directory, runtime: runtimeForAgent, binding});
```

必需精确一致：daemonEnv.PASEO_AGENT_ID === binding.agentId；PASEO_WORKSPACE_ID === binding.workspaceId（原项目）；PASEO_AGENT_CWD === binding.cwd（绝对路径）。没有权威值就不能启动；不能用随机 UUID、当前 owner 进程身份或 provider sessionId 补齐。

连接目标：只允许 PASEO_HOME 或 PASEO_HOST 之一；HOME 必须绝对路径。两者都未提供时，从 runtime.url 明确设置 HOST。若 HOST 与 runtime.url 同时给出，标准化 URL 后必须一致；因此 A 需传 CLI 支持的完整 URL，不要混用 host:port 与 ws URL。HOME 对应实例与 runtime.url 的实际一致性需要 A 保证，本线不读用户实例配置。

paseoCli.program 必须是已存在的绝对文件路径，args 是独立参数数组；每次 CLI 执行都会重新验证。推荐由 daemon/runtime 提供可执行文件与 CLI script 前缀，避免依赖安装目录硬编码。CLI_PATH_INVALID / CLI_PATH_MISSING 与 IDENTITY_MISSING / IDENTITY_CONFLICT 可区分。args 引用的脚本是否存在由实际 CLI 启动报错，本线不猜测入口布局。

## 验证与覆盖

node --test tests/m6-identity.test.mjs：13 项通过，失败 0，跳过 0，退出 0。red.log 保留原始未绑定问题：1 项失败、退出 1。四个修改/新增 JS 文件 node --check 均退出 0；git diff --cached --check 退出 0。完整日志在 artifacts/m6-b，均保留命令和退出码。

- 测试 1：首次 launch、创建者身份污染、项目与隐藏终端 workspace 分离、PTY 保留。
- 测试 2–4：身份缺失、错误 agent/provider session/workspace/cwd、连接冲突、launcherEnv 污染、命令路径缺失分类。
- 测试 5–6：恢复、run 切换、旧 nativeIdentity、无身份历史 job、当前 binding 已换 run，均有拒绝路径和退出回执。
- 测试 7：fake Claude 实际调用生成的 paseo 命令；中文空格路径、参数、agent/目标/项目 workspace 传播。
- 测试 8、12：Windows .cmd 描述及中文空格、& 参数真实子进程传播。
- 测试 9–11：spawn ENOENT、非零退出、终端 workspace 冲突、活动身份注入、CLI 17 退出及旧 job 拒绝。
- 测试 13：真实 ManagedOwner.start 配 fake client，首次启动及恢复重建 run，并保持权威身份与隐藏终端 workspace 分离。

## 未覆盖与需主会话裁定

1. 本线未核实 A 的最终上层接线；需要接入 runtime.daemonEnv / paseoCli。本提交刻意拒绝没有权威数据的历史启动路径；不能单独投到现有线上环境。需 A 对初启、恢复、takeover 全部调用点供给逐 agent 环境并做正式集成验证。旧测试 fixture 缺新增必填值，也需要上层集成时更新；本线未运行依赖 daemon 或其他目录写入的历史集成套件。
2. 非受管传统终端不在本线接入范围。它没有 session.open 权威环境及 managed binding，不能用此模块自动收编；需要单独经 daemon 验证身份、保存 agent/project/target 并确认迁移授权。未声称全覆盖。
3. Windows .cmd/.bat 最终目标为避免二次 shell 解析污染，显式拒绝参数中的双引号、%、!、换行和 NUL；普通中文/空格/& 已验证。需要任意消息内容时必须提供直接可执行文件（如 Node/Electron 与 CLI script 前缀）描述；直接执行路径不经过 cmdToken 限制。此限制同样适用于 Claude 程序本身配置为 .cmd 的情况。新建局部 paseo.cmd 引导器路径也不能包含这些字符。
4. 本轮仅 Windows 合成环境；POSIX shim 已实现但未在 POSIX 运行。未测试真实 Claude、远端认证连接、线上历史会话迁移或真实发送；运行状态由 A 负责。
5. launcher/局部入口属于可信本地 registry 的执行配置，不是抵御可修改 job/binding 文件者的安全边界；并发检查后瞬间换 run 的原子锁定不在本线新增。

## 关键位置

- stage/terminal-chat/native-identity.mjs:10：构建权威身份，核对项目环境及连接。
- stage/terminal-chat/native-identity.mjs:24：可区分 CLI 路径校验。
- stage/terminal-chat/native-identity.mjs:29：清理祖先 PASEO 污染，保留终端身份，CLI 使用项目 workspace。
- stage/terminal-chat/native-identity.mjs:42：Windows .cmd 显式启动与参数限制。
- stage/terminal-chat/native-identity.mjs:46：生成每 run 局部 paseo 命令入口。
- stage/terminal-chat/native-identity.mjs:55：核对当前 binding，拒绝旧 job。
- stage/terminal-chat/native-identity.mjs:60：执行真实 CLI 并保留错误和退出码。
- stage/terminal-chat/launch-spec.mjs:10：统一初启/恢复/接管的新增权威参数入口。
- stage/terminal-chat/managed-launcher.mjs:7：身份校验、局部 PATH、hook settings、真实终端 spawn 与退出回执。
- tests/m6-identity.test.mjs:9：13 项合成测试起点。

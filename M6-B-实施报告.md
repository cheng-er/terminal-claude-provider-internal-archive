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
3. Windows .cmd/.bat 最终目标为避免二次 shell 解析污染，显式拒绝参数中的双引号、%、!、换行和 NUL；普通中文/空格/& 已验证。需要任意消息内容时，最终目标需提供直接可执行文件（如 Node/Electron 与 CLI script 前缀）描述，并使用补充1的结构化局部入口或 --prompt-file 避免调用方 shell 提前展开；最终目标的直接执行不经过 cmdToken 限制。此限制同样适用于 Claude 程序本身配置为 .cmd 的情况。新建局部 paseo.cmd 引导器路径也不能包含这些字符。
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

## 补充1交付：复杂消息、直接入口、传统终端与竞态（2026-11-11）

本节是当前集成契约；前文 runtime.daemonEnv 指 buildLaunchSpec 的低层调用参数，不能当成多 agent owner 的共享配置。

### A 当前接口与测试13修订

只读核对 A 的 agent-launch-runtime.mjs、managed-bridge.mjs：正式 bridge 把 sessionIdentityEnvironment(process.env) 保存为 intent.daemonEnv；runtimeForBinding 每次从 intents/<acpSessionId>.json 读取并核对 agent/workspace/cwd，再传给 buildLaunchSpec。共享 owner.runtime 不保存身份。本线未改这些 A 文件。

测试13保留全部旧断言，移除共享 runtime.daemonEnv，按正式 intent 结构创建 acpSessionId、agentId、cwd、pendingOptions、activateRequest、recoveryRequired、daemonEnv。恢复前更新 intent 的 resumeRequest 和权威连接环境；新增断言确认恢复重新读取 intent（初启 HOST、恢复 HOME），没有复用旧 job 或共享 runtime 身份。

在本线 artifacts/m6-b/a-integration-snapshot 复制 A 已跟踪产品源码，叠加本线白名单增量；A 源码 HEAD=be4c9a6583525b61ed9cfbe80ae081f93791cc32，源产品目录对 HEAD diff 退出0。未修改 A 工作区，也未启动 daemon。该集成候选运行 node --test tests/m6-identity.test.mjs：19/19通过，失败0、跳过0，退出0，日志 supplement1-a-integration.log。可在 A 当前版合入本次增量后直接重跑同一命令；主会话的联合套件由主会话运行。

本线旧 owner 尚无 A 的 intent 接线，因此当前分支直接运行同一测试为18通过/1失败/0跳过，退出1；唯一失败测试13为 IDENTITY_MISSING，完整日志 supplement1-local-baseline.log。没有加兼容回退、跳过断言或恢复共享 runtime 身份来掩盖这个集成依赖。

### 当前安装包的直接 executable + script 描述

只读依据是安装包 resources/bin/paseo.cmd：它从自身目录向上定位 resources，再向上定位 Paseo.exe，设置 ELECTRON_RUN_AS_NODE=1，以 node-entrypoint-runner.js 的 node-script 模式运行 asar 内 CLI。产品不应写死本机 Program Files 路径；A 应从可信 desktop/runtime 的安装资源根构造以下描述：

```js
// resources 由 desktop/runtime 提供；Windows 当前安装布局已只读核对。
const paseoCli = {
  program: path.resolve(resources, '..', 'Paseo.exe'),
  args: [
    '--disable-warning=DEP0040',
    path.join(resources, 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js'),
    'node-script',
    path.join(resources, 'app.asar', 'node_modules', '@getpaseo', 'cli', 'dist', 'index.js'),
  ],
};
```

实际本机已检查 executable 和 unpacked runner 存在；asar 文件表确认 CLI index.js 存在（packed，227 bytes）。普通 Node fs 不能按目录 stat asar 内文件，不能将此误判为 CLI 不存在。未执行安装包 CLI 或联网验证，因此结论是“与当前捆绑脚本一致且文件已核对”的可用布局描述。资源根与可执行文件来源、安装升级后重新校验由 A 负责，不能以 process.execPath 必然为 Paseo.exe 作假设。

runtime.paseoCli 仍为 program/args；新的局部入口描述保证 runner 以 ELECTRON_RUN_AS_NODE=1 执行，并继承该值到最终 executable。捆绑脚本还设置 PASEO_NODE_ENV=production、PASEO_DESKTOP_MANAGED、PASEO_CLI；它们不是 agent 身份来源，不能从父 agent 盲目继承，也不能以 launcherEnv 绕过身份冲突检查。正式生产标记应由 A 在可信 daemon/runtime 环境层按需要提供。本线未替换全局 CLI，也未新增 daemon 启动途径。

### 真实局部命令与无需 shell 的入口

prepareNativeCli 现在额外生成 registry/launch/<runId>.bin/paseo-command.json，内容为 {program: launcher当前可执行文件, args: [绝对runner路径], env: {ELECTRON_RUN_AS_NODE:'1'}}。launcher 发布 TERMINAL_CHAT_PASEO_COMMAND_FILE 指向它。调用方可读取 JSON，并按结构化 argv 执行：

```js
const command = JSON.parse(fs.readFileSync(process.env.TERMINAL_CHAT_PASEO_COMMAND_FILE, 'utf8'));
spawn(command.program, [...command.args, 'send', targetAgentId, message], {
  shell: false, env: {...process.env, ...command.env}, stdio: 'inherit',
});
```

此描述不保存身份。runner 仍读取原 launch job、核对当前 binding 并构造权威环境；禁止直接照抄旧 agentId 到任意进程。shell:false 的结构化调用可原样传双引号、百分变量文本、感叹号、&、中文、空格和换行；已由 fake executable 的实际 argv 验证。多行消息还可用局部 paseo send <target> --prompt-file <中文空格路径>，命令中只引用文件路径，正文不经过 shell。安装包 send.js 只读确认以 readFile(resolve(promptFilePath),'utf8') 读取正文，无正文 trim；合成测试逐字节比对 CRLF/LF、尾换行和特殊字符。测试只验证局部调用到 fake CLI，未声称真实 daemon 接收端或模型完整保真。

Windows inline 不能通用保证：调用方 cmd 会先展开 %NAME%，/v:on 会先展开 !NAME!；包装器无法恢复被调用方 shell 提前改写的原文。新增测试明确观察 %M6_EXPAND% 在到达局部命令前变成变量值，并断言它不等于原文。正确引用时的双引号、100%、!、&、中文空格已通过实际 paseo.cmd 调用验证；任意 inline 文本应使用新的结构化入口，或改用 --prompt-file。最终 CLI 目标若仍选 .cmd，原 cmdToken 显式拒绝规则继续有效。没有对失败参数做隐式转义重写或返回假成功。

### 传统终端最小接入边界：仅建议，未实施

证据：hook/register.mjs:28–42、84 以 terminalId/workspace/session/transcript/cwd 注册 run，并在受管路径另加 managed 身份核对；这些登记字段本身不是 daemon agent 权威凭证。plugin/server/registry.mjs:3–14 将登记与实时 terminal workspace 核对。coordinator.mjs:133–138 为传统登记创建原生 agent、写 bindings.json，标签含 terminal/run。bridge.mjs:270–274 使用 daemon 注入的 PASEO_AGENT_ID，缺失时才读取旧 bindings 映射。它们均不能修改已经启动的 Claude 或父 shell 的环境。

选择一：保留现有 Claude，不重启，为每个已验证 legacy run 生成显式绝对路径发送入口。需要 A 在 session.open 时，以 daemon agent 身份环境 + 原生 agent.id/labels/persistence + 当前 bindings.json/registration/live terminal 联合核对 terminalId/runId/sessionId/startId/workspace/cwd，再发布只属于该 run 的入口。模型/调用方必须显式使用这个路径或结构化描述；已有进程不会自动获得 PATH、PASEO_AGENT_ID 或新环境变量。当前 assertCurrentBinding 仅支持 managed/<sid>.json，因此落地此方案必须扩展权威 binding 读取契约及失效检查，不能伪造 managed 文件绕过校验。最低接口输入是 {daemonSessionEnv, daemonAgent, liveTerminal, registration, legacyBinding}，输出逐 run CLI context；run/会话/agent/连接任一冲突即拒绝，并遵守下述共享租约或服务端 fencing 约束。

选择二：若要求原 Claude 后续所有 shell 子进程自然继承身份和局部 PATH，须使用现有受控恢复/接管流程，停止并确认旧写者结束，以已核实的原 Claude session UUID 启动原版 Claude、注入权威环境；不得改成新 session 或隐式新建会话。此方案会影响正在运行的终端，需主会话裁定与用户授权。本线没有自动重启或修改传统终端，也未覆盖传统终端发送。

### runNativeCli 的竞态与最小协调约束

已用真实 fake 子进程确定复现：runNativeCli 校验旧 binding 并 spawn CLI → fake CLI 写 ready 标记后暂停 → 测试把 binding 改为 new-run → 放行 fake CLI → 它仍以 bound-agent 写入模拟发送记录，记录同时观察到 bindingRun=new-run。新增测试18通过表示这个风险可复现，并不表示它已修复。真实 CLI 的 send 仅提交 sourceAgentId，没有 run/epoch 条件；因此检查后切 run 仍可能让旧写者发送，以旧 agent 身份发出的写入也无法由本地事后检查撤回。

只加 spawn 前第二次校验能缩短部分窗口，不能防止随后换 run；spawn 后或子进程结束时复核只能诊断，不能保证没有发送。watcher 杀子进程也不能撤销已经到达 daemon 的消息。

最小本地协调方案是复用现有 recoveryLease(directory,acpSessionId)（recovery-access.mjs:5），让 CLI 从重新读取 job/binding 起持有共享租约到实际发送接收回执完成；所有会改变同一 binding/run/epoch 的 owner.start、恢复、接管、stop/handoff/清理写者也必须遵守同一租约。ManagedOwner.tick 已在 recoveryLease 下进入 tickBinding（managed-owner.mjs:119），但 stop handoff/recoverStops 和直接 start 调用等其他路径仍须 A 审计，不能只在 B 侧加锁后宣布安全。发送应显式 --no-wait，仅等接收回执，避免为模型完成长期持锁；若 CLI 接收回执路径又依赖持同一锁的 owner，会形成死锁，必须先验证接收路径与锁顺序。锁超时是失败，不可绕过。

父包装器死亡而发送子进程存活时，仅凭父 PID 回收租约仍不安全。要声明严格禁止旧 run 写入，需确认并终止整棵写者进程树后才允许换 run，或由 daemon 在接收写入时原子验证 run/epoch fencing token。后者涉及上层协议，不在本线白名单内。本补充没有单方面加不完整锁，当前风险仍待主会话/A集成裁定。

### 增量证据与位置

- supplement1-red.log：新增结构化入口要求最初失败，16项中15通过/1失败，退出1。
- supplement1-race-fixture-failure.log：一次重跑因固定目录遗留 ready/go 文件导致竞态夹具提前放行，19项中18通过/1失败，退出1；已改为每次运行独立目录，不删除/跳过断言。
- supplement1-green.log：适配 A intent 前本线19/19通过（历史阶段证据）；最终应以 supplement1-a-integration.log 的 A当前源码+最终fixture 19/19为准。
- supplement1-local-baseline.log：最终fixture在旧owner上的集成依赖失败，18/19，退出1。
- native-identity.mjs:53：新增结构化入口描述；managed-launcher.mjs:11：发布描述路径。
- tests/m6-identity.test.mjs:21：正式逐agent intent 初启/恢复夹具；:24起：实际复杂参数、prompt-file、结构化入口、shell局限、竞态及launcher环境传播。

本次增量提交号以随后的本地 Git 提交为准，主会话应在已合入08e363d/4c135f2的A基线上应用；报告的当前实现提交号记录于最终回报。未修改A、用户配置、安装包或全局PATH，未执行真实消息。

最终复跑：supplement1-a-integration-repeat.log 同一 A基线+最终增量再次19/19通过，0失败、0跳过、退出0；supplement1-checks.log 记录语法检查及隔离副本叠加文件与最终源文件hash一致。

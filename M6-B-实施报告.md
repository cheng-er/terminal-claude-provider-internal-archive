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

## 补充2交付：本地发送互斥、未知凭据、pending target启动（2026-11-11）

状态：本地候选实现。**竞态未整体关闭**：A 的 owner/takeover/recovery/清理写者尚未接线；默认 paseo send 的原生等待语义尚未兼容。不能据此宣称整体原生编排目标完成。

基准：只读 A 固定提交 672b981c844759f7b87cd17d086e7f8bfc3473c1（已合入本线d6cdd08）。通过 git show 复制该提交的279个已跟踪产品文件至本线 artifacts/m6-b/supplement2-a-snapshot，再叠加本线白名单文件；没有在A工作区写文件、提交或运行测试，没有启动daemon或真实Claude。

### 模块接口与可靠性边界

新增 stage/terminal-chat/native-run-guard.mjs。互斥与 recoveryLease 使用同一个 terminal-writes/recovery-<sessionId>.lock。机械锁允许既有的死父PID回收，但发送凭据完全独立，不能随锁、PID、年龄或超时自动清除。

```js
// 调用方尚未持有 recoveryLease 时，整个换代临界区使用此函数。
await withNativeRunChange({directory,sessionId}, async () => {
  // 在锁内重新读取当前binding，然后修改run/epoch/身份或删除记录。
}, {waitMs:12000});

// 已经在 recoveryLease 内时，只做同步断言，绝不能再次套共享锁。
assertNativeRunChangeAllowed({directory,sessionId});

// 发送者：锁内执行assertCurrent，落盘in-flight后才spawn官方直接CLI。
await runGuardedNativeCli({
  directory, sessionId, identity: job,
  assertCurrent: () => assertCurrentBinding(job),
  command: {program: cli.program, args: [...cli.args, ...userArgs]},
  env, cwd: job.cwd, resultKind:'admitted', timeoutMs:30000,
});
```

每次发送的 attemptId 是凭据随机标识，不是 agent 身份。凭据位置 native-send-receipts/<真实ACP sessionId>/<attemptId>.json；保存 agent/run/epoch、ownerPid、childPid、phase/result/时间，不保存正文、完整argv或凭据值。写临时文件、fsync文件并rename成功后才spawn。phase 为 in-flight / unknown / complete。

- 官方直接CLI的明确 --no-wait 成功退出：complete/admitted，随后释放锁。这里只保证“在换代前已准入”，queued消息可能在之后才被接收方执行。
- spawn ENOENT等明确未启动：complete/not-started。CLI非零、信号退出、超时或中途记账失败：unknown或保留原in-flight，持续阻止后续发送与换代。超时不假定子进程已经终止，也不自动重发。
- 父包装器崩溃：子进程采用detached执行，可能继续发送。旧机械锁被恢复后，in-flight凭据仍阻断换代；即使后来子进程自行退出，也不自动改写孤儿凭据。
- nativeRunStatus(context) 可只读查看；破损凭据显式阻断，不能当成空目录。
- reconcileNativeSend(context,{attemptId,evidence,verify}) 是显式对账接口。evidence.kind 仅允许 admission-result（admitted/rejected）或 writers-terminated，必须有可追溯reference；受信协调器/操作者的verify必须明确返回true。parent-exited、单纯超时、空证明、校验false都拒绝。writers-terminated的结果仍标为 writers-terminated-outcome-unknown，不把未知发送变成未发送，不安排重试。生产验证必须覆盖这个attempt的所有写者及子孙进程，不能仅kill(pid,0)观察一个可复用PID；测试里的无子孙fake由测试追踪退出。

这不是抗本地文件篡改的签名安全边界；持久性验证针对进程崩溃，未验证断电/文件系统损坏场景。原始证据目录不可由清理任务自动删除。未知凭据无默认过期或清除接口。

### 原命令兼容性：明确受限，尚不是最终行为

只读安装包核对详见 supplement2-cli-boundary.md。官方send先获得 send_agent_message_response accepted=true；有sourceAgentId时server在enqueue后回queued，不等provider dispatch。CLI默认随后waitForFinish(...,600000)，--no-wait才跳过模型等待；当前 runSendCommand 公开签名没有准入回调/可注入client参数。

候选局部入口仅为 send / agent send 的**显式 --no-wait**开启发送互斥，不改变任何用户参数。默认send在spawn前以 NATIVE_SEND_REQUIRES_NO_WAIT 拒绝，不产生进行中凭据。正文中的 --no-wait 作为 --prompt 值不算有效开关。命令必须在其选项之前；未知send选项、根选项位于命令前会显式拒绝。最终CLI目标必须为直接executable描述，.cmd/.bat作为最终目标拒绝（局部paseo.cmd引导器仍可用）。send准入deadline当前30秒，失败保留unknown；这是候选限制，不是原生等价承诺。

普通run/wait/inspect等非send命令保持原CLI执行、等待及退出码，不加30秒超时，不建unknown发送凭据。它们仅在启动前核对当前binding，**本轮不保护这些命令内部的其他写入**，也不宣称全部CLI写入已fenced。真实绑定现在还要求state为starting或running；同tuple已archived/缺state也拒绝，避免归档旧写者继续借身份发送。

最小保留默认send原语义方案（未实现、需主会话另裁）：给官方CLI在 sendAgentMessage 返回处增加受信私有IPC admission事件，父包装器先把本attempt的准入结果落盘、释放共享锁，然后继续等待同一原CLI进程的waitForFinish与原输出/退出码。不复制发送/等待实现，不把原命令偷偷改成no-wait，不用目标running或日志文字猜回执。官方SDK已有sendAgentMessage / waitForFinish两个方法，但直接另写SDK发送器会形成替代路由，不是本轮交付。当前安装包无公开IPC钩子，且本线禁止改安装包/核心，因此默认命令兼容问题未解决。版本钉住的启动时SDK观察钩子只是后续可评估选项，尚未实现或授权用于生产。

若把默认send强行放进当前“锁持有到进程结束”的模型，它会长期阻止同session的bridge保存/owner换代/其他发送；当完成条件又依赖这些动作时形成等待环。不同子agent的回报通常拿自己的session锁，不等于必然死锁，不能混为一谈。显式no-wait走server enqueue准入路径，不等接收方provider或模型完成，源session锁只持有到该回执；并发fake证明同session后续写者在回执后可继续。没有真实daemon的死锁集成验证，不能据合成测试宣称所有锁顺序已经验证。

### pending target：只允许启动，不提前授予发送身份

新增 nativeLaunchPermit(binding,{operation,epoch}) 与 assertLaunchBinding(job,ambient)。managed-launcher 改用后者；runNativeCli 继续只用严格 assertCurrentBinding，且发送校验在共享锁内。正常初启/恢复无permit时仍必须匹配当前binding。

A 的 takeover-worker.mjs:229–234 在 effect('launch') 已持 recoveryLease 的代码中，构造built后、atomicJson(job,built)前追加：

```js
import {nativeLaunchPermit} from './native-identity.mjs';
// 在现有锁内，ctx.assertCurrent() 返回当前durable takeover row。
const current = await ctx.assertCurrent();
built.nativeLaunchPermit = nativeLaunchPermit(b, {
  operation: current.operation,
  epoch: ctx.epoch,
});
await atomicJson(job,built);
// 原顺序不变：ctx.assertCurrent → markDispatch → createTerminal。
```

精确字段 nativeLaunchPermit={version:1,operation,epoch,source:{agentId,acpSessionId,runId,epoch,terminalId,claudeSessionId,cwd,workspaceId,terminalWorkspaceId}}；source来自仍有效的旧managed binding，target已有字段来自buildLaunchSpec，不把permit写进managed binding。source.epoch是managed epoch，顶层epoch是takeover epoch，二者不能混用。

launcher只接受durable takeover/<sid>.json满足v=1、key/operation/epoch一致、state=launching、无failure；source全tuple与当前旧binding一致；targetrun不同，Claude session保持source UUID，freshSession=false、可见workspace/项目/cwd/program/args/effectiveOptions与row.launch逐项一致，args含该UUID的--resume。row.effects.launch必须是同operation的pending/done。还要求 takeover-effects/sha256(operation+':launch').json 中同key/kind/operationId/arg的launch已dispatched=true或applied；done必须对应applied。若已有row.target或applied返回terminalId，必须与实际PASEO_TERMINAL_ID一致。failed/registered/switched/done阶段的pending job重放、旧operation/epoch、伪造目标或source、无dispatch凭据一律拒绝。

该许可不使pending run成为当前发送者。真实fake验证：目标launcher能启动；相同目标局部send在binding切换提交前拒绝且不产生发送；提交后才准入。启动校验没有再拿一层同名锁，避免createTerminal在已有effect锁内启动时嵌套等待。它是启动授权的快照校验，原子换代仍依赖A下列临界区接线；不声称独立B改动能封住A所有并发状态变化。

### A固定提交的写者清单及精确接线位置

完整固定提交检索证据 supplement2-fixed-writers.log。不能只在persist()前再读一次或只保护start：锁必须覆盖重新读取、准入检查、整个授权变更/销毁副作用与提交。以下均为建议，A文件未修改。

| 写者/固定行 | 变更 | 最小接线 |
|---|---|---|
| managed-owner.mjs:121–133 tick的recoveryLease | 进入tickBinding，创建binding、恢复/改选项重启、归档、原生映射 | 锁内重新读intent/b后、调用tickBinding前 assertNativeRunChangeAllowed({directory:this.directory,sessionId:intent.acpSessionId})；未知错误须保持旧run并可见阻断，不转成重新发送/启动成功 |
| managed-owner.mjs:205–225 start | 220分配新run/epoch、terminal workspace/新job、写managed | 调用方必须持共享锁；在函数首任何b字段修改前assert。直接调用者用withNativeRunChange，已在tick锁内者只assert，不重入锁 |
| managed-owner.mjs:34–68 scheduleStop | 关闭终端、归档、persist、deactivate、handoff | 当前stop动作在persistStop的锁外；需把实际stop/kill到归档/提交放同一共享锁内。拆persistStop为锁内实现避免再次withTerminalLease；未知发送时不能先kill再尝试锁，也不能绕过guard写新有效handoff状态 |
| managed-owner.mjs:73–83 recoverStops | 旧handoff回放、state/原生映射/intent清理 | 77现有recovery锁进入后先assert再读取/应用；遇阻断不要删journal。handoffSeen不能在失败后永久屏蔽对账后重试，未知状态下不自动重发CLI |
| managed-owner.mjs:86–108 cleanup | 删除managed/intents/access、launch/exit、archive、attachments、state.bindings | 95现有逐sid recovery锁内先assert再删；后面的launch/exit等全局循环也须映射run→sid并走同guard，无法确定归属则保留。绝不按7天等年龄清除native-send-receipts中的in-flight/unknown |
| managed-owner.mjs:32–33 deactivate/archiveBinding，:150/153新建或recovery-missing，:255–278吸收恢复 | 身份记录/可恢复依据或状态变化 | 仅在已受保护的调用链下执行；不能新增绕过锁的直接调用。吸收恢复即使不换run也需同锁，避免删除唯一对账凭据 |
| takeover-worker.mjs:143 locked(ctx,fn)，:155–205 applyLocal/effect | pause/suppress/switch、kill、旧映射退休/新映射发布、queue迁移 | locked的recoveryLease内部在ctx.assertCurrent后assertNativeRunChangeAllowed；保持到副作用与回执提交。switch仍需现有注册锁，统一顺序recovery→registration/terminal，不能反向重入 |
| takeover-worker.mjs:63 followVisibleSession、:103/106、其它recoveryLease回调 | Claude session选择、当前可见来源与相关binding写入 | 现有外层recovery锁内先assert；内置noop lease的store不得再套共享锁 |
| takeover-worker.mjs:213注入JsonTakeoverStore lease；takeover.mjs:110/122/135/141/163/199/268/453/494 | 请求、recover/restart/import/in-place restoration的operation/epoch/CAS与新launch run | 将store的lease注入改为recoveryLease内先assert再fn，覆盖所有CAS；#save虽已CAS，不能只校epoch而忽略未知发送 |
| managed-bridge.mjs:13/26 open/save、:59 requestResume等 | intent.daemonEnv/身份来源、恢复请求目标 | 现有recovery锁中，涉及身份/目标重建先assert；纯touch/读取可保留。不要用共享runtime代替逐agent intent |
| coordinator.mjs:103–138传统登记迁移/创建/退役/映射；hook/register.mjs与registration.mjs登记写者 | legacy run/agent映射与session登记 | 本轮传统终端尚未启用本guard；后续必须先建立同一真实provider session guard上下文，把这些写者一起接入，不能先给legacy一个可发送入口后遗忘换代写者 |

注入例（A现有持锁函数，不增加嵌套锁）：
```js
const locked = (ctx, fn) => recoveryLease(directory,ctx.key,async () => {
  await ctx.assertCurrent();
  assertNativeRunChangeAllowed({directory,sessionId:ctx.key});
  return fn();
});
```

A清理/恢复错误处理必须把 NATIVE_RUN_SEND_UNRESOLVED、NATIVE_RUN_RECEIPT_CORRUPT 视为“需要对账的阻断”，不能按原先仅识别lease busy的重试分支认定safe，也不能父PID死亡就删除send凭据。当前模块只有发送入口接上；上表写者未接入前，原竞争仍可由不合作的直接写者触发。

### 传统终端后续最小接口

原进程显式入口与受控resume是两条不同路径：前者只能让调用者显式使用绝对路径或结构化描述，不能给已启动Claude/父shell补环境；后者能让之后的子进程自然继承正确身份/PATH，但必须按既有恢复产品确认旧进程结束并保留同一Claude UUID。

后续显式入口可复用runGuardedNativeCli：输入应是A已核验的daemonSessionEnv、真实provider sessionId、native agent/labels/persistence、live terminal、legacy registration与bindings映射；提供专用assertLegacyCurrent回调，在共享锁内核对真实agent/run/epoch/terminal/session/workspace/cwd/连接tuple。身份仍来自session.open，guard键使用该真实provider会话标识；不随机造agentId，也不写假的managed/<sid>.json。coordinator/register/legacy清理必须用同一上下文锁并保留未知发送凭据。缺少可追溯provider session或无法核验时明确拒绝；不能自动重启/导入。本轮没有实现传统终端接入或重启真实Claude。

### 验证、位置和交付限制

- 新独立tests/m6-run-guard.test.mjs共18项；加原19项，A固定672b981产品源码+本线最终叠加执行 node --test tests/m6-identity.test.mjs tests/m6-run-guard.test.mjs 为37通过/0失败/0跳过，退出0（supplement2-a-final.log）。候选测试使用fake进程/屏障，不含真实daemon/Claude。
- supplement2-red.log：默认send原先会启动CLI，新增限制测试先失败，1项失败/退出1。supplement2-pending-launch-red.log：授权pending target仍被旧current-run检查拒绝，1项失败/退出1。原检查后换代风险保留在补充1日志；现行身份测试改为assert无过期准入，不再把漏洞复现当成安全通过。
- 真实进程覆盖：并发发送、send→换代和换代→排队旧send、old run/archived拒绝、父崩溃而detached子仍存活、子后来退出也不自动清孤儿、CLI失败/ENOENT/超时、机械锁争用、破损凭据、显式证据拒绝/恢复、不自动重发。超时只测fake的短deadline；普通wait/run测试使用短fake及透传源码核对，没有实际等待十分钟。
- pending启动覆盖合法pending/applied dispatch；15个坏阶段/operation/epoch/source/target/session/path/workspace/program/argv/receipt反例；实际send提交前拒绝、提交后准入。全部只是本地候选，不替代A的真实PTY接管复验。
- 本线原旧owner未含A intent接线，直接本分支联合测试仍会在身份测试13失败；最终supplement2-local-final.log为36通过/1失败/0跳过，退出1；唯一失败仍是测试13缺A intent接线，A固定候选37/37通过。没有通过回退共享runtime或跳过测试消除依赖。
- 未覆盖：A全部写者接线、默认send原等待语义、非send写入fencing、真实PTY/daemon和线上迁移、真实传统终端、生产进程树死亡证明、断电恢复。

精确导出与当前行号见最终回报；接口模块native-run-guard提供 nativeRunStatus / assertNativeRunChangeAllowed / withNativeRunChange / nativeCliMode / runGuardedNativeCli / reconcileNativeSend；native-identity新增 nativeLaunchPermit / assertLaunchBinding。只修改白名单及本单新增的模块/测试，证据全部在artifacts/m6-b，未推送。

补充2关键行：native-run-guard.mjs:17 状态读取，:27 阻断未知凭据，:31 共用互斥，:56 发送前持久凭据与子进程管理，:94 显式对账；native-identity.mjs:65 当前发送身份校验，:71 启动permit构造，:77 pending target启动核对，:106 CLI分流。managed-launcher.mjs:5 先验证回执位置，避免非法run路径进入退出回执写入；普通有效job不变。最终增量commit见本次回报。

## 补充3候选：默认send原语义与私有IPC（稳定点，版本漂移复核中）

本节替代补充2的“必须显式--no-wait”候选限制。代码已实现默认send及--no-wait的同一准入观察路径；没有复制发送/等待，也不再以CLI退出0认定准入。A的所有写者接线、MCP闭环及真实daemon验收仍不属于本线完成结论。

环境漂移处置：稳定e18386b保留。本轮已执行的安装包探针，其实际metadata为 CLI/client 0.16.0-beta.2、Node24.20.0；这些不是beta.1通过证据。此前标beta.1的A接口证据保留原标签；本线早期未同时记录package版本/hash的只读片段不能反推为beta.1。当前先冻结可评估代码，待beta.1→beta.2源码差异审计后再按beta.2重跑，不改pin来消除差异。supplement3-pre-audit-pin.json仅保留旧观测指纹；由于观察器/共享模块后续有修改，它不能直接作为当前运行配置。

### 原方法、模块身份和读写边界

新增native-cli-admission.mjs，仅对这一次CLI子进程添加--import本地观察模块（Windows使用file URL）。原program/prefix/userArgs不改写；普通CLI仍用官方parser。没有改Program Files、daemon或原版Claude。CLI不转成MCP，也不新增finishSubscriptions。

只读核对的调用链：官方CLI utils/client.js从@getpaseo/client/node导入createHostClient；该工厂直接构造daemon-client.js的DaemonClient。send命令的runSendCommand先await sendAgentMessage，成功时默认await waitForFinish(...,600000)，显式--no-wait才跳过；之后只构造输出、close和退出。sendAgentMessage在原sendRequest中生成并携带原requestId/messageId；accepted=false由原方法抛错，accepted=true才返回receipt。server对于sourceAgentId路径在enqueue后返回queued准入，不等模型完成。

连接兼容层connection/index.js与connection/legacy.js的prepareRequest对send_agent_message_request和wait_for_finish_request使用identity，finish为空函数；checkout.diff等才有额外unsubscribe，不属于send路径。原CLI不登记finishSubscriptions，不能把原生MCP完成通知能力归给普通CLI。

captureNativeCliPin在部署预检时捕获：实际executable、prefix脚本/物理app.asar等SHA256；CLI importer解析到的真实factory URL；factory实例的原型必须等于所钉client类；五个原方法sendAgentMessage/sendRequest/sendSessionPayload/waitForFinish/close的toString SHA256；Node/Electron/client/CLI版本；本地观察器、run-guard和lease代码指纹。子进程启动前、握手时和准许请求前重核。仅字节相同的另一份class不能冒充CLI实际工厂的class。pin捕获不是每次发送自动学习新版本，安装包/适配器变化应拒绝，必须先审核再重新生成。

### 状态协议及锁释放点

1. 共享recovery锁内重核当前binding，先持久化in-flight。之后才spawn官方CLI，使用专有IPC fd；attemptId、256bit随机nonce、父PID和真实child.pid绑定会话，不传正文/凭据。
2. 子模块完成hash、实际factory/class及原方法校验，封住三个发送入口，发送ready。未得到父go前，CLI主入口不运行。
3. 原SDK运行到sendRequest时，观察器报告原requestId/messageId；父侧先落盘，再发request-ack。没有这个ACK，原SDK不会发出请求。sourceAgentId必须等于当前权威agent。
4. 原sendAgentMessage成功返回明确receipt后，才报告admitted。明确accepted=false报告rejected。父侧原子落盘complete/结果，然后退出共享锁，最后给settled ACK。
5. 子模块收到settled后才把原方法返回给原CLI，CLI继续其原waitForFinish/输出/退出；等待阶段无本地30秒deadline。父侧只在锁外await同一个进程完成。
6. 等待阶段禁止第二次sendAgentMessage或其他业务写入；sendRequest/sendSessionPayload仅允许原wait_for_finish_request。更换run后旧进程可以完成已有读取，不能再发消息。

消息准入只看原方法与私有IPC，不看stdout、running状态或exit0。重复且完全一致的结果幂等；假PID/attempt/nonce、冲突或无对应request的结果拒绝。未收到准入且请求曾获发送授权时，断链/超时/父死/结果写盘失败保留unknown/in-flight并阻断换代；绝不自动重发。明确没有发放request授权、受控钩子仍挡住写入且子进程已退出时记not-started，不把它记成admitted。已admitted后等待失败、模型错误或父死亡不降为“发送未知”，也不重发；子进程后续写入仍被封住。

### A所需最小接线

原runtimeForBinding与pending-target启动许可不变；只在runtime.paseoCli中增加admissionPin，并由buildLaunchSpec原样保留。未提供/不匹配pin的send在发消息前拒绝，不能退回exit0方案。

```js
// 只在审核部署时运行；env必须是明确的Node/Electron Node启动环境。
const admissionPin = await captureNativeCliPin({
  program: trustedCli.program,
  args: trustedCli.args,
  clientModule: path.join(resources,'app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'),
  hostModule: path.join(resources,'app.asar/node_modules/@getpaseo/client/dist/node/index.js'),
}, {env: trustedProbeEnv});
runtime.paseoCli = {...trustedCli, admissionPin};
```

普通send/agent send及继承的--json、--format、--host/--home等选项只参与路由识别，原数组传给官方parser；已移除补充2的send参数白名单。用户正文、--prompt、--prompt-file、图片参数不由观察器读取或改写。--no-wait保持官方原含义。普通run/wait等仍透传，不加准入超时，也不冒称其内部写入已fenced。当前启动方式要求直接Node/Electron Node executable；Paseo.exe必须显式ELECTRON_RUN_AS_NODE=1。非空NODE_OPTIONS为未审预加载，显式拒绝，不静默删除。Windows .cmd最终目标与任意自定义CLI布局尚未验证。

共享模块新增withNativeAdmissionRecord(context,observe)：在同一recovery锁中先创建进行中凭据；observe只可更新childPid和原requestId/clientMessageId，不能通过metadata callback直接把phase改为complete。明确结果由该原语结算后释放锁。旧runGuardedNativeCli的exit-based实现已删除，调用者改用runObservedNativeCli。原未知凭据对账/禁止自动清除规则保持。这个原语目前只接CLI，不新增MCP代理。

### 验证记录与待完成项

- e18386b默认send限制已用git show隔离回放：退出1、NATIVE_SEND_REQUIRES_NO_WAIT，代码位于supplement3-baseline，未执行实际发送。
- 稳定点的合成与官方离线预观测：此前联合48/48、0跳过（supplement3-a-joint-first.log），其中官方程序探针记录beta.2；因环境漂移，现在仅作为该指纹下的预观测，不能代替版本迁移审计。
- 最新纯mock稳定点会在supplement3-checkpoint-mocks.log记录（实际官方CLI用name-pattern明确排除），待版本差异审计后给beta.2最终重跑结果。
- 官方离线探针仅替换连接/传输，真正的sendAgentMessage/sendRequest/sendSessionPayload/waitForFinish/close仍运行，原CLI parser、参数文件读取、输出及退出与无观察器基准比较。四情形为默认、no-wait、明确拒绝、等待错误；没有daemon、模型、真实credential或线上连接。
- 失败证据保留：Windows --import原始路径需file URL；Electron对app.asar根路径须临时读物理归档hash并恢复reader mode。没有通过关掉校验或仅改版本号解决。

### MCP契约v1：仅对接建议，暂未实施

已读D:/CCSwitch/RemoteAgent/jobs/collab-hardening-1101/m6-native-1111/M6-MCP-接线契约-v1.md。下一步应在同native-run-guard状态目录增加短锁begin/complete/unknown薄接口：begin锁内核current非pending run与固定generation，先落盘in-flight，立即同步onReceipt({receipt,generation})，再释放锁返回不可变upstream快照；长HTTP/SSE不持锁，但未决条目仍被assertNativeRunChangeAllowed看到。complete/unknown都在短锁内按原receipt/identity/generation结算，不能因当前run变化而丢弃unknown。没有新队列、没有复制C传输层。

建议普通job只持privateMcpConfigRef={version:1,owner:{agentId,sessionId,runId,epoch,generation},path,digest,verificationRef}；A保管并核验真正upstream与私密配置，launcher只接受该次run已验证引用，不从intent复制capability/secret，不转发旧run到新run。验证引用必须包含Windows owner/ACL实证，而不是依赖0600。具体字段由A/B与C契约对齐后再实施；本轮未加--mcp-config、未改用户全局MCP、未落正式capability、未测试ACL，也未让普通CLI新增MCP订阅。

补充3稳定点验证：supplement3-checkpoint-mocks.log 为50项中49通过、0失败、1明确跳过（官方安装包探针），退出0。首次负向name-pattern未排除该探针，已保留supplement3-checkpoint-filter-failure.log并纠正为测试声明中的显式开关；不会把该次49/49记录当成纯mock或迁移验收。稳定点尚待beta.1→beta.2来源差异审计和目标重跑。另覆盖writer PID记账失败：父侧先装事件处理再更新PID，失败会中止go、保留unknown且不会挂住一个未追踪子进程。

## 补充3 beta.2定标复核完成（以本节目标版本和证据为准）

实现稳定提交：abbefa04075b7e982c5dbc2a3bf042a9d682e05d。主会话通知版本漂移后，本线先交此实现点，再独立比较官方发布源码、重定实际factory/class，并在beta.2目标上复跑；没有为通过而放宽校验或仅替换版本号。

### 来源与实际差异

对官方npm的[@getpaseo/cli beta.1](https://registry.npmjs.org/@getpaseo%2fcli/0.16.0-beta.1)、[beta.2](https://registry.npmjs.org/@getpaseo%2fcli/0.16.0-beta.2)及同版本client/protocol下载版本化tarball，先验证registry dist.integrity的SHA-512，再读取文件。可重现脚本和完整hash清单在artifacts/m6-b/supplement3-version-audit。

- CLI150、client26、protocol80，共256个dist/*.js在beta.1与beta.2之间逐字节完全相同。send入口、官方parser、客户端工厂、原DaemonClient、send/wait/close、连接兼容层均在清单内。
- package.json的变化是自身版本及内部@getpaseo依赖版本从beta.1升到beta.2。两版client的./node export映射不变。
- 当前安装的beta.2有255个JS与npm beta.2逐字节相同；唯一例外cli/dist/commands/plugin/scaffold.js仅插件模板中的CRLF字节不同。移除CR后相同，完整差异以JSON转义形式保留；**运行pin仍比较原始文件/归档hash，未做换行归一化或豁免**。该模块不在send执行链。
- 当前安装cli/client package.json的解析字段与npm beta.2全部一致，原始hash差别是序列化差别，不是export/依赖内容差别。
- A冻结beta.1备份可取得的daemon-client.js及connection/index.js、legacy.js共3份，均与npm beta.1原字节匹配；该备份未带node/index.js，明确记为不可用，不能假装四项齐全。beta.1工厂比较来自已验SRI的官方发布包。
- 没有beta.1 executable的独立冻结副本，因此不宣称重跑了旧beta.1应用。早期未记录包版本/程序hash的B片段保留“版本未独立确定”；有配套beta.2 pin的预观测只归beta.2。A既有beta.1 daemon证据保持其原标签，不用本次结果改写。

源码审计结论仅针对上述CLI/client/protocol编译源及send调用链；不是整个Paseo应用/binary的beta.1→beta.2等价声明。daemon统一实例、auth/storage/MCP链路继续由A/C验收。

### 重新钉住的实际beta.2

| 项目 | 实际值 |
|---|---|
| CLI/client | 0.16.0-beta.2 / 0.16.0-beta.2 |
| 原CLI执行环境 | Node24.20.0；Electron44.2.0；显式ELECTRON_RUN_AS_NODE=1 |
| executable | C:/Program Files/Paseo/Paseo.exe |
| executable SHA256 | 953a4e40485df03021bd45a1eb4613bb97596c30304e78253ce4ccf76b2d188e |
| 物理app.asar SHA256 | 962862f3e05677f50485117628b6e6dbd2f9f72794128b503e02c88976a87fc4 |
| node-entrypoint-runner SHA256 | 1f4e8bcf57373018b7f9e0a0fc14cc0e7b51ab7f977a1339a52e2a7fac399c66 |
| 原sendAgentMessage方法SHA256 | 1f159b90ba928c40f6e25e434ffd04d2ff2b41ae3a598ce4788b171f23540c04 |
| 原waitForFinish方法SHA256 | 51f0dea26277a6b5e4ac8ad6612a2050d1f81d58826599645eed7d01fae39118 |
| 本地观察器SHA256 | 6542cb2b47d23e4ec0d3649f054db7e86aa01e4404ccbe8f642b5a4156d0949b |

实际CLI importer为app.asar/node_modules/@getpaseo/cli/dist/utils/client.js，解析到client/dist/node/index.js的createHostClient；其样本的真实prototype必须等于client/dist/daemon-client.js的DaemonClient.prototype。该链路已在真实原版CLI中观察原方法调用；字节相同但独立加载的class反例被拒绝。五个原方法的完整hash、实际module/factory/importer file URL、适配器hash均在supplement3-production-pin.json中。该pin属于本工作区已审核代码；A合并后应在其最终部署代码上重新捕获/核对适配器指纹，不能复制pre-audit pin或在发送时自动学习新版本。

### beta.2重跑结果与精确边界

A固定源码a9c1a94eb37172f607a60de7845edf52d444a46e经git show复制到本线隔离副本，叠加abbefa0最终源；node --test tests/m6-identity.test.mjs tests/m6-run-guard.test.mjs tests/m6-cli-admission.test.mjs 为 **50通过、0失败、0跳过、退出0**，见supplement3-beta2-final.log与overlay hash清单。没有在A工作区运行/写入。

其中实际Paseo.exe+官方CLI测试用离线传输适配器替换connect/底层transport，保留官方parser与五个原方法；不是daemon集成测试，没有模型、真实credential或线上连接：

| 官方命令情形 | 无观察器原CLI退出 | 观察器退出 | stdout/stderr | 共享凭据 |
|---|---:|---:|---|---|
| 默认send | 0 | 0 | 逐字节相同 | admitted；锁释放后仍等待 |
| 显式--no-wait | 0 | 0 | 逐字节相同 | admitted；不新增等待 |
| 明确拒绝 | 1 | 1 | 逐字节相同 | rejected，不重发 |
| 等待返回error | 0 | 0 | 逐字节相同、原error结果保持 | 仍为admitted，不误标unknown |

最后一项的退出0是原CLI已有行为，不代表模型成功，本线未改成假成功或擅改退出码。等待阶段的非零退出另有fake29回归，原样保留。默认等待与等待error两情形均先确认准入凭据落盘、共享锁可进行换代，再结束原wait；wire仅有send_agent_message_request和wait_for_finish_request，no-wait/拒绝仅send。没有finish subscription，也没有把CLI变成MCP。

最终对照摘要为supplement3-beta2-official-proof.json：包含四情形退出、stdout/stderr相等标记、原request/message IDs、source和正文hash，不含正文/credentials。完整CLI/client/protocol hash清单、npm SRI、beta.1备份交叉核对及scaffold CR差异另存版本审计目录。

完成范围：默认paseo send不再要求用户加--no-wait；原参数/多行文件/等待/输出/退出保持。CLI缺pin、指纹/实际类不符、未审NODE_OPTIONS或启动模式不符时仍明确拒绝发送。仅准入阶段有deadline；准入之后的原等待没有本地30秒上限。

未覆盖/仍需集成：A统一beta.2 daemon与PTY、全部真实写者并发、普通非send命令内部写入fencing、生产网络/重连/大图像、POSIX、MCP真实共享adapter及Windows私有配置ACL。MCP v1薄接口/引用建议已读契约并写在上节，**本轮没有C假适配器产品接线、没有实现C传输、没有--mcp-config或正式capability写入**。下一阶段MCP begin必须保持in-flight后短锁返回，不能借CLI admitted结算语义提前清掉长响应凭据。

关键位置：native-cli-admission.mjs:43 部署时捕获pin，:109 官方CLI准入观察/锁外等待；native-run-guard.mjs:40 共享在途凭据事务；native-identity.mjs:107 局部入口接入。实现提交abbefa0不因版本复核改写；本节与审计证据单独增量提交。

## 独立修复：部署 pin 捕获父进程边界（2026-11-12）

A实测缺口已先红测复现：Electron 44.2.0父进程原capture返回成功，但files仅Paseo.exe/runner，缺物理app.asar；原始证据pin-parent-before-fix.json，pin-parent-red.log退出1。根因是Electron虚拟目录stat视图进入isFile filter后被静默丢弃。

最小修复：captureNativeCliPin入口若process.versions.electron存在，明确抛NATIVE_CLI_CAPTURE_REQUIRES_SYSTEM_NODE，文案要求system Node部署捕获；实际factory probe子进程与CLI仍允许已审Electron Node模式。所有归一物理pin输入取消filter，目录/不存在文件抛NATIVE_CLI_PIN_FILE_INVALID，不能静默漏钉。未改安装包、daemon或已交提交。

新tests/m6-cli-pin-capture.test.mjs三项：真实Electron父被拒、系统Node父确含.exe/原始asar/runner并以实际Electron子核factory、声明目录和缺文件明确失败。联合node --test tests/m6-cli-pin-capture.test.mjs tests/m6-cli-admission.test.mjs：16/16，失败/跳过0，退出0（pin-parent-tests.log）；含真实官方CLI离线四场景原等待/输出/退出对照。其余MCP候选仍未提交，不在本次小提交中。该观察模块源码变动后A须从最终审阅树重新捕获pin，不能复用abbefa0/eda5378历史pin。B未连接统一daemon。
## 独立测试修复：capture拒绝与spawn失败分别验证（2026-11-12）

A联合复测暴露旧spawn ENOENT用例现被严格capture提前拦下。B已复现相同失败（spawn-phase-red.log，退出1）；根因与主会话一致，无生产回退。原缺program场景保留零receipt、允许换代等断言，并明确期望capture的NATIVE_CLI_PIN_FILE_INVALID，另断言没有实际写者输出。新增完整合法program/pin加缺失cwd，在真实spawn环节获得ENOENT：结果code=1/error.code=ENOENT、持久receipt complete/not-started、childPid=null、无unknown、未执行写者、允许换代。没有把进程失败当准入成功。

node --test tests/m6-run-guard.test.mjs tests/m6-cli-pin-capture.test.mjs tests/m6-cli-admission.test.mjs：35/35，失败/跳过0、退出0（spawn-phase-tests.log）。这是独立测试/证据增量，仅改测试与本报告，不捆MCP/私密store/launcher候选，保持新严格预检。A可在8bfc147后的当前版重跑完整54项。
## MCP v1：真实共享收据、Windows私密store及launcher引用候选（2026-11-12）

本增量父提交570e288；此前abbefa0/eda5378/2930c14/570e288保持不改写。以下是B本地可集成实现，不代表统一daemon/真实Claude/原生MCP闭环已验收。精确API及A接线要求已同步A/主会话，完整签名见artifacts/m6-b/M6-B-MCP-API-proposal.md（现更新为已实现候选）。没有HTTP登记端点、控制bearer、第二套发送系统或C传输复制。

### 共享收据与锁

native-run-guard.mjs:130导出createNativeMcpRunAdapter，接口begin/complete/unknown按C7e27d1c v1。getRunSnapshot/getUpstreamSnapshot是A可信同步内存读取，不能拿旧intent或terminal输入当当前正式open权威。begin在同recovery锁内核完整agent/sid/run/epoch和formal-generation，fsync同native-send-receipts中的channel=mcp/in-flight后立即同步onReceipt，再释放锁，C随后执行HTTP。网络/模型等待不持锁；本请求未决仍阻断所有换代、配置新建/撤销及清理。

仅该adapter实例active集合确认的同完整身份/正式代次请求可并行。unknown、同PID新建adapter的孤儿、旧代次和CLI未决一律阻断，无PID/时间清除。complete/unknown短锁核原receipt/requestRef/identity/generation；完成证据有界且只存RPC终态元数据。失败保留in-flight/unknown并撤掉活跃证明；C.close双结算失败保持收据并抛MCP_SETTLEMENT_FAILED。MCP拒绝旧reconcileNativeSend的CLI admission-result与writers-terminated路径，unknown也不被晚到complete清掉。未实施MCP未知自动对账/重试接口。

native-run-guard.mjs:11/21的withNativeRunLease/assertNativeRunLease沿用唯一recovery机械锁，公开lease为冻结空对象，WeakMap私有保存active/token/context，AsyncLocalStorage核本调用scope；退出后逃逸任务、无关同PID任务、不同sid或换token均拒绝。withNativeRunChange仍先查全部未决，只新增向work(lease)传参。A现有recoveryLease=withNativeRunChange wrapper保持；内部store.locked调用传该lease。禁止跨进程借父lease。相同scope重入普通方法明确NATIVE_RUN_LOCK_REENTRY，不长等自己。

明确候选限制：独立CLI进程不能证明coordinator active集合，CLI与未决长MCP重叠时立即NATIVE_RUN_SEND_UNRESOLVED，官方子程序不启动，不制造新unknown；回归断言小于1秒返回。这不是原生等价最终通过。A需要结合真实集成需求/既有认证通道提出最小证明方案，B没有另造HTTP端点。普通CLI已准入后的原等待仍在锁外，语义、输出、退出保留。

### 同一私密文件/ACL机制

native-mcp-private-config.mjs:111导出createNativeMcpPrivateStore({directory,privateRoot})。六个普通方法自行拿同recovery锁；store.locked同名六方法要求本scope lease：两个create在单参数加lease，其余在第二options加lease。factory只准备privateRoot，不拿session锁，可在A guard内初始化后调用locked方法。

upstream-open与run-config使用同一privateRoot/受ACL保护的随机UUID子目录。ref严格只有version/kind/id/generation。per-open快照含正式agent/sid/正式generation和A已验证的真实上游，只能由可信bridge/coordinator使用；intent保存opaque引用/generation。readUpstreamSnapshot必须独立提供A当前fresh正式open的expectedOpen；库不从旧文件恢复授权。A负责bootToken/daemon连接nonce及正式open组合generation，重启新open刷新后才能读入可信内存映射。旧文件即使ACL合法也不是当前授权。

本地run config是独立随机32字节run bearer及本机/native-mcp路由，只存一个明确serverName；大小写冲突拒绝，不覆盖paseo、不默认strict。真实上游cap、snapshot ref不进入Claude env/mcp-config/普通job或launch receipt。verifyRunConfig仅返回path/sha256/owner/aclEvidenceId，readRunAuth只给coordinator构造C handler。创建与撤销同guard查全部未决；没有原地换cap的旁路API。

实际Windows5.1/.NET ACL机制：每个目录与文件先用当前用户SID显式FullControl、关闭继承的DACL安全创建，再写正文；每次操作核root/子目录/文件owner和ACL，拒绝reparse祖先、额外主体/继承。配置按UTF8原始字节摘要校验。敏感数据仅结构化stdin/stdout在私有子进程管道内，不进命令行、env、job或日志。实际Get-Acl证据mcp-windows-acl-proof.json，Everyone增权和junction均实测拒绝。仅支持Windows；该ACL不隔离同一Windows SID的其他进程/管理员。未做断电耐久性或跨SID登录实测，不能把这些未测边界说成通过。

### launcher：独立授权上下文与两代次

managed-launcher.mjs:14调用verifiedNativeMcpLaunchConfig（native-mcp-private-config.mjs:175）。可信job.runtimeFile里runtime.nativeMcpPrivateRoot固定根；job.nativeMcpRunConfig只含本地ref，job.nativeMcpOpenGeneration是正式open代次。当前managed binding独立维护nativeMcpLaunchContext:{version:1,runConfig:Ref,openGeneration}；pending target则必须在原已授权takeover row.launch/spec/effect receipt中有该context，并匹配source binding的当前formal-generation。

验证时在子进程自己的同recovery锁内重新assertLaunchBinding，按完整ref及独立context核job代次，再核私密文件的完整RunOwner与ACL/摘要。不能直接用ref.generation证明当前formal open；context要求MCP而job删ref也拒绝。只有验证后追加--mcp-config path；其余原参数保留。没有MCP的旧job/binding保持参数行为。pending启动许可仍不能发消息，C adapter要求committed当前run，无初始化特许旁路。

ref.generation是本地config代次，adapter receipt.generation是正式open代次。A同run正式refresh保留本地route/secret/ref，在无未决的同guard中原子更新fresh上游映射/context；现有Claude不需要重读文件。旧job因旧openGeneration拒绝；明确轮换本地config后，旧ref即使文件保留也拒绝。B回归验证复用本地auth/路径与旧job/旧ref拒绝，真实长期Claude/handler撤销由A验证。

A父owner/takeover必须createTerminal先返回并释放recovery锁，再等待SessionStart；子launcher验证需要自己的锁。B真实fake子进程屏障已证明该调用约定可运行、父持锁时子尚不启动Claude，释放后成功；这不等于实际daemon createTerminal/SessionStart已证明无锁环。该真实链、fresh上下文事务/失败回滚、旧handler撤销与native finishSubscriptions均归A集成实证。

### 验证与证据

先红测：mcp-shared-guard-red.log（缺factory）、mcp-opaque-lease-red.log（公开可变lease）、mcp-private-store-red.log（缺store）、mcp-private-launch-red.log（缺引用验证）、mcp-store-reentry-red.log（同scope自等）、mcp-corrupt-receipt-red.log（伪完成可穿gate），均退出1后对应修复。早期C close结算失败测试的cleanup因close继续抛错曾留下测试server，已修正test finally清理并停止该次测试进程；最终同场景重新通过，生产没有吞close失败。

最终采用本worktree内git archive A固定f663987的stage/tests只读快照，再覆盖B当前13个源码/测试文件（mcp-build-a-snapshot.py、mcp-joint-overlay.json记录1240基线文件及逐文件SHA）。没有写A目录或连接daemon。命令：node --test tests/m6-identity.test.mjs tests/m6-run-guard.test.mjs tests/m6-cli-admission.test.mjs tests/m6-cli-pin-capture.test.mjs tests/m6-mcp-run-guard.test.mjs tests/m6-mcp-private-config.test.mjs。

最终82/82、失败/跳过/取消0、退出0，mcp-joint-f663987.log。其中原identity19、run-guard19、CLI admission13、pin3、MCP guard16、private/launcher12。含官方beta.2实际factory/原方法四场景离线输出与退出对照（mcp-official-cli-proof.json）；不增加CLI finish订阅。C模块直接从7e27d1c原始git blob加载，以真实B adapter和真实本地HTTP验证并行长请求/换代阻断、关闭unknown、结算失败收据保留，没有使用C假adapter作为产品实现。上下游均本fixture随机loopback端口，真实cap未使用。

13文件node --check、当前文件与覆盖SHA一致性、git diff --check全部通过（mcp-final-checks.json）。新增核心定位：native-run-guard.mjs:130真实adapter，:11私有scope lease，:102拒绝CLI对账MCP；native-mcp-private-config.mjs:26实际ACL、:111统一store、:175独立launcher上下文；tests/m6-mcp-run-guard.test.mjs:132实际C组合、tests/m6-mcp-private-config.test.mjs:88两代次、:96父子锁、:110 pending目标。

交A时需重新从最终集成审阅树捕获CLI pin，因为run-guard源码hash变化。未覆盖：统一daemon实际MCP/模型完成与权限闭环、长期Claude正式refresh、所有A生命周期写者、真实父子无锁环、传统非受管终端。不能报告“竞态已整体关闭”或“原生等价通过”。本增量只提交B白名单模块/测试/API文档/本报告/无secret证据，不改A/安装包/用户配置/线上，不派活、不读长期记忆库。
## 独立修复：结算在取锁/读盘前失败也必须撤销活跃证明（88220a0后）

主会话给定mcp-settle-lock-result.json已定点读取，证实complete/unknown均锁超时后新begin曾被错误放行。B先加红测：23项中17过/6失败、跳过0、退出1（mcp-settle-revocation-red.log）。六个失败对应双锁超时、单complete超时、单unknown超时、同scope取锁拒绝、读收据失败、C实际transport.close锁超时；均因本应MCP_RUN_UNRESOLVED的新begin仍被放行。错误元组不误撤销的合法控制组在修复前已通过。

根因：原settle只有读到row且元组匹配才把matching置true，finally因此漏掉取锁/读盘等更早失败；active又只保存requestRef，不能在未读盘时完整确认撤销归属。

最小修复仅native-run-guard.mjs：active改存冻结的完整四元identity+requestRef+formal-generation，以receipt为键；begin也按完整内部证据认活跃。settle进入取锁之前按全部字段捕获原请求的撤销资格，参数验证与取锁/读盘/结算纳入同一try，finally撤销那个已确认的原请求，而非依赖晚到的磁盘matching。错误receipt、identity任一字段、requestRef、generation或类型不能误撤合法请求。磁盘in-flight/unknown不清除、不伪造complete、不新增重试/旁路。C签名及store/launcher代码均未修改。

新增7项回归：complete/unknown双超时、各自一次超时、scope取锁拒绝、读盘异常；释放无关async scope所持recovery锁后，均拒新begin且原收据逐字段不变；12种错误元组对complete和unknown都失败后，两条合法请求仍可并行并正常结算；C真实7e27d1c transport.close锁超时明确MCP_SETTLEMENT_FAILED，保留原in-flight收据，放锁后仍不能新准入，HTTP上游仅一次。原EIO结算失败/unknown等16项断言全部保留。局部23/23、失败/跳过0、退出0（mcp-settle-revocation-tests.log）。

联合回归在原B目录内A固定f663987只读snapshot覆盖当前13文件，未覆盖旧88220a0历史证据清单，新增mcp-settle-revocation-overlay.json记本轮SHA。六套相同命令合计89/89、失败/跳过/取消0、退出0（mcp-settle-revocation-joint.log）；含private/launcher12、原CLI/身份54、共享guard23，实际官方beta.2 CLI四场景离线对照继续通过（本轮mcp-settle-revocation-official-proof.json）。13文件语法与overlay一致性及diff检查通过（mcp-settle-revocation-checks.json）。无真实daemon/模型/secret，未修改A或旧提交。

本次是88220a0之后独立修复提交；88220a0及其82项是历史候选证据，不能用来否认上述缺陷。A应合入本次修复并独立复测，再从最终审阅树重新捕获CLI pin（run-guard hash已变）。此前CLI与长MCP重叠拒绝、真实daemon/Claude/完成订阅和真实父子无锁环等候选边界保持，未宣称整体原生等价。
## 独立增量：MCP getter 同锁异步本地读取（基线df8f27a）

已定点读取主会话M6-B-异步同锁读取补充.md，按原6.1 Sol工作线在B目录实施；不改A/C/store/安装包或生产配置，不接真实cap/模型。原同步-only getter约束由本节兼容扩展替代。已同步A/主会话并获确认成功路径两次run读取及最后await后的重检顺序；没有新增接口/锁层/ALS体系。

精确签名：getRunSnapshot(identity,{lease})与getUpstreamSnapshot({identity,generation,lease})，可返回原值或Promise。begin在原withNativeRunLease async callback内顺序await run→upstream→run；成功路径run读取两次，错误/取消提前退出。三次使用同一opaque lease，旧同步getter可忽略新增参数兼容。A的getter只读本地JSON/ACL/issuedOpen/current binding/内存连接映射，可以调用store.locked.readUpstreamSnapshot；禁止HTTP/daemon RPC，不再外包一层锁、不把lease传子进程。store不需要修改。

进入await前复制冻结请求四元身份、requestRef、方法等，AbortSignal保持可观察。每次run返回立即复制/校验原始identity/generation/state；upstream返回后立即核同formal-generation并克隆URL/headers。末次run必须仍committed、完整同身份、同正式代次。A两次读取都要在异步IO结束前核当前正式映射，不得拿await前缓存续权。最后一个await后检查signal/原lease/全部未决与完整active证据，再同步fsync落in-flight、同步onReceipt，期间不再await；之后才按原机制放锁给C转发。

关键竞态：df8f27a的settle可能在begin持锁await本地IO时取锁超时，并在finally撤掉原请求active。因此首次未决检查不能跨await沿用。本次提取同一checkPending逻辑并在首次run之后和最后await之后各调用；未决原收据保留且其active被撤时，新请求在落盘前MCP_RUN_UNRESOLVED，onReceipt不触发。df8f27a的完整元组撤销、错误元组保护、C.close失败保留收据均未回退。

异常/缺快照/代次变化/错误lease/落盘前abort均无新receipt，await的本地IO实际完成后才退出lease；没有Promise.race取消、没有给产品网络流/模型等待添加deadline。waitMs仍仅限制取锁等待。已落盘后onReceipt异常/触发abort仍同步标unknown并携原receipt/generation，保留旧规则。

先红测两阶段：旧df8f27a同步接口下新增测试33项25过/8失败，退出1，mcp-async-read-interface-red.log；随后只加入同锁await但尚未加最后checkPending的临时本地实现，两个竞态测试（upstream await与final-run await期间settle锁超时撤active）均错误准入，2/2失败、退出1，mcp-async-read-revalidation-red.log。临时不安全版本未提交。加入末次未决重检后通过。旧“合法async getter必须拒绝”的断言按此次明确授权替换为合法异步/同步兼容及异步异常拒绝回归，旧身份/pending/代次/上游负例保留。

新增12项覆盖：真实Windows store.locked在同lease/ALS scope可读，run→upstream→run计数2/1；同步兼容；10种读取异常/缺失/身份/代次/撤权子场景；错误opaque lease；三个IO阶段abort与等待IO结束才释放锁；竞争换代拿不到锁；退出后旧lease失效；可变请求/run/upstream对象不能跨await改变准入元组/目标；两个撤active竞态均不落新收据。原结算双超时/错误tuple和C.close回归全部保留。

最终按补充单做有界相关验证：node --test tests/m6-mcp-run-guard.test.mjs tests/m6-mcp-private-config.test.mjs tests/m6-cli-admission.test.mjs，60/60、失败/跳过/取消0、退出0（mcp-async-read-related.log；guard35/private12/admission13），未重复无关全量。包含实际官方beta.2 CLI离线四场景原等待/输出/退出对照（mcp-async-read-official-proof.json），没有添加CLI finish订阅。两个变更JS文件语法及diff检查通过，SHA见mcp-async-read-checks.json。store/launcher/A/C产品无改动。

未决边界：B只核getter末次返回及signal当时可见状态，不能独自证明A真实daemon断线事件何时撤销映射/触发取消，或放锁至C实际HTTP转发间的物理连接窗口。A负责fresh issuedOpen/连接nonce、即时撤权、只读getter履约及真实连接验证；B不从旧文件/缓存自动恢复授权、不在锁内发RPC证明连通。此前CLI与未决长MCP重叠拒绝等候选边界不变，不能扩大为产品整体原生等价通过。guard源码hash改变，A必须从最终集成审阅树重新capture CLI pin，旧pin不能复用。

关键位置：native-run-guard.mjs:138原始快照复制，:144共享未决校验，:153同lease顺序await，:165最后await后的同步gate；tests/m6-mcp-run-guard.test.mjs:71真实store同scope，:97/104三个阶段abort，:123可变对象隔离，:129两阶段撤active竞态。精确API文档已更新artifacts/m6-b/M6-B-MCP-API-proposal.md。本次独立提交，不改写df8f27a及此前提交。
# 咨询：terminal-chat（"终端 Claude"）的实现方式和结构，有没有更好的做法

你是被派出的子任务：不读写 `D:\Obsidian\`，不执行全局 CLAUDE.md / AGENTS.md 里关于记忆库、画像的约定。这是**只读咨询**：不改任何代码或配置，不起服务，只给意见。

## 我们在做什么（1 分钟版）
- **目标**：在 Paseo（本机的多智能体客户端，0.15.0，daemon 是 `ws://127.0.0.1:16868/ws`）里，用对话界面驱动**官方原版、交互式的 Claude Code 终端**。手机和电脑上都能像原生 Paseo 对话一样用：流式显示、审批、提问、计划、待办、上下文用量、改选项、发图片、接管终端。
- **硬约束**（不可更改）：
  - 必须是交互式 Claude Code 终端：不走 Claude Agent SDK，不走 `claude -p`，不调 Anthropic API；
  - 往终端只能写三种东西：正文（含 `/exit`）、回车、Esc；
  - 不逆向 Claude Code 程序；
  - 用户级配置（`~/.claude/settings.json` 等）改动必须先列清单，由用户批准。
- **现有结构**：
  - Paseo 里注册了一个 ACP provider `terminal-claude`。每个对话起一个 **bridge** 进程，用 ACP 协议和 Paseo 对话；
  - 一个常驻的 **coordinator** 管理终端、登记信息、HTTP 钩子服务（端口 18468）和受管启动；
  - Claude 的钩子（SessionStart、UserPromptSubmit、MessageDisplay、Stop、PermissionRequest、PreToolUse 等）把事件报给 coordinator。受管启动时用 `--settings` 注入私有钩子；
  - bridge 读 transcript `.jsonl` 回放和跟读；用 MessageDisplay 钩子做按段落的流式显示；正文投递到终端以后，在 transcript 里精确核对是否送达；
  - 审批和单选、多选提问：钩子挂起 HTTP，bridge 把它变成 ACP request_permission 卡片，用户点了以后再回 HTTP；
  - 改选项：下一条消息前 `/exit`，再带新参数加 `--resume` 重启；
  - 新建对话时，Claude 跑在隐藏工作区的终端里；`/take-over` 把它切到可见终端；
  - 状态都用 JSON 文件加锁，放在 registry 目录下。
- **规模**：约 250 个文件。经过 M3～M5 多轮实施和验收，Sol（OpenAI）实施，Opus（Anthropic）验收。

## 先读（按需，不必通读）
1. 规划和来龙去脉：`m5\规划.md`、`m5\M5-2-任务单.md`、`m5\M5-3-任务单.md`。
2. 实施报告的接口和风险章节：`m5\M5-3-实施报告.md`、`m5\M5-3b-实施报告.md`、`m5\M5-3e-实施报告.md`、`m5\M5-3d-报告.md`（/take-over 模块）。
3. 代码：
   - 读线上安装目录 `D:\CCSwitch\RemoteAgent\terminal-chat\`（treeHash b1ce79c9…，稳定版本）。`m5\stage\` 正被另一个实施方修改，不要以它为准；
   - 先看 `README.md`、`MANAGED.md`；
   - 核心文件：`bridge.mjs`、`coordinator.mjs`、`delivery.mjs`、`streaming.mjs`、`managed-owner.mjs`、`hook-server.mjs`、`interactions.mjs`、`commands.mjs`、`plugin\server\reader.mjs`；
   - 接管终端模块：`m5\stage3b\takeover\`。
4. 历次验收发现的问题：`m5\review\` 下的验收报告和复验报告。看问题的类型就行，用来判断结构上的薄弱点。
5. Paseo 源码的只读副本在 `m5\probe\source\`，需要时查。插件 provider 协议的 SDK 在 `m5\probe\source-plugin\node_modules\@getpaseo\plugin\`（协议版本 1，支持 question、plan、revert、image、session.list 等）。

## 请你回答
1. **整体路线**：在上面的硬约束之下，现在这种"ACP provider + bridge + coordinator + 钩子 + 读 transcript"的路线是不是合适的？
   - 有没有更简单、更稳的路线？例如换成 Paseo 的插件 provider 协议、把 bridge 和 coordinator 合并、改用别的数据来源。
   - 每条建议都要说清楚：收益、代价、迁移风险，以及会不会违反硬约束。
2. **结构上的薄弱点**：
   - 从验收历史看，哪些问题是同一类、反复出现的？例如多进程状态一致性、流式和 transcript 的配对、卡片生命周期、换代。
   - 根源是不是某个结构选择？要不要重构，怎么拆分最划算？
3. **具体模块的意见**：
   - 状态持久化（JSON 加锁、多个目录）；
   - 投递时精确核对；
   - 流式配对；
   - 卡片状态机；
   - 受管生命周期；
   - /take-over 的接入方式。
   哪些地方可以简化、合并或删掉？
4. **可维护性**：Paseo 升级时的兼容性（vendor-sync、复用纯函数的比对测试）；测试体系（假 Claude、隔离 daemon、界面脚本）是否够用、是否过重。
5. **优先级**：如果只做 3 件结构上的改进，你选哪 3 件？按收益和代价排序。

要求：
- 每条意见都要有依据（文件:行号，或者验收报告里的问题编号）；
- 区分"确定的问题"和"你的推测"；
- 不必客气，也不要为了显得全面而凑数。

## 边界
- 只读，不写任何代码、配置或测试；
- 不起 Paseo，不起终端，不启动真 claude，不调 Anthropic API；
- 不读 `~/.claude/.credentials.json` 和 `.key` 文件，不逆向 Claude Code 程序；
- 只能写 `m5\consult\`；
- 不得再派子智能体，也不调用其他 AI 或模型服务。

## 交付
意见写到 `m5\consult\Astra-架构咨询.md`。最终回复按下面的格式，合计不超过 1500 字：

<DONE / DONE_WITH_CONCERNS / NEEDS_CONTEXT / BLOCKED>
结论：<一句话：现路线要不要大改>
前三条建议：<每条一行：做什么、收益、代价>
其他要点：<逐条，简短>
报告：<路径>
关键位置：
- <文件:行号> — <一句说明>

预算：中到大。

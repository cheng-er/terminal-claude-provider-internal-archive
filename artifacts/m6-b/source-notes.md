# 只读安装包核对
Paseo app.asar，2026-11-11；未执行 CLI、daemon、Claude 或模型请求。
- @getpaseo/cli/dist/commands/agent/send.js：sourceAgentId = process.env.PASEO_AGENT_ID?.trim() || undefined；activeTurnBehavior 默认 sourceAgentId ? steer : interrupt。
- @getpaseo/cli/dist/utils/daemon-target.js：PASEO_HOME 与 PASEO_HOST 同时存在会 TARGET_AMBIGUOUS；HOST 指定 endpoint，HOME 指定实例。
- @getpaseo/server/dist/server/agent/agent-manager.js：构造 PASEO_AGENT_ID=agentId、PASEO_AGENT_CWD=cwd、PASEO_WORKSPACE_ID=opening.workspaceId。
- @getpaseo/server/dist/server/terminal/terminal-manager.js：terminal manager 生成 PASEO_TERMINAL_ID / PASEO_ACTIVITY_TOKEN / PASEO_TERMINAL_ACTIVITY_URL 并传 createTerminal。
- A 的 M6-接口约定.md（只读）：session.open.config.env 是 agent 身份来源；provider sessionId 独立，重启会变化。A 应逐 agent 注入，不能将共享 owner 的祖先进程环境作为 authority。
未读取或打印任何真实凭据值。

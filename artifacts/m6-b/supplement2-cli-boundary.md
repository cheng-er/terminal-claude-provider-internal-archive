# 官方 CLI 准入与等待边界（安装包只读，未执行CLI）

- cli/dist/commands/agent/send.js，runSendCommand(agentIdArg,prompt,options,_command)：创建 client 后 await client.sendAgentMessage；options.wait===false 时 close 并返回，否则 await client.waitForFinish(agentIdArg,600000)。没有注入 client、admission callback 或独立准入 fd 的参数；_command 未用于该边界。
- client/dist/daemon-client.js，sendAgentMessage：提交 send_agent_message_request，匹配 requestId 的 send_agent_message_response；accepted=false 抛错；返回 deliveryStatus。发送与 waitForFinish 是现成的两个独立方法。
- server/dist/server/server/session.js，handleSendAgentMessageRequest：sourceAgentId 存在时 agentMessages.enqueue 后 deliveryStatus='queued'，立即调用 queued()；后台 await receipt.dispatched。响应通过 await Promise.race([sent,admitted]) 发 accepted=true，不等待 provider 或模型完成。
- 同文件 handleWaitForFinish：先 waitForDispatch，再 waitForAgentEvent；是另一请求。
- cli/dist/commands/agent/run.js：waitsForFinish(options) 是 options.wait!==false && !options.background && !options.detach；等待时使用 waitForFinish，可由 waitTimeout控制；本候选不添加30秒超时。
- cli/dist/commands/agent/wait.js：使用 waitForFinish；本候选不改变其超时参数或输出。

结论：官方 SDK 已有拆分，但官方当前CLI未暴露“已经准入、仍保留原命令等待”的父进程通知。本候选只对明确 --no-wait 的 send 给出锁内准入保证；默认send拒绝，兼容性尚未解决。普通run/wait透传，不为它们建立发送凭据或提供发送互斥保证。

最小保留原语义方案（未实现）：官方CLI在 sendAgentMessage 成功返回处、waitForFinish之前，通过受信的私有IPC admission通知发送本次attemptId与结果；本地父包装器落盘complete后释放锁，继续等待同一CLI进程并保留其原stdout/stderr/退出码。不得以目标running状态或日志文字猜准入。现有限制禁止改安装包/核心；仅靠当前CLI公开参数无法实现该通知。若以后选择版本钉住的启动时SDK观察钩子，须独立授权和验证其模块实例、重复通知、崩溃窗口，不把设计建议当成已实现的官方接口。

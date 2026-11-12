# M6 隔离 UI 验收准备

仅供主会话后续安排。A 没有 UI 通过结论：browser host unavailable，browsers=[]；独立 Edge/profile 启动命令曾被自动审批以 blocked by policy 拒绝，未执行，不重试该命令。未操作用户现有 Paseo/Edge 窗口。

连接对象是本 worktree artifacts/m6/home，daemon 127.0.0.1:19660、WebSocket ws://127.0.0.1:19660/ws，hook19468。凭据只在该隔离 home 中由正式客户端获取，不输出到说明、截图或报告；不连接线上16868/18468，不改用户既有窗口/配置。启动用已授权 tests/m6/start.ps1 -Pty -Closure，严格安装/vendor版本预检通过才启动，resources.json 记录新根 PID/创建时间/命令行。

固定合成 agent：aae81aa1-fee5-441a-9686-0a00eab88d60，标题 M6 bridge crash recovery，workspaceId wks_dfdbe0f08019a9a5，ACP sid terminal-9b8c25b4-9fcf-406a-8ce4-e8e8795f7cc5。它属于本轮 recovery-project；所有任务由 fake Claude 执行，不调用真实模型。可由正式 fetchAgent 查身份与状态。若隔离 home 被另一次测试重建导致找不到该 ID，应记录阻断并由主会话另建固定合成 agent，不拿现有用户会话顶替。

1. 打开固定 agent，核列表与聊天页为 idle、activeTurn=null，历史回放不新建任务。保存身份与 idle 截图。
2. 从聊天精确发送 M6_LONG_TASK。fake Claude 实际工作15秒；列表和聊天页均应 running，activeTurn 非空，停止按钮出现。保存 running 截图及 fetchAgent。
3. 点停止。确认前保持 running；pty-fake/process.ndjson 对应 agent 出现 interrupted 后，原生才 idle、activeTurn=null。保存停止前后截图，不能仅看“已发送 Esc”卡片。
4. 精确发送 M6_PERMISSION。应出现正式 pendingPermissions 与授权入口。授权后实际 fake 继续并完成；保存授权前后状态，确认菜单/授权待处理时没有假报完成。
5. 刷新该对话两次，核仍 idle、用户消息/投递卡片不重复、物理 started 计数不增加。权限闭环和完成通知计数需与本轮 API/PTY 基线对应，不能从卡片文案反推。

正式 restartServer、bridge/plugin 死亡的进程操作由 A 的独立 probe 完成；UI 验收如需复用，应先核当前资源账本与监听所有权，再运行对应 probe。结束只用 tests/m6/stop.ps1 核身份清理自有进程，确认19660/19468无监听。

# M6 原版 Claude 逐 run MCP 透传契约

2026-11-12 PT。本页为产品接线方案，尚未实现或验收。launch-spec/managed-launcher 由 B 负责，A 不并行修改。

## 已验证边界

- 官方 session.open.config.mcpServers.paseo 是 daemon 生成的 HTTP capability，URL 绑定当前 agentId，包含进程级鉴权。只改 callerAgentId query 不能通过认证。
- 隔离 daemon 默认 daemon.mcp.injectIntoAgents=false。fixture 显式启用该隔离配置后才能取得正式配置，不能把“缺配置”当成用户全局 MCP 服务器。
- 官方 ACP adapter 把该配置传入原 bridge 的 session/new/load.params.mcpServers。现有 bridge 尚未转交原版 Claude。
- 本轮 fixture 仅将当前 parent 的正式 capability 经 127.0.0.1:19662 单向 POST 交给同一测试驱动的内存 Map。无 GET 读取接口，无 token/URL/header 落盘或日志。结束后清空 Map 并关闭 receiver。已通过实际 send/create 的完成、失败、权限和两次历史回放检查。
- CLI send 自身使用 sendAgentMessage 与 waitForFinish。它与原生 MCP finishSubscriptions 的后台通知登记是两个入口，需分别验收。

## 提议的数据路径

1. A 在 ManagedBridge.new/load 接收该次正式 open 经 ACP 转换的 mcpServers。仅接受当前 daemon 给定配置，严格核对 agentId、ACP sid、当前正式连接 generation、隔离目标实例。
2. 私密配置与普通 intent 分离。intent/job 只保留当前 run 的私密配置引用及非敏感版本/归属信息，不存原始 header、token 或完整含鉴权 URL。
3. coordinator 启动/恢复/接管时获取该 binding 的新配置。B LaunchSpec 只接受经 A 核验的引用，生成 run 专属 Claude MCP JSON，并以 --mcp-config 文件路径传给原版 Claude。命令行、日志、收据和报告中只允许出现路径与非敏感归属信息。
4. 配置文件必须置于当前用户私有目录，核实 Windows owner 与 ACL，不能把 mode=0600 当成 Windows ACL 证明。原子写入，禁止共享多个 run 的可覆盖文件。
5. Claude 使用原版交互终端。全局用户配置不修改。真实 CLI 冒烟需核对同名服务器的优先级，冲突应显式阻断，不能静默连到全局配置中的另一个 daemon。

## 换代与恢复

- daemon 重启可能更换 MCP 鉴权，必须以新的正式 session.open 配置刷新。不能用旧 binding 中的原始 capability 填充新 run。
- 新桥接 generation 与旧 ACP sid/原 agentId 的对应由正式恢复链确认。配置不可用时保留队列/绑定并明确报错。
- pending takeover target 可以获得经 operation/epoch/source/target 完整核验的启动配置。切换提交前不能把它当成当前 run 执行发送。
- 未确认旧工作真实退出时不能删除私密配置并假定旧 capability 已撤销。清理文件不等于撤销已被旧进程读取的 Bearer capability。

## 尚未关闭的旧 run 风险

官方 capability 绑定 agent，未绑定 terminal run。当前 B 的 CLI/run guard 不能自动覆盖 Claude 直接发出的 MCP HTTP 请求，不能宣称 MCP 已完成 run fencing。

后续需主会话裁定当前运行策略。若需要在切换后即时阻断旧 MCP 请求，可以采用 run 专属本机传输代理，复用 B 的准入/换代互斥验证后转发正式 capability，原版 Claude 只持有该 run 的代理入口。该代理只转发 MCP，不复制工具、timeline 或权限业务逻辑。此方案仍需设计核查和单独验证，当前候选继续保留此缺口。

# M6 原版 Claude 逐 run MCP 透传契约

2026-11-11 PT。本页为待裁定的产品接线方案，尚未实现或验收。launch-spec/managed-launcher 由 B 负责，A 不并行修改。日志 UTC 跨日不改变本轮 PT 日期。

## 已验证边界

- 官方 session.open.config.mcpServers.paseo 是 daemon 生成的配置，URL 携带当前 callerAgentId，Bearer 是进程级 capability。C 的源码核对表明，HTTP 鉴权本身没有 agent/run 参数，caller query 在鉴权后读取，不能把 query 等同于服务端身份绑定。实际隔离无密码 daemon 中，原 A+cap、同 cap 改为自有 B query、无 cap+正确自有 A 三组均 initialize HTTP 200、tools/call HTTP 200，create_agent 成功，parent 归属分别匹配 query。证据 artifacts/m6/mcp-boundary-results.json。SDK 的 GET 405 仅表示不支持可选 SSE，不是认证失败。本结论限本轮自有合成会话。
- 隔离 daemon 默认 daemon.mcp.injectIntoAgents=false。fixture 显式启用该隔离配置后才能取得正式配置，不能把“缺配置”当成用户全局 MCP 服务器。
- 官方 ACP adapter 把该配置传入原 bridge 的 session/new/load.params.mcpServers。A 已严格转换到 ManagedBridge 内存，拒绝重复服务/header/caller及错误类型/目标；尚未通过私密快照交coordinator或转交原版 Claude。
- 本轮 fixture 仅将当前 parent 的正式配置经 127.0.0.1:19662 单向 POST 交给同一测试驱动的内存 Map，并由 fixture 核对 query 与当前 open 的 agentId 一致。这是 fixture 自检，不能据此声称服务端已做 agent/run 绑定。无 GET 读取接口，无 token/URL/header 落盘或日志。结束后清空 Map 并关闭 receiver。已通过实际 send/create 的完成、失败、权限和两次历史回放检查。
- 早期裸请求的 -32601 出现在 MCP 注入未启用时，尚不能归因于鉴权拒绝。此前契约对此作出了错误推断，现已撤回。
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

官方 capability 是进程级，caller query 与 terminal run 都未获得已验证的服务端绑定。当前 B 的 CLI/run guard 不能自动覆盖 Claude 直接发出的 MCP HTTP 请求，不能宣称 MCP 已完成 run fencing。产品直接下发 capability 尚未获批准。

主会话已裁定采用 run 专属本机透明入口，可信上游固定 caller，原版 Claude 不持有 daemon cap。C 独立实现 native-mcp-transport.mjs handler，复用 coordinator listener；B 提供共享准入原语与私有 launcher 配置；A 后续负责真实 guard/恢复/配置映射接线。锁内核验 run 并先落在途，锁外转发，完整响应结算，断连标记 unknown 且不自动重试。只复用官方工具，不复制任务系统。当前尚未集成，不能声称 MCP run fencing 已关闭。

后续裁定允许最小 per-open 私密上游快照来跨 bridge/coordinator 进程：复用 B 同一私密目录/Windows owner ACL，普通 intent 仅 opaque 引用/generation；coordinator 在原 guard 内验证后绑定 run/epoch到内存。没有 HTTP 上游登记端点，数据面 bearer 不作控制许可。快照原子发布，拒绝链接/越界替换、旧代引用；重启先失效，收到本轮正式 open 才重绑，不能凭历史文件存在授权。更新/撤销遵守全未决门槛。B 的 factory/store/lease 接口目前仅提议或未提交候选，待稳定合入后接线，不引用其未提交实现冒充交付。

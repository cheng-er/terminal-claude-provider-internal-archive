# M6 D1 部署工具

此目录在安装目录外运行。候选产品固定为 `9cbac6f62a4a5660bec87dccdd1e4ee7316909dd:stage/terminal-chat`，不修改产品代码。D1 只做合成文件事务测试；D2 和生产切换须分别验收。

用户先交接、结束并归档旧受管对话和传统终端，完全退出 Paseo。在普通 PowerShell 中运行本目录的 `terminal-chat-deploy.ps1`。工具从不启动 Paseo、coordinator、bridge 或 Claude，也不按端口/进程名结束进程。旧 coordinator 通过匹配 lock、PID、CreationDate 和完整命令行指纹后写产品 stop-request 停止；无身份或超时直接拒绝。新 coordinator 在用户启动 Paseo 后由产品 managed-boot/hook 拉起。

所有路径通过 JSON 显式提供，示意如下（需用户按本轮实际位置建立；不是可直接批准的生产配置）：

```json
{
  "home": "C:\\Users\\程环宇",
  "source": "C:\\Users\\程环宇\\.paseo\\worktrees\\1qvms7fx\\terminal-native-deploy-d1-1113\\stage\\terminal-chat",
  "install": "D:\\CCSwitch\\RemoteAgent\\terminal-chat",
  "state": "D:\\CCSwitch\\RemoteAgent\\terminal-chat-state",
  "registry": "D:\\CCSwitch\\RemoteAgent\\terminal-chat-state\\terminal-chat-registry",
  "oldRuntime": "D:\\CCSwitch\\RemoteAgent\\terminal-chat-state\\terminal-chat-runtime.json",
  "legacyManifest": "D:\\CCSwitch\\RemoteAgent\\terminal-chat-state\\backup-manifest.json",
  "settings": "C:\\Users\\程环宇\\.claude\\settings.json",
  "config": "C:\\Users\\程环宇\\.paseo\\config.json",
  "backup": "D:\\CCSwitch\\RemoteAgent\\m6-d1-backup-NEW-CYCLE",
  "evidence": "D:\\CCSwitch\\RemoteAgent\\m6-d1-evidence-NEW-CYCLE",
  "privateRoot": "D:\\CCSwitch\\RemoteAgent\\terminal-chat-private",
  "paseoInstallRoot": "C:\\Program Files\\Paseo",
  "reviewedCli": "C:\\Users\\程环宇\\.paseo\\worktrees\\1qvms7fx\\terminal-native-deploy-d1-1113\\artifacts\\m6\\integrated-ebb9\\reviewed-cli.json",
  "nodePath": "C:\\Program Files\\nodejs\\node.exe",
  "claudePath": "C:\\Program Files\\nodejs\\node_global\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
  "claudeMinVersion": "2.1.323",
  "httpsPort": 18470
}
```

`ExistingServerNames` 是单独 JSON 数组文件，必须由用户提供 user、local、当前项目 `.mcp.json` 和插件来源的已存在名字；没有则显式 `[]`。工具不读取 `.claude.json`，遇到 `paseo` 同名立即阻断。每个项目的名单应重新核对。

```powershell
$entry = '<本工作树>\deploy\terminal-chat-deploy.ps1'
$argsForCycle = @{ Spec='<绝对路径>\spec.json'; ExistingServerNames='<绝对路径>\names.json'; Node='C:\Program Files\nodejs\node.exe' }
& $entry -Phase preflight @argsForCycle
& $entry -Phase preview @argsForCycle
# 人工审阅 evidence/preview.json；逐字复制本轮 reviewHash。
& $entry -Phase apply -Apply -ReviewHash '<preview.reviewHash>' @argsForCycle
& $entry -Phase verify @argsForCycle
# 用户启动 Paseo；通过产品入口创建新 agent，拉起新 coordinator 后：
& $entry -Phase verify -Online @argsForCycle
# 回退前：归档新插件对话、退出所有 Paseo/bridge/launcher/Claude。
& $entry -Phase rollback @argsForCycle
# 审阅 evidence/rollback-preview.json（包含本轮 registry 和配置哈希）。
& $entry -Phase rollback -Apply -ReviewHash '<rollback-preview.reviewHash>' @argsForCycle
```

`preview` 是默认阶段；`apply` 未带 `-Apply` 仍只预览。`-Preview` 可显式要求预览，不能和 `-Apply` 同用。`rollback` 默认只预览。JSON 与可读摘要输出到控制台，阶段记录写 `evidence/`。退出码 0=该阶段完成，1=预检阻断，2=操作失败。失败后不盲重试 apply，保留事务和备份，先审阅 rollback。工具不会自动回滚以掩盖失败。

`preflight` 列出 managed 和传统活跃记录；`close-timeout`、未完成 takeover、坏 JSON、unknown/in-flight native 收据均阻断。生产 `daemon.mcp` 只读，未设 enabled 按 beta.2 默认 true，injectIntoAgents 必须 true；不添加 daemon.mcp 键。证据见 `artifacts/m6-d1/installed-audit.json`。

原字节存 `backup/objects/*.bin`（当前用户 owner + 受保护单条 FullControl DACL），文件内容可能含原配置和 registry 中的私密数据，不能放进 Git 或公开日志。公开事务仅含路径和哈希。每步在写前登记 before/after 哈希、保存原字节，写前再比较、写后读回；apply 中断可从已登记步骤逆向回退。对于配置的第三方并发修改，回退执行三方逆向合并；terminal-claude provider 或本工具插件项被改则拒绝覆盖。

旧配置 manifest 原字节进入受保护备份；部署时替换为 v2 supersession 记录，targets 改到 registry runtime。旧 v1 rollback 因版本不符拒绝，不能绕过本入口执行。回退恢复此次切换前的 manifest 原字节和 ACP provider；更早的 M4 original 不变、不用于本次代码回退。代码回退唯一基线是此次备份的原字节，不是历史 m5-7-b。

回退在原 registry 目录内恢复切换前一致快照；回退前的整个 registry 另存受保护快照，供审计和后续处置。回退不会改 Paseo 的 agent 存储，新的 `plugin:` 句柄不会变回 ACP；先归档新对话。privateRoot 的 TLS 和 run 材料保留在原 ACL 下，工具不自动清除；要销毁需另行审批。无法只撤 runtime 而保留新代码，因为旧 runtime 缺 `paseoCli`。

OpenSSL 固定 Git 路径与 SHA256；CA 私钥签叶后即删，临时 leaf 私钥只在 privateRoot/signing-* 下，签发结束清理源文件；正式 leaf 在产品 `privateRoot/<id>/`。CA 和 leaf 都 365 天，`maxValidityMs=31536000000`。verify 输出具体到期 UTC；轮换需另开受审周期。TLS 绑定 registry 的 realpath/dev/inode，不可整体移动 registry 或在签发后复制它冒充原目录。

演练必须加 `-Rehearsal`，并在 spec 加 `rehearsalRoot`；所有可写路径须位于该独立根，拒绝真实 `.paseo`、`.claude`、生产代码和状态目录，拒绝链接和路径重叠。不要把合成状态放在本工作树下（本工作树在真实 `.paseo/worktrees`）。现有离线测试用 `D:/CCSwitch/tmp/m6-d1/<UUID>`，不连接任何端口。

preflight 读取 OS 进程/监听/保留端口；不会连接端口。verify 默认离线校验，`-Online` 只读新进程、lock、MCP status 和日志，不发送 MCP 或用户消息。真实模型和完整 UI、传统终端、停止与重开、长时间并行属于 D2/正式发布门槛，不能用 verify 成功代替。

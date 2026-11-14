## 12. D2 返工 1 的插件来源与停止路径补记

这是事后补记，不改变原阶段1审批记录。前轮为保持 enabled better-paseo 同构，按本任务已提供的 inventory/03-config-extract.json，从真实 `C:/Users/程环宇/.paseo/plugins/better-paseo/b47e0134-520a-4bcb-a87d-38a27f8eda02/checkout` **只读复制插件代码**到独占根 plugins/better-paseo。原方案§2只写启用插件而未明确代码来源，现补齐理由和边界：不读/复制用户真实配置、凭据和其他运行数据，不安装/下载插件，不改变真实目录。3794 文件，树 SHA256 `8fe79ce1d734bcfeeee774f96bad875c081d23cc6a067dd441fcf3cb3adb1f85`，源与副本前后相等。

返工独占根 `D:/CCSwitch/tmp/d2-r1-1113-6bc217ad`、`D:/CCSwitch/tmp/d2-r1-1113-02af41c8` 同样只读复制上述代码并扫描副本：凭据样式值无、本地凭据/配置文件无；仅报有无，不打印值。本轮不执行插件，不起 daemon/GUI，不执行真实 Claude。副本清理一并删除，受保护 backup/private 按本单先保留等主会话复验。

历史四个主循环在事务前使用辅助 stop-owner 或无活 coordinator，不能证明工具停活 owner 的正式路径。返工改为 apply/renew-tls/rollback 各阶段本身停止真实活 coordinator，严格审核其停止日志纯追加、HTTP owner 删除及 MCP status/context 终止态，其他 registry 差异拒绝。代码白名单及文件:行、真实 journal/时间戳/前后哈希、失败与恢复证据见工作树 artifacts/m6-d2/rework1/。真实模型仍0轮，不准备登录命令。

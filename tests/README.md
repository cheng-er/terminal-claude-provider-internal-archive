# 当前测试入口

M5-3h 候选修复 `B3G-RESTART-STALE-TERMINALS`，启动判断前刷新终端状态；查询失败只跳过当前会话。`known-fail` / `legacy-known-fail` 为保留兼容性的历史 profile 名，现登记为普通回归，断言不变，不再标记 known-fail。`manual-title` / `legacy-manual-title` 仍保留原 UI 用例和时序证据。

`B3G-RESET-EXTRA-LAUNCH-SUSPECTED` 经 M5-3h 屏障复现确认是产品问题。返工 1 删除了“首次 restart 吸收”机制：归档 load 等待真实 prompt；若 prompt 为 restart，bridge 在同一恢复锁内合并恢复和 restart intent。已恢复终端后来收到的独立 restart 必须真正 stop/start。`restart` / `legacy-restart` 覆盖独立操作、starting/退出反例、同操作单启动、跨 bridge 的持久 prompt ID、发布屏障和查询故障。I2 的 EPERM 缺口只在 fake SDK 修复：成功发布 agents.json 后计数，另记 attempt 并注入一次 EPERM 核对重试 key。最终验收状态以 [M5-3h 报告](../M5-3h-实施报告.md) 为准，历史红灯证据保留。

当前对象为 Paseo 0.15.2 / M5-3g。唯一 case 清单是 [cases.json](cases.json)，职责交接与基线缺口见 [coverage-map.json](coverage-map.json)。部署和回退见 [部署说明](../M5-4-部署说明.md)。`r3/` 内带轮次的 suite、proof、报告生成器是历史入口；同快照交接验收之前保留原入口，不应直接运行其 stage 默认值。

在项目 job 根目录执行，`$h` 必须填写已核对的完整产品 treeHash：

```powershell
$m = 'D:\CCSwitch\RemoteAgent\jobs\collab-hardening-1101\m5'
$h = '<已核对的64位SHA256>'
node "$m\tests\support\snapshot.mjs" "$m\stage\terminal-chat" $h
$sut = "$m\artifacts\snapshots\$h\terminal-chat"
node "$m\tests\support\run.mjs" --sut $sut --expected-tree-hash $h --suite unit --profile A --run-root "$m\artifacts\runs\<全新runId>"
```

每次必须使用全新的绝对 run-root。suite 为 unit、integration、ui；profile A、B 保留原命令集合，rules 为规则比对，all 为该 suite 的全部继承职责，extras 为传统重选/提示补充对照，native 为生命周期场景，ui 为历史 UI/故障场景，self 为 runner 和 fixture 故障注入。legacy-A、legacy-B、legacy-all、legacy-native、legacy-ui 通过保留的旧命令入口执行同一快照，用于交接对照；legacy 仅运行传统重选对照，r5 仅运行升级 fixture，composer 用于聚焦原 UI 交互入口。完整选择由 cases.json 决定，不用历史通过数代替本次实测。

runner 只接受 artifacts/snapshots/<H>/terminal-chat 中 hash 相符的副本，拒绝 stage、安装目录和其他可写源路径。当前没有设置 ACL，**仅靠前后 hash 校验，保护较弱**；运行时路径守卫是附加防护，不能称为操作系统强制只读。测试源码及历史输入复制到本轮拥有的工作目录，逐文件记录适配前后 hash；runtime、registry、日志、临时目录均在 run-root。snapshot 不存状态。必选单测模块须有实际 TAP 名称观察；每个子入口与汇总分别拒绝未知/零/全跳过计数。cases.json 的 counter 记录原始 checks、去掉准备日志的 named steps、或已核实目标守卫的组合 case；原始日志始终保留。Paseo web 静态输入固定在 tests/fixtures/paseo-web，复制后也只从 run-root 提供；来源与 hash 在 paseo-web-origin.json。Node/Paseo/Edge 是本机执行工具，隔离 daemon 实际版本必须是 0.15.2。

只用 fake Claude。integration/ui 通过带安全断言的 start.ps1 及等价隔离 preload 启动 6960/18460：12 个内置 provider、usage、插件全部关闭，并核对启动日志。runtime 使用 externalHookPort=18460，不设置 hookPort；测试专用 r2-hook-web 在 18460 同时承载 web 和冻结产品的 hook handler。不可并行运行使用 18460 的 unit 与隔离服务。禁止连接 16868、线上 registry、真实会话或用户级配置。Windows ConPTY 命名管道属于系统 IPC，守卫只对对应生成名作窄范围豁免。

每次生成 manifest.json、s1t-*.log、原始 SDK 调用轨迹、adaptation.json、isolation/health 及场景证据。manifest 绑定 SUT、测试、fixture hash，版本、命令/cwd、起止时间、退出码、计数、失败名、write/Enter/kill/create、前后 hash 和清理结果。每个子入口及汇总都检查计数；未知计数、零项、全跳过、必选 case 缺失、SUT 变化或 cleanup 失败均不能通过。Enter 计数是原始 SDK input 中的回车字节数，不能当作 CLI 执行 ACK；单测局部 fake 的计数由各断言保留。manifest 另列 observedFake：fake PTY 实际收到的原始输入块、回车、submit 和 /exit submit；它包含浏览器键盘输入，不能与 SDK 计数相加。输入块边界可能变化，副作用比较以回车和提交为准。

本轮临时目录登记唯一所有权，删除前核实绝对路径、普通目录及标记，拒绝跟随链接。失败先留小型诊断再删除本轮副本；历史 fixture、证据、真实 preview/reviewHash/diff/previous-vendor 不清理。存量盘点见 `../logs/s1t-existing-temporary-directories.json`，清理需另外授权。

允许多分支的职责由 cases.json 的 branchContracts 明列：接管队列为 cancelled/delivered（对应原始 submit 0/1）；UI 插话为卡片仍待手动回答、已自动送达、卡片先结束后送达。manifest.branchEvidence 记录实际分支与证据，集合外即失败。终端清理另记录自然退出后条件 kill、自然退出无 kill、强关、无 kill。配对时 kill 数差异必须逐终端证明双方自然退出、kill 在退出之后且来自条件清理调用；transport-analysis 检查成功 create 的本轮所有权和无重复 kill。原始总数保留，不靠改窄原场景来凑相等；不能解释的差异不能收敛。

历史的“当前热修”“返工 2”、旧产品 hash、旧版本和固定通过数仅用于追溯，不是当前验收指令。旧日志、历史实施及评审报告保持原样。S1-L 的 LaunchSpec 增量和 S1-O 的发现/no-op 不属于本次测试收敛实现。

附件回收职责使用完整独立 registry fixture：M5-3i 补充 1 在同一次有上限的轮询内核对源复制前后完整快照、输入副本 hash 和原有 mtime 精度；不一致的采集目录按所有权删除再采集。全部九类输入（含 recovery-access）先形成受保护输入副本，再复制为真实 cleanup 的工作副本。cleanup 期间对受保护输入副本做完整 hash/mtime 防篡改核对，并拒绝本进程写入原 registry 或受保护输入；源 bridge 的后续合法心跳无需停止。注入覆盖心跳、采集并发、内容及仅 mtime 篡改。未验证运行中 coordinator 与维护 cleanup 并发写同一真实 registry 的安全性；仍留给 S4b MaintenanceRunner。

M5-3h 返工 1 按裁定 2 验证：归档 load/refresh 立即恢复；只在恢复启动尚未确认就绪、精确身份和参数匹配、尚无用户 turn 时吸收 restart。restart profile 的 20 条用例同时覆盖就绪后真重启、bridge 换代、失败/不确定回执、参数和身份反例。历史 reset UI 在 fake Claude 的 SessionStart 前使用测试文件屏障，owner 写入 pending 回执后才释放；产品不增加等待。I2 的 fake SDK 分开记录调用尝试和写入成功，保留原始数量断言与 1100ms 等待。

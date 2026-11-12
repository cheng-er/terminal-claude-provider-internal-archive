# 长 MCP 与同 run CLI 并发：只读方案调查

状态：**方案待评审，未实施。** 建议由 coordinator 在原 adapter、原 recovery 锁内决定 CLI 准入，继续执行原版官方 CLI；不要把 active 快照、PID 或 TTL 导出后当成准入许可。现有接口内没有可直接复用的 CLI 授权 IPC，不能只改一处过滤条件闭合。需要主会话另行批准有限的 run 范围认证 IPC 与命令代理；批准前保持当前 fail-closed，不能称为原生等价。

## 依据与边界

- 固定 A 对象：`1596a4b58c6f458e867c189f93efd0a0f30f681b`。下文 `A:文件:行` 全指该对象的 `stage/terminal-chat/`，不是 A 活跃工作树。只用 `git show/ls-tree`，未读 A registry/home/私密根，未改 A/index/运行目录。
- B 依赖为 `0fc074c`；固定 A 的 `native-run-guard.mjs` 与 B 此提交 blob 均为 `346dc236ec93e4062058773ec6fb69c3d2fd7334`。因此不能假定 A 缺少异步 getter 或末次 active 重检。
- 原 CLI 辅助核查限定官方 `@getpaseo/cli@0.16.0-beta.2`：从既有审计元数据指向的 [npm tarball](https://registry.npmjs.org/@getpaseo/cli/-/cli-0.16.0-beta.2.tgz) 只读取源码，内存校验既有 SRI `sha512-G0IJ+73fz9HbL4guRboVCfAMwzQqsdMHuLUEzpzpnXvBCHXajai+PMu07hCk1HATg3mHa2bBjLqQ+bQaDBycEA==`。未安装、未执行 SDK/官方命令，未读取当前安装或运行配置来代替固定版本证据。
- I-3 裁定边界：受管通道防止误绑定、过期准入和不确定结果被清掉；**不防同一 Windows SID 主动读文件、修改本地程序或绕开入口直连 daemon**。现有 ACL 隔离其他用户，不是同用户进程沙箱。下述 pipe 也不能升级这个承诺；不改变现有私密快照/cap 存储架构。

## 固定代码说明了什么

| 固定入口 | 可直接确认的事实 |
| --- | --- |
| `A:native-identity.mjs:107–110`；`A:native-run-guard.mjs:85–91` | 只有路由识别为 send 的命令进入 observer；其余为 passthrough。CLI 命令描述符仍是每 run 的本地入口。 |
| `A:native-run-guard.mjs:49–65` | CLI 的 `withNativeAdmissionRecord` 经 `withNativeRunChange` 拒绝全部未决，尚无“同实例活跃 MCP 可并行”的 CLI 分支。 |
| `A:native-run-guard.mjs:130–146,165,178–199` | active 私有 Map 存完整 identity/requestRef/formal-generation；MCP 在原锁内消费，最后 await 后重检。settle 失败可在未拿到锁时撤 active，磁盘仍 in-flight。 |
| `A:native-mcp-coordinator.mjs:22–52` | 可信 run/open/连接状态及 realAdapter 共处 coordinator。异步 getters 同锁核 issuedOpen、binding、配置 ACL、coordinator 所有权，返回前再核当前连接期间。 |
| `A:native-mcp-admission.mjs:7–15` | period signal 与请求 signal 合并；durable begin 后还要检查当前 period，再把原 receipt 交 C。 |
| `A:native-mcp-coordinator.mjs:120–128`；`A:hook-server.mjs:9` | 已有入口只分发 C 的 run MCP 路由与 hook，没有 CLI 活跃证明/命令代理操作。 |
| `A:native-mcp-transport.mjs:58,76–88,97,114` | C 有本地 run bearer、Host/Origin 等检查，负责原 MCP 转发与结算；其接口不能直接充当 CLI 授权查询。无需重做 C。 |
| `A:native-mcp-context.mjs:1,40–51` | bootToken/connectionNonce/进程创建时间是新鲜性元数据，不是认证凭据，也不是 active 证明。 |

**为何“CLI 持锁，再问一次 active”仍不够：** ① coordinator 若使用现有 getter/普通 store 方法重新拿同锁，则 CLI 等 IPC、coordinator 等 CLI 的锁，形成死锁；opaque lease 不能跨进程借用。② 即使查询完全不拿锁，CLI 收到 active=true 到实际准入之间，settle 锁超时仍可撤 active，重现 df8f27a 所修的语义漏洞。③ 签名快照只能证明“曾经活跃”，重复查询/TTL/PID/mtime 都不能使其成为当前、一次性的准入决定。

## 建议：把准入消费留在证明所有者，复用原 CLI observer

以下是**待批准的最小实现方向，不是现有 API 或已通过设计**。

### 参与方与职责

1. 本地 `paseo` 包装入口只提交一次 send 请求并接收原输出；**等待 coordinator 时不持 recovery 锁**。不向外取 active 列表、可缓存的“允许发送”布尔值或可复用 lease。
2. coordinator 是唯一准入决策者。通过同一个 realAdapter 的私有 active Map 和原 `recovery-<sid>` 锁核完整 identity/formal generation/当前 period、全部未决；禁止复制第二张 active 表，禁止把 MCP 标成已完成来给 CLI 让路。
3. coordinator 复用 `native-cli-admission.mjs` 的版本锁定官方 CLI 子进程与**父子私有 IPC**。真实 `sendAgentMessage` 回执仍来自这个受管子进程；不接受客户端上传“admitted/complete”来清收据，不由 coordinator 调 SDK 替用户发送，不复制发送/等待/输出实现。
4. B 需要一个仅 coordinator 同进程可持有的 CLI admission 内部入口：复用现有落盘/结算，准入策略读取原 active Map；不是开放给任意 JSON 调用方的 `allowPending=true`。C 仍只用 begin/complete/unknown，不改接口。

候选最小变更面：A 的 `native-mcp-coordinator.mjs/coordinator.mjs` 挂载、认证及撤销 IPC；B 的 `native-run-guard.mjs/native-cli-admission.mjs/native-identity.mjs` 接同实例准入、复用原子进程与局部入口；必要的 Windows pipe/peer/ACL 小模块和针对测试须另批。现有 run auth 可在已验证的 run 生存期内用于 IPC 认证，不新建 secret 存储。C、SDK核心、store/cap落盘架构不在变更面；不能把现有guard直接换成全局宽松过滤。

```mermaid
sequenceDiagram
    participant L as 局部CLI入口
    participant O as Coordinator/原adapter
    participant C as 原版CLI子进程
    participant D as 原Daemon
    L->>O: run范围认证IPC，提交一次原argv（L不持锁）
    O->>O: 原recovery锁、当前身份/代次/未决核验、durable CLI in-flight
    O->>C: 原pin/observer启动；父子私有IPC
    C->>O: 原requestId/messageId，尚未写业务请求
    O->>O: 末次authority/active核验，fsync原IDs
    O->>C: 仅本attempt的request-ack
    C->>D: 原sendAgentMessage
    D-->>C: 原准入回执
    C->>O: 原observer回执
    O->>O: fsync准入结果并释放锁
    O->>C: 原settled ack
    C->>D: 原waitForFinish（不持recovery锁）
    O-->>L: 原stdout/stderr字节与退出状态
```

**必须在原 observer 的 request-ack 处再次核验，不能只在 spawn 前核一次。** CLI 启动/连接/IPC均会 await；其间 MCP settle 可超时撤 active。复用 A 的同锁 getter 核 current/issuedOpen/ACL，再在最后 await 后检查 period/signal/完整 active、仅豁免本次精确匹配的 CLI 自有 in-flight，随后同步落原 requestId/messageId、给一次 request-ack。旧 run/epoch、unknown/孤儿、其他 CLI 未决、错误元组、错误代次全部拒绝。固定代码位置是 `A:native-cli-admission.mjs:92–100`，不是改 `assertNativeRunChangeAllowed` 的全局写者规则。

准入的线性化点需明确为：上述同锁末次核验和本 attempt 的一次写授权。撤权前未获授权的请求立即拒绝/中止；**已获一次写授权的子进程不能因后续断线被宣称“肯定未发送”**。它仍由 durable in-flight/unknown 约束，不能自动重发或换代。若要求物理断线后连此前已授权但尚未到 socket 的字节也绝不发生，现有跨进程/网络边界无法作此强承诺，须另裁定，不能用 TTL 掩盖。

### 最小认证 IPC：须另批，当前没有

建议优先评估 Windows 本地 named pipe，只提供 send 操作；也可由主会话选择等价的已认证本地传输。复用现有 run config 中的独立 run bearer/owner、当前 boot/connection period 与私密文件机制，不新建控制 bearer、不传真实上游 cap、不开放 upstream 登记/任意执行/收据清除操作，不改全内存或私密快照架构。

pipe 地址或公开 nonce 不是认证。需要验证实际服务端/客户端 peer 与受管实例、run 范围认证、防重放、当前 period；Windows pipe DACL/其他用户隔离和错误实例占用必须有实证。现有文件 ACL 不能直接当成 pipe ACL 已实现的证据，纯 PID 检查不能替代 active。复用 run bearer 是正常受管 run 的业务权限，**不能提升为可信正式 open/上游登记权限**。同 SID 主动绕过仍在 I-3 排除范围，不能把 pipe 写成新的同用户沙箱。

只有代码引用/opaque runRef 和原 argv 可作为请求声明；coordinator 独立核 current binding、issuedOpen、local config ref/owner，再从可信 runtime 构造实际程序和身份。认证、业务 grant、私有 CLI 回执是三层，不能因 IPC 客户端知道 run bearer 就让它代报原 CLI 已准入。

### 命令与兼容边界

| 项目 | 方案的最小要求/未决 |
| --- | --- |
| 白名单 | 先限官方 canonical `paseo send`；全局选项仍交原 parser。不得仅用 argv 中是否包含 send 判断，更不能开放任意 program/SDK 方法。`run/wait/daemon/terminal/workspace` 不进入代理。若扩 `agent send` 别名，先核该版原 parser 注册，不由包装层伪造。 |
| 参数 | 原字符串 argv 数组原样传递，保留 prompt、prompt-file、image、behavior、no-wait、输出选项；不加 no-wait，不经 cmd/字符串二次解析，不代读/改写正文。原 CLI 负责校验错误和输出。 |
| 身份 | 权威是正式 session.open.config.env 的 PASEO_AGENT_ID 与当前四元 run、A issuedOpen/current period，不是 provider sid、祖先进程 env 或客户端自报 identity。源 agent 不得清空冒充真人；默认 steer/显式 behavior 保持原语义。 |
| cwd | 使用经当前 binding 核验的 cwd，匹配现有受管入口；相对 prompt-file/image 路径由原 CLI 在该 cwd 解析。不能让客户端任意 cwd/路径成为执行授权。 |
| env | 固定程序/prefix/pin、daemon连接/凭据来源、身份变量、Electron模式来自可信 runtime/nativeEnvironment；不接受客户端任意 env/NODE_OPTIONS/PASEO_*。locale、颜色、TERM 等展示环境若需传递，须有限白名单并做对照，不能默默改行为。 |
| 跨host/home | 原 CLI 可指定目标，不能删除/改写参数；但本方案只证明当前受管 daemon 的身份。不同目标如何明确拒绝或另行绑定需裁定，不得用本 daemon 的 active 替别处授权。 |
| 同run正式refresh | 本地 config ref/route可保持，正式 generation须取当前独立映射；不能仅因长期 Claude 的旧 job.openGeneration 自洽就续权，也不能无理由强迫该 CLI 入口重建/Claude重读文件。只认当前同run/epoch/ref。 |
| stdout/stderr/exit | 转发原字节、每流顺序与原退出状态，不重渲染、不从stdout猜准入，不把“wait返回error但原CLI退出0”改成另一语义。IPC控制帧不得混入stdout。 |
| TTY | coordinator子进程的pipe会改变stdio条件；beta.2 table/error路径调用chalk，不能据“字节转发”断言默认颜色/TTY完全等价。实现前须验证原console句柄/等价方案或证明受支持调用一致；不能自动加no-color/强制JSON补洞。此项尚未闭合。 |

因此这是比“导出 active=true”更小的**可信授权面**，不等于零成本命令代理。新的 IPC/子进程执行位置、TTY/env/目标解析都需批准和实测后才能声称兼容；未授权时不实施。

## 失效、锁与重启

| 事件 | 必须保持的处理 |
| --- | --- |
| settle失败撤active | 本次及随后 request-ack 从原 Map 重检，撤销后不能新授权。旧 MCP 行仍 in-flight/unknown，写者/清理仍阻断。 |
| daemon断线/新connectionNonce | 复用 `A:native-mcp-coordinator.mjs:24–31,71–79` 的即时内存撤权/AbortSignal；旧 period 不给新grant。当前 `coordinator.mjs:96–98` 已订阅连接状态；不凭磁盘ready缓存重新授权。 |
| coordinator崩溃/重启 | 原observer观察到私有child IPC失联后禁止追加调用；不能倒推已获ack的子进程未写，它也可能尚活。收据不能按PID/时间删。新boot须新正式open，不能从旧active恢复；未知阻断，只有可信原回执/原规则证据可结算。 |
| 准入回执已持久化，之后控制/输出IPC失联 | 不把已admitted降为发送未知，不再次执行。仅本地入口断线而coordinator仍在时，维持原child及其原等待、继续排空输出，明确回报链丢失，不因传输重连重启命令。coordinator本身被杀时不承诺新进程能接续旧child的等待/输出；已有等待如何退出按原CLI/observer规则处理，已落盘准入仍有效，丢的是回报链。 |
| 准入结果尚未持久化 | 保留 in-flight/unknown；客户端自行断线不能触发第二次执行，没有证据不得报not-started。本最小方案不自动重连；若以后增加只读查原attempt，也须另审协议，不能重放execute。 |
| daemon在原等待期间重启 | 原官方CLI连接/等待如何失败，就保留其输出/退出，不把它解释成未发送。下一次新命令必须重新绑定当前正式open；旧操作不能在新daemon自动重跑。 |
| 锁/IPC死锁 | 本地入口不持锁等coordinator；coordinator不在lease内等待需要本lease的回调。原 CLI waitForFinish及用户看输出都在准入释放锁之后。request-ack事件处理的ALS scope须实际回归，不能靠同PID重建lease。 |

锁占用仍可能使 MCP 结算等待超时，或 CLI 原准入迟迟无回执；必须 fail-closed 保留 unknown，而非延长成无限持锁、删收据或提前放行。要测试“子任务回报在默认send等待期间进入”和“CLI准入拖慢期间MCP结算”，不能只测两个不相交的成功请求。

## run / wait 的实际旁路

下列 CLI 行号是上述官方 beta.2 的 `dist/`，SDK行号是固定 A 的 `vendor/node_modules/@getpaseo/client/dist/`。不使用真实 run 验证，以免创建 agent/启动模型。

| 入口 | 实际调用/写入 | 当前guard与影响 |
| --- | --- | --- |
| `commands/agent/run.js:424–450,510–526` | 解析 caller、workspace，`createAgent({...callerAgentId,initialPrompt:prompt})`；默认等完成。 | `A:native-identity.mjs:109`仅启动前一次binding检查，随后原进程无recovery准入/持久写收据/逐写再验。检查后可与换代交错，不能称run已被send guard覆盖。 |
| `run.js:388–409` | 显式新workspace/worktree或无可用caller/ambient workspace路径会`createWorkspace({source,callerAgentId})`。受管caller默认路径395–396只把cwd交daemon解析workspace，**不是每次run都新建workspace**。 | 创建workspace/worktree是额外业务写旁路，不能仅钩sendAgentMessage覆盖。SDK `daemon-client.js:3635–3658`→`creation/index.js:11–19,94–116`处理实际创建。 |
| `run.js:451–494` | output-schema首轮`createAgent(initialPrompt)`；后续校验轮可`client.sendMessage(id,structuredPrompt)`，配置maxRetries=2（143–150），中间有wait/timeline读取。 | 等待/校验后仍可能写，跨越初次binding检查很久。`sendMessage`在固定SDK `daemon-client.js:2724–2725`是sendAgentMessage别名；run走passthrough所以observer根本未安装。此调用未显式传sourceAgentId，不能推定沿用创建时caller；daemon最终归属未在本段执行验证。 |
| `commands/agent/wait.js:98–115` | `waitForFinish(id,timeoutMs)`；idle/timeout再读recent timeline。默认timeout=0，无限等待。 | 发出协议请求但所查链路**没有createAgent或业务send**。SDK `daemon-client.js:4756–4777`发`wait_for_finish_request`；`logs.js:15–21`→`utils/timeline.js:2–8`→SDK `fetchAgentTimeline:2463`发历史读取。不能把wait虚构成模型写，也不能长持lease或永久标unknown。 |
| run/wait公共连接 | `utils/client.js:139–162`创建/连接官方client；`utils/client-id.js:12–28`首次可写home/cli-client-id。 | 这是本地客户端身份文件写及协议连接/观察，不是一次模型消息准入；不声称daemon内部完全无观察状态副作用。未读实际home/凭据。 |

普通 run 的初始Prompt随创建请求交付：固定SDK `daemon-client.js:2065–2082`→`creation/index.js:7–9,54–116`；legacy实现保留原create-and-prompt（`daemon-client.js:2105–2120`）。无需再执行SDK证明它是业务写。不能简单把run加入当前observed分支：现observer只允许一次原send及其等待，会拒创建/多轮写；run全面支持是另一个范围，本段不造通用SDK执行器。

CLI source SHA256：`commands/agent/run.js = 9266ac26d1368b6bc858c2238e01a8801f9cdb8a174d5b81e0d412f5d5192d45`；`commands/agent/wait.js = a64af5241a623db233f59e7ca4d7123924232c5dcdff8e6b2432ff1f6e1f51c2`。官方parser注册 `cli.js:57,70,72` 分别指向run/send/wait。send自身 `commands/agent/send.js:143–165`读取PASEO_AGENT_ID、先原send准入、再原wait；不能把这两个阶段混成一段长锁。

## 备选与需裁定项

1. **建议有条件进入下一段设计/验证：** coordinator同adapter同锁准入＋原官方CLI/observer＋窄run认证IPC；先批准IPC、白名单和执行位置，TTY/env及跨host语义未闭合前不声称可交付等价实现。
2. **当前可保持的备选：** 继续立即NATIVE_RUN_SEND_UNRESOLVED，不启动CLI写者、不自动排队/重发。安全边界清楚，但长MCP/权限等待期间子任务CLI回报可能失败，用户得等已知请求结束后再手工操作；unknown仍需可信对账。它不满足原并发目标。
3. **不建议：** 仅导出active快照、TTL票据或让CLI持锁查询一个也取锁的接口；前两者不关闭撤权TOCTOU，后者引入死锁。当前没有可不增协议、仅放宽PID/文件判断就闭合的路径。

下一段若获批，最少验收：同run长MCP＋默认send＋子任务回报；request-ack前每个await处的撤active/断线/换代；错误身份/旧period/孤儿/unknown；coordinator重启与原child仍活；准入已落盘后daemon/输出连接丢失不重发；原CLI table/JSON/quiet/颜色/TTY/stdout/stderr/退出及复杂argv/prompt-file对照；其他用户pipe访问/错误实例/replay拒绝。现有store/guard/原observer继续用，不重做C传输。

**本段验证范围：** 静态读取固定git对象、官方版本源码与SRI/哈希、核现有测试断言及文档diff；未启动daemon/模型/SDK，未运行或重复已知失败全套。固定 `tests/m6-mcp-run-guard.test.mjs:129,151,168,203,253`已有撤active竞态、双超时、错误tuple、CLI重叠立即拒绝、C.close保留收据断言；`tests/m6/mcp-coordinator.test.mjs:40–44,58`与`mcp-admission-period.test.mjs:25–44`已有连接/period/owner失效断言。它们是既有不变量证据，**不是本方案已经实现或通过**。A正处理I-1/I-2；本报告不改生命周期或applied恢复路径。

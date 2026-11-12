# M6-B：并发 send 准入内核，第一段

状态：DONE_WITH_CONCERNS。已实现、验证并交付可审查的内部候选；没有接外部 IPC、用户 CLI 路由或真实 daemon，不能据此宣称产品并发打通。

基线：`2a0e8149591bf2e76dfe644a555bdf9dcd909f98`（实现基线 `0fc074c`，其后仅方案文档）。本报告与产品、测试、证据同一本地提交；完整提交号见交回消息或 `git log -1`。不改写旧提交，不修改 A/C/store/identity/launcher、安装包、线上配置或其他工作区；不派活、不调用模型、不读长期记忆。

## 已实现的精确 API

工厂是原 `createNativeMcpRunAdapter(...)` 返回对象的新增方法；原 `begin/complete/unknown` 签名与语义保持。

```js
const sender = realAdapter.createCliSender({
  identity: { agentId, sessionId, runId, epoch },
  generation,                       // 固定 formal current open 代次
  command: { program, prefixArgs },  // 可信 runtime 的绝对程序及已审 prefix
  pin,                              // 原 captureNativeCliPin 结果
  env,                              // 可信环境；PASEO_AGENT_ID 必须匹配
  cwd,                              // 已核 run/workspace 的绝对 cwd
  signal: currentPeriod.signal,     // 必填 AbortSignal；断线/撤权立即 abort
  stdio,                            // 原 spawn stdio；可省略，默认 inherit
  timeoutMs: 30000,                 // 可省略；仅原准入期限，不限制模型等待
});

const result = await sender.send(originalArgv, { signal: operationSignal });
// 第二参数可省略；仅允许操作级 signal，不接程序/env/lease/active 声明。
// result 仍是 runObservedNativeCli 的 {code, signal?, error?, receipt}。
```

- `generation` 沿用 C/adapter 的验证：非负安全整数，或 `/^[a-zA-Z0-9_.:-]{1,128}$/` 字符串；与本地 run config 的 generation 分离。sender 固定正式 generation；同 run refresh 后新建 sender，旧 sender 不能自动续权。
- 构造时复制完整 identity、command/prefix、env、stdio 数组，并深复制/冻结 pin；不修改调用方对象。stdio 内的既有流/FD 保持原句柄语义，不尝试复制资源。调用后修改原配置不能更换程序、source、代次或 pin。send 同步复制 argv，命令及 prompt 字符串不重写。
- 仅接 canonical 顶层 `send`，兼容原全局选项位置；不开放 `agent send`、`run/wait/daemon/...`。判断只是路由，参数仍交官方 parser。非字符串参数拒绝；不替用户追加 no-wait/JSON/no-color。
- 构造者必须是 A/coordinator 的可信同进程层，程序/pin/env/cwd/daemon 目标已经核准；这不是向 JSON 客户端开放的任意程序执行器。`send` 不接受客户端 identity/程序/env/allowPending 或 active 快照。
- `signal` 限制准入生命周期。排队或首次读取期间撤销不新增 CLI 行；已验证 observer、尚未发 ack 时撤销得到 complete/not-started；已发 ack、结果未持久时撤销得到 durable unknown。原 admitted/rejected 已观察后不因 signal 取消原等待、不降级发送结果、不重跑。
- 读取器沿用 `getRunSnapshot(identity, {lease})`：允许同步返回或 await 本地 IO；必须在同一真实 opaque lease 中核当前 formal open/issued/绑定和当前 period，不能从 await 前缓存续权。B 校验 returned identity、committed、generation，且每次读取后核 signal/lease/全部未决。外部 daemon 失联及时 abort/当前映射正确性仍是 A 的职责，本单无法独自证明这个窗口。

## 同一证明、同一锁及 ack 顺序

复用原 adapter 闭包的唯一 `active` Map、原 `recovery-<sid>` 机械锁和原 CLI durable 收据。没有第二张 active/receipt 表；新增 module-private WeakMap 仅把本次临时能力映射到一次性内部调用闭包，不保存活跃证据。能力不返回给调用方或子进程，消费即删除。内部桥 `withNativeCliAdmission(capability, observe)` 拒绝普通对象，不能凭 PID、旧 lease 或 JSON 重建。

1. 同 lease await 当前 run；同步核 signal/opaque scope/当前 identity+formal generation，以及全部未决。只有同一 adapter 确定活跃、完整 identity/generation 匹配的 MCP in-flight 可并发；unknown、孤儿、别的 identity/代次、其他 CLI 未决一律拒绝。
2. 用原 `recordNativeAdmission` 创建并 fsync CLI in-flight，启动原 pin 官方 CLI。send 前验证实际程序/模块/observer/guard 哈希；原 request-ack 前再验证实际 pin。
3. 收到原 request 消息时，同步占用一次性 `requestClaimed`，再执行异步 authority 读取；重复 request 不会在 await 期间再次获准或第二次进入 getter。
4. 最后 await 完成后，在独立同步 `commit` 中连续执行：pin 校验 → signal/lease/全部原 active/未决复核 → 原 requestId/messageId 落盘 → 一次 request-ack。中间没有 await。只豁免私有闭包内本次完整匹配、磁盘内容完全一致的 CLI 自有 in-flight；自有行改变也拒绝。
5. 原 CLI 执行原 `sendAgentMessage`；原 observer 获准入后仍按原落盘/settled 协议结算。先持久准入并释放 lease，再继续原 wait/输出/退出。不是协调器调用 SDK 发送，不复制官方等待，不订阅额外完成通知。

settle 在另一 async scope 获取同锁失败时仍会撤销原 active；第 4 步读取原 Map，不能使用第 1 步快照。timeout/取消/child close 若发生在本地 getter 执行期间，只记录待交结果，等 getter 排空才释放 scope；不会 race 超时放锁让旧 IO 越界续权。getter 必须仅做有限本地 IO，不能回调一个也要该锁的服务，否则本单不会用提前放锁掩盖等待问题。

`withNativeRunChange` 的全未决门槛完全保持；start/stop/cleanup/takeover 不获得 MCP 并发豁免。MCP requestRef/generation 的 CLI 对账拒绝、unknown/孤儿和错误 tuple 的既有回归保持。

## 失败分类变化（也影响原独立 CLI 路径）

| 位置与证据 | 结果 |
| --- | --- |
| capture/validatePin 在 spawn 前拒绝 | 无新增 receipt，无 writer |
| 真实 spawn ENOENT，`child.pid === undefined` 的启动错误 | complete/not-started，保持旧退出行为 |
| 已验证 pin/factory/gate 的 ready，父未给 request-ack | 可证明单次写 gate 未被放行，complete/not-started；授权拒绝保证非零退出 |
| 无 ready/gate 证明的 pre-ready close | `NATIVE_CLI_START_FAILED`，durable unknown；不能靠测试看见零 wire 倒推所有写者未启动 |
| 已发 request-ack，尚无已持久准入证据时失联/取消 | unknown，子进程/PID 退出不自动清除，不重发 |
| admitted 已落盘后原 wait/输出/退出变化 | 保持 admitted 和原 CLI 行为，不降级 unknown、不再发送 |

此次复核的 pre-ready 分类收紧是原独立 CLI 路径也可见的安全行为变化。两项旧测试（错误 method hash、同字节不同 factory class）原本期待 not-started，现在明确拒绝并保留 durable unknown；仍证明零业务 wire，新增后续正常 CLI 准入与换代均受阻断的断言。主会话已接受此修正。其旧红日志及精确失败原因保留，没有放宽 pin 或删掉拒绝检查。

## 红绿与实际验证

系统 Node `v26.13.0`；实际官方 CLI/client `0.16.0-beta.2`、Electron `44.2.0`、子 Node `24.20.0`。安装包仅只读。离线 probe 用安装包实际 factory/同一 class 和原五方法；仅连接/最低 transport 与 wait event fixture 为合成，不使用 SDK 执行器。C loopback 取固定 `7e27d1c` 的真实传输模块与本次真实 adapter，合成 upstream、identity 和随机端口；没有真实 daemon/模型/用户 capability。

| 证据 | 退出码 / 总数 | 结论 |
| --- | --- | --- |
| `concurrent-kernel-red.log` | 1 / 8，1过7失败，0跳过 | 基线缺少 createCliSender；原独立 CLI 拒绝作为对照通过 |
| `concurrent-kernel-gate-red.log` | 1 / 1，1失败，0跳过 | pre-ready 退出旧代码返回 not-started，未按契约抛 unknown |
| `concurrent-kernel-related.log` | 1 / 90，88过2失败，0跳过 | gate 修复后，仅两项旧分类预期仍期待 not-started；保留完整上下文 |
| `concurrent-kernel-final.log` | 0 / **103，103过、0失败、0取消、0跳过** | 6套受影响联合，最终产品/测试内容均已验证 |

最终命令：

```powershell
node --test tests/m6-concurrent-cli.test.mjs tests/m6-cli-admission.test.mjs tests/m6-mcp-run-guard.test.mjs tests/m6-cli-pin-capture.test.mjs tests/m6-run-guard.test.mjs tests/m6-mcp-private-config.test.mjs
```

本次新测试 21 项，覆盖初始 async getter 撤 active/取消/异常、request-ack 前撤 active/取消/代次改变/异常、scope 有效及 timeout 排空、配置构造后变更、旧 sender、未知/孤儿/错 tuple、普通对象伪造能力、实际代码 pin 变化、自有行篡改、重复 request、三处 journal 写失败、ack 后子进程退出仍 unknown、真实 C 长 RPC+CLI 默认等待期间的子回报。原 df8/0fc 回归和 12 项 Windows private store/launcher 回归也在最终联合中通过。

真实官方 CLI 的四个离线对照场景都通过并保留原退出值：默认 table `0`、显式 no-wait JSON `0`、原拒绝 JSON `1`、原 wait-error JSON `0`。分别与无 observer 的原版基线对照 stdout/stderr；并发入口与旧入口均相同。默认与 wait-error 等待期真实 adapter 的子回报可完成；原 send/wait 的协议类型、source、request/message IDs 和中文/引号/百分号/感叹号/&/CRLF prompt-file 的正文 hash 相符。不强制输出格式或提前结束原等待，不增加 finish 订阅。

版本 pin/四场景细节：`artifacts/m6-b/concurrent-kernel-official-proof.json`。红绿命令、退出码、总数及原始字节 SHA256：`artifacts/m6-b/concurrent-kernel-verification.json`。4 个改动 JS 文件 `node --check` 及最终 `git diff --check` 已检查；提交前再次检查 staged diff。

## 剩余边界与主会话下一步

- 本段只有可信同进程 server 可调用的内核，没有启动/新增 HTTP、pipe、认证服务，没有把用户的 `paseo send` 路由切到 coordinator。当前原独立入口遇未决 MCP 仍立即拒绝；不能报告端到端长 MCP+独立 CLI 产品目标完成。稳定提交后暂停交主会话审查，外部接线另段批准。
- 外部 IPC/peer/ACL/防重放、coordinator 断线监听与 formal open/issued 的实际接线、同 run refresh 重建 sender、跨进程原 argv/输出/取消生命周期尚未产品验证。新 pipe 不等于同 Windows SID 沙箱；I-3 仍排除同 SID 主动读文件/直连，ACL 只隔离其他用户。
- 原 stdio/FD/流/继承参数沿原 spawn 传递，已验证离线管道/文件输出；未验证 coordinator 执行位置下的真实 console/TTY/颜色及调用方 TERM/locale 传递，不自动加 no-color/JSON。env/cwd 由可信 runtime 固定，不接受 IPC 客户端任意指定。
- `--host/--home` 保留原 argv，本内核只证明受管 daemon 的身份/active；如何独立核 argv 最终目标与该 daemon 匹配仍属外部路由接线边界。不得把某 daemon 的 active 当作对其他 host 的授权。
- `run` 保持旁路：可能 createWorkspace/createAgent(initialPrompt)，output-schema 重试可再次 sendMessage，不受 send 单次 gate 全覆盖；`wait` 所核链路仅 wait_for_finish/timeline 观察，无 createAgent/业务 send。没有把它们纳入代理或长期持锁，精确源码位置沿用 `M6-B-并发发送方案.md` 的 run/wait 表。
- 已准入后 coordinator 重启不保证能接续原 child 的输出/等待；保留 durable 准入，绝不自动重跑。没有已持久结果的旧 CLI 保留 unknown；新 adapter 不从 PID/TTL/磁盘自建 active。
- **A 合并到最终审阅树后必须重新 capture pin**：本次 guard `e95974937e5ce36909d19f5020a277573a14b21aa7e120f9e0ac3b4d13cf865d`；observer `5df44933879d6f6923f423a5d32e71566cf340c833c1ec41a6b9e1471e47157b`。B 不修改 A pin；本离线 pin 只用于本次测试，不用于部署。

## 关键位置

- `stage/terminal-chat/native-run-guard.mjs:71`：一次性内部能力桥；`:75` 共用原 CLI 收据；`:155` 原 active/精确自有行复核；`:213` 固定 runtime sender。
- `stage/terminal-chat/native-cli-admission.mjs:74`：原 observer；`:100` 同步 claim；`:102` 最后同步核验/IDs/ack；`:120` pre-ready close 分类；`:128` 原入口与内部入口共用执行。
- `tests/m6-concurrent-cli.test.mjs`：本次并发、竞态、失败及真实 C loopback；`tests/m6-cli-admission.test.mjs`：真实官方 CLI 双入口四场景和两项旧拒绝分类增强。

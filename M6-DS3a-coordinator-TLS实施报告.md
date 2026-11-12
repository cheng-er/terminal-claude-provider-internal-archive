# M6-DS3a coordinator TLS 接线实施报告

状态：DONE。基线 `aefdda443b5b1285df0b528987cecf58bb026add`，分支 `terminal-native-ds3a-coordinator-tls-1112`；独立本地提交，未 push、未合其他树、未改历史。

本段只做 coordinator 的实际 TLS bootstrap、HTTPS listener 生命周期与 MCP 不可用降级。prepareRun 的 HTTPS URL、三处 `https` 期望、真实 Claude/daemon、业务 MCP 与部署留给 DS3b。

## 1. 结论

1. coordinator 只在 runtime 同时具备 `nativeMcpPrivateRoot`、`nativeMcpHttpsPort`、`nativeMcpTlsRef`、`nativeMcpTlsVerification` 时进入 MCP 模式；缺字段只记 `mcp-disabled`（`legacy-runtime` 或 `incomplete-runtime`），不签发任何 HTTP run config。
2. 拿锁后按裁定顺序构造 `assertRegistryOwner` → 带 `tlsVerification` 建 store → `registryTls.readServer` → `startNativeMcpTlsListener` → 以 listener 返回的 `origin`、`tlsRef`、owner 闭包组成冻结 tls 状态，并记录 `mcp-listening`。
3. bootstrap 任一步失败只记 `mcp-unavailable`（模块错误码），收口已建 listener/store，不抛到 coordinator 外层；HTTP hooks、终端循环和物理生命周期继续。
4. 旧/不全 runtime 的正式 open 不再等 20s；完整 runtime 的 open 先读 coordinator 现有 ndjson 的 MCP 状态（`mcp-listening` / `mcp-disabled` / `mcp-unavailable`），状态不可用即跳过 MCP 等待与签发。每个会话复用 `ManagedOwner.setMcpAvailability` 写 `mcp-control-unavailable` notice，binding 不会被标成 stopped/archived。
5. HTTP hook server 不再接收 `handleRequest: mcp.handle`；HTTP 只服务 hooks。
6. heartbeat 发现 token 不符或锁不可读时同步 `stopped=true`、`listener.stopAccepting()`、`void mcp.invalidate()`；prepareRun 入口增加同一 owner 谓词，锁丢失后在下一次 heartbeat 前即拒绝新 run。
7. 关闭顺序为 `mcp.invalidate()` → `listener.stopAccepting()` → `await mcp.close()` → `await listener.close()` → `managed.drain()` → `hookServer.close()` 及其余；`onUnavailable('close')` 为 no-op，`server-error` 走 `mcp.close()` 结算，不产生 `MCP_TLS_LISTENER_UNAVAILABLE_CYCLE`。
8. 未改已验模块：`git diff` 的 stage 变更恰好是白名单四个文件；16 个相关已验模块基线/当前 SHA256 全部相等（见 `artifacts/m6-ds3a-coordinator-tls/hashes.json`）。

## 2. 冻结接口（供 DS3b）

### 2.1 runtime 启用条件

```text
nativeMcpPrivateRoot && nativeMcpHttpsPort !== undefined &&
nativeMcpTlsRef !== undefined && nativeMcpTlsVerification !== undefined
```

`nativeMcpTlsVerification` 不合法时不降级：进入 MCP 模式后由 store/`readServer` 以稳定错误码失败。

### 2.2 `createNativeMcpCoordinator` 新增选项

| 选项 | 语义 |
|---|---|
| `tlsVerification` | 直接传给 `createNativeMcpPrivateStore`；缺失不自动补策略 |
| `https:()=>state` | tls 状态读取口；默认 `()=>null`，旧 HTTP 单测保持 |
| `listenerAlive:()=>boolean` | 并入 `activeConnection()`；默认 `true` |
| `ownerAlive:async()=>boolean` | prepareRun 入口锁谓词；默认 `null`（旧单测不启用） |

返回对象新增 `tls:()=>https()`。冻结的 tls 状态形状：

```js
Object.freeze({origin, tlsRef:Object.freeze({version,kind,id,sha256}), assertRegistryOwner})
```

`origin` 只取 `listener.origin`，不由 runtime 拼接。

### 2.3 coordinator 日志与状态

| 事件 | 字段 | 用途 |
|---|---|---|
| `mcp-disabled` | `reason: legacy-runtime \| incomplete-runtime` | 旧/不全 runtime |
| `mcp-unavailable` | `code`（模块错误码；server-error 时 `MCP_TLS_LISTENER_SERVER_ERROR` + `reason:'server-error'`） | bootstrap/运行期失败；不 dump 配置或材料 |
| `mcp-listening` | `origin`、`tlsRef`（id） | 启动成功；bridge 的状态信号 |
| `mcp-listener-close-error` / `mcp-close-error` | 安全 code | 失败收口诊断 |

### 2.4 bridge / owner

- `ManagedBridge`：新增 `mcpBootContext(runtime)` / `mcpListenerStatus(limitMs)`。完整 runtime 先等 coordinator 的状态事件（上限 10s），`unavailable` 即跳过；旧/不全 runtime 只做 1s 的就绪 context 探测，避免历史 20s 等待。状态读的是 coordinator 现有 ndjson，不新增持久 schema。
- `ManagedOwner`：构造新增 `mcpStatus:()=>{code}|null`。`mcp=null` 时在 tick 中调用现有 `setMcpAvailability`；`setMcpAvailability` 对无 mcp 的上下文使用稳定 challenge hash，不改变 `native-mcp-context.ready` 语义。

## 3. 裁定落实（1–8）

1. **启用条件**：`coordinator.mjs:69-96` 计算 `hasNativeMcp/completeNativeMcp`；不全只记 `mcp-disabled`，mcp 保持 null；HTTP 分支只留给旧单测（未从 `native-mcp-coordinator` 删除）。
2. **bootstrap 顺序**：`coordinator.mjs:35` 构造 owner；`:83` 传入 `tlsVerification/https/listenerAlive/ownerAlive`；`:84` `readServer`；`:85` listener；`:86-87` 冻结 tls 状态并以 listener origin 记 `mcp-listening`。未新增自连 `tls.connect` 核证书。
3. **失败收口**：`coordinator.mjs:88-95` 记 `mcp-unavailable`，`stopAccepting`/`close` 已建 listener，`mcp.close()` 收口 store/context；任一步失败都不抛出外层，不重生成材料、不换端口、不回退 hookPort。
4. **open 不卡**：`managed-bridge.mjs:35-44` 在 context 不可用时删除 `nativeMcpOpen`、保留既有 issued 记录并继续 open；`:53-78` 状态探测。`managed-owner.mjs:255` 在 mcp 为 null 时写 `mcpAvailability`/notice，不改变 binding 状态。
5. **HTTP hook server**：`coordinator.mjs:98` 只传 `{directory,port,log}`，删除 `handleRequest` 回调。
6. **锁丢失**：`coordinator.mjs:100` heartbeat 同步停 accept + `void mcp.invalidate()`；`native-mcp-coordinator.mjs:108` prepareRun 入口用同一 `ownerAlive` 拒绝。
7. **关闭顺序**：`coordinator.mjs:205-213` 按 invalidate → stopAccepting → mcp.close → listener.close → managed.drain → hookServer.close；`managed-bridge` 旧分支未改。
8. **已验模块不动**：仅四个白名单产品文件变更；`registry-tls`、`tls-listener`、`transport`、`run-guard`、`hook-request-target`、`hook-server` 前置拒绝、`native-mcp-private-config`、`managed-launcher`、`launch-trust`、`native-mcp-context` 等 SHA256 与基线一致。

## 4. 逐组红绿证据

新 suite：`tests/m6-mcp-coordinator-tls.test.mjs`（17 tests）；故障 seam：`tests/m6-mcp-coordinator-tls-preload.mjs`（只在测试子进程内替换，产品无开关）。

| 组 | 测试名（行号） | 结果 | 关键断言 |
|---|---|---|---|
| F1 | `F1 coordinator binds the provisioned HTTPS listener and HTTP hooks stay MCP-free`（:83） | pass | `mcp-listening.origin === https://127.0.0.1:<port>`；`tlsRef` 与 runtime 一致；真实 TLS 客户端 + CA 访问 `/` 得 404；HTTP hook 200；HTTP `/native-mcp/...` 404；preload 计数 `mcp-handle` 为 0 |
| F2 | `F2 an incomplete runtime disables MCP and hooks keep working`（:103） | pass | `mcp-disabled.reason=legacy-runtime`；无 `mcp-listening`；hook 200；exit 0 |
| F2 | `F2 formal open does not wait for a legacy MCP context`（:114） | pass | `open` 1.07s < 5s；boot 调用一次；intent 无 `nativeMcpOpen`；issued 为空 |
| F2 | `F2 the owner exposes MCP unavailable without stopping or archiving the binding`（:126） | pass | state 仍 `running`、未 archived；`mcpAvailability.code=MCP_DISABLED`；notice kind 正确；`managedNoticeEvent` 含提示 |
| F2 | `F2 managed start proceeds without MCP and creates the terminal`（:142） | pass | `createTerminal` 被调用；terminalId 写入；state `starting`；无 `nativeMcpLaunchContext` |
| F3 | `F3 invalid TLS policy ...`（:155） | pass | `mcp-unavailable.code=MCP_TLS_POLICY_INVALID`；无 listener；hook 200；exit 0；端口关闭 |
| F3 | `F3 a malformed TLS ref ...`（:167） | pass | code `MCP_TLS_REF_INVALID`；exit 0；端口关闭 |
| F3 | `F3 a corrupt TLS record ...`（:175） | pass | code `MCP_TLS_CORRUPT`；exit 0；无 listener |
| F3 | `F3 an owner rejection ...`（:185） | pass | preload 首次锁读返回错误 token；code `MCP_TLS_OWNER_REJECTED`；exit 0 |
| F3 | `F3 an occupied port ...`（:194） | pass | 测试自有 blocker 占用端口；code `EADDRINUSE`；hook 200；exit 0；关闭 blocker 后端口关闭 |
| F4 | `F4 replacing the coordinator lock ...`（:208） | pass | 替换 token 后 5s 内出现 `listener-stop-accepting`；新 HTTPS 请求 503/拒绝；exit 0 |
| F4 | `F4 prepareRun rejects immediately ...`（:222） | pass | 锁谓词为 false 时 `prepareRun` 拒绝 `MCP_UPSTREAM_UNAVAILABLE`（未到下一次 heartbeat） |
| F5 | `F5 graceful close follows invalidate, stop accepting, mcp close, listener close`（:235） | pass | spy 顺序：invalidate < stopAccepting < close-start < close-end < listener-close-start < listener-close-end |
| F5 | `F5 an in-flight MCP flow settles before close resolves`（:250） | pass | 上游收到请求后 `mcp.close()` 等待在途结算；`nativeRunStatus` 有 complete/unknown 结算行 |
| F5 | `F5 a settlement failure is aggregated ...`（:281） | pass | close 失败 → exit 1，stderr 含 `MCP_SETTLEMENT_FAILED`；listener 仍 close-start/end；无 UNAVAILABLE_CYCLE |
| F6 | `F6 a running listener server error ...`（:293） | pass | 注入自有 `server.emit('error')`；`mcp-unavailable` code `MCP_TLS_LISTENER_SERVER_ERROR`；`mcp-close-end` 结算；hook 继续 200；HTTPS 停止；stop 后 exit 1 保留主因 |
| F7 | `F7 the same TLS ref and port rebind ...`（:314） | pass | 二次启动同 ref/端口重新 `mcp-listening`；origin 相同；lock token/context bootToken/connectionNonce 均更新；HTTPS `/` 404 |

红：在 aefdda4 短路径副本中，代表性子集 F1/F2-disabled/F3-policy/F4-gate/F5-order/F6 为 **0 pass / 6 fail**，F7 单独 **0/1 fail**；失败均为行为性超时（等 `mcp-listening`/`mcp-disabled`/`mcp-unavailable`）或 `prepareRun` 缺拒绝，无 `ERR_MODULE_NOT_FOUND`。因基线每个缺 listener 的用例要等 20s，未在 240s 外控内跑完整 17 项；红日志保留代表性子集与 F7。

## 5. 验证命令与结果

| 项目 | 命令（cwd 树根） | exit | 计数 | 证据 |
|---|---|---:|---|---|
| 语法 | `node --check` 四个产品 + 两个新测试文件 | 0 | 6/6 | `checks.log` |
| 空白 | `git -c core.whitespace=cr-at-eol diff --check` | 0 | — | `checks.log`（普通 `git diff --check` 仅把既有 CRLF 报成 trailing whitespace） |
| 新 suite / 系统 Node v26.13.0 | `node --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 0 | 17 tests / 17 pass / 0 fail / 0 skip / 0 cancel；89.44s | `green-final-system.log` |
| 新 suite / 固定 Node24 v24.22.2 | `<node24> --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs` | 0 | 17/17；88.34s | `green-final-node24.log` |
| 定点回归 | `node --test --test-timeout=45000 tests/m6/coordinator-flow.test.mjs tests/m6/mcp-admission-period.test.mjs tests/m6/mcp-issued.test.mjs tests/m6/mcp-refresh-cycles.test.mjs tests/m6/mcp-open-publication.test.mjs tests/m6/mcp-takeover-recovery.test.mjs` | 0 | 36/36；90.24s | `regression-targeted-final2.log` |
| 回归瞬态 | 同上首次 | 1 | 35/36；`mcp-admission-period` 单个 `EPERM rename` | `regression-targeted-final.log`；单文件重跑 7/7 见 `regression-admission-period-retry.log` |
| HTTP19 | 先建 `tests/r3/tmp`，再 `node --test --test-timeout=45000 tests/r3/m5-3-http.test.mjs tests/r3/m5-3b-multi.test.mjs tests/m6-http-namespace.test.mjs` | 0 | 19/19；3.32s | `http19-final.log` |
| 旧 HTTP MCP 7 项 | `node --test --test-timeout=45000 tests/m6/mcp-coordinator.test.mjs` | 1 | 0/7（预期；实际 404 vs 旧期望 200/503） | `old-mcp-coordinator-expected-red.log` |
| 红基线 | 见 §4 | 1 | 0/6、0/1 | `red-baseline-subset.log`、`red-baseline-f7.log` |

固定工具实核：系统 Node `v26.13.0`；Node24 `v24.22.2`，SHA256 `1c331340fa6cac5e4294725959070a143fa0507195a78ad77eed7943f719aac9`；OpenSSL `C:/Program Files/Git/usr/bin/openssl.exe`，SHA256 `063e62dcc027fc5dbb1343de631f02a9291f8b1df0b4e37012e49a03d525aad4`。

## 6. 改动位置

| 文件:位置 | 说明 |
|---|---|
| `stage/terminal-chat/coordinator.mjs:16` | 引入 `startNativeMcpTlsListener` |
| `stage/terminal-chat/coordinator.mjs:24` | 增加 listener/tls/unavailable 状态变量 |
| `stage/terminal-chat/coordinator.mjs:35` | 只读 `coordinator.lock` 的 pid/token owner 谓词 |
| `stage/terminal-chat/coordinator.mjs:69-96` | 启用条件、四步 bootstrap、失败收口、`mcp-listening` |
| `stage/terminal-chat/coordinator.mjs:97-100` | owner `mcpStatus` 注入；HTTP hook 仅 hooks；heartbeat 锁丢失撤权 |
| `stage/terminal-chat/coordinator.mjs:205-213` | 裁定 7 关闭顺序与 AggregateError 汇总 |
| `stage/terminal-chat/native-mcp-coordinator.mjs:19-20` | 新工厂选项；store 传 `tlsVerification` |
| `stage/terminal-chat/native-mcp-coordinator.mjs:24` | `activeConnection` 并入 `listenerAlive()` |
| `stage/terminal-chat/native-mcp-coordinator.mjs:73` | 暴露 `tls()` 读取口 |
| `stage/terminal-chat/native-mcp-coordinator.mjs:108` | prepareRun 入口 owner 锁谓词 |
| `stage/terminal-chat/managed-bridge.mjs:35-44` | MCP 不可用时跳过签发并继续 open；保留既有 issued 记录 |
| `stage/terminal-chat/managed-bridge.mjs:53-78` | 完整 runtime 状态探测 + 旧 runtime 1s 短探测 |
| `stage/terminal-chat/managed-owner.mjs:30,42,255` | `mcpStatus` 注入；无 mcp 时复用 `setMcpAvailability` |
| `tests/m6-mcp-coordinator-tls.test.mjs:83-327` | F1–F7 共 17 项 |
| `tests/m6-mcp-coordinator-tls-preload.mjs:1-96` | 测试子进程 fake SDK、owner 首读、server-error、close 失败与调用顺序 seam |
| `M6-MCP必要路径验收工具清单.md` §3c | 本段 suite 命令、前置、超时、清理与预期红 |

## 7. 已验模块与白名单

`git diff --name-status aefdda4 -- stage` 只有：

- `M stage/terminal-chat/coordinator.mjs`
- `M stage/terminal-chat/managed-bridge.mjs`
- `M stage/terminal-chat/managed-owner.mjs`
- `M stage/terminal-chat/native-mcp-coordinator.mjs`

`hashes.json` 对 74 个 stage `.mjs` 逐一对比基线；`changed` 仅上述四个。16 个相关已验模块（`native-mcp-registry-tls`、`native-mcp-tls-listener`、`native-mcp-transport`、`native-run-guard`、`hook-request-target`、`hook-server`、`native-mcp-private-config`、`managed-launcher`、`native-mcp-launch-trust`、`native-mcp-context`、`native-mcp-admission`、`native-mcp-open`、`native-mcp-refresh`、`coordinator-lease`、`managed-boot`、`hook-interactions`）基线/当前 SHA256 全部相等。

## 8. 残余风险与范围外

1. **bridge 与 coordinator 的跨进程信号**：完整 runtime 下 bridge 读取 coordinator 现有 ndjson 的 `mcp-listening`/`mcp-unavailable`/`mcp-disabled`，上限 10s；不新增状态文件。若日志不可写或 coordinator 在 10s 内未给出状态，bridge 按不可用跳过 MCP 并继续 open（终端优先）。
2. **旧/不全 runtime 的短探测**：1s 内若存在已就绪且匹配当前 lock 的 context，bridge 保留旧 formal open 发布路径（兼容 `mcp-open-publication` 单测）；生产旧 runtime 无 context，1s 后跳过。若旧 issued 记录存在，保留它以不破坏后续 `save()`；旧记录在 mcp=null 时不会被使用。
3. **F7 的“旧 route”**：DS3a 不发布任何 run route，旧实例 route 是内存态；测试以新 lock token、新 context bootToken/connectionNonce 证明旧 authority 不被复用，而不是测试一条已存在的 HTTPS route（该路由要到 DS3b 才有）。
4. **F5 在途 flow**：使用 legacy HTTP route（本段不改 prepareRun URL）验证 transport close 等待在途结算；HTTPS route 的在途结算属于 DS3b。
5. **F6 在途结算**：子进程测试没有真实 route；断言 `onUnavailable → mcp.close()` 完成（`mcp-close-end`）并保持 hooks。真实 transport 在途结算由 F5 覆盖。
6. **server-error 关闭**：按原 listener 语义，`serverFailure` 会在最终 `listener.close()` 汇总，coordinator exit 1，保留主因；这是“不假报空闲”的预期，不是回归。
7. **证书过期/轮换**：过期即 MCP unavailable，不自动重签/换端口；轮换与维护另段处理。
8. **未覆盖**：prepareRun HTTPS URL、三处 `https` 期望、真实 Claude/daemon、真实业务 MCP、部署/CA 生命周期。
9. **CRLF**：仓库现有文件为 CRLF；普通 `git diff --check` 会把 CR 报成 trailing whitespace，本段按既有验收约定使用 `-c core.whitespace=cr-at-eol`。
10. **Windows 瞬态**：定点回归首次出现一次 `EPERM rename`（`mcp-admission-period`），单文件重跑 7/7，第二次全集 36/36；未改 `native-run-guard`。

## 9. 资源与清理

- 所有测试只使用测试自己 `net.listen(0)` 分配的随机 loopback 端口；未监听 `16868/18468/19660/19468/19662`，未触碰历史 PID 30336。
- 未启动真实 daemon、真实 Claude、模型或浏览器；coordinator 的 daemon 连接全部来自 preload fake。
- 测试 case 与 TLS 自有根在 `t.after` 清理；本次确认无本树 node 子进程残留；证据目录只保留日志/`hashes.json`/`manifest.json`；红基线短路径副本与 `debug-f5` 已删除。
- 检查时 16868/18468 有测试前已存在的监听（非本段启动），未触碰。

## 10. 交付

- 产品：四个白名单文件。
- 测试：`tests/m6-mcp-coordinator-tls.test.mjs`、`tests/m6-mcp-coordinator-tls-preload.mjs`。
- 文档：本报告；`M6-MCP必要路径验收工具清单.md` §3c/§5 更新。
- 证据：`artifacts/m6-ds3a-coordinator-tls/`（`manifest.json`、`hashes.json`、红/绿/回归/HTTP19 日志）。

## 返工 1（独验 R1–R3）

状态：DONE。基线/父提交 `0c0350628335862f616894620e1b102ce905c413`；本返工独立本地提交。R1–R3 全部处理；F6 真实在途 HTTPS route 结算、F7 已发布旧 HTTPS route 拒绝两项按裁定转 DS3b。

### 1. R1 状态通道

- **删除** `ManagedBridge.mcpListenerStatus`（不再读 coordinator ndjson，不把诊断日志当控制通道）。
- coordinator 在 registry 目录用现有 `atomicJson` 整体覆盖写 `native-mcp-status.json`，内容固定为 `{version:1,pid,token,state,code,at}`；`token` 为本次 `coordinator.lock` token，不含 origin/TLS/secret/路径。
- 写入时机（`coordinator.mjs:37,73,81,86,90,93,104,210`）：进入 MCP 流程 `starting`；旧/不全 runtime `disabled` + `MCP_DISABLED`；listener 就绪 `available`；bootstrap 失败 `unavailable` + 模块码；运行中 server-error `unavailable` + `MCP_TLS_LISTENER_SERVER_ERROR`；锁丢失 `unavailable` + `MCP_COORDINATOR_LEASE_LOST`；关闭 `unavailable` + `MCP_COORDINATOR_STOPPED`。
- bridge 读取（`managed-bridge.mjs:65-90`）：先 `readCoordinatorLease` 取当前 pid/token，仅当状态文件 pid/token 与 lease 完全一致才采信；缺失、pid/token 不一致、解析失败、`starting` 超时（默认 10s，`mcpStatusTimeoutMs` 可缩短）→ 一律 null/不可用。读取异常（EISDIR/EPERM 等）立即降级，不抛出。
- `available` 时才走 `readReadyMcpContext`；该步失败/超时（默认 20s，`mcpContextTimeoutMs` 可缩短）记录 `mcp-context-unavailable` 并返回 null，open 继续，不再抛 `MCP_UPSTREAM_UNAVAILABLE` 卡住终端。
- 旧/不全 runtime 的 1s 短探测保留，不读状态文件。`native-mcp-context` 的结构与 `ready` 语义未改。

### 2. R2 测试补齐

| 缺口 | 新增测试 | 结果 |
|---|---|---|
| listenerAlive gate | `R2 listenerAlive gate rejects prepareRun, acceptOpen and verifiedOpen without invalidating the connection`（test:272） | 绿；删除 `&&listenerAlive()` 变异后 0/1 fail（`Missing expected rejection`） |
| F2 逐缺字段 | `F2 a complete runtime missing port/tlsRef/verification disables MCP`（test:135 起 3 项） | 绿；均 `mcp-disabled.reason=incomplete-runtime`，状态文件 `disabled/MCP_DISABLED`，hooks 200，exit 0 |
| F3 bootstrap 失败后的正式 open | `R1 a full-runtime bootstrap failure lets the real bridge open continue with an unavailable notice`（test:386） | 绿；open <5s、无 `nativeMcpOpen`、binding 保持 running、`mcp-control-unavailable`，code `MCP_TLS_POLICY_INVALID` |
| F6 server-error 后的正式 open | `R1 a running server error lets the real bridge open continue with an unavailable notice`（test:399） | 绿；真实 coordinator + preload server error 后 open <5s、无 `nativeMcpOpen`、notice 存在、binding 保持 running |
| 状态文件边界 | `R2 status file missing, mismatch, corrupt, starting timeout, EISDIR and context failure all degrade`（test:291） | 绿；缺失/pid 错/token 错/损坏/starting 超时/EISDIR/available 但 context 失败均 null；匹配 available + ready context 正例成功 |
| F1 状态 | F1 新增 available/pid/token/code 断言 | 绿 |
| F4/F6 状态 | F4 新增 lease lost/stopped unavailable 断言；F6 新增 server-error 状态断言 | 绿 |

F3/F6 的 open 测试使用真实 `ManagedBridge.open`、真实 coordinator 子进程、真实 status 文件/lease 和 fake daemon；preload 只替换 fake SDK、server-error 与关闭顺序/失败 seam。未用 legacy HTTP 合成 route 冒充 HTTPS 在途/旧 route。

### 3. R3 证据

- 首轮证据仍在 `artifacts/m6-ds3a-coordinator-tls/`（`manifest.json`、`hashes.json`、红/绿/回归/HTTP19 日志），本轮以 `git add -f` 纳入提交。
- 返工证据在 `artifacts/m6-ds3a-coordinator-tls/rework1/`：`green-system.log`、`green-node24.log`、`red-r1-status-on-0c03506.log`、`mut-listener-gate.log`、`regression-targeted.log`、`http19.log`，以及 `evidence-sha256.json`。
- 首轮 `manifest.json` 的 `productCommit` 为 `0c03506…`，其 `changedFiles` 对应该提交；本轮 HEAD 已变，首轮 hash 只作历史证据，不作为本轮产品 hash 结论。`evidence-sha256.json` 记录首轮与返工证据文件的 SHA256 及字节数。

### 4. 返工验证

| 项目 | 命令/结果 | 证据 |
|---|---|---|
| 新 suite / 系统 Node | `M6_TLS_SHORT_ROOT=1 node --test --test-timeout=45000 tests/m6-mcp-coordinator-tls.test.mjs`；24/24 pass，exit 0，96.19s | `rework1/green-system.log` |
| 新 suite / 固定 Node24 | 同命令 + Node24；24/24 pass，exit 0，96.72s | `rework1/green-node24.log` |
| R1/R2 红（0c03506） | 短路径副本，`--test-name-pattern='R1 a running server error|R2 status file'`；0/2 fail，exit 1；server-error open 27.20s 后 `MCP_UPSTREAM_UNAVAILABLE`，状态文件测试 10.05s | `rework1/red-r1-status-on-0c03506.log` |
| listenerAlive 变异 | 自有 mut 副本删除 `&&listenerAlive()`；0/1 fail，exit 1 | `rework1/mut-listener-gate.log` |
| 定点回归 | 六文件同原单；36/36 pass，exit 0，88.13s | `rework1/regression-targeted.log` |
| HTTP19 | 同原单；19/19 pass，exit 0，3.30s | `rework1/http19.log` |
| 语法/空白 | `node --check` 6 文件 exit 0；`git -c core.whitespace=cr-at-eol diff --check` exit 0 | 本报告/`rework1/evidence-sha256.json` |

### 5. 改动位置（返工）

- `stage/terminal-chat/coordinator.mjs:24,37`：状态文件路径与 `writeMcpStatus`。
- `stage/terminal-chat/coordinator.mjs:73,77,81,86,90,93,104,210`：disabled/starting/available/unavailable/lease-lost/stopped 写入。
- `stage/terminal-chat/managed-bridge.mjs:14,53-90`：`mcpStatusTimeoutMs`/`mcpContextTimeoutMs`、`readMcpStatus`、lease 绑定、context 失败降级。
- `tests/m6-mcp-coordinator-tls.test.mjs:135,272,291,386,399`：F2 逐缺字段、listenerAlive、状态文件、F3/F6 正式 open 回归。
- `M6-MCP必要路径验收工具清单.md` §3c：`M6_TLS_SHORT_ROOT=1` 前置与返工 1 命令/结果。

### 6. 返工残余边界

1. 状态文件是瞬时覆盖记录，不是业务 schema；每次启动覆盖，旧文件 pid/token 不匹配即不采信。
2. bridge 在完整 runtime 下最多等状态 10s（可配置）；`available` 后 context 最多等 20s（可配置），失败均降级继续 open。状态文件写失败只记诊断，bridge 以缺失/超时按不可用处理。
3. 运行期 `available` 被读到时若 server-error 恰在 `readReadyMcpContext` 期间发生，bridge 可能仍签发一次 open；coordinator 的 `activeConnection/listenerAlive` 会拒绝该 open，owner 现有通道会显示不可用。该竞态未作为已证实签发问题；R1 回归测试的是错误后 open。
4. F6 的真实在途 HTTPS route 结算、F7 对已发布旧 HTTPS route 的拒绝，按裁定转 DS3b；本段 F5 的 legacy HTTP route 只验证 transport 结算原语。
5. 未启动真实 daemon/Claude/模型/浏览器；未改用户 CA/env/配置；未触碰禁用端口或历史 PID 30336。

## 返工 2（只修 R4）

状态：DONE。基线/父提交 `9fa695643d8cedfcf743b6b91311a313fab6292d`；本返工独立本地提交。只改 `coordinator.mjs`，未改已验模块、`native-mcp-context`、`atomicJson`、`logging`、listener。

### 1. R4 修复

- **状态发布串行链**（`coordinator.mjs:37-58`）：`mcpStatusDesired` 保存最新期望状态，`publishMcpStatus` 一次只 `await atomicJson` 一次；写完后若期望已变，继续写下一次。每次循环取当时最新的 `mcpStatusDesired`，不在入队时捕获旧值。慢的 available rename 会阻塞后续 unavailable；最终落盘顺序与最新状态一致。
- **终态闩锁**：`queueMcpStatus` 在 `unavailable`/`disabled` 入队时同步设置 `mcpStatusTerminal`；之后 `available`/`starting` 调用直接返回，不再发布。bootstrap 的 available 只有在闩锁未触发且 listener 仍就绪时调用。锁丢失、server-error、关闭都会先设闩锁再入链。
- **context 不复活**（`coordinator.mjs:58,152`）：新增 `mcpCurrent=()=>!!mcp&&!mcpStatusTerminal&&mcpListenerReady&&!stopped`；主循环在 `mcp.connecting()` 前、`mcp.connected(nonce)` 前各检查一次；`connected` 返回后若 `mcpCurrent()` 已为 false（server-error/lock/close/stop），立即 `mcp.invalidate()` 把 ready 写回 false。bootstrap 成功路径也只在 `!mcpStatusTerminal` 时设 `mcpListenerReady=true` 并发布 available。
- 旧/不全 runtime、bridge 状态文件读取、1s 短探测、owner notice 均保持返工 1 行为；未新增模块或 schema 字段。

### 2. 测试

| 项目 | 测试/结果 |
|---|---|
| R4 正式回归 | `R4 a delayed available publication cannot overwrite server-error unavailable or revive context and issue an open`（test:417）：慢 available rename 1600ms + 100ms server-error；最终 status `unavailable`、context `ready:false`、真实 `ManagedBridge.open` <5s、无 `nativeMcpOpen`。新 25 项全绿 |
| 锁丢失不再 available | F4 在状态 unavailable 后延时 500ms 再读，断言不是 available（test:255） |
| 关闭不再 available | F5 graceful close 在 stop 后断言状态 unavailable（test:318） |
| 原有 24 项 | 全部保持通过 |

### 3. 红绿证据

| 项目 | exit/计数/时间 | 证据 |
|---|---|---|
| 新 suite / 系统 Node | 0；25 tests / 25 pass / 0 fail / 0 skip / 0 cancel；103.25s | `rework2/green-system.log` |
| 新 suite / 固定 Node24 | 0；25/25；102.93s | `rework2/green-node24.log` |
| R4 红（9fa6956） | 1；0/1 fail；最终状态被 late available 覆盖为 `available` | `rework2/red-r4-on-9fa6956.log` |
| 定点回归 | 0；36/36；86.37s | `rework2/regression-targeted.log` |
| HTTP19 | 0；19/19；3.28s | `rework2/http19.log` |
| 语法/空白 | `node --check` coordinator + 两个测试 seam exit 0；`git -c core.whitespace=cr-at-eol diff --check` exit 0 | `rework2/hashes.json` |

### 4. 改动位置（返工 2）

- `stage/terminal-chat/coordinator.mjs:37-58`：状态发布链、最新期望状态、终态闩锁、`mcpCurrent`。
- `stage/terminal-chat/coordinator.mjs:94,102,107,111,114,125,231`：disabled/starting/available/unavailable/lease-lost/stopped 改走 `queueMcpStatus`；available 受闩锁保护。
- `stage/terminal-chat/coordinator.mjs:152`：主循环 connecting/connected 前检查，connected 后失效立即 invalidate。
- `tests/m6-mcp-coordinator-tls.test.mjs:255,318,417`：锁丢失/关闭不再 available、R4 时序回归。
- `tests/m6-mcp-coordinator-tls-slow-status.mjs`：测试专用延迟 seam。
- `M6-MCP必要路径验收工具清单.md` §3c-2：返工 2 命令、短根前置、结果。

### 5. 返工 2 残余边界

1. R4 已消除“late available 覆盖 unavailable”和“关闭后 connected 重写 ready context”。状态链的最终落盘为最新期望状态；终态闩锁在进程内单实例有效，重启后由新 lock token/新状态覆盖。
2. bridge 在 server-error **之前**已读到 available 且 context 已 ready 的窄竞态仍可能签发一次 open；coordinator 的 `listenerAlive/activeConnection` 会拒绝该 open，owner 既有通道显示不可用。该竞态不是 R4 的 late-overwrite/context-revive，未在本段扩大处理。
3. F6 真实在途 HTTPS route 结算、F7 已发布旧 HTTPS route 拒绝仍按裁定转 DS3b。
4. 未启动真实 daemon/Claude/模型/浏览器；未改用户 CA/env/配置；未触碰禁用端口或历史 PID 30336。

## 返工 3（只补 R5 测试，不改产品）

状态：DONE。基线/父提交 `8a4085cc50a59ebd520892dc01273b1f952432b5`；本返工独立本地提交。**stage 无改动**；只新增测试 seam 和测试。

### 1. R5 测试

- 新增 `tests/m6-mcp-coordinator-tls-early-listener.mjs`：测试子进程内 hook `native-mcp-tls-listener.mjs?real`，在真实 HTTPS server 已 `listen`、但 `startNativeMcpTlsListener` 尚未返回 coordinator 时 `server.emit('error')`，等待 30ms 后返回。无产品故障开关。
- 新增 `R5 a listener server error before the listener returns locks MCP unavailable and prevents open issuance`（test:436）：等待 `mcp-unavailable`/`mcp-close-end`，断言最终 status `unavailable`、context `ready:false`、真实 `ManagedBridge.open` <5s、`openFailed:false`、无 `nativeMcpOpen`。
- 现有 25 项保持通过，合计 26 项。

### 2. 辨错证据

| 变异 | 检查 | 结果 | 证据 |
|---|---|---|---|
| 删终态闩锁（`mcpStatusTerminal={state,code};`） | R5 early-listener | 0/1 fail，exit 1；最终 status 停留 available | `rework3/mut-no-latch.log` |
| 用逐次 `atomicJson` 替换发布链 | 原 R4 delayed available | 0/1 fail，exit 1；最终 status 停留 available | `rework3/mut-no-serial.log` |

两条变异副本均从当前提交复制，只改该行/该段，运行后丢弃；未改实施树。

### 3. 验证

| 项目 | exit/计数/时间 | 证据 |
|---|---|---|
| 新 suite / 系统 Node | 0；26 tests / 26 pass / 0 fail / 0 skip / 0 cancel；111.36s | `rework3/green-system.log` |
| 新 suite / 固定 Node24 | 0；26/26；110.37s | `rework3/green-node24.log` |
| 定点回归 | 0；36/36；85.06s | `rework3/regression-targeted.log` |
| HTTP19 | 0；19/19；3.30s | `rework3/http19.log` |
| stage | `git diff --name-status 8a4085c -- stage` 为空；`node --check` 测试 seam exit 0；`git diff --check` exit 0 | `rework3/hashes.json` |

### 4. 残余边界

- 产品行为与返工 2 相同；本轮不重开 R4，只把 early-listener 分支纳入长期回归。
- 返工 2 的窄边界（server-error 前 bridge 已读 available 且 context ready 可能签发一次 open，但 authority gate 拒绝）仍转 DS3b 整合处理。
- F6 真实在途 HTTPS route 结算、F7 已发布旧 HTTPS route 拒绝仍转 DS3b。
- 未启动真实 daemon/Claude/模型/浏览器；未改用户 CA/env/配置；未触碰禁用端口或历史 PID 30336。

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

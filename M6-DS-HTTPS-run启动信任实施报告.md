# M6-DS HTTPS run 启动信任实施报告

状态：**DONE**（DS1b 模块级完成；未接 coordinator、未运行真实 Claude/daemon、未部署。不是 MCP 整体产品通过）

## 1. 范围与基线

- 工作树：`C:/Users/程环宇/.paseo/worktrees/1qvms7fx/terminal-native-ds-mcp-integration-1112`
- 基线 HEAD：`f75c52ca20b8d1235f26dd7ecec563308ed09ea0`
- 任务单 SHA256：`d3a1bc944036c3ccdd08959ad57fd59a5f0321b5aef42751c357a065a1b6cd2c`（已核）
- Node：`v26.13.0`
- 本段只做第二段必要路径：原 Windows 私密 store 发行 HTTPS run record + 公开 CA 副本，原 managed-launcher 安全消费；不接 coordinator/listener，不部署，不运行原 Claude/daemon/模型。

## 2. 变更文件（白名单内）

| 文件 | 变更 |
|---|---|
| `stage/terminal-chat/native-mcp-private-config.mjs` | 扩展 HTTPS run 创建/读取/撤销与 launcher 验证；旧 HTTP 低层契约保留 |
| `stage/terminal-chat/managed-launcher.mjs` | HTTPS 模式 program/hash/CA 复核与仅子环境 CA 注入 |
| `stage/terminal-chat/native-mcp-launch-trust.mjs` | 新增纯局部校验辅助（origin/ref/identity/CA/program/env） |
| `tests/m6-mcp-https-run.test.mjs` | T1–T4 |
| `tests/m6-mcp-https-launch.test.mjs` | T5–T8 |
| `tests/m6-mcp-https-fixture.mjs` | 复用已验 TLS 生成/短根/ACL 方法的夹具 |

未改：`native-mcp-registry-tls.mjs`、`native-mcp-tls-listener.mjs`、`native-mcp-transport.mjs`、`hook-server.mjs`、`hook-request-target.mjs`、`native-run-guard.mjs`、windowsAcl 脚本文本/权限策略、B/C 模块、部署/全局 hooks/pin。旧产品 hash 复核见证据 `verification.json`。

## 3. 已实现接口与记录

### 3.1 `createRunConfig` 新增可选 `https`

```js
createRunConfig({owner,serverName,localUrl,existingServerNames,
  https:{origin,tlsRef,assertRegistryOwner}})
```

- `origin` 必须是 `https://127.0.0.1:<显式非 443 端口>`，无末尾 slash/path/query/hash；`localUrl` 必须同 origin + `/native-mcp/<8..128 合法 suffix>`。
- `tlsRef` 严格 4 字段 `registry-tls` ref；`assertRegistryOwner` 只透传给已验 `registryTls.readTrust`，内部真实验证，不接受 caller 自报 caPem/caPath/caHash。
- 读取验证后的公开 CA，核字节摘要等于 `readTrust.caSha256`，把 `ca.pem` 与 `record.json`、`config.json` 通过原 `windowsAcl create` 写入同一 run UUID 目录；无私钥/leaf/上游 cap。
- record 保留原字段并增加 `transport:'https'`、`origin`、`tlsRef`、`caSha256`、`tlsIdentity`（`readTrust.identity` 防御复制）；config 仍 `type:'http'`，URL 为 HTTPS；每 run 新随机 bearer；Ref 形状仍为 4 字段。
- `readTrust` 之后到 create 之前同步复检：公开 CA 摘要、X509 CA 自身身份/有效窗口、`tlsIdentity` 的 registry 物理身份/SID/时间、原未决 gate；create 后再按三件精确读回复核，失败不返回可用 Ref。

### 3.2 `verifyRunConfig` / `readRunAuth` 新增 `options.https`

- 期望仅 `{origin,tlsRef}`，无 callback。
- HTTPS record 必须提供期望且精确匹配；旧 HTTP 在提供期望时返回 `MCP_PRIVATE_LEGACY_HTTP`，不返回 secret/path；HTTPS record 无期望明确拒绝（`MCP_PRIVATE_HTTPS_EXPECTED`）。
- 读取 record/config/ca 三件，`windowsAcl` 精确目录、owner/protected/非 reparse；校验 config 摘要、HTTPS URL origin/route、CA 摘要、X509 CA 身份/有效窗口、`tlsIdentity` 的 registry 物理身份/SID/时间。
- `verifyRunConfig` 返回原字段 + `transport/origin/tlsRef/caPath/caSha256/tlsIdentity`；`readRunAuth` 返回原 routePath/secret + `transport/origin/tlsRef`（不返回 CA 内容）。
- `revoke` 先读 record 判别 transport，再精确读 2/3 件并删除；不遗留未说明 `ca.pem`，不主动 revoke 旧 run。

### 3.3 `verifiedNativeMcpLaunchConfig` HTTPS 模式

- runtime 固定字段：`nativeMcpHttpsPort`（1..65535，排 443）、`nativeMcpTlsRef`、`nativeMcpTlsVerification`、`claudePath`、`claudeSha256`；任一半对/缺失明确拒绝，不回旧 HTTP。
- 首阶段只接受 `job.registry/terminal-chat-runtime.json` 这一默认 runtime 的同一规范物理文件；自定义 runtime 路径返回 `MCP_PRIVATE_RUNTIME_UNSUPPORTED`。
- launcher 不调用 `registryTls.readTrust/readServer`、不伪造 owner；用 runtime 构造期望 origin/tlsRef，调用 locked `verifyRunConfig` 消费真 owner 已发行的受保护 record + 公开 CA 副本。
- 最后一个 await 后再次 `assertLaunch()` 并独立重读 current/pending context/ref/formal，比较是否与初次一致；不一致拒绝旧 job。
- 返回冻结的 program/hash/trust 数据；`job.program` realpath 必须等于 `runtime.claudePath`，sha256 匹配 `runtime.claudeSha256`，仅 native `.exe`，拒 `.cmd/.bat`。

### 3.4 launcher CA 策略

- `nativeEnvironment(job,process.env)` 得到真实有效 env；仅 HTTPS 模式应用 CA。
- `NODE_EXTRA_CA_CERTS` 未设置/空：仅本次子 env 设置已验 `caPath`。
- 非空：仅当物理文件正是该 `caPath` 且摘要一致才保留/允许；其他来源（含用户已有 CA）返回 `MCP_LAUNCH_CA_CONFLICT`，不 spawn，不读取/改写用户 CA 内容，不丢原值、不拼 bundle、不写全局环境。
- Windows 变量名大小写别名/多值冲突拒绝；spawn 前同步复核 CA 摘要/有效窗口、program realpath/hash；`process.env` 不改。

## 4. 失败模式 → 测试证据

最终绿灯：两套新 suite 联合 **9/9 pass，0 fail/skip/cancel，exit 0，69.39s**；旧 private12 **12/12 pass，exit 0，36.75s**。

| 组 | 测试 | 覆盖 | 结果 |
|---|---|---|---|
| T1 | `T1 HTTPS run config is a protected three-file public-trust attachment with a fresh bearer` | 三件 protected、公开 CA 字节匹配、无 key/cap、独立 store 同 owner 读取、两 run 不同 secret | pass |
| T2 | `T2 HTTPS expectation is mandatory and strict; legacy HTTP and ambiguous origins are explicit rejects` | 旧 HTTP+期望 `LEGACY_HTTP`、HTTPS 无期望拒绝、错 origin/tlsRef、localhost/HTTP/443/userinfo/query/path 歧义、错期望写前无记录 | pass |
| T3 | `T3 owner failure, unresolved sends, argument mutation, CA change and stale lease fail closed` | owner false/throw、未决 unknown 阻止创建/撤销、await 中数组突变被防御复制、CA 中途变更拒绝、失效 lease | pass |
| T4 | `T4 record/config/CA tamper, ACL, junction and registry/time mismatch are rejected without key copies` | config/CA/record 篡改、ACL 扩大、junction、registry 物理替换、时间身份篡改；私钥只在原保护根 | pass |
| T5 | `T5 current, pending and post-await formal checks reject stale authority; same physical refresh keeps run CA/ref` | 当前/pending 正确通过；旧 job/旋转 ref 拒绝；同 physical formal refresh 保留 run CA/ref；末次 await 后 context 变更拒绝 | pass |
| T5b | `T5b pending takeover HTTPS target passes only with dispatched target context and current source generation` | pending HTTPS 原检查 + source generation 失效拒绝 | pass |
| T6 | `T6 program/hash/runtime/CA mismatches refuse before spawn; normal child env carries only the verified CA` | 错 program/hash、`.cmd` 伪装、自定义 runtime、缺失字段、CA 变更均 exit 非 0/marker 0；正常真实 Node 子进程 argv/退出不变 | pass |
| T7 | `T7 CA env is local, empty/same-path accepted, conflicts rejected without reading or changing user files` | 无 CA/空/同路径同摘要成功；不同文件、多值、大小写别名、job.env 冲突拒绝；合成占位文件字节不变、global env 不变 | pass |
| T8 | `T8 read EIO and removal failure preserve the primary failure and never publish a usable reference` | 读 EIO 不产生 Ref；移除失败保留记录且不自动清理；恢复后可正常 revoke | pass |

红证据（临时恢复 HEAD 产品文件，保留新 helper/tests；之后原样恢复并复核 SHA）：

- `node --test --test-timeout=45000 tests/m6-mcp-https-run.test.mjs` → exit 1；4 fail / 0 pass。
- `node --test --test-timeout=45000 tests/m6-mcp-https-launch.test.mjs` → exit 1；5 fail / 0 pass。
- 日志：`artifacts/m6-ds-https-run/run-red.log`、`launch-red.log`。早期 `run-attempt1..3.log` 是测试侧断言修正过程，最终以红/绿灯日志为准。

## 5. 检查与资源

- `node --check` 6 个改动/新增 JS：全部 exit 0。
- `git diff --check`（工作树非日志内容）：exit 0；`git diff --cached --check` 对两份原始红日志报 trailing whitespace（Node 输出原样），非日志文件检查 exit 0。按任务单原始失败日志不改字节，报告区分此为日志原始空白，不是产品/测试新增问题。
- 敏感材料扫描：改动/新增文件中无字面 PEM/私钥/真实 Bearer；测试只在自有短根运行时生成 1 天合成材料。
- 未启动 daemon/真实 Claude/模型/浏览器/监听端口；未触碰 `16868/18468/19660/19468/19662`、历史 PID 30336、用户 CA/env/配置或其他树/index。
- 测试 `cleanupRunRoot()` 只清自有 run 根；结束后无残留 `run-*`/ChildProcess。证据目录 `artifacts/m6-ds-https-run/`。

## 6. 未决风险与边界

1. **未接 coordinator/listener**：本段只证明 store/run record/launcher 消费；listener 启动、路由、共享 hook server 挂载、transport 组装仍待第三段。
2. **不是真实 Claude 产品验证**：T5–T7 用系统 Node `.exe` + 无模型子 fixture；`--mcp-config` 与真实 Claude 的端到端绑定未跑，不能宣称原 Claude MCP 可用。
3. **CA 兼容范围窄**：首阶段只支持单值、物理同一 `caPath` 的 `NODE_EXTRA_CA_CERTS`；不支持任意既有额外 CA/多值/bundle，冲突时明确拒绝。
4. **同 SID 瞬态边界**：record/CA 是受保护公开信任附件，不是监听健康证明，也不是同用户沙箱；不宣称跨进程文件事务。
5. **孤儿处理**：写入后复核失败可能留下受保护孤儿；不自动采用/清除，符合任务单。
6. **T8 注入限制（返工 1 已补证）**：读 EIO 与移除失败已实测；create-write 失败及“写入失败+清理失败”组合已用自有子进程内的 `child_process.execFileSync` + `syncBuiltinESMExports` 局部替换成功注入，仅匹配本次 fixture root，finally 还原，未加产品故障开关。原“无安全注入点”说法已撤回。
7. **程序限制**：只接受 native `.exe`；未来端到端必须绑定原 Claude 实际程序与 hash，不能沿用测试 Node。
8. **旧 HTTP 未升级**：旧低层方法保持兼容，旧文件不升级；旧 HTTP 不是新路径可用证明。未部署、未重捕最终 pin。

## 7. 关键位置

- `stage/terminal-chat/native-mcp-private-config.mjs:172`：HTTPS `createRunConfig` 分支（readTrust、CA 副本、三件写入、末次复核）。
- `stage/terminal-chat/native-mcp-private-config.mjs:198`：`verifyRunConfig` HTTPS 期望/三件校验。
- `stage/terminal-chat/native-mcp-private-config.mjs:217`：`readRunAuth` HTTPS 返回。
- `stage/terminal-chat/native-mcp-private-config.mjs:233`：`revoke` 按 transport 精确删除。
- `stage/terminal-chat/native-mcp-private-config.mjs:273`：`verifiedNativeMcpLaunchConfig` HTTPS/legacy 分流与末次 context 复核。
- `stage/terminal-chat/native-mcp-launch-trust.mjs:17`：HTTPS origin/localUrl/ref/identity 严格解析。
- `stage/terminal-chat/native-mcp-launch-trust.mjs:72`：registry/CA/时间身份当前性校验。
- `stage/terminal-chat/native-mcp-launch-trust.mjs:101`：`NODE_EXTRA_CA_CERTS` 本地注入/冲突拒绝。
- `stage/terminal-chat/managed-launcher.mjs:17`：HTTPS 模式 program/CA 复核与子 env 注入。
- `artifacts/m6-ds-https-run/verification.json`：文件 SHA、红绿命令/计数、未触碰 hash、资源 0。
- `artifacts/m6-ds-https-run/final-green.log`、`private12-green.log`：首轮原始日志。

## 8. 返工 1（独验 R1–R3）

基线：`aefdda443b5b1285df0b528987cecf58bb026add`。本轮只修 R1/R2 产品缺口，补 R3 测试证据；未扩大范围。

### R1 — 真实 lease 在 `readTrust` 期间结束后仍发布

- 红：新增 `T3b`，真实 `withNativeRunLease` + 可控 Promise；lease 回调结束、锁释放后放行 owner Promise。aefdda4 产品返回可用 Ref，测试按预期失败：`run-red.log` exit 1，tests 5 / pass 4 / fail 1。
- 修：`createRunConfig` 接收原 opaque lease；在 `readTrust` 及同步 CA/identity 复核之后、`create` 发布之前，调用原 `assertNativeRunLease` 重核同一 lease；`create` 继续做全未决 gate 检查。ordinary/locked 两条路径都由包装器传入原 lease，未新增锁/授权表/store。
- 绿：`green-node26.log` 12/12；`green-node24.log` 12/12。另补“末次 await 中 gate 从允许变为未决”断言：在 owner 回调内写入本次自有未决 receipt，创建被 `NATIVE_RUN_SEND_UNRESOLVED` 拒绝，且无 run 目录。
- 位置：`stage/terminal-chat/native-mcp-private-config.mjs:244`（wrapper 传 lease）、`:188`（末次 await 后重核）。

### R2 — launcher 自身最后 await 后未重核 context/身份

- 红：新增 `T5c`，真实 launcher + 本次自有 preload；在 helper 最终 program 检查触发时用 `queueMicrotask` 把 managed binding 的 `openGeneration` 从 formal:1 改为 formal:2。aefdda4 launcher 仍 spawn，测试失败：`launch-red.log` exit 1，tests 7 / pass 6 / fail 1。
- 修：导出 `assertNativeMcpLaunchContext(job,mode)`，与 helper 内复核共用 `launchAuthority`/`assertLaunchAuthority`；`managed-launcher` 在 `await verifiedNativeMcpLaunchConfig` 返回后、推入 `--mcp-config`/spawn 之前，重新调用原 `assertLaunchBinding(job)` 并重核 current/pending context/ref/formal。未改 takeover 产品、历史 job/launch/receipt。
- 绿：同上 12/12 双 Node；T5b pending 正常路径仍通过。
- 位置：`stage/terminal-chat/native-mcp-private-config.mjs:274`（导出复核）、`stage/terminal-chat/managed-launcher.mjs:16`（最后 await 后重核）。

### R3 — 写入失败与清理失败组合缺证

- 新增 `T8b`：自有子进程内局部替换 `child_process.execFileSync` 并 `syncBuiltinESMExports`，只匹配本次 fixture root 的 `create`/`remove`；finally 还原。未增加产品故障开关，未复制私钥。
- 证据 `rework1/fault-result.json`：create 失败保留 `MCP_PRIVATE_ACL_FAILED`、无 Ref、留下 `record.json` 部分受保护孤儿；随后 write 失败叠加 remove 失败，主失败与清理失败均保留，已成功 Ref 仍可读；两个受保护孤儿均未被自动采用/清理，恢复后新 create 获得新 UUID。
- 该组为测试证据补齐，未发现需修改的产品行为；原报告“无安全注入点”说法已更正。
- 位置：`tests/m6-mcp-https-launch.test.mjs` 的 `T8b`；证据 `artifacts/m6-ds-https-run/rework1/`。

### 返工验证

- Node26 新两 suite：exit 0；12/12；`rework1/green-node26.log`（99.42s）。
- Node26 private12：exit 0；12/12；`rework1/private12-node26.log`（38.83s）。
- 固定 Node24.22.2 新两 suite：exit 0；12/12；`rework1/green-node24.log`（96.72s）；Node24 SHA 与派单一致。
- `node --check` 4/4 exit 0；`git diff --check` exit 0；diff 仅 2 产品 + 2 测试。
- 资源：无 daemon/真实 Claude/模型/浏览器/监听端口；无禁端口/PID30336/用户 CA/env；无残留 run 根/子进程。

### 残余边界

- 仍未接 coordinator/listener、真实 Claude、业务 MCP 或部署；不能据此宣称整体产品通过。
- R1 只保证“同一 lease 在末次 await 后仍有效才发布”；同 SID 文件替换的 OS 级瞬态边界保留。
- R2 的重核与 spawn 之间仍是同步窗口；不宣称跨进程文件事务。
- R3 的注入限于测试自有子进程和本次 fixture root。

## 9. 返工 2（复验 N1/N2）

基线：`5b8773ddbd0661ae61f0c9dfca143866eb9a0eb3`。复验确认 R2/R3 已解决，但 R1 因 N1 回归：wrapper 把内部 `{lease}` 追加到 caller 全部实参之后，`locked.createRunConfig(input,{})` 的第二实参被当成 guard，真实内部 lease 被挤到第三位忽略，导致 lease 在第二次 owner await 中结束后仍发布可读 Ref。

### N1 — 内部 lease 通道与 caller 实参分离

- 红：新增 `T3c`，在第二次 `assertRegistryOwner` await 中结束 lease 后释放；分别传多余第二实参 `{}`、`undefined`、伪造 `{lease:{}}`。5b8773d 产品对前两者仍返回可用 Ref，测试失败：`n1-red.log` exit 1，T3c Missing expected rejection。
- 修：为六个操作声明固定 arity；wrapper 只转发声明的 caller 实参，内部 guard 作为独立参数传入，多余实参（含伪 lease）不参与 guard。`createRunConfig` 要求内部 `{lease}` 存在，缺失即 `NATIVE_RUN_LOCK_REQUIRED`；`readTrust` 及同步复核后无条件重核同一 lease，再进入 create；gate 检查保持不变。
- 同口径处理的操作：`createUpstreamSnapshot`(1)、`readUpstreamSnapshot`(2)、`createRunConfig`(1)、`verifyRunConfig`(2)、`readRunAuth`(2)、`revoke`(2)；不再有 rest 实参顶替内部 guard 的路径。
- 绿：标准单参数 locked 调用成功；三种多余实参均在 lease 失效后拒绝且无 run 目录。Node26 新两 suite 13/13；Node24 13/13；private12 12/12。
- 位置：`stage/terminal-chat/native-mcp-private-config.mjs:173`（内部 lease 必需）、`:189`（无条件重核）、`:241`（arity）、`:245-246`（wrapper 只转发声明实参）。

### N2 — T8b 故障子进程恢复顺序

- 将 `const f`、`original=cp.execFileSync`、`patch` 移到 `try` 外；`finally` 先 `patch(original)`（含 `syncBuiltinESMExports`）再 `cleanupRunRoot()`，失败路径也不会把替换后的绑定带入清理。
- T8b 证据输出改到 `artifacts/m6-ds-https-run/rework2/`；首轮已提交的 `rework1/fault-result.json` 已恢复原字节（SHA `f0f799...9055`），未被本轮覆盖。
- 位置：`tests/m6-mcp-https-launch.test.mjs:77` 起 T8b 子进程脚本。

### 返工 2 验证

- Node26 新两 suite：exit 0；13/13；126.51s；`rework2/green-node26.log`。
- Node26 private12：exit 0；12/12；38.68s；`rework2/private12-node26.log`。
- 固定 Node24.22.2 新两 suite：exit 0；13/13；100.30s；`rework2/green-node24.log`；SHA 与派单一致。
- `node --check` 3/3 exit 0；`git diff --check` exit 0；diff 仅 private-config + 两个测试；managed-launcher/helper 无本轮改动。
- 首轮 `rework1/fault-result.json` 恢复后 SHA 与提交一致；新证据目录 `rework2/`。

### 残余边界

- 仍未接 coordinator/listener、真实 Claude、业务 MCP 或部署；不能据此宣称整体产品通过。
- 多余 caller 实参按设计被忽略而非报错；这是“只转发声明 input”的选择，标准调用不受影响。
- 同 SID 文件替换、R2 同步窗口、R3 注入范围等边界同返工 1，未扩大声明。

# M6-DS-TLS 私密材料实施报告

## 0. 状态、基线与结论

- 基线：`a31836bec476aa112392696bd638979e03b54989`（branch `terminal-native-ds-tls-store-1112`，初始干净）。
- 本树：`C:/Users/程环宇/.paseo/worktrees/1qvms7fx/terminal-native-ds-tls-store-1112`。
- 本次独立提交：见最终回报的 HEAD；本报告与代码/测试/证据随该提交，不改写基线、不 push/merge。
- 结论：DS-1a 的不可变 registry TLS 私密材料保存/核验原语已完成。新增 9/9 测试通过，原 private 12/12 通过；联合 identity 的 5 个失败在固定基线 `a31836b` 上完全相同，属于既有 Node v26 + `cmd.exe` 中文空格路径编码问题，不是本单回归。
- 未做：未签发/部署证书，未接 listener/CLI/用户 CA/旧会话，未实现 registry 锁、自动清理、轮换、删除、枚举发现或后台 GC。

## 1. 完成判据对照

| # | 判据 | 结果 | 证据 |
|---|---|---|---|
| 1 | 沿原 `windowsAcl` 机制新增 `registryTls` 命名空间 | ✅ | `native-mcp-private-config.mjs` factory 薄组合；`native-mcp-registry-tls.mjs` |
| 2 | 真实 Windows owner/protected DACL/reparse 检查 | ✅ | 正常 ACL 证据 + DACL 扩大/reparse/额外文件负例 |
| 3 | 固定材料校验和可信 registry 归属成立 | ✅ | realpath + bigint dev/ino + 当前 SID；错 registry/物理替换负例 |
| 4 | 返回不可变不透明引用 | ✅ | frozen Ref `{version,kind,id,sha256}`；record 原字节 SHA256 |
| 5 | 旧 store 调用行为保持 | ✅ | 原 private 12/12；旧 ref/revoke/launcher 拒 TLS Ref |
| 6 | 仅自有合成证书测试 | ✅ | 测试运行时 OpenSSL 生成；git/报告/证据无 PEM/私钥 |
| 7 | 无自动签发/轮换/删除/枚举发现/修复孤儿/部署配置 | ✅ | 产品无这些路径；失败孤儿只报告、不采用 |
| 8 | 固定接口/严格 schema/有限预算 | ✅ | 见第 2、3 节；负例测试逐项覆盖 |

## 2. 固定接口

### 2.1 factory

```js
createNativeMcpPrivateStore({directory, privateRoot, tlsVerification?})
```

`tlsVerification` 必须正好是：

```js
{
  opensslPath: absolute string,
  opensslSha256: 64 lowercase hex,
  minRemainingMs: positive safe integer,
  maxValidityMs: positive safe integer
}
```

- 未提供：旧 store 行为和旧方法不变；`store.registryTls` 仍存在，但三个操作明确拒绝 `MCP_TLS_POLICY_REQUIRED`。
- 提供但坏 shape/未知键/非有限值：factory 明确拒绝 `MCP_TLS_POLICY_INVALID`（在 privateRoot 初始化前）。
- 非 Windows 且提供 policy：`MCP_TLS_PLATFORM_UNSUPPORTED`；无 policy 时保持原 factory 的 `MCP_PRIVATE_PLATFORM_UNSUPPORTED`。
- 不提供生产默认，不从 env/HTTP/待验材料学习策略。

### 2.2 `registryTls` 方法（不在 store.locked 中）

```js
store.registryTls.provision({materials:{keyPem,certPem,caPem}, assertRegistryOwner}) -> Promise<Ref>
store.registryTls.readServer(ref,{assertRegistryOwner}) -> Promise<frozen {keyPem,certPem,caPem,identity}>
store.registryTls.readTrust(ref,{assertRegistryOwner}) -> Promise<frozen {caPath,caSha256,leafSpkiSha256,identity}>
```

### 2.3 Ref

```js
Object.freeze({version:1,kind:'registry-tls',id:UUIDv4,sha256:64lowerhex})
```

`sha256` 固定 `record.json` 的原 UTF-8 字节。TLS Ref 使用独立同风格 validator，不伪造 `generation`；旧 `reference()`、`revoke()`、`verifyRunConfig()`、launcher 明确拒绝 `registry-tls`。

### 2.4 identity 精确字段

`identity` 为 frozen 对象，仅安全元数据：

| 字段 | 含义 |
|---|---|
| `version` | 固定 `1` |
| `registryPath` | `directory` 的 realpath |
| `registryDevice` | `stat(...,{bigint:true}).dev` 的十进制字符串 |
| `registryInode` | `stat(...,{bigint:true}).ino` 的十进制字符串 |
| `ownerSid` | 操作时原 ACL 取得的当前 Windows owner SID |
| `caSha256` | CA PEM 原字符串 UTF-8 字节 SHA256 |
| `leafSha256` | leaf 证书 PEM 原字符串 UTF-8 字节 SHA256 |
| `leafSpkiSha256` | leaf 公钥 SPKI DER SHA256 |
| `caNotBefore` / `caNotAfter` | CA 有效期 ISO 字符串 |
| `leafNotBefore` / `leafNotAfter` | leaf 有效期 ISO 字符串 |

`readServer` 返回 key/cert/ca 原文；`readTrust` 不返回 key 或材料正文，只返回已验证 `caPath`、摘要和 identity。

### 2.5 record schema

```json
{"version":1,"kind":"registry-tls","id":"<uuid>","identity":{...},"materials":{"keySha256":"...","certSha256":"...","caSha256":"..."}}
```

固定目录文件：`record.json`、`key.pem`、`cert.pem`、`ca.pem`。UUID 新目录；不覆盖、不扫描复用。`exact:true` 读还会拒绝任何额外文件/子目录。

### 2.6 稳定错误码

TLS 侧：`MCP_TLS_POLICY_REQUIRED`、`MCP_TLS_POLICY_INVALID`、`MCP_TLS_PLATFORM_UNSUPPORTED`、`MCP_TLS_REQUEST_INVALID`、`MCP_TLS_REF_INVALID`、`MCP_TLS_OWNER_REJECTED`、`MCP_TLS_REGISTRY_MISMATCH`、`MCP_TLS_CORRUPT`、`MCP_TLS_KEY_INVALID`、`MCP_TLS_CERT_INVALID`、`MCP_TLS_POLICY_REJECTED`、`MCP_TLS_OPENSSL_UNTRUSTED`、`MCP_TLS_VERIFY_FAILED`。
存储 ACL 沿用：`MCP_PRIVATE_ACL_FAILED`、`MCP_PRIVATE_PATH_INVALID`、`MCP_PRIVATE_CORRUPT`。错误只带安全 code/cause，不 dump PEM/stdout。

## 3. 存储与验证实现

- 复用原 `native-mcp-private-config.mjs` 的 PowerShell `windowsAcl`，未写第二套 ACL、未用普通 `fs` 写 secret、未 chmod 降级。
- 原 `create` 的 `CreateNew` + `WriteThrough`/`Flush`、每文件 ACL 校验保留；新增 `identity` 只读 op（Verify root，返回 SID）和 `read` 的 `exact` 选项（TLS 读专用）。
- 所有 read 先由原脚本核 root/folder/各文件 owner SID、protected DACL、无 reparse；再核 record 原字节 digest、ref、identity、材料 SHA256、key/leaf/CA、时间策略和 OpenSSL 链/用途/IP。
- provision 顺序：封闭 schema/大小预算 → 物理 registry baseline → `assertRegistryOwner` → registry 物理复核 → 材料内存校验 → 当前 SID → 受保护 UUID 目录写入 → ACL 读回逐字节核验 → OpenSSL 离线 verify → registry 物理复核 → `assertRegistryOwner` → registry 物理复核 → 返回 Ref。任何一步失败都不返回 Ref。
- 材料预算：每 PEM ≤ 1,048,576 UTF-8 bytes；三份总量 ≤ 3,145,728 bytes；按 JSON 转义估算的材料输出 + 65,536 开销 ≤ 3,670,016 bytes（3.5 MiB），低于现有 `windowsAcl` 4 MiB `maxBuffer`；未提高 `maxBuffer`。
- OpenSSL 固定命令（参数数组，无 shell）：

```text
openssl verify -no-CAfile -no-CApath -no-CAstore -trusted <ca.pem> \
  -purpose sslserver -verify_ip 127.0.0.1 -verify_depth 1 \
  -x509_strict -check_ss_sig <cert.pem>
```

- 本机 help 已确认 `-trusted`、`-no-CAfile/-no-CApath/-no-CAstore`、`-purpose`、`-verify_ip`、`-x509_strict`、`-check_ss_sig` 存在；用 `-trusted` 只装本次 CA，避免系统默认 CA 回退。每次调用先读 OpenSSL 文件字节并核 SHA256；timeout 10s、maxBuffer 64 KiB、argv 只含路径，输出必须 `: OK`。
- Node `crypto` 检查：私钥类型/曲线（RSA ≥2048 或 EC P-256/P-384）、私钥与 leaf 公钥 SPKI 匹配、SPKI 摘要、CA 自签/CA 标志、leaf 非 CA、leaf 签名、serverAuth EKU、IP SAN `127.0.0.1`、CA/leaf 时间。未自写 X509 解析器。
- registry 归属：`realpath` + bigint `dev/ino`（拒绝 0）+ 原 ACL 当前 SID；记录在 record identity；每次读核对。同路径目录物理替换会改变 ino 并被拒绝；不退化路径字符串比较。
- `assertRegistryOwner`：无参可信闭包，sync/Promise，只认 `===true`；false/缺失/抛错/thenable 失败/先 true 后 false 均拒绝；在首次 IO 前、owner await 后、发布/返回前复核。它没有 registry 锁语义；本单未借用任何 sid recovery 锁，也未建第二把锁/授权表。
- 失败清理策略：**不自动 cleanup**。创建后失败可能留下本次 UUID 的受保护孤儿；不扫描、不复用、不删除其他目录、不后台 GC。测试证明孤儿 protected、部分材料不可读、不会被后续 provision 采用，并在测试 `finally` 按 SID/ACL 核验后清理自己的 fixture。

## 4. 失败模式 → 测试

| 模式 | 测试名 | 结果 |
|---|---|---|
| 1 正常三操作；精确 bytes/摘要/identity；trust 无 secret；旧 suite | `normal provision and reads return exact immutable materials, pinned record digest and registry identity` | 通过；`normal-identity.json`；旧 private 12/12 |
| 2 错 ref kind/id/digest/额外字段、错 registry、物理替换 | `forged references, wrong registries and physical registry replacement are rejected without fallback` | 通过；`ref-registry-rejections.json` |
| 3 错 key/CA/链、仅 CN、错 IP、非 serverAuth、时间策略 | `invalid key, chain, SAN, purpose and validity materials never publish a reference` | 通过；`material-rejections.json` |
| 4 DACL 扩大、reparse、内容/record 篡改、额外文件 | `broadened DACL, reparse replacement and byte tampering are rejected without repair` | 通过；`acl-tamper-rejections.json` |
| 5 owner 失败/先 true 后 false、await 换 registry | `owner assertion failures and registry changes across the await never publish or return materials` | 通过；`owner-rejections.json` |
| 6 create/read/验证 EIO、hash 变、超时、非零、部分创建、孤儿 | `store IO and pinned tool failures leave no reference and no readable half material` | 通过；`fault-injection.json` |
| 7 未配置/坏 policy/非 Windows；旧入口拒 TLS Ref；locked 无 TLS | `missing policy, malformed policy and non-Windows reject TLS without breaking old store calls` | 通过；`policy-compat.json` |
| 8 并发独立 UUID/材料；丢 owner 不发布 | `concurrent provisions keep independent UUIDs and materials while lost owner never publishes` | 通过；`concurrent-provisions.json` |
| 附 EC P-256/P-384；RSA-1024 拒绝 | `EC P-256 and P-384 private keys are accepted while RSA-1024 is not` | 通过；`material-rejections.json` |

## 5. 验证记录

| 命令 | 结果 | 日志 |
|---|---|---|
| 基线原 private | 12 pass / 0 fail，EXIT=0 | `artifacts/m6-ds-tls-store/baseline-private-tap.log` |
| 新测试（stub 红） | 0 pass / 9 fail，EXIT=1 | `red-new-tests-tap.log` |
| 新测试（实现绿） | 9 pass / 0 fail，EXIT=0 | `green-new-tests-tap.log` |
| 原 private（改动后） | 12 pass / 0 fail，EXIT=0 | `green-private-tap.log` |
| identity 单跑 | 19 tests / 14 pass / 5 fail，EXIT=1 | `identity-alone-tap.log` |
| identity 固定基线 `a31836b` 临时副本 | 19 tests / 14 pass / 5 fail，EXIT=1 | `identity-baseline-a31836b-tap.log` |
| 联合新 + private + identity | 40 tests / 35 pass / 5 fail，EXIT=1 | `final-joint-tap.log` |
| `node --check`（5 个改动/新增 JS） | 全部 EXIT=0 | 本报告 |
| `git -c core.whitespace=cr-at-eol diff --check` | EXIT=0 | 本报告 |
| secret 扫描（PEM/Bearer 模式） | `SECRET_SCAN_CLEAN` | 本报告 |
| `openssl verify -help` | 帮助输出，EXIT=1（help） | `openssl-verify-help.log` |

identity 的 5 个失败与本单无关：固定基线 `a31836b` 的临时副本得到完全相同的 5 个失败（`m6-identity.test.mjs:15/21/25/26/36`），原因是 Node v26 下 `cmd.exe` 对含中文空格路径的编码，不是本单改动。联合命令因此 EXIT=1，但新测试 9/9、原 private 12/12 均通过。

源文件与 OpenSSL hash 见 `artifacts/m6-ds-tls-store/source-hashes.json`；证据索引见 `artifacts/m6-ds-tls-store/evidence-index.md`。证据目录无 `.pem/.key/.p12/.pfx`，无实际私钥/证书正文。

## 6. Paseo 参照与风格

主会话转交的 `Paseo原生编码参照.md`（SHA256 `46416ff71a9cd221c518fcd188adbe1a4013fd0477d13bbcb524210686a0edb0`）R1–R12 与检查表 C1–C8 已按相关小节采用。官方 asar 内条目是编译产物，未把其压缩排版当格式规范；本单以相邻自有 `native-mcp-private-config.mjs` 的紧凑源码风格和既有 `fail/windowsAcl/reference` 约定为主。

| 参照 | 采用 | 原因/边界 |
|---|---|---|
| R1 封闭 schema | 采用 | `materials`/`tlsVerification`/Ref/record 固定键、类型、长度，拒绝未知键；旧记录读取未加 strict |
| R2 能力前置显式失败 | 采用 | 无 policy/坏 policy/非 Windows 明确 code，不隐式启用或回退系统 CA |
| R3 公共工厂薄组合 | 采用 | 只扩展原 factory，新增一个同目录 helper；复用原 `windowsAcl`，不建第二 store/ACL/ref 体系 |
| R4/R9 子进程生命周期 | 采用 | `execFileSync` 参数数组、`shell:false`、有限 timeout/maxBuffer、严格退出/输出；绝对 `.exe` 无需 cmd 转义 |
| R5 完成后才宣告 | 采用 | 全部校验、ACL/归属复核后才返回 Ref；写入文件不等于发布 |
| R7 原子写/不照搬 chmod | 部分采用 | 保留原 `CreateNew`+`WriteThrough`+protected DACL；官方 `private-files.js` 在 win32 跳过 chmod，不能作为本单 Windows 安全实现 |
| R8 不混用 TTL/consume | 采用 | TLS Ref 不可变只读，无 TTL/consume/rotate；未新增时钟或授权公共参数，未引入后台 GC |
| R11 传输/准入分层 | 采用 | 本原语无 listener/coordinator/锁表/路由；`assertRegistryOwner` 由可信调用方注入，不是 HTTP 回调 |
| R12 稳定 code/cause | 采用 | 沿用 `fail(code)`；OpenSSL 失败只暴露安全 code/cause，不输出 PEM/stdout；cleanup 不覆盖主错误（本单不自动 cleanup） |
| 独立 Ref validator | 采用 | 同风格 sibling validator，不伪造 `generation`，不复用旧 `ownerCopy` 或 sid 锁 |
| 材料/JSON 预算 | 采用 | 每份 ≤1 MiB、总量 ≤3 MiB、转义估算 ≤3.5 MiB；未盲增 4 MiB maxBuffer |

未采用的官方模式：`runtime-mcp-config.js` 的配置注入不是材料/授权层；`token-store.js` 的 TTL/consume 不适用于不可变 Ref；`private-files.js` 的 win32 chmod 跳过不满足本单 Windows ACL。官方编译产物未作为 formatter/lint 规则。

## 7. 限制与未决风险

1. **同 SID 非沙箱边界不变**：protected DACL 防其他用户；同一 Windows 用户主动读私密根不在本单沙箱承诺内。
2. **caPath 时点证明**：`readTrust` 的 `caPath` 是调用时已验证的固定本地路径，不承诺之后任意重读仍原子一致；消费者需在可信启动点使用并自行保持边界。
3. **OpenSSL hash TOCTOU**：exec 前读取并核 exe 字节 hash；Windows 无 exec-by-fd，hash 读取与 exec 之间仍有理论窗口。路径来自可信 runtime policy，不是 HTTP/env。
4. **owner 替换环境阻断**：`icacls /setowner *S-1-5-18` 返回 1307（无 SeRestorePrivilege），未冒充通过；root/folder/file 的 DACL 扩大、reparse、SID/owner 正常值均有实测。
5. **失败孤儿**：无自动 cleanup/GC；失败 provision 可能留下受保护、未被引用的 UUID 目录。它们不会被扫描采用；测试证明部分材料不可读，并在自有 fixture `finally` 清理。
6. **无 registry 锁声明**：`assertRegistryOwner` 是调用方闭包，不是 OS 认证/凭据；本单未实现 registry 锁，未来 coordinator 应传既有 registry 锁 token 核验。
7. **测试证书**：自有 1 天合成证书，测试 policy `minRemainingMs=60000`、`maxValidityMs=172800000`；不是生产证书/有效期/CA 策略，未产生部署配置。
8. **identity 既有失败**：Node v26 `cmd.exe` 中文空格路径问题在基线同样存在；本单未修改 identity/CLI/launcher 语义。
9. **网络/监听**：本原语不联网、不监听、不下载信任；OpenSSL 仅本地离线 verify。

## 8. 资源与边界

- 未启动 daemon/Claude/模型/浏览器/监听端口；未操作 16868/18468/19660/19468/19662。
- 未改用户 CA、信任库、环境或凭据；未碰旧配置/unknown、历史 PID 30336。
- 未读写长期记忆库；未派子智能体/AI CLI；未改其他工作树/index；未 push/merge。
- 临时测试 PEM 仅在本次 `artifacts/m6-ds-tls-store/run-*` fixture 内生成，测试 `after` 清理；当前目录无 `.pem/.key` 残留。
- 旧 `artifacts/m6-b` 产物未删除/复用。

## 9. 交付物

- `stage/terminal-chat/native-mcp-private-config.mjs`：factory 扩展、ACL `identity`/`exact` op、安全 cause。
- `stage/terminal-chat/native-mcp-registry-tls.mjs`：私有材料原语（唯一 helper）。
- `tests/m6-mcp-registry-tls.test.mjs`、`tests/m6-mcp-registry-tls-fixtures.mjs`、`tests/m6-mcp-registry-tls-fault-child.mjs`。
- `artifacts/m6-ds-tls-store/`：TAP、红绿、失败注入、hash、证据索引、OpenSSL help、无密钥 JSON 证据。
- 本报告。

## 10. 暂停点

实现、测试、证据与独立提交已完成；产品/git 在此暂停。不自行接第二段（listener/CLI/CA/用户会话），不自行派验收；等待主会话转交 6.1 Sol 独立验收。

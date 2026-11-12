# DS-1a 安全证据索引

基线：`a31836bec476aa112392696bd638979e03b54989`；branch `terminal-native-ds-tls-store-1112`。
证据目录：`artifacts/m6-ds-tls-store/`。本目录无 `.pem/.key/.p12/.pfx`，无实际私钥/证书正文。

## 命令与退出码

| 命令 | 结果 | 日志 |
|---|---|---|
| `node --test --test-timeout=45000 tests/m6-mcp-private-config.test.mjs`（基线，改动前） | 12 pass / 0 fail，EXIT=0 | `baseline-private-tap.log` |
| `node --test --test-timeout=45000 tests/m6-mcp-registry-tls.test.mjs`（stub 红） | 0 pass / 9 fail，EXIT=1 | `red-new-tests-tap.log` |
| `node --test --test-timeout=45000 tests/m6-mcp-registry-tls.test.mjs`（实现后绿） | 9 pass / 0 fail，EXIT=0 | `green-new-tests-tap.log` |
| `node --test --test-timeout=45000 tests/m6-mcp-private-config.test.mjs`（改动后） | 12 pass / 0 fail，EXIT=0 | `green-private-tap.log` |
| `node --test --test-timeout=45000 tests/m6-identity.test.mjs` | 19 tests / 14 pass / 5 fail，EXIT=1 | `identity-alone-tap.log` |
| 同上，固定基线 `a31836b` 的 `stage tests` 临时副本 | 19 tests / 14 pass / 5 fail，EXIT=1 | `identity-baseline-a31836b-tap.log` |
| 联合：新测试 + 原 private + identity | 40 tests / 35 pass / 5 fail，EXIT=1 | `final-joint-tap.log` |
| `openssl verify -help` | 帮助输出，EXIT=1（help 正常返回） | `openssl-verify-help.log` |
| `node --check`（5 个改动/新增 JS） | 全部 EXIT=0 | 本报告“验证”节 |
| `git -c core.whitespace=cr-at-eol diff --check` | EXIT=0 | 本报告“验证”节 |
| secret 扫描（PEM/Bearer 模式） | `SECRET_SCAN_CLEAN` | 本报告“验证”节 |

identity 的 5 个失败在基线与本树完全相同（`m6-identity.test.mjs:15/21/25/26/36`），是 Node v26 + `cmd.exe` 对含中文空格路径的既有编码问题；不是本单改动引入。联合命令因此 EXIT=1，但新测试 9/9、原 private 12/12 均通过。

## 失败模式 → 测试 → 证据

| 任务单模式 | 测试名（`tests/m6-mcp-registry-tls.test.mjs`） | 证据文件 |
|---|---|---|
| 1 正常 provision/readServer/readTrust，精确 bytes/摘要/身份，trust 无 secret，旧 suite 通过 | `normal provision and reads return exact immutable materials, pinned record digest and registry identity` | `normal-identity.json`；旧 private suite 见 `green-private-tap.log` |
| 2 错 ref kind/id/digest/额外字段、错 registry、同路径物理替换 | `forged references, wrong registries and physical registry replacement are rejected without fallback` | `ref-registry-rejections.json` |
| 3 错 key/CA/链、仅 CN、错 IP、非 serverAuth、过期/未生效/剩余/超期 policy | `invalid key, chain, SAN, purpose and validity materials never publish a reference` | `material-rejections.json` |
| 4 root/folder/file DACL 扩大、reparse、内容/record 篡改、额外文件 | `broadened DACL, reparse replacement and byte tampering are rejected without repair` | `acl-tamper-rejections.json` |
| 5 owner false/undefined/throw/非 Error/先 true 后 false、await 期间换 registry | `owner assertion failures and registry changes across the await never publish or return materials` | `owner-rejections.json` |
| 6 create/read/验证 EIO、hash 变、超时、非零、部分创建、孤儿不被采用 | `store IO and pinned tool failures leave no reference and no readable half material` | `fault-injection.json` |
| 7 未配置/坏 policy/非 Windows、旧 revoke/launcher 拒 TLS Ref、locked 无 TLS 伪 session | `missing policy, malformed policy and non-Windows reject TLS without breaking old store calls` | `policy-compat.json` |
| 8 并发 provision 独立 UUID/材料；丢 owner 不发布 | `concurrent provisions keep independent UUIDs and materials while lost owner never publishes` | `concurrent-provisions.json` |
| 附加：EC P-256/P-384 接受；RSA-1024 拒绝 | `EC P-256 and P-384 private keys are accepted while RSA-1024 is not` | `material-rejections.json` |

## 固定源 hash

`source-hashes.json`：基线、branch、5 个改动/新增源文件与 OpenSSL 可执行文件的 SHA256/字节数，以及 `minRemainingMs=60000`、`maxValidityMs=172800000`。

## 清理与边界

- 每次测试根为 `artifacts/m6-ds-tls-store/run-<pid>-<timestamp>`，测试结束 `after` 只删除该绝对根；当前无残留 `run-*`。
- 失败 provision 的孤儿只留在本测试 `privateRoot`，测试按 ACL/SID 核验后在自己的 `finally` 清理；产品代码不自动清理、不扫描复用、不后台 GC。
- 旧 `artifacts/m6-b` 测试产物未删除、未复用。
- owner 替换测试：`icacls /setowner *S-1-5-18` 返回 1307（环境无 SeRestorePrivilege），已记录为环境阻断；root/folder/file 的 DACL 扩大、SID/owner 正常值由 `acl-tamper-rejections.json` 与正常 identity 证据覆盖。

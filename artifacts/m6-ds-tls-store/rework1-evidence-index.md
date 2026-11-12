# DS-1a 返工1安全证据索引

基线：`74517c74332a6c3abbe1d55ea8c3037deef3847b`；branch `terminal-native-ds-tls-store-1112`。
本目录新增 `rework1-*`，原提交日志/JSON 未覆盖；原 `normal-identity.json`、`fault-injection.json`、`concurrent-provisions.json` 已恢复到 74517c7 版本，返工运行副本另存为 `rework1-main-*.json`。

## 红绿命令与退出

实际 exit/duration/signal 汇总见 `rework1-command-exits.json`；每组外控 120s，日志末尾均附 `EXIT=`。

| 命令 | 结果 | 日志 |
|---|---|---|
| 固定 74517c7，`node --test --test-timeout=45000 tests/m6-mcp-registry-tls-rework1.test.mjs` | 8 tests / 0 pass / 8 fail；exit=1 | `rework1-red-tap.log` |
| 修后短根，同 rework1 suite | 8 tests / 8 pass / 0 fail；exit=0 | `rework1-green-short-tap.log` |
| 修后短根，原 TLS suite | 9 tests / 9 pass / 0 fail；exit=0 | `rework1-main-short-tap.log` |
| 修后，原 private suite | 12 tests / 12 pass / 0 fail；exit=0 | `rework1-private-tap.log` |
| 长路径尝试（保留原错误） | OpenSSL `ca -selfsign` 报 `File name too long`；非产品断言 | `rework1-green-tap.log` |
| `node --check` 5 个 JS | 全部 exit=0 | 本报告/命令记录 |
| `git -c core.whitespace=cr-at-eol diff --check` | exit=0 | 本报告/命令记录 |
| secret/PEM 扫描 | clean | 本报告/命令记录 |
| 原 identity 19 项 | 不重跑（原基线已接受） | 74517c7 原证据保留 |

## R1 定点映射

| 最后 owner await 期间的变更 | 测试名 | 期望 |
|---|---|---|
| `ca.pem` 内容替换 | `final owner await ca.pem change rejects readTrust` | `MCP_TLS_CORRUPT` |
| 私密根 DACL 加 Everyone RX | `final owner await root DACL grant rejects readServer` | `MCP_PRIVATE_ACL_FAILED` |
| `record.json` 追加 | `final owner await record change rejects readServer` | `MCP_TLS_CORRUPT` |
| folder DACL 加 Everyone RX | `final owner await folder and file DACL grants reject` | `MCP_PRIVATE_ACL_FAILED` |
| 文件 DACL 加 Everyone R | 同上 | `MCP_PRIVATE_ACL_FAILED` |
| `key.pem` 追加 | `final owner await key.pem change rejects readServer` | `MCP_TLS_CORRUPT` |
| provision 期间 `ca.pem` 替换 | `provision final owner await ca.pem change does not publish` | `MCP_TLS_CORRUPT`，ref 未返回 |
| provision 期间根 DACL 加权 | `provision final owner await root DACL grant does not publish` | `MCP_PRIVATE_ACL_FAILED`，ref 未返回 |

红证据：`rework1-red-tap.log` 中上述 8 项均为“实际成功返回（error undefined）”，不是空跑；绿证据 `rework1-green-short-tap.log` 8/8 按上表拒绝。

## R2 定点证据

- 测试：`fixture generates private keys only under a verified protected root and refuses unprotected roots`。
- `rework1-fixture-proof.json`：外层 `base` 仍是无密钥的 fixture 容器（protected=false）；实际 keyout 根 `keyRoot`（`base/pki`）protected=true、单 owner ACE、非继承；review 风格 `makeCa(privateRoot)/makeLeaf(ca,privateRoot)` 的 keyout 根 `privateRoot` protected=true；所有 keyPaths 都在对应保护根下；`unsafeBaseRefused=true` 且 `unsafe` 目录为空。
- 生成路径：`makeCa`/`makeLeaf`/`makeKey` 先 `keyRootFor`/`requireProtectedKeyRoot` 实测 ACL，再执行 OpenSSL `-keyout`；私钥直接写在保护根，work 子目录只放 CSR/配置/数据库，不放私钥。
- 原错误历史：原 `M6-DS-TLS私密材料实施报告.md` 的“受保护根建好后才能生成私钥”声明不成立（原测试 keyout 在未保护 base/pki）；本次报告纠正，原报告和原日志保留不改。

## R3 短根补验

- `M6_TLS_SHORT_ROOT=1` 时 fixture 根为 `<tree>/.m6tls/<8hex>`；只清该绝对根，不改全局 TEMP、外部共享根或产品路径规则。
- 长路径原始错误保留在 `rework1-green-tap.log`；短根后 `rework1-green-short-tap.log` 8/8、`rework1-main-short-tap.log` 9/9，原先被长路径阻断的材料/策略用例已实际执行并通过。
- `rework1-short-root.json` 记录模式、示例根、边界和未改项。

## 清理与边界

- 每个测试根的 `after` 只删除本次 `runRoot`；当前 `artifacts/m6-ds-tls-store` 无 `run-*`，`.m6tls` 无残留文件。
- 失败 provision 仍只留受保护孤儿，不自动清理/不采用；测试清理自有 fixture。
- owner 真实替换未验证，不提升权限、不重复特权尝试；identity 5 个既有失败未重跑、未扩修。
- 未改 listener/B/C/launcher/identity/pin；未改审查副本；未 push/merge。

## 源 hash

`rework1-source-hashes.json`：baseCommit、5 个改动/新增 JS（含 rework1 测试）、OpenSSL 固定 hash、字节数。

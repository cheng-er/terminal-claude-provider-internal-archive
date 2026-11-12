# DS-1a 返工2安全证据索引（仅 R2a）

基线：`2620d74cb9bf7768f41dcfa8d5d5217f1b0c7c27`；branch `terminal-native-ds-tls-store-1112`。
本目录新增 `rework2-*`，不覆盖原 `rework1-*`/原日志。`stage/` 相对 2620d74 无差异；产品 hash 未变。

## 命令与退出

实际 exit/duration/signal 见 `rework2-command-exits.json`；每组外控 120s，日志末尾附 `EXIT=`。

| 命令 | 结果 | 日志/JSON |
|---|---|---|
| 固定 2620d74 红：R2a 三条生成路径 + reparse | 1 top + 6 subtests：1 pass / 6 fail；exit=1 | `rework2-red-tap.log`、`rework2-r2a-red.json` |
| 修后绿：同一 R2a | 7 tests / 7 pass / 0 fail；exit=0 | `rework2-green-tap.log`、`rework2-r2a.json` |
| 修后 fixture 正常生成（仅 R2 fixture 测试） | 1 test / 1 pass / 0 fail；exit=0 | `rework2-fixture-green-tap.log`、`rework2-fixture-proof.json` |
| `node --check` 改动测试 JS | 全部 exit=0 | 见 `rework2-command-exits.json` |
| `git diff 2620d74 -- stage` | 空 | 见 `rework2-command-exits.json` |
| `git -c core.whitespace=cr-at-eol diff --check` | exit=0 | 见 `rework2-command-exits.json` |
| secret/PEM 扫描 | clean | 见 `rework2-command-exits.json` |
| source hashes | 见 `rework2-source-hashes.json`，匹配 | 同左 |

未重跑 R1 八项、TLS 九项、private 十二项、identity 19/261。

## R2a 映射

| 场景 | 红（2620d74 缓存） | 绿（修后） |
|---|---|---|
| `makeCa` 前 keyRoot 加 Everyone RX | 进入 OpenSSL keyout 拦截，`REVIEW_STOP_UNPROTECTED_KEYOUT`，`keyoutCalls=1`，`executed=false` | 在 OpenSSL 前 `M6_TLS_KEY_ROOT_UNPROTECTED`，`keyoutCalls=0` |
| `makeLeaf` 同上 | 同上 | 同上 |
| `makeKey` 同上 | 同上 | 同上 |
| keyRoot 替换为 junction（reparse） | 进入 keyout 拦截，`REVIEW_STOP_UNPROTECTED_KEYOUT`，`keyoutCalls=1` | 在 OpenSSL 前 `M6_TLS_KEY_ROOT_UNPROTECTED`，`keyoutCalls=0` |
| 撤销增权并复核 ACL 后 | `normal.ok=true`，3 次 keyout | `normal.ok=true`，3 次 keyout，均 secure/executed |

红证据中三个被拦截的 keyout 都 `executed=false`，没有在增权根真正生成密钥；绿证据 `rework2-r2a.json` 的三条 case 均 `keyoutCalls=0`。

## 修改点

- 移除 `verifiedKeyRoots` ACL 结论缓存；`keyRoots` 只保留 base→路径映射，不再代表当前 ACL 已核。
- `requireProtectedKeyRoot` 每次重新 `lstat`（存在、目录、非 symlink/reparse）并 `aclProof`（protected、单 owner ACE、非继承、Allow）。
- `makeCa`/`makeLeaf` 在创建 work 前后各核一次，并在 `openssl req -keyout` 前再核；`makeKey` 在 `genpkey -out` 前核；拒绝后不调用 OpenSSL keyout。
- 已增权/已 reparse 的根不被静默修复、不换根生成；测试结束恢复 ACL/reparse 并复核。

## 前报告红测证据订正（只追加）

- 返工1红 8 项：前 7 项是产品错误放行（期望拒绝但 `error` 为 undefined），第 8 项是 fixture 缺 `keyRoot`；不是 8 项都证明产品返回了材料。
- 早期长根 6/8：一项是测试未恢复 ca.pem 导致的 `MCP_TLS_CORRUPT`（测试自身错误），另一项是 OpenSSL `File name too long`（长路径环境）；不能一概称为环境失败，也不是产品通过证据。
- 以上订正只写入本索引/返工2报告，不修改历史日志和原报告。

## 清理与边界

- 子进程 patch 在 finally 恢复 `child_process.execFileSync` 并 `syncBuiltinESMExports`；没有产品后门。
- 测试根只清本次 `.m6tls/<8hex>`；当前 `.m6tls` 无残留，`artifacts/m6-ds-tls-store` 无 `run-*` 或 pem/key/p12/pfx。
- 未改 stage/TLS 算法/API/锁/issuer，未改审查副本，未 push/merge/部署；owner 替换与 identity 既有裁定不变。

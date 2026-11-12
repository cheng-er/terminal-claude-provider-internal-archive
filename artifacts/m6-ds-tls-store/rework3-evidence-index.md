# DS-1a 返工3安全证据索引（仅 R2b）

基线：`303b0989c69daed095573be8de7a20b1f9177de7`；branch `terminal-native-ds-tls-store-1112`。
本目录新增 `rework3-*`，不覆盖 `rework2-*` 历史日志/JSON。`stage/` 与 `tests/m6-mcp-registry-tls-fixtures.mjs` 相对 303b098 无差异；产品/fixture 逻辑未改。

## 命令与退出

实际 exit/duration/signal 见 `rework3-command-exits.json`；外控 120s，日志末尾附 `EXIT=`。

| 命令 | 结果 | 日志/JSON |
|---|---|---|
| 固定 303b098 红：旧 `fs.cpSync` 路径 + 源含密钥守卫 | 1 test / 0 pass / 1 fail；exit=1；child exit0 | `rework3-red-tap.log`、`rework3-r2b-red.json` |
| 修后绿：空 decoy + 同 suite | 8 tests / 8 pass / 0 fail；exit=0；7.87s | `rework3-green-tap.log`、`rework3-r2b-green.json` |
| `node --check` 改动测试 JS | 2/2 exit=0 | `rework3-command-exits.json` |
| `git diff 303b098 -- stage tests/m6-mcp-registry-tls-fixtures.mjs` | 空 | 同左 |
| `git diff --check` | exit=0 | 同左 |
| secret/PEM 扫描 | clean | 同左 |
| source hashes | 匹配 `rework3-source-hashes.json` | 同左 |

未重跑 R1/R2a/R3/8/9/12/19/261。

## R2b 映射

| 项 | 红（303b098 旧 child） | 绿（修后） |
|---|---|---|
| reparse 前复制源 | `fs.cpSync(f.keyRoot, decoy)` 尝试复制含 `.pem` 的 keyRoot；守卫在真实复制前抛 `REWORK3_SECRET_COPY_BLOCKED`，`executed=false`，未产生新副本 | 只 `fs.mkdirSync(decoy)`，`copyAttempts=[]` |
| decoy 内容 | 不创建/不复制（红守卫先抛） | `before=[]`、`after=[]`、`containsKey=false`、`copyAttempts=0` |
| reparse 证明 | 未到达 junction | `lstat` 证明 `isSymbolicLink=true`、`isDirectory=false` |
| 三生成路径 | 仍 `M6_TLS_KEY_ROOT_UNPROTECTED`、keyoutCalls=0（R2a 保持） | 同左 |
| reparse 生成路径 | 红未完成 | `M6_TLS_KEY_ROOT_UNPROTECTED`、keyoutCalls=0 |
| 恢复 | 原 keyRoot 未被改名（copy 先抛） | 原 keyRoot 仅同父 rename；移除 junction 后 rename 恢复并 `assertAcl` |
| 正常生成 | `normal.ok=true`，3 次 keyout | 同左，均 secure/executed |

`rework3-copy-proof.json` 汇总红/绿与历史事实；红守卫确保本轮没有再次把合成私钥复制到未保护目录。

## 历史风险声明

303b098 的 rework2 child 第 37 行确实在 suite 运行时把含合成 CA/leaf/genpkey 私钥的 keyRoot 整目录复制到未保护 decoy。副本仅位于该测试 `runRoot`，均为合成测试材料，测试结束已随 runRoot 清理；没有使用生产材料。本返工删除该复制，但不声称过去风险不存在；历史 `rework2-*` 日志/JSON 保留不改。

## 清理与边界

- 修后 decoy 为空目录，junction 移除并 rename 恢复原 keyRoot；`assertAcl` 复核。
- 子进程 patch（`execFileSync`/`fs.cpSync`）在 finally 恢复并 `syncBuiltinESMExports`；无产品后门。
- 当前 `.m6tls` 空、`artifacts/m6-ds-tls-store` 无 `run-*`/pem/key/p12/pfx。
- 未改 stage/fixture 逻辑、审查副本、用户 CA/环境/禁用端口；未 push/merge/部署。

# M6-DS-TLS 材料返工3报告（仅 R2b）

## 0. 基线与结论

- 基线：`303b0989c69daed095573be8de7a20b1f9177de7`；branch `terminal-native-ds-tls-store-1112`。
- 本次独立提交：见最终回报 HEAD；未改历史、未 push/merge。
- 仅修测试 child 的 R2b 私钥复制；`stage/` 与 `tests/m6-mcp-registry-tls-fixtures.mjs` 相对 303b098 无差异，产品逻辑/fixture 校验逻辑未改。
- R1/R2a/R3 已独立通过，未重开、未重跑全量；identity 19/261 未跑。

## 1. R2b 修改

303b098 的 `tests/m6-mcp-registry-tls-rework2-child.mjs:37` 在原 reparse 用例中执行：
`fs.cpSync(f.keyRoot, decoy, {recursive:true})`，把含合成 CA/leaf/genpkey 私钥的整个 keyRoot 复制到未保护 decoy。

修后：

- decoy 只用 `fs.mkdirSync` 建本次空目录，不复制 keyRoot/ca/leaf/任何私钥；
- 原 keyRoot 仅在同一父内 `rename` 保存（保持 DACL），再在 decoy 上建 junction；
- 记录 `decoy.before=[]`、`decoy.after=[]`、`containsKey=false`、`copyAttempts=0`；
- `lstat` 证明 junction `isSymbolicLink=true`、`isDirectory=false`；
- 修后 reparse 生成路径仍明确 `M6_TLS_KEY_ROOT_UNPROTECTED`、`keyoutCalls=0`；
- 移除 junction 后 `rename` 恢复原 keyRoot，并 `assertAcl` 复核。

## 2. 先红与安全拦截

先红在固定 303b098 上保留旧 `fs.cpSync` 调用，但在 child 中加 `fs.cpSync` 守卫：源目录含 `.pem` 时在真实复制前抛 `REWORK3_SECRET_COPY_BLOCKED`，记录 `sourceHasSecrets=true, executed=false`。因此红运行没有再次真的复制密钥；旧逻辑的复制尝试可见，decoy 未产生内容。

红：1 test / 0 pass / 1 fail，exit=1；child fatal `REWORK3_SECRET_COPY_BLOCKED`；`copyAttempts=1`、`executed=false`。证据 `rework3-red-tap.log`、`rework3-r2b-red.json`。

绿：8 tests / 8 pass / 0 fail，exit=0；三生成路径与 reparse 均 `M6_TLS_KEY_ROOT_UNPROTECTED`、keyoutCalls=0；正常 CA/leaf/key 恢复后仍生成 3 次 keyout 且父根 secure；decoy 前后为空、无 key、copyAttempts=0、junction lstat 成立。证据 `rework3-green-tap.log`、`rework3-r2b-green.json`。

## 3. 历史风险的明确说明

- 303b098 的旧 rework2 child 第 37 行确实在 suite 运行时把含合成私钥的 keyRoot 整目录复制到未保护 decoy。
- 副本仅位于该测试 `runRoot`，全部为合成测试材料；测试结束已随 runRoot 清理；没有使用生产材料、用户密钥或生产 CA。
- 本返工删除该复制，但不声称“过去没有发生过风险”；历史 `rework2-*` 日志/JSON 保留不改，新证据独立 `rework3-*`。

## 4. 验证记录

| 命令 | 结果 | 日志/JSON |
|---|---|---|
| 固定 303b098 R2b 红（带复制守卫） | 1 test / 0 pass / 1 fail，exit=1；child exit0 | `rework3-red-tap.log`、`rework3-r2b-red.json` |
| 修后 R2b/ R2a/reparse suite | 8 tests / 8 pass / 0 fail，exit=0；7.87s | `rework3-green-tap.log`、`rework3-r2b-green.json` |
| `node --check` 改动测试 JS | 2/2 exit=0 | `rework3-command-exits.json` |
| `git diff 303b098 -- stage tests/m6-mcp-registry-tls-fixtures.mjs` | 空 | 同左 |
| `git diff --check` | exit=0 | 同左 |
| secret/PEM 扫描 | clean | 同左 |
| source hashes | 匹配 `rework3-source-hashes.json` | 同左 |

## 5. 参照与边界

- 沿用原 `windowsAcl`/store 与既有 fixture 校验，不新增 ACL 脚本/工具/矩阵；Paseo 参照的稳定 code、薄组合、子进程恢复、完成后才宣告原则保持。
- 空 decoy 不冒充“缺文件即 reparse 拒绝”：修后 fixture 在 keyout 前通过 `lstat` 明确拒绝 junction，返回 `M6_TLS_KEY_ROOT_UNPROTECTED`，OpenSSL 零调用。
- 同 SID 末次检查后瞬态、owner 替换 1307、identity 既有 5 失败沿用原裁定；无跨进程文件事务声明。

## 6. 清理与资源

- 测试根只清本次 `.m6tls/<8hex>`；当前 `.m6tls` 空、证据目录无 `run-*`/pem/key/p12/pfx。
- 子进程 `execFileSync`/`fs.cpSync` patch 在 finally 恢复并 `syncBuiltinESMExports`；无产品后门。
- 未启动 daemon/Claude/模型/浏览器/监听端口；未操作禁用端口；未改用户 CA/信任库/环境/凭据、其他树/审查副本；未 push/merge/部署。
- 新证据：`rework3-*`（红绿 TAP、红绿 JSON、copy proof、command exits、source hashes、索引）。

## 7. 暂停点

R2b 最小修订与红绿完成，独立提交后暂停；交原 Sol 仅复验 R2b，不重复 R1/R2a/R3/全量；不部署、不接线。

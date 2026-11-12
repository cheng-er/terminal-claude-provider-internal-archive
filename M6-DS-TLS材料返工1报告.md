# M6-DS-TLS 材料返工1报告

## 0. 基线与结论

- 固定基线：`74517c74332a6c3abbe1d55ea8c3037deef3847b`；branch `terminal-native-ds-tls-store-1112`。
- 本次独立提交：见最终回报 HEAD；不改历史、不 push/merge。
- R1（最后 owner await 后材料/ACL 失效）与 R2（合成私钥生成根未保护）已修；R3 长路径用本树 `.m6tls/<8hex>` 短 fixture 补验。原 review 副本只读，未修改。
- 未扩 listener/B/C/launcher/identity/pin；未提升 owner 特权；identity 5 个既有失败未重跑、未扩修。

## 1. R1：最后一个 await 后做最终同步复核

### 1.1 新顺序（readServer/readTrust 共用）

1. schema/Ref/owner 参数校验；记录 registry 物理 baseline。
2. `await requireOwner`（第一次，IO 前）。
3. 物理 registry 复核。
4. 初始 `windowsAcl read(exact)` + `verifyStored`：root/folder/各文件 ACL、无 reparse、record/Ref/identity、材料 SHA256、证书/时间。
5. 物理 registry 复核。
6. `await requireOwner`（第二次，也是最后一次异步）。
7. 物理 registry 复核。
8. **最终同步块**：`before` ACL 读 + `verifyStored`；与初始 stored 逐项比较；`opensslVerify`（固定工具 hash/argv/timeout/输出）；`after` ACL 读 + `verifyStored`；与 `before` 逐项比较；物理 registry 复核。
9. 返回 `afterStored`（本次最终 ACL/材料证据对应的结果），不再 await。

### 1.2 provision 新顺序

create 受保护 UUID 目录 → 初始 ACL/record/材料校验 → 物理 registry 复核 → 最后一次 `await requireOwner` → 物理复核 → `before` 读/校验并与初始比较 → OpenSSL 离线 verify → `after` 读/校验并与 `before` 比较且与本次 materials 逐字节一致 → 物理复核 → 才返回 Ref。任何一步失败都不返回 Ref。

### 1.3 为什么覆盖原来的窗口

- review 的失败点是第二次 owner await 期间替换 `ca.pem` 或扩大根 DACL；新顺序在 await 之后重新读 ACL、record、全部材料并重新 OpenSSL，返回的是最终 `afterStored`，不是早先快照。
- `before`/`after` 两次读夹住 OpenSSL：最终返回的 bytes/identity/ACL 是 `after` 的实际结果；若 OpenSSL 前后文件变化，`sameStored` 拒绝。
- 固定两次 owner await，不在 await 与文件复核之间无限交替；不做跨进程磁盘事务，也不宣称同 SID 沙箱。

### 1.4 红绿

- 固定 74517c7（未改产品）运行新测试：8 tests / 0 pass / 8 fail，exit=1；原两个独立实证（ca.pem 替换、根 DACL 扩权）均“实际成功返回”，不是空跑。证据 `rework1-red-tap.log`。
- 修后短根：8 tests / 8 pass / 0 fail，exit=0。证据 `rework1-green-short-tap.log`。
- 覆盖：readTrust ca.pem、readServer 根 DACL、readServer record、folder/file DACL、readServer key.pem、provision ca.pem、provision 根 DACL。期望 code 见 `rework1-evidence-index.md`。

## 2. R2：真实 keyout 根先保护再生成

### 2.1 修改

- `makeStore` 现在除主 `privateRoot` 外，还用原 `createNativeMcpPrivateStore`/`windowsAcl` 机制创建并 `assertAcl` 一个专用 `keyRoot`（`base/pki`，protected=true、单 owner ACE、非继承）。
- `makeCa`/`makeLeaf`/`makeKey` 一律先经 `keyRootFor`/`requireProtectedKeyRoot` 实测 ACL，再执行 OpenSSL；私钥 `-keyout` 直接落在已核保护的 `keyRoot`，work 子目录只放 CSR/配置/序列数据库，不放私钥。
- 如果传入未保护的 base 且无已保护 keyRoot，在 OpenSSL 之前抛 `M6_TLS_KEY_ROOT_UNPROTECTED`，不生成 key。
- 兼容 review 风格 `makeCa(privateRoot)/makeLeaf(ca,privateRoot)`：若传入的 base 本身已 protected，则直接把它作为 keyRoot；证据中 reviewStyle keyPath 均在该 protected privateRoot 下。

### 2.2 纠正原声明

原报告“受保护根建好后才能生成私钥”的结论不成立：原测试把 `base` 传给 `makeCa/makeLeaf`，keyout 在未保护的 `base/pki`。本返工报告纠正该声明；原报告、原日志和原证据保留不改，新证据独立 `rework1-*`。

### 2.3 红绿

- 固定 74517c7：`fixture generates private keys only under a verified protected root and refuses unprotected roots` 失败（`f.keyRoot` 不存在），见 `rework1-red-tap.log`。
- 修后：该测试通过；`rework1-fixture-proof.json` 显示 `base` 是无密钥容器、`keyRoot`/`privateRoot` protected=true、所有 keyPaths 在保护根下、`unsafeBaseRefused=true` 且 unsafe 目录为空。

## 3. R3：长路径补验

- fixture 支持 `M6_TLS_SHORT_ROOT=1`：根为 `<tree>/.m6tls/<8hex>`；`cleanupRunRoot` 只允许删除该根或原 artifacts 根下的本次 run 根。
- 长路径原始错误保留：`rework1-green-tap.log` 中 OpenSSL `ca -selfsign` 报 `File name too long`；未用跳过冒充通过。
- 短根后 `rework1-green-short-tap.log` 8/8、`rework1-main-short-tap.log` 9/9；原先被长路径阻断的材料/策略用例实际执行并通过。
- 未改全局 TEMP、未放外部固定共享根、未改产品路径规则、未扩任意路径配置公共 API；`rework1-short-root.json` 记录边界。

## 4. 验证记录

| 命令 | 结果 | 日志 |
|---|---|---|
| 固定 74517c7 新 R1/R2 测试 | 8 tests / 0 pass / 8 fail，exit=1 | `rework1-red-tap.log` |
| 修后短根新 R1/R2 测试 | 8 tests / 8 pass / 0 fail，exit=0 | `rework1-green-short-tap.log` |
| 修后短根原 TLS suite | 9 tests / 9 pass / 0 fail，exit=0；104.37s | `rework1-main-short-tap.log` |
| 修后原 private suite | 12 tests / 12 pass / 0 fail，exit=0；27.34s | `rework1-private-tap.log` |
| `node --check` 5 个改动/新增 JS | 全部 exit=0 | 见第 7 节 |
| `git -c core.whitespace=cr-at-eol diff --check` | exit=0 | 见第 7 节 |
| secret/PEM 扫描 | clean | 见第 7 节 |
| identity 19 项 | 未重跑；原基线接受 | 74517c7 原日志保留 |

## 5. 参照与风格

- 继续以相邻自有 `native-mcp-private-config.mjs` 的 `windowsAcl`、`CreateNew`/`WriteThrough`、`fail(code)` 为主；R2 的 keyRoot 也走原 `createNativeMcpPrivateStore` 初始化，不造第二套 ACL 脚本。
- R1 复用现有 `windowsAcl`、`verifyStored`、`opensslVerify`，只增加最终同步复核和 `sameStored` 比较，没有新增锁/授权表。
- Paseo 参照 R1（封闭 schema）、R3（薄组合）、R4/R9（子进程参数数组/有限 timeout）、R5（完成后才宣告）、R7（Windows 不用 chmod 代替 ACL）、R9/R12（固定工具、稳定 code/cause）继续适用；官方 asar 编译产物未用作排版规范。
- 未新增时钟/授权公共参数；短根仅是测试 fixture 环境开关，不是产品 API。

## 6. 残余边界

- 不宣称跨进程磁盘事务或同 SID 沙箱。最终同步块覆盖返回前最后一次 ACL/材料证据；外部同 SID 在最终 `after` 读之后、函数返回之前的毫秒级改动仍不可原子阻止。
- OpenSSL 读盘发生在 `before`/`after` 两次读之间；若外部在 OpenSSL 期间改成另一份合法材料再精确恢复，`after` 与 `before` 可能一致；这是同 SID 残余，不新增锁。若改成无效/不同材料，OpenSSL 或 `sameStored` 拒绝。
- owner 真实替换仍未验证（`icacls /setowner` 1307），不提升权限、不接管他人文件、不重复特权尝试。
- 失败 provision 仍可能留受保护孤儿；不自动 cleanup/GC、不扫描采用；测试清理自有 fixture。
- 长路径补验用本树短 fixture，不代表任意深路径产品承诺；identity 5 个既有失败保持原裁定。

## 7. 验证与清理

- `node --check`：`native-mcp-registry-tls.mjs`、`native-mcp-private-config.mjs`、三个 TLS 测试文件均 exit=0。
- `git -c core.whitespace=cr-at-eol diff --check`：exit=0。
- secret/PEM 扫描改动文件与 `artifacts/m6-ds-tls-store/rework1-*`：无 PEM/私钥/Bearer 命中。
- 源 hash：`artifacts/m6-ds-tls-store/rework1-source-hashes.json`；固定 OpenSSL `063e62dcc027fc5dbb1343de631f02a9291f8b1df0b4e37012e49a03d525aad4`。
- 清理：测试 `after` 只删本次 run 根；当前 `artifacts/m6-ds-tls-store` 无 `run-*`，`.m6tls` 无残留；原 `normal-identity.json`/`fault-injection.json`/`concurrent-provisions.json` 已恢复 74517c7 版本，返工副本为 `rework1-main-*.json`。
- 未启动 daemon/Claude/模型/浏览器/监听端口；未操作禁用端口；未改用户 CA/信任库/环境/凭据；未改审查副本；未 push/merge。

## 8. 交付物

- 修改：`stage/terminal-chat/native-mcp-registry-tls.mjs`、`tests/m6-mcp-registry-tls-fixtures.mjs`、`tests/m6-mcp-registry-tls.test.mjs`。
- 新增：`tests/m6-mcp-registry-tls-rework1.test.mjs`。
- 证据：`artifacts/m6-ds-tls-store/rework1-*`（红绿 TAP、fixture proof、短根记录、源 hash、索引）。
- 本报告。

## 9. 暂停点

R1/R2/R3 修复与红绿已完成，独立提交后暂停；交原 Sol 定点复验，不部署、不接线。

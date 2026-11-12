# M6-DS-TLS 材料返工2报告（仅 R2a）

## 0. 基线与结论

- 基线：`2620d74cb9bf7768f41dcfa8d5d5217f1b0c7c27`；branch `terminal-native-ds-tls-store-1112`。
- 本次独立提交：见最终回报 HEAD；未改历史、未 push/merge。
- 仅修测试 fixture 的 R2a ACL 缓存捷径；`stage/` 相对 2620d74 为空，TLS 产品 hash 保持 `a83ebb1db522307faf5820c508eb3b094f5528cf8fb936153a86584b76d42266`，private-config 保持 `9cd30f624b22fd082a821e6253d5e88ae514d982f6cd9a9ce830071a49ac567c`，OpenSSL 保持 `063e62dcc027fc5dbb1343de631f02a9291f8b1df0b4e37012e49a03d525aad4`。
- R1 产品与 R3 短根按原 Sol 结论不重开、不重跑；identity 19/261、TLS 九项、private 十二项均未重跑。

## 1. R2a 修改

- 删除 `verifiedKeyRoots` ACL 结论缓存；`keyRoots` 只保留 base→路径映射，用于定位，不再表示“当前 ACL 已核”。
- `requireProtectedKeyRoot` 每次重新做：
  - `fs.lstatSync`：目标存在、是目录、非 symlink/reparse；
  - `aclProof`：protected=true、单 ACE、ACE 为当前 owner、非继承、Allow；
  - 任一不满足抛 `M6_TLS_KEY_ROOT_UNPROTECTED`。
- `makeCa`/`makeLeaf` 在创建 work/配置前后各核一次，并在 `openssl req -keyout` 前再核；`makeKey` 在 `genpkey -out` 前核。拒绝时 OpenSSL keyout 调用次数为 0。
- 不静默重设 ACL、不换根生成；失败后测试恢复 ACL/reparse 并复核。

## 2. 红绿与三条路径

固定 2620d74 红：先用正常材料填充缓存，再对本次 `keyRoot` 加 Everyone RX，依次调用 `makeCa`/`makeLeaf`/`makeKey`；另加 keyRoot 替换为 junction 的定点 reparse 用例。当前缓存使三者进入 OpenSSL keyout 前的独立拦截，结果为 `REVIEW_STOP_UNPROTECTED_KEYOUT`、`keyoutCalls=1`、`executed=false`（没有真正在增权根生成密钥）。红：1 top + 6 subtests，1 pass/6 fail，exit=1；`rework2-red-tap.log`、`rework2-r2a-red.json`。

修后绿：三路径均在 OpenSSL 前 `M6_TLS_KEY_ROOT_UNPROTECTED`、`keyoutCalls=0`；reparse 同样拒绝且零 keyout。撤销增权并复核 ACL 后，正常 CA/leaf/key 仍生成，`normal.ok=true`、3 次 keyout 且父根均 secure。绿 7/7，exit=0；`rework2-green-tap.log`、`rework2-r2a.json`。

独立测试用子进程 patch `child_process.execFileSync`，在真正 keyout 前检查目标父根并在不安全时抛 `REVIEW_STOP_UNPROTECTED_KEYOUT`；`finally` 恢复 patch 与 `syncBuiltinESMExports`，没有产品后门。

## 3. 证据订正（只追加）

- 返工1红 8 项：前 7 项是产品错误放行（期望拒绝但 `error` 为 undefined），第 8 项是 fixture 缺 `keyRoot`；不能笼统说 8 项都证明产品返回了材料。
- 早期长根 6/8：一项是测试未恢复 ca.pem 导致的 `MCP_TLS_CORRUPT`（测试自身错误），另一项是 OpenSSL `File name too long`（长路径环境）；不能一概称为环境失败，也不是产品通过证据。
- 只在本报告/`rework2-evidence-index.md` 追加，不改历史日志、原报告或原 rework1 证据。

## 4. 验证记录

| 命令 | 结果 | 日志/JSON |
|---|---|---|
| 固定 2620d74 R2a 红 | 1 top + 6 subtests：1 pass/6 fail，exit=1 | `rework2-red-tap.log`、`rework2-r2a-red.json` |
| 修后 R2a 绿 | 7 tests/7 pass/0 fail，exit=0；8.12s | `rework2-green-tap.log`、`rework2-r2a.json` |
| 修后 fixture 正常生成（仅 R2 测试） | 1 test/1 pass/0 fail，exit=0；8.14s | `rework2-fixture-green-tap.log`、`rework2-fixture-proof.json` |
| `node --check` 改动测试 JS | 全部 exit=0 | `rework2-command-exits.json` |
| `git diff 2620d74 -- stage` | 空 | 同左 |
| `git -c core.whitespace=cr-at-eol diff --check` | exit=0 | 同左 |
| secret/PEM 扫描 | clean | 同左 |
| source hashes | 匹配 `rework2-source-hashes.json` | 同左 |

## 5. 参照与边界

- 继续沿用相邻自有 `windowsAcl`/store 机制；不新增 ACL 脚本、不引入产品后门或公共路径配置。
- Paseo 参照的稳定 code、薄组合、子进程参数数组/有限 timeout、完成后才宣告等原则保持；官方 asar 编译产物仍不作排版规范。
- R2a 只保证每次 keyout 前对实际目标根做当前 ACL/非 reparse 实测；不宣称跨进程文件事务或同 SID 沙箱。keyout 之后的同 SID 瞬态仍在原威胁边界。
- 失败孤儿、owner 真实替换 1307、identity 5 个既有失败沿用原裁定，不重试特权、不扩修。

## 6. 清理与资源

- 测试根只清本次 `.m6tls/<8hex>`；当前 `.m6tls` 无残留，`artifacts/m6-ds-tls-store` 无 `run-*` 或 pem/key/p12/pfx。
- 未启动 daemon/Claude/模型/浏览器/监听端口；未操作禁用端口；未改用户 CA/信任库/环境/凭据、旧配置/历史 PID、其他树/index；未改审查副本；未 push/merge/部署。
- 证据：`rework2-*`（红绿 TAP、两个 R2a JSON、fixture proof、command exits、source hashes、索引）。

## 7. 暂停点

R2a 红绿完成，独立提交后暂停；交原 Sol 仅复验 R2a，不重复 R1/R3/全量；不部署、不接线。

# M6-DS MCP 基础整合报告

状态：**DONE**（仅本段模块组合与指定 19 项 HTTP 测试通过；不是 MCP 整体产品通过，未接线、未部署、未开启下一段）

## 1. 目标与完成判据

在隔离树 `C:/Users/程环宇/.paseo/worktrees/1qvms7fx/terminal-native-ds-mcp-integration-1112` 中，把三项已独验组件（DS1a 私密材料、HTTP 前置拒绝、HTTPS listener）按指定提交顺序组合，保持已验产品字节，形成下一段 HTTPS 接线的固定基线。

完成判据逐条对照：

- [x] 开工时工作树 clean，HEAD `d283350930c2637d47733d92544f95b6423f10fe`。
- [x] 只按顺序 cherry-pick 指定 6 个提交，无 squash、无冲突、未改历史。
- [x] 6 项产品 SHA256 与任务单逐字匹配。
- [x] `git diff d283350 -- stage` 只新增 listener/target classifier 和已验 hook-server 改动。
- [x] 5 项产品 `node --check` exit 0；空白检查 exit 0。
- [x] 指定三文件联合测试一次，19/19 通过，原始日志与真实退出码保留。
- [x] 写出验收工具清单，列明精确命令、历史证据与未覆盖层。
- [x] 报告、清单、新证据独立本地提交；提交后工作树 clean，暂停。

## 2. 基线与合入记录

- 基线 HEAD：`d283350930c2637d47733d92544f95b6423f10fe`（DS1a 已验材料，含返工 1/2/3 修复）。
- 组合产品 HEAD：`240cf49fc110023b3c45c6a6f1825fc2a3e6988a`。
- 工作树：`terminal-native-ds-mcp-integration-1112`，无 remote push、无部署。
- 合入方式：`git cherry-pick` 六提交，原顺序落为新提交，无冲突；未修改 stage/tests/pin。

| 顺序 | 来源提交 | 组合树提交 | 说明 |
|---|---|---|---|
| 1 | `4c34be4944c5e108428701d40082c91476828e11` | `2dfe279dabb005d7be16d3a721fc3f7d4cb71edc` | HTTP 边界实现 + 测试/证据 |
| 2 | `e1c36d17c80a81d0ea18d661eb2d47a88899d1be` | `d5d5160702ee936ce7d0f7646212c423c6f23b2b` | HTTP 边界实施报告 |
| 3 | `6432d172c13e112d48ad91be7923dbd32097f090` | `832c5c6e5d3cc44a6e981d817072c3a7adc2604e` | HTTPS listener 主机 + 测试/证据 |
| 4 | `394c3aa3f9bafdb5afb840be59840871c2cd2a64` | `9dcb1e2e350b82712dab9e9df042c3c0385d903c` | HTTPS 宿主实施报告 |
| 5 | `8a40d1eb3885960dccf6cd63a71172bfb43e5feb` | `d2c83d1ed2abb6e0874035c8e117e6c448461878` | HTTPS listener 返工 1 |
| 6 | `45cb6b8ef251898e90407d68a9f74f74ddebde26` | `240cf49fc110023b3c45c6a6f1825fc2a3e6988a` | HTTPS 返工 1 报告 |

说明：HTTP 与 HTTPS 两条已验线的原始分叉点均为 `a31836b`，DS1a 在其后推进到 `d283350`；因此组合树与任一原始分支 tip 的整树不同是预期结果，判据是产品文件 SHA 与 stage 差异范围，而不是整树相等。

## 3. 产品字节核对

目录：`stage/terminal-chat/`。期望值为任务单原文。

| 文件 | 期望 SHA256 | 实际 SHA256 | 结果 |
|---|---|---|---|
| `native-mcp-registry-tls.mjs` | `a83ebb1db522307faf5820c508eb3b094f5528cf8fb936153a86584b76d42266` | 同左 | 匹配 |
| `native-mcp-private-config.mjs` | `9cd30f624b22fd082a821e6253d5e88ae514d982f6cd9a9ce830071a49ac567c` | 同左 | 匹配 |
| `hook-server.mjs` | `c68b459acf4f1b0ebbb342cf83a65d1e790383b174f8af4efaafbbaa6dee3ade` | 同左 | 匹配 |
| `hook-request-target.mjs` | `827a7666186da5fafa7fc2a2f07a367ba7abe51d066ebcba4719a4e63c6769a3` | 同左 | 匹配 |
| `native-mcp-tls-listener.mjs` | `8e1c71aafe3912fadbd0f5755f590ad4cf81699f1735d5b967de372fe18ae354` | 同左 | 匹配 |
| `native-mcp-transport.mjs` | `3a05fbbff5bdee06dfede9354a0a3c90746fee68dc42c9d40ba945c8f94cc548` | 同左 | 匹配 |

结论：6/6 与已验字节完全一致；未用历史活跃未提交文件，未新捕获 pin。

## 4. 差异范围与静态检查

`git diff --name-status d283350 -- stage`：

| 状态 | 文件 | 变更 |
|---|---|---|
| A | `stage/terminal-chat/hook-request-target.mjs` | +20 |
| M | `stage/terminal-chat/hook-server.mjs` | +14 |
| A | `stage/terminal-chat/native-mcp-tls-listener.mjs` | +238 |
| 合计 | 3 文件 | +272 / -0 |

- 没有修改 `native-mcp-registry-tls.mjs`、`native-mcp-private-config.mjs`、`native-mcp-transport.mjs`；这三项只做 SHA 核对。
- `node --check` 五项：`native-mcp-registry-tls.mjs`、`hook-server.mjs`、`hook-request-target.mjs`、`native-mcp-tls-listener.mjs`、`native-mcp-transport.mjs`，全部 exit 0。
- 空白：`git -c core.whitespace=cr-at-eol diff --check d283350` exit 0；`git diff --check` exit 0。
- 历史 artifacts 原始字节由 cherry-pick 原样保留，未改写；没有新增空白问题。

## 5. 指定 HTTP 测试证据

命令（一次，三文件）：

```
node --test --test-timeout=45000 tests/r3/m5-3-http.test.mjs tests/r3/m5-3b-multi.test.mjs tests/m6-http-namespace.test.mjs
```

最终结果：**exit 0；tests 19 / pass 19 / fail 0 / cancelled 0 / skipped 0 / todo 0；duration_ms 3282.0442**。原始日志：`artifacts/m6-ds-integration-base/http-19.log`（UTF-8，SHA256 `c354b957b98ee45c931ffc455c88bb18da70259bbb4c3af68c220f8197d9fdd8`）。

首次运行记录（如实保留）：exit 1，失败原因为 `ENOENT mkdtemp tests/r3/tmp/...`——`tests/r3/tmp` 是被 `.gitignore` 忽略的运行时父目录，在该树中尚不存在，不是产品断言失败。原始日志保留为 `artifacts/m6-ds-integration-base/http-19-attempt1-enoent.log`（PowerShell `*>` 默认 UTF-16LE）。随后只在本地创建 `tests/r3/tmp`，未修改测试、stage 或 pin，原命令重跑即 19/19。该目录不进入 git。

未运行（按任务单）：TLS 九项、私密十二项、listener 二七项、261 全量、旧 HTTP MCP 七项。不能把本段 19 项当成上述任一历史的复验。

## 6. 验收工具清单

已新增 `M6-MCP必要路径验收工具清单.md`，内容包括：

- 材料测试、HTTP 边界、listener 测试的精确命令、历史结果与证据路径；
- 本段实际组合检查与产品 SHA 表；
- 上游 261 项联合基线的引用（不同基线，未重跑）；
- 明确未覆盖：coordinator 接线、启动信任、原版 Claude、业务层、部署；
- 下一段待补工具与复跑约束。

未建立空框架，未把未跑项写成已通过。

## 7. 边界与未决风险

1. **旧 HTTP MCP 路径已被切断**：HTTP 前置拒绝使 `/native-mcp*` 返回 404；旧 `tests/m6/mcp-coordinator.test.mjs` 的 7 项预期失效（设计内），未修改该测试凑绿。
2. **组合不能独立部署**：HTTPS listener 只是主机模块，尚未由 coordinator 启动/路由，也未接入 transport、证书信任、原版 Claude 配置或业务层。
3. **模块级通过非整体通过**：本段证明已验字节可组合且 HTTP 19 项回归通过；不证明原生 MCP 产品可用、run fencing 已关闭、原 Claude 等价或安装包可交付。
4. **材料测试的既有环境问题**：identity 19 项在 Node v26 + 中文空格路径下有 5 个既有失败（基线同失败），与本路径无关；本段未重跑。
5. **首次测试的环境失败**：已保留原日志并在报告中区分环境问题与新增产品问题；创建 `tests/r3/tmp` 是运行前置，不是放宽断言。

## 8. 交付物与关键位置

| 交付物 | 路径 |
|---|---|
| 本报告 | `M6-DS-MCP基础整合报告.md` |
| 验收工具清单 | `M6-MCP必要路径验收工具清单.md` |
| 整合证据 | `artifacts/m6-ds-integration-base/verification.json` |
| 实际命令/退出码 | `artifacts/m6-ds-integration-base/commands.txt` |
| 测试原始日志 | `artifacts/m6-ds-integration-base/http-19.log`、`http-19-attempt1-enoent.log` |
| Node 版本记录 | `artifacts/m6-ds-integration-base/node-version.txt` |

关键位置：

- `stage/terminal-chat/hook-request-target.mjs:9`：`classifyHookRequestTarget`，保留命名空间分类入口。
- `stage/terminal-chat/hook-server.mjs:20`：HTTP 前置分类；`:21`/`:22` 分别返回 400/404。
- `stage/terminal-chat/native-mcp-tls-listener.mjs:32`：`startNativeMcpTlsListener`，本段只合入模块，未接线。
- `artifacts/m6-ds-integration-base/verification.json`：提交映射、6 项 SHA、stage 差异、静态检查、测试计数。
- `artifacts/m6-ds-integration-base/http-19.log`：本段 19 项最终原始日志。

## 9. 结论

本段完成：三项已验组件在隔离树形成固定组合，产品字节不变，指定 19 项 HTTP 测试全绿，工作树提交后 clean。下一段只能在 coordinator 接线、启动信任、原版 Claude 与业务层工具补齐后再宣称 MCP 必要路径整体通过；当前暂停，不接下一段、不自派验收。

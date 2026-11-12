# 原 Claude HTTPS hooks 有限核验

DONE_WITH_CONCERNS

**当前不能以本轮证据放行单HTTPS listener替换。** 获批normal场景只得到原Claude exit0、536ms、无超时，未收到原HTTP hook；中文额外CA警告原样保留，但它不是已确认根因。按主会话裁定停止，wrong场景未执行，不加ASCII/明文/第三场景、不放宽政策。本轮只新增报告/自有证据，A产品/测试/pin/安装包/用户配置均未改，未接B/C模块、未起daemon或模型。

## 固定程序及实际 launch 来源

基线 `3e7c5283dc48d38496664f741b211c7f59151b90`；固定B方案 `0757e16c`，读取其“原Claude入口/实证/信任/迁移”及原实验代码。只读安装程序 `C:/Program Files/nodejs/node_global/node_modules/@anthropic-ai/claude-code/bin/claude.exe`，SHA256 **345996b4bdbae21d817f750fae2f34cbf8d81224a5444c78136091d121beb298**，内嵌版本2.1.322，与B对象相同。未用另一个SDK/摘录函数冒充原CLI；未运行额外help/version命令。

实际受管程序的静态链：`deployment.mjs:13–21,31,65`把显式`--claude-path`解析到同包.exe并写runtime；`coordinator.mjs:65–68`读取runtime；`managed-owner.mjs:308`要求绝对claudePath且文件可访问；`agent-launch-runtime.mjs:7–13`只绑定每agent环境，不另选Claude；`launch-spec.mjs:6–16`将runtime.claudePath作为job.program；`managed-launcher.mjs:10–17`加私有MCP/settings后直接spawn该程序。当前没有版本/hash校验能自动把任意runtime程序视为本binary。

依任务禁止，没有读取活跃runtime/private/HOME/cap、用户CA或实际用户settings。故**实际部署将使用的claudePath与本binary的绑定未证**，不能因为B或本fixture同SHA就扩大到实际launch。后续需由获准的可信runtime读取器只导出规范程序路径/版本/hash再关联，不从客户端/历史job自证。

## 原CLI动态结果：一例，非HTTPS兼容通过

主会话先审 `artifacts/m6/https-hooks-3e7/动态计划.md`，独立复算binary并读三个init-only offset后批准精确命令。直接spawn argv为：

```text
--init-only --settings <本例绝对settings.json> --setting-sources= --strict-mcp-config --mcp-config {"mcpServers":{}}
```

无prompt/print/resume/agent/model/远程标志；新空白cwd及白名单映射的HOME、AppData、Claude配置/securestorage/managed、XDG、Git、云凭据、TMP。只fixture文件凭据模式/假key，API base为关闭loopback:9，禁非必要流量/遥测/自动更新/claude.ai连接器；不继承真实API/OAuth/proxy/SSH/CA变量。它不是OS级全网审计，但固定init-only分支在主循环前返回，无模型业务；没有借真实登录或凭据补通。

fixture只一个SessionStart:startup原生`type:http`，无Setup/command/prompt/agent/mcp_tool hook；HTTPS URL、Authorization及terminal header都是合成占位。产品SessionStart仍是command，本fixture不改变产品事件。系统Node父、已有Git OpenSSL3.5.6，临时中文根受当前用户owner-only/protected DACL保护；生成normal/wrong独立1天CA+IP127.0.0.1 leaf，仅normal服务实际监听随机端口12035。

| 项目 | 实际观测 |
| --- | --- |
| 原Claude | exit0，signal=null，536ms，无25s超时，stdout0字节、stderr251字节 |
| 正常HTTP事件 | `requests=[]`，未证明有效SessionStart POST，未收到HTTP授权头 |
| TLS服务错误事件 | `tlsErrors=[]`；未记TCP/secureConnection计数，**不能推断握手成功或完全未发TCP** |
| 中文路径 | 原stderr有`Warning: Ignoring extra certs ... load failed: No such file or directory`，原字节未改ASCII/重写/过滤；路径显示的乱码也未修饰 |
| 控制器/probe | 整体exit1，globalTimeout=false，10:47:02.182→03.783Z；不拿CLI exit0充通过 |
| 错误CA场景 | 未执行；仅预生成过其材料，已一并清理。JSON中wrongAttempted/wrongZeroHttp=false不等于已测错误CA泄漏 |

原流为`normal.stdout.log`/`normal.stderr.log`，后者原字节SHA为`c7a10f496beb885b1f3130a5a459ac34d43aa77cc658f3562f5cc4aaee4dcc8e`。命令/创建链/HTTP/TLS计数及清理为`probe-result.json`，整体命令退出为`execution-record.json`。wrapper出现的PowerShell首次模块CLIXML进度与Claude诊断分开，不当TLS结果。正常无POST后没有启动第二CLI/监听器/证书实验，没有换CA路径或原安全策略。

## 首例后的定点静态区分

精确binary offset/片段SHA列于`source-evidence.json`（15段），产品固定源SHA列于`product-source-manifest.json`（11份）。只读证据不等于本次动态状态：

1. **有效settings表未证。** probe生成的JSON符合HTTP hook通用schema，原`uba`读取显式settings文件并设置flag来源（304693520）；`fKn("")`只清可选来源，`$o()`仍加入flagSettings与policySettings（289444459）。因此不能直接认定`--setting-sources=`丢弃了显式settings；但本轮没有effective表/匹配数量日志，无法证明它实际入表或未被策略过滤。源码不要求为排查去开启原政策。
2. **事件/query对应。** option说明310305058、o.initOnly→rt的309952294、退出分支309993459相互一致；Age的session-start分派309860578和Tcs/w9r的302628350将source传为matchQuery，startup并非明显写错matcher。未证明本次最终匹配条目数量。
3. **信任/启用是独立门槛。** qce先检查`hr("hooks")`；v8r在302725312有workspace trust拒绝。`NC`在292197934对`ye()`非交互分支直接true，不能凭“新空cwd”反推本次必因未信任而跳过。其他启用、schema/策略状态未动态观测，不能选一个门槛当已证原因，也没有改trust/feature让它过。
4. **forceSync不一概过滤HTTP。** Tcs/w9r把forceSync传至AD/v8r，302738768仍有原HTTP分支调用ZMt；片段中的同步标志主要进入command调度，未发现“init-only只准command、必丢http”的简单结论。并不表示本例一定到达HTTP分支。
5. **最后才是CA/axios。** ZMt（302602361）做URL/环境等检查后在302604547调用`vd.post`，局部options无显式`_a/ice`、ca或httpsAgent，禁止重定向。它还有env快照存在时的TLS/proxy/resolver差异拒绝；不能脱离其条件断言本local init例命中。MCP的ice（312829388）明确调用`_a`生成TLS配置，应用CA模块（290888660附近）明确读取NODE_EXTRA_CA_CERTS文件并追加CA。二者**入口不同，尚未证明HTTP的全局axios/agent最终取得同一应用CA**；局部未传CA也不证明全局必无CA。

所以本次无法区分“没有有效hook/未启用/未匹配/未进HTTP”与“进入HTTP后CA/其他网络失败”。中文运行时警告可与B已证MCP成功并存，不能单独推出hook失败根因或所有HTTPS分支不支持。也不能把B的mcp list当原HTTP hook动态证据。

最小下一步仅为**待批准诊断建议**：同一无模型命令加自有debug文件/已支持诊断输出，先只取settings来源、有效SessionStart matcher/type/count、启用/信任拒绝及进入ZMt标记，再取CA/axios错误；不增加任何trust/feature/凭据。自有server若再获批，应分别记TCP、secureConnection、HTTP计数，避免用tlsErrors空倒推。先解决正例为何没有HTTP，再决定错误CA负例；不是本轮自动复跑，也不先换ASCII“修好”。

## 共用 hookPort 的客户端/协议迁移清单

| 固定入口 | 单HTTPS替换前必要处理 |
| --- | --- |
| `hook-settings.mjs:5–7` → 每run私有settings → 原Claude原生HTTP | MessageDisplay/Stop/StopFailure，timeout1s；PermissionRequest、PreToolUse:AskUserQuestion，timeout1800s，均当前http URL及X-Paseo-Terminal-Id插值。必须URL与Claude进程信任共同迁移，不能只改server。当前只尝试SessionStart传输，**全部业务事件及权限答复仍未端到端测**。 |
| `deployment.mjs:39–40,57–63` 的传统/全局hooks模板 | 同一组HTTP消费者，原allowedHttpHookUrls/环境插值策略须按原归属迁移，不能修改不属于本模块的配置。未读取实际用户settings，故现存消费者名单/旧进程是否带新CA未证；不能声称模板清点等于用户安装盘点。 |
| `native-mcp-coordinator.mjs:112` → private run config → 原Claude MCP HTTP | 当前发布明文/native-mcp路径，配置校验/HTTPS origin/公开CA引用/原bearer须整体处理。B的MCP可行性只关联其同SHA程序，不解决本HTTP hook正例缺证。 |
| B候选CLI entry/route（尚未合/接） | 与MCP共享secret，须同HTTPS服务身份校验后再发header。不能保留明文fallback，否则一条通道泄漏影响另一条；不由本单实现。 |
| `hook/register.mjs:99–109`、`hook/notify.mjs:23–25` | SessionStart/UserPromptSubmit/SessionEnd和Notification仍是本地command，文件登记/通知并可拉起coordinator，不是该HTTP端口客户端。保留命令/归属，别误改成HTTPS事件。进程级CA可能影响其Node子进程，不能宣称只影响MCP。 |
| `hook-server.mjs:8,31–36`、`coordinator.mjs:65–69` | 统一listener先交扩展handler，再收原hook POST；升级server类型仍须保留路由、body限制、registration/run校验及权限连接生命周期。TLS服务身份不是native hook的run验证替代品。 |
| C的正式daemon上游 | C原透明转发仍是另一条上游连接，不因前端换HTTPS就获得端到端服务认证。J1未解，不接入或宣称被本轮修复。 |

## registry 共享TLS材料的最小所有权/生命周期建议（未实施）

复用`coordinator.mjs:22–32`的registry独占所有权与`:71`的heartbeat验证，由唯一owner在listen之前加载/校验同一B私密机制的registry TLS记录。server key/若保留的CA签发key仅可信coordinator持有；Claude只公开CA引用，CLI再需预期身份/pin。公开CA仍需完整性保护，公开ref/boot/token不能当服务认证。

最小接口边界是registry owner下的“准备/读取共享TLS身份→HTTPS listener启动→给run生成公开trust/config引用”；不是新增sid锁或认证协议。现per-session recovery lease只能管理该sid，**不能用sidA的锁轮换/删除所有agent共用CA、key或listener**。coordinator独占发起者也不自动提供跨sid原子发布：需要原关闭新准入/逐sid全部未决门槛及现HookInteractions.active长请求一起收口，失败保留阻断，不能靠超时/PID/清unknown推进。

普通formal refresh应保持共享CA/本地route代次，不每open换CA；重启须核共享材料及新正式open，旧文件存在不续授权。HTTP→HTTPS迁移、CA/身份轮换需受控窗口和客户端真实加载保证；旧已暴露bearer也应受控更新，不能“原secret升级TLS就安全”。PermissionRequest等可持1800秒，不可悄然断连接后假报已答/idle。原用户CA若存在不能直接覆盖丢失，其可信来源读取/bundle及热更新仍须另定，本文未读原值。

## 清理与交付

私钥/证书/配置全部仅1天自有临时根，核realpath为本目录直属随机根后删除，existsAfter=false。原Claude15212自然结束，Node父38220及已知后代已消失，随机port12035无监听；无额外盲杀或历史30336操作。`cleanup.json`确认无临时根/证书密钥残留。原警告字节保留；未写系统/用户信任库、未读活跃runtime/private/HOME/cap/原用户CA、未修改旧unknown。

五份自有脚本仅语法检查通过，11份固定产品源逐字节匹配基线，不把这些检查或0产品测试当HTTP兼容通过。原始证据SHA/大小列于evidence-manifest.json。

本轮结论是**正例未触达，原HTTP hooks追加CA兼容仍未证，单listener替换继续阻断**。后续需主会话裁定最小诊断或直接保留缺证；不继续运行原CLI/服务。本报告与自有非秘密证据独立提交后，产品/git暂停。

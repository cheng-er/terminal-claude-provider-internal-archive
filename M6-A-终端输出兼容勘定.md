# 终端输出兼容有限勘定

DONE_WITH_CONCERNS

建议优先继续**原官方 CLI + 同 adapter + 分流 pipe，在该 CLI 子进程做版本锁定的呈现上下文适配**，不将它称为真实 PTY/console 句柄。此为待批准、未验证的最小方案，当前不能切默认入口。备选保留原 CLI 在本地真实终端、远程准入，改动明显更大。没有修改产品、安装包或 pin，没有合入 B 新模块，没有 daemon/模型/用户窗口/终端操作；261 项未重跑。

固定 A `0a6b13fde1e01c6f6ddac913d47970fbabd80005`（产品仍等 ebb9）；读取 B 的只读接线建议及入口基础任务/最终 API 报告，未将 B 新基础模块当已审或产品已接线。主会话另行阻断的服务端身份门槛仍有效，本勘定不解决该问题或新造授权系统。

## 固定源与实际依赖

以下官方路径均相对已安装 `app.asar/node_modules/`，版本 `0.16.0-beta.2`；物理 asar SHA `962862f3e05677f50485117628b6e6dbd2f9f72794128b503e02c88976a87fc4`。只读取固定范围，未扫描全依赖当全部需模拟。精确 SHA/大小在 `artifacts/m6/tty-study-0a6b/source-manifest.json`，提取器只读，完整第三方源不重复入库。

| 固定坐标 | 本范围结论 |
| --- | --- |
| `@getpaseo/cli/dist/commands/agent/send.js:66–110,124–165`（SHA `484dc9e64af2efa95fc73f95b7060339ff3801c53f8f91d28a1f92e61341b608`） | prompt 只取参数/flag/UTF-8 文件，图片读文件；无 stdin fallback、readline 或隐式确认。`--prompt-file -`仍是文件名。原 send/wait 无 spinner、resize、终端尺寸逻辑，原等待600000ms。此结论不推广到 onboard/attach 等命令。 |
| `output/with-output.js:61–74`（SHA `15c03fa34074a473557e1564d497e184f5204a5374dbb2a7747bd544735ec753`） | 原结果写 stdout，业务错误写 stderr 并 exit1，保留原换行和原格式选择；不能靠强制 JSON规避。 |
| `output/table.js:78–100`（SHA `ad9d3e8d46c3dc94f2c962e867d86effa0b5dbde576ff51cd9fe6f20797d2e05`） | 表头用默认 `chalk.bold`，列宽由内容/固定 minimum 决定，不按 columns 折行。 |
| `output/render.js:63–83`；`chalk/source/index.js:24–30,204–205` | 默认错误前缀也用 **默认 chalk**，而不是 chalkStderr；因此这段颜色受 stdout 探测影响，不能擅改成“stderr TTY 就着色”。 |
| `chalk/source/vendor/supports-color/index.js:34–44,60–110,178–187`（SHA `e82368a5f05d145e33de6ae3464056511664b620735ef58d1800a7bcda6691e5`） | 导入时读取 `tty.isatty(1/2)`并缓存。Windows可达选择为 argv 的颜色 flags、原 `FORCE_COLOR`、`TF_BUILD`+`AGENT_NAME`存在性、streamTTY、`TERM=dumb`和本机OS版本。Windows分支之后的 CI/COLORTERM/TERM_PROGRAM 等不能泛称本机 canonical send 必须模拟。该源码未读取 NO_COLOR，不能因传了 NO_COLOR就断言 Chalk遵从它。 |
| `commander/lib/command.js:60–66,2257–2261`（SHA `f92b14348d67ebab914c56d538da80afaf30e0343acee6eadcc01ca197753e6f`）；`help.js:14–16,372–397` | help 按目标流的 `isTTY/columns`取宽，否则80；rows不参与。默认未启用排序，虽然库有localeCompare，当前help路径无需据此模拟整套locale。 |
| `@getpaseo/cli/dist/cli.js:40–52,72`；`run.js:38–64` | canonical send 仍原 parser/withOutput，help/参数错不应改 argv来取得期望输出。CLI自身已有stdout EPIPE处理，不等于代理回报成功。 |
| A `native-cli-admission.mjs:74–100`；`native-identity.mjs:107–110` | send observer 默认 `stdio=['inherit','inherit','inherit','ipc']`、`windowsHide:true`、`detached:true`；非send passthrough未显式detached。服务端pipe改变前两输出流的TTY事实。资格补测照抄send选项，未用detached:false造真。 |
| `node-pty/lib/windowsTerminal.js:43–54,134–142`、`windowsPtyAgent.js:50,134,175–179`（包 `1.2.0-beta.15`） | 已装ConPTY可spawn/resize，输出为单socket/API text，不是stdout/stderr两路。API不是ChildProcess，没有现observer要求的send/message私有IPC接口，现有Claude PTY也不能拿来执行CLI。不能零改替换B child。 |

本地 observer/guard/identity SHA仍分别为 `32e64457843b4cf5d85ae7292769708119617903134343f3adee90bf8c31c352` / `473dbe70b43818f0def98c29195105786314125a12bfaf6da75402d5cc8d6aa2` / `c3879b6a46849007ffea699978593f1855553f2cfdac176438cf63db76f8fbb1`。

不读stdin是send命令本体的结论。`utils/client.js`的连接失败/缺密码路径构造AUTH_REQUIRED/FAILED错误及重试说明，没有在这里询问输入；send遇permission由原wait结果返回状态，不在该CLI开readline。但这不证明SSH或其他连接transport、onboard等外部流程绝无隐式交互，本单不以此删掉其他命令的stdin或改全局启动策略。

## 有限实验：只执行两例，不称矩阵通过

主会话批准上限30主case、4补例、case10s/总控90s。实际只运行两次 `send --help`；未执行120列、坏参数/缺prompt/完成/拒绝、混合重定向或呈现投影。没有以0测试、无颜色相同或计划用例冒充通过。

系统Node父按既有审阅pin核三份官方物理文件，不重capture。首版误在Electron内直接fs读物理asar，得到ENOENT且尚未创建actor；独立保留 `preflight-first-*`，物理检查移到系统Node父后通过。已审离线transport固定 SHA `b6fa175a083add86a1d0030b35889a462c9842bdbea6ea5a788218df0892e2bd`，来源为上一批已审CLI fixture；但本批help都没有业务调用/连接。实验另加网络tripwire，未触发，未开端口。

| 实际样本 | 物理结果 | 命令/控制器结果 |
| --- | --- | --- |
| 直接把GUI子系统Paseo.exe交installed node-pty，60×30 | 子fd0/1/2均false，isTTY/columns为空。不能当60列真实TTY。原始stdout1199字节。 | CLI code0；真实TTY断言失败，probe/controller exit1，无超时，批1433ms后停止。 |
| 获批资格补测：隐藏ConPTY→system Node父→原Paseo child inherit+ipc/detached:true/windowsHide:true | 父36980 fd0/1/2 true、60×30；子34568 fd1/2 true、60×30，stdin false。无呈现投影。原始stdout1149字节、stderr0。 | 原CLI自然code0，10:02:26.811Z退出；ConPTY onExit也已回，case10:02:26.322→27.822Z、1.5s、无case超时、physicalTtyQualified=true。但外层probe43608未自然退出，总controller在90s后SIGTERM，最终不能记probe成功。 |

第二例只加了已安装system Node console父（对齐本worktree已审隔离shim的父类型），没有不同stdio/detached/windowsHide选项制造TTY，没有多层shell/新PTY组件。不能推广为所有部署父进程类型；若实际候选shim父是GUI Electron需重新核物理事实。与生产observer的差异：资格实验没有实际B admission preload/nonce握手，使用只读tee；因此它证明物理句柄及help布局，**不证明原私有IPC、准入、默认等待接线已通过**。父子spawn链、CIM根创建记录、flags和case结果分别保留。历史CIM命令文本存在输出编码损坏，只作辅助；watchdog终止使用本次直接创建的ChildProcess对象，没有依磁盘PID盲杀。

原始每流Buffer、LF/CR/ANSI、SHA和首个不同字节在 `summary.json`：两例stdout **不相同**，未trim/stripANSI/归一化。tee只复制原write参数到内存并原样Reflect调用，返回原boolean、原callback不包装；退出时同步落证据，不主动flush或加入await。观测本身有开销，不能由此给出flush时序已等价的结论；本批只观察到小help写入，没有回压/传入callback压力证据，后续须加未tee对照。ConPTY外层 `conpty-api.txt`1253字节，包含控制符，独立保留，不拿它与每流原写入混称，也不抹去其用户画面意义；node-pty返回decoded text，因此不能称底层原native byte capture。

继承的执行器环境为 `TERM=dumb`、`NO_COLOR=1`、FORCE_COLOR缺失，整个实验原值保留。它不是用户现有终端环境的普查；没有彩色send/error实验证据。tee早于本批Chalk/Commander装载的trace已记录；**呈现投影分支一次未执行**，更未证明它在真实B admission preload的模块缓存之前执行。

我曾将controller未结束误报为ConPTY onExit未到。核 `qualifier/result.json`后已向主会话更正：滞留的是外层probe活跃资源，具体类型未定位，不能断言是某个PTY内核句柄泄漏。主会话裁定停止矩阵；没有再跑一批排查或换PTY栈。

## 推荐方案一：受限的呈现上下文适配（提议）

保留coordinator同一realAdapter及其原ChildProcess/IPC，原官方CLI仍以两路pipe运行；客户端转发原Buffer。只让**该CLI子进程的JS呈现读取**使用调用端事实，不改变实际FD、业务parser/argv、目标、身份、权限或active证明，不宣称原生console句柄。

最小待批准API是原stdio兼容事实增加 `stdoutColumns/stderrColumns`（可空，仅TTY时取正安全整数并设上限），现 `stdoutTTY/stderrTTY`需同时投影到stream.isTTY与JS `tty.isatty(1/2)`，只有isTTY属性不足以修Chalk。不是给server任意env；展示变量逐项传值/absence，构造时清除coordinator碰巧遗留值，不主动FORCE_COLOR。Windows固定pin额外需核 `TF_BUILD/AGENT_NAME`存在性，现B八项presentation白名单没有它们；这属于必要的小兼容契约增量，当前未实施。LANG/LC_*、rows、resize与stdin数据目前未见canonical依赖，不提议通用终端协议。

资格补测显示客户端父stdinTTY=true而原官方child stdinTTY=false，不能盲目把父fd0标志投影到子。canonical send不读stdin，可保留事实但不因stdinTTY=true就要求输入转发/将子stdin伪造为TTY；是否取消基础模块对任一TTY的拒绝仍须主会话裁定和差分后实施。

必须在Chalk/Commander首次装载前投影并留加载证据。原observer先注入SELF、且inspectModules会先导入client/factory；简单把另一个import追加到prefix不能证明足够早。应在原观察preload的业务模块装载前放置一个小呈现入口，或等价受审顺序，且不在末次assert→IDs→ack间加await。未来该变更需审查并重capture最终pin，本轮不改。

保真边界是**固定版本canonical send/help/error、同一Windows、给定调用时呈现快照**：保持各流字节/原code/默认wait，非全局两流调度顺序。不是原nativeisatty、console控制/句柄API、交互stdin、持续resize、任意第三方命令或所有Node启动期诊断的等价。help宽度快照到实际打印间的resize竞态未验证；原send表格本来不随尺寸变化。原raw bytes经本地真实终端再次呈现后的控制符/换行/Unicode画面也必须验，不能只看剥ANSI文本。

## 备选二：原CLI留本地真实console，仅远程准入

真实句柄、原颜色与宽度随本地CLI保留，但当前B sender由coordinator直接spawn/持有子进程私有IPC，不能将HTTP client输出方案简单反转。至少需把执行连接器与同adapter四段准入分离，让本地shim持原CLI IPC、可信转交ready/request/ack/原receipt，重审parentPid/nonce/proof、每个取消/未知边界、durable后原等待和completion资源所有权。只能讨论复用既有认证通道，不借此新造授权系统、第二active表或HTTP SDK发送器。这个改动重新打开内核线性化与进程归属审查，明显大于方案一，现阶段不推荐直接实现。

## 当前用户可用性、清理与下一步

**默认入口现在不能据此放行。** 冻结产品仍是独立CLI入口，长MCP会拒绝；B新基础模块未挂listener/默认PATH，而且只接受全非TTY声明。主会话另阻断的服务端身份问题、C负责的HOME/实际目标原子观察均未解决。上一批 `fiveEnvironmentBindings.actualDaemonTarget=true`只是该次fixture环境核对，不能扩成HOME原子目标保证。

本轮没有私密store/cap读取或新授权写入；同Windows SID不构成沙箱。三条既有unknown与旧pin/新审阅pin/C六dirty SHA均未变，见summary。probe43608已由本轮ChildProcess watchdog终止，已自然消失的36980/34568及首例PID没有再杀；最终核已见父子/已知后代/本目录命令无存活，19660/19468/19662无监听（cleanup.json）。不把进程强退等同自然ConPTY资源生命周期已解决，也不猜具体残留资源类型。

后续最小实验须重新获批：先用可有界收口的同一现成组件fixture解释probe滞留，不换栈；再运行少量三方式逐流严格差分，包含60/120列、默认表格/错误色彩、stdout与stderr混合重定向、传入callback/回压及Unicode/控制符/换行。颜色环境需明确独立实验授权，不能静默移除当前TERM/NO_COLOR；随后才讨论方案一的B薄接口增量、真实observer装载顺序及最终默认入口。当前新模块、安全/目标门槛和真实UI/模型验收仍分开。

本单仅新报告/自有证据独立提交，提交后产品/git继续暂停。证据目录 `artifacts/m6/tty-study-0a6b`；不把未执行的矩阵/投影代码当成通过结果。

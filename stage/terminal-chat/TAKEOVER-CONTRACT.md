# /take-over 契约（返工 2，以本版为准）

纯状态编排加依赖注入，不访问真实终端/网络/用户配置。持久化为 json-store.mjs，已删除 SQLite 实现。报告「返工 1」及本契约覆盖报告前文的旧架构描述。

## 执行进程和 API

**唯一驱动是 coordinator 中的 ManagedOwner 或专用 takeover worker。** bridge 只写 `intents/<sid>.json` 的 takeoverRequest/restartRequest 并订阅状态通知，不执行 takeOver/recover，不写 bindings.json。coordinator 启动恢复也交同一 worker，不能让 bridge 与 coordinator 互抢 epoch。

```ts
type Source = {
  acpSessionId:string;agentId:string;sessionId:string; // 原 Claude UUID
  terminalId:string;runId:string;workspaceId:string;terminalWorkspaceId:string;
  cwd:string;program:string;effectiveArgs:string[];effectiveOptions:Record<string,unknown>;
  terminalVisible?:boolean; // takeOver 输入必须是隐藏；内部 inspect 可检查可见 source
};
type Config = {cardPolicy?:'invalidate'|'wait';stopTimeoutMs?:number;
  registerTimeoutMs?:number;cardTimeoutMs?:number;pollMs?:number};
// 默认依次为 invalidate / 10000 / 30000 / 10000 / 100，时间为正整数毫秒
new Takeover(deps:Dependencies);
takeOver(source:Source,config?:Config):Promise<Record>;
read(key:string):Promise<Record|null>;
recover(key:string,expectedEpoch?:number):Promise<Record>;
prepareHiddenRestart(key:string,expectedEpoch:number):Promise<Record>;
completeHiddenRestart(key:string,expectedEpoch:number,restored:Source):Promise<Record>;
observeVisibleExit(key:string,expectedEpoch:number):Promise<Record>;
blocksDelivery(row:Record|null):boolean;
blocksHiddenOwner(row:Record|null):boolean; // 自动 owner；ready 阶段仍阻止
allowsHiddenStart(row:Record|null,arg?:{explicitRestart?:boolean}):boolean;
validateTerminalInput(input:TerminalInput):TerminalInput;

new JsonTakeoverStore(directory:string,options?:{lease?:Lease});
store.read(key:string):Record|null;
store.compareAndSwap(key:string,expected:Record|null,next:Record):Promise<boolean>;
type Lease = (directory:string,key:string,work:()=>Promise<unknown>)=>Promise<unknown>;
withTakeoverLease(directory:string,key:string,work,options?:{waitMs?:number}):Promise<unknown>;
```

Record 状态为 requested→frozen→stopping→stopped→launching→registered→switched→done，另有 failed；包含 v=1/key/epoch/revision/source/cfg/operation/effects/时间戳，按阶段增加 deadlines/launch/target/registration，失败保留 resumeState/failure，恢复用 recovery。effects 项为 `{status:'pending'|'done',operationId,value?}`。

首次 CAS 获胜者执行；并发 takeOver 返回进行中记录，并发 failed 重试的输家回读当前记录。显式 recover/恢复握手的 expectedEpoch 冲突仍抛 StaleEpochError。存储失效直接抛出，不假装失败已落盘。

## 完整注入签名

```ts
type Context = Readonly<{key:string;epoch:number;operationId?:string;assertCurrent():Promise<Record>}>;
type TerminalInput = {kind:'text';text:string}|{kind:'enter'}|{kind:'escape'};
type Target = {terminalId:string;runId:string;workspaceId:string;cwd:string;visible:true};
type Registration = {v:1;terminalId:string;runId:string;sessionId:string;startId:string;
  workspaceId:string;cwd:string;managedAgentId:string;managedSessionId:string;
  terminalVisible?:boolean;ended?:boolean}; // 可见必须 true，隐藏必须不是 true
type LaunchSpec = {runId:string;cwd:string;workspaceId:string;visible:true;program:string;args:string[];
  agentId:string;acpSessionId:string;effectiveOptions:Record<string,unknown>;
  terminalVisible:true;env:{TERMINAL_CHAT_TERMINAL_VISIBLE:'1'}};
type Dependencies = {
  store:{read(key:string):Record|null|Promise<Record|null>;
    compareAndSwap(key:string,expected:Record|null,next:Record):boolean|Promise<boolean>};
  id():string; // 全局唯一，建议 randomUUID
  clock:{now():number;sleep(ms:number):Promise<void>}; // Date.now 时间基准
  terminal:{
    inspect(ctx:Context,arg:{source:Source}):Promise<{terminalId:string;runId:string;sessionId:string;
      present:boolean;ready?:boolean;busy?:boolean;ended?:boolean;processExited?:boolean;
      promptEmpty?:boolean;menu?:boolean;promptText?:string}>;
    write(ctx:Context,arg:{terminalId:string;runId:string;sessionId:string;input:TerminalInput}):Promise<unknown>;
    close(ctx:Context,arg:{source:Source}):Promise<unknown>;
    launch(ctx:Context,spec:LaunchSpec):Promise<Target>;
    closeRun(ctx:Context,arg:{runId:string;operation:string;workspaceId:string}):Promise<unknown>;
  };
  registration:{read(ctx:Context,arg:{target:Target|Source}):Promise<Registration|null>};
  bindings:{read(ctx:Context):Promise<Source & {terminalVisible?:boolean;ownerSuppressed?:boolean}>;
    switch(ctx:Context,arg:{expected:Source;registration:Registration;
      next:Source & {lastStartId:string;terminalVisible:true;ownerSuppressed:true;takeoverEpoch:number}}):Promise<unknown>};
  queue:{pause(ctx:Context,arg:{source:Source}):Promise<unknown>;
    release(ctx:Context,arg:{source:Source;target:Source|Target;sessionId?:string;
      preserveMessageIds:true;preserveRecordMap:true;resendWritten:false;
      mode?:'hidden-restart'|'restore-in-place';cancelQueued?:true;originalSource?:Source}):Promise<unknown>};
  cards:{read(ctx:Context,arg:{source:Source}):Promise<unknown[]>;
    invalidate(ctx:Context,arg:{source:Source;reason:'take-over';invalidateRun:true}):Promise<unknown>;
    reopenRun(ctx:Context,arg:{source:Source;keepRequestTombstones:true}):Promise<unknown>};
  owner:{setSuppressed(ctx:Context,arg:{source:Source;suppressed:boolean;restartOnly?:true}):Promise<unknown>};
  receipts:{read(ctx:Context):Promise<{status:'applied';value?:unknown}|{status:'absent'}|{status:'unknown'}>};
};
```

读取可同步/异步，id/clock.now 同步，回执须可 JSON 序列化；纯读取 Context 无 operationId。receipts.read 读取外部执行证明，不能将状态机 pending 当已完成，也不能把“暂未找到”当确定 absent。

## 持久化、尝试和失败

- 每状态及副作用 pending/done 都落盘。done 缓存由状态机返回，**不再调用变更适配器**；pending 先查 receipts：applied 补记 done，确定 absent 才执行，unknown 报错冻结。假变更依赖不自带去重，测试统计原始调用次数。
- 退出超时后的新 epoch 增加 writeAttempt；按键 effect key 为 `<attempt>:escape/exit-text/exit-enter`，operationId 随之换新；同尝试只发送一次。纯崩溃续做沿用原尝试对账。重新 inspect 确认 ready、promptEmpty=true、非菜单才发 `/exit`；忙且非菜单先 Esc。未知写入结果不得因换代盲目重发。
- 若之前已完成自己 `/exit` 正文的写入，重新截取的正常输入框内容又**逐字等于 `/exit`**，可在新尝试只补 Enter，不追加正文。仅凭 draft/nonempty 不能推断内容或归属；未知正文、菜单或没有自己正文的 done 回执时不发送。
- 尚未尝试 `/exit`、旧 run 活着且 binding 未变时，自动换代隔离旧操作、就地解冻 owner/queue，提示：**接管没有完成，已恢复原对话，可以再输入 /take-over 重试**。恢复中断由 recover 继续，完成前 gate 不开；作废卡片不重开。
- 就地恢复先调用 `cards.reopenRun`，解除**整个 run 的冻结墓碑**；当次被作废的请求 ID 级墓碑保留，因为这些请求已向 Claude 结算 deny，迟到回答仍拒绝。恢复后新的请求 ID 可正常开卡。reopenRun 仅由接管状态机以当前 epoch/operationId 调用，adapter 在租约内 assertCurrent、核对 run/操作归属；不提供 UI/普通 hook 的解除入口。若已有 escape done 回执，恢复提示追加 **Claude 当前这一轮已被中断**。
- 已发出或可能发出 `/exit` 后失败保持冻结，提示：**接管失败，消息没有送出，可以再输入 /take-over 重试**；可正向重试或显式隐藏恢复。switched 后队列恢复失败只提示继续恢复接管，不再保证消息未送出。
- prepare 清理不确定可见 run 后提交 hiddenRestartReady；此时 blocksHiddenOwner 仍为 true，只有 `allowsHiddenStart(row,{explicitRestart:true})` 开放明确 restartRequest。complete 核对新隐藏 binding/登记、取消旧 queued、保留账本后放行。完成回滚视为结束，下次按**当前真实 binding/登记**开新 operation，允许合法隐藏 run 再变，epoch 不重置。
- done 后用户退出可见 Claude：coordinator 根据同 terminal/run/session 的退出证据调用 observeVisibleExit，显示 **终端里的 Claude 已退出**，按传统终端规则冻结投递，不自动启动隐藏。显式 `/restart-terminal` 后 prepare→owner 用原 sessionId 加 --resume 启动隐藏→complete，回到隐藏模式。
- **绑定一旦提交，后续只前进。** switched、failed(resumeState=switched)，以及 switch 外部提交但本地仍停在 registered 的退出，都核验实际可见 binding/退出回执，先持久化 done+pendingVisibleExit，再持久化 visibleExited 和通知。pendingVisibleExit 仍关闭投递，done 后中断由 recover/takeOver 补完退出通知，不能退回 failed(resumeState=done)。已退出目标不再做普通 queue.release；显式隐藏重启适配器应核对两侧 run，清理尚未完成的迁移，取消旧 queued 并保留去重账本。

CAS 领取 epoch 与终端/owner/binding 实际提交共用 session 管理租约，适配器在提交临界区 assertCurrent；JSON store 注入同一租约，不在持有它时递归 CAS。按键仍持有 terminal-lease 写租约。raw sendTerminalInput 不天然 exactly-once；无法对账必须 unknown，禁止盲重按、先记成功或 Promise.race 留后台写入。RPC 自有有界超时，断网不能当 present=false，close/closeRun 再核对归属。

JSON key 复用 managedPath 的 `^terminal-[a-zA-Z0-9-]+$`。默认租约沿用 terminal-lease.mjs 的 pid+token 规则：活 owner 不因超时删除，确认死亡并复核 token 才回收；无 owner 的锁只有超过 **15000 ms** 且两次 stat 的 mtimeMs/size 一致才回收，年轻空锁继续等待，等待超时只报 busy。租约内清理**同 key** 的遗留 UUID 临时文件，再读 JSON/比较 epoch+revision→唯一临时文件→fsync→关闭→rename。Windows EPERM/EACCES/EBUSY 保留最多 8 次重试，退避为 10/20/40/80/160/250/250/250 ms，合计约 **1060 ms**；最终失败也清理本次临时文件并保留旧记录。提交记录是单文件，无 WAL/持久连接；损坏 gate 抛错，不能当 null 放行。文件 fsync 不保证所有平台断电后的目录元数据；备份在租约下复制已提交 JSON。路径拒绝符号链接/异常类型，目录 ACL 限受权账户；归档保留 epoch 高水位/退休墓碑，或确保 ACP key 永不复用。

requested 建立即冻结入站及实际写 worker；release 只准备恢复，真正投递等 blocksDelivery=false。cards.invalidate 设置 run 墓碑、撤 chooser、结束 HTTP owner、拒迟到答案。

## 真实字段和接入映射

| 模块字段 | 真实来源 |
|---|---|
| Source.sessionId | managed/<sid>.json 的 **claudeSessionId**；不是 acpSessionId |
| ACP/agent | 同名 managed 字段与真实 agent.persistence.sessionId |
| workspaceId / terminalWorkspaceId | 原项目 workspace / 当前实际隐藏 workspace |
| takeover epoch | 迁移代次；与 managed 的 **b.epoch 启动次数**分开保存，禁止混用 |
| effectiveArgs | **`launchArguments({directory,runtime,effectiveOptions:b.effectiveOptions})`**（共享 launch-spec.mjs，含 --add-dir；以 M5-3f 追加裁定覆盖原公式）；不用 pendingOptions；排除旧选择器与 --fork-session |
| cwd | Source 来自 agent.cwd，登记来自 p.cwd；Windows 规范化路径段/分隔符、忽略大小写和尾分隔符；不做 realpath/符号链接等价推断 |
| inspect.promptEmpty | delivery.terminalState 的 **reason==='ready'**，仅表示输入框为空，busy 仍须另查 |
| inspect.menu | **reason==='menu'**；draft、no-prompt、transcript-view 均不能走普通 /exit 正文发送 |
| inspect.promptText | 可选，只有正常输入框结构已证实、reason==='draft' 时才从 capture 提取的精确正文；不能由 reason 推测，提取不可靠就省略，转显式隐藏恢复 |

launch 复用 ManagedOwner.start：将 `{...受管记录, runId:spec.runId, cwd:spec.cwd, workspaceId:原项目, terminalWorkspaceId:spec.workspaceId, claudeSessionId:原UUID, freshSession:false, effectiveOptions:spec.effectiveOptions, program:spec.program, args:spec.args, hookPort:runtime.hookPort??runtime.externalHookPort, runtimeFile:可信的当前runtimeFile, registry:directory, url:runtime.url, env:{...runtime.launcherEnv,...spec.env}}` 原子写入 `registry/launch/<runId>.json`。随后 `client.createTerminal(spec.cwd, launchName, undefined, {workspaceId:spec.workspaceId,command:process.execPath,args:[绝对managed-launcher.mjs路径,job路径]})`，不是绕过 launcher 直接起 Claude。launcher 保留私有 settings、managed 身份和退出回执，shell:false。

launch.env 已给 `TERMINAL_CHAT_TERMINAL_VISIBLE=1`。接入方必须在 **hook/register.mjs** 将其写成登记的 **terminalVisible=true**，后续事件保留该字段，writeRegistration 同步 runs/<run>.json 和 <terminal>.json。模块在切换前严格检查；bindings.switch 持登记锁复核并确保两份登记为 true。hook-interactions、hook/notify、bridge 的隐藏 fallback 与到期规则读的是登记，只有 binding 标记不够。

**bindings.switch 只在 coordinator 进程注入**：持同一管理租约核对 expected 或本 operation 已提交，修改 coordinator 的 **state.bindings**，退休旧映射/建同一 ACP+agent 新映射，调用现有 save() 原子写 bindings.json；复用 ManagedOwner.persist 更新 managed/<sid>.json 的 terminalId/runId/terminalWorkspaceId/claudeSessionId、terminalVisible、ownerSuppressed 和独立 takeoverEpoch。登记锁保护两份可见登记。跨文件部分提交由 effect/回执重放补齐，完成前 gate 不开；不能在 bridge 写磁盘，也不能只改盘不改 coordinator 内存，以免下次 save 覆盖。继续复用现有写盘路径，不另建 binding 数据库。

ManagedOwner.tick 消费 takeoverRequest，迁移中跳过旧 run 的普通 stop/start/归档/回写；done 按可见生命周期处理，旧 hidden SessionEnd 不归档当前 ACP。visibleExited 仅通知；explicit restart 才恢复隐藏。**bridge.pollManaged 发现 runId 改变的分支需按接管记录跳过普通 bind()**，走独立 rebindProjection，保留 normalizer/messageIds/reader 和去重关系，不调用普通 bind。

**owner.tick 的 running 分支必须合并写 binding，不能整份替换。** 例如 `next={...state.bindings[b.terminalId],...managedRunningFields}`，保留当前目标的 terminalVisible、ownerSuppressed、takeoverEpoch 及其他扩展字段；不能把旧 terminal 的整条映射复制给新 terminal。合并后的条目经原 save 写盘，与 managed 记录同步。特别在 shouldStart 分支及 running→stopped 判断**之前**查询 allowsHiddenStart 和 visibleExited/pendingVisibleExit；已接管或待退出收尾时不得启动隐藏、覆盖可见绑定或以旧 hidden 状态退回 stopped。visibleExited 按传统规则通知，只有明确 restartRequest 才进入隐藏恢复握手。

DeliveryQueue 文件为 **delivery/<runId>.json**，构造器拒绝 runId 不匹配。queue.release 必须新增**跨 run 文件迁移函数**，持两个 run 的写租约，保留 messageId/recordMap/transcriptStarted/核验偏移，建立新 run 文件、退休旧文件再建新 queue。**resumeQueue 只解除同实例暂停，不能迁移**。writing/verifying/unverified 不得变 queued 重送；hidden-restart 取消旧 queued 提示重发，restore-in-place 解冻同 run。保留 transcript UUID/stream 关联，只补未显示部分。

viewer 接管后只定位真实可操作终端；清理仅限本 ACP 的 viewer。ACL 以真实 agent/ACP/project workspace/terminal/run/epoch 联合授权，旧 run hook/答案/写入拒绝。归档恢复保留 source/transcript/gate/账本，不因迁移时旧 terminal 缺失而重起隐藏。

**可见新终端改绑前允许用户输入。** 切换后从同一 session 的 transcript 补齐，按 UUID/已发 ID 去重，不能仅因换 run 整段回放；若回退可能关闭该可见 run，界面需如实提示。模块不发布 ACP 正文，真实终端及 UI 补齐仍需接入验收。

## M5-3f 接入补充

JsonTakeoverStore 必须使用专用目录 `<registry>/takeover/`，不得与 registry 根目录或回执文件混放。副作用回执在独立的 takeover-effects 目录。CAS 与适配器提交共用 recoveryLease。

hidden-restart 的 queue.release 同时传入 originalSource（原隐藏 run）与 source（当前来源，可能是可见 run），两侧队列都必须对账、取消尚未送出的 queued，并保留所有 messageId/recordMap/核验偏移；不能只取消可见 run。

M5-3f 追加裁定：受管初启、改选项重启、接管和隐藏恢复均使用 launch-spec.mjs 的 buildLaunchSpec/launchArguments；含附件目录，每 run 重建私有 settings。receipts.read 没找到外部回执必须返回 unknown；只有已有回执明确证明未 dispatch，才能返回 absent。未知记录不自动重发按键，保留 /take-over 和 /restart-terminal 恢复入口。

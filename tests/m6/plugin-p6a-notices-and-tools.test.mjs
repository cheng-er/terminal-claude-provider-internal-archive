import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {noticeTransformer, noticeUpdate} from '../../stage/terminal-chat/server/notice-transformer.mjs';
import {buildToolDetail, projectToolResult, toolDetailTransformer} from '../../stage/terminal-chat/server/tool-detail-transformer.mjs';
import {missingReplay} from '../../stage/terminal-chat/readiness.mjs';
import {ApprovalCards} from '../../stage/terminal-chat/server/approval.mjs';
import {Activity} from '../../stage/terminal-chat/activity.mjs';

test('each notice level emits a separate Paseo timeline item', () => {
  const {notification} = noticeTransformer();
  for (const level of ['info', 'warning', 'error']) {
    const frame = noticeUpdate(level, '请检查终端。', 'PRIVATE_CODE', 'stable-' + level);
    const {id, message} = frame.params;
    assert.deepEqual(notification(frame), {type:'timeline', item:{type:'notification', id, level, message}});
  }
  for (const frame of [null, {}, {id:'x', level:'bad', message:'text'}, {id:' ', level:'info', message:'text'},
    {id:'x', level:'error', message:42}]) {
    assert.equal(notification({method:'_terminal_chat/notice', params:frame}), null);
  }
});

const cases = [
  ['Read', {file_path:'demo.mjs', offset:5, limit:10}, null, {type:'read', filePath:'demo.mjs', offset:5, limit:10}],
  ['Edit', {file_path:'demo.mjs', old_string:'before', new_string:'after'}, null,
    {type:'edit', filePath:'demo.mjs', oldString:'before', newString:'after'}],
  ['Write', {file_path:'demo.mjs', content:''}, null, {type:'write', filePath:'demo.mjs', content:''}],
  ['MultiEdit', {file_path:'demo.mjs', edits:[{old_string:'a',new_string:'b'},{old_string:'c',new_string:'d'}]}, null,
    {type:'plain_text', label:'demo.mjs', text:'修改 1\n原文：a\n替换为：b\n\n修改 2\n原文：c\n替换为：d'}],
  ['Bash', {command:'echo hello', cwd:'project'}, {stdout:'hello', exit_code:0},
    {type:'shell', command:'echo hello', cwd:'project', output:'hello', exitCode:0}],
  ['Grep', {pattern:'hello', output_mode:'count', path:'project'}, {numMatches:2},
    {type:'search', toolName:'grep', query:'hello', mode:'count', numMatches:2}],
  ['Glob', {pattern:'*.mjs'}, {filePaths:['demo.mjs']}, {type:'search', toolName:'glob', query:'*.mjs', filePaths:['demo.mjs']}],
  ['WebFetch', {url:'https://example.invalid', prompt:'Read page'}, {result:'page'},
    {type:'fetch', url:'https://example.invalid', prompt:'Read page', result:'page'}],
  ['WebSearch', {query:'example'}, {results:[{title:'Example',url:'https://example.invalid'}]},
    {type:'search', toolName:'web_search', query:'example', webResults:[{title:'Example',url:'https://example.invalid'}]}],
  ['ExitPlanMode', {plan:'Review changes'}, null, {type:'plan', text:'Review changes'}],
];

for (const [name, input, output, detail] of cases) {
  test(`${name} yields native tool details`, () => {
    const locations = [input.file_path ?? input.path].filter(Boolean);
    assert.deepEqual(buildToolDetail(name, input, output), {detail, locations});
    const snapshot = {name, input, output, locations:['existing']};
    assert.deepEqual(toolDetailTransformer().toolCall(snapshot), {...snapshot, detail, locations:['existing', ...locations]});
  });
}

for (const [label, blockText, stdout, stderr, exitCode, expected] of [
  ['successful stderr', '切换到新分支', '', '切换到新分支', 0, '切换到新分支'],
  ['failed stderr', 'Exit code 128\nfatal: fixture', '', 'fatal: fixture', 128, 'Exit code 128\nfatal: fixture'],
  ['interleaved streams', 'start\nwarning\nend', 'start\nend', 'warning', 0, 'start\nwarning\nend'],
  ['stderr metadata only', '', '', 'fatal: fixture', 1, 'fatal: fixture'],
  ['both streams in metadata only', '', 'start\n', 'warning', 1, 'start\nwarning'],
]) {
  test(`U4b shell output preserves ${label} and reopens without repair`, () => {
    const id='shell', rawInput={command:'fixture',_terminalChatTool:'Bash'};
    const {text,output} = projectToolResult({tool_use_id:id,content:blockText,is_error:exitCode!==0},
      {toolUseResult:{stdout,stderr,exitCode}},1);
    const content=[{type:'content',content:{type:'text',text}}];
    assert.equal(output.stdout,blockText ? undefined : expected);
    assert.equal(buildToolDetail('Bash',rawInput,{stdout:''},content).detail.output,expected);
    const {detail}=toolDetailTransformer().toolCall({input:rawInput,output,content,locations:[]});
    assert.deepEqual(detail,{type:'shell',command:'fixture',output:expected,exitCode});
    if(exitCode!==0)assert.equal(output.message,expected);
    const status=exitCode===0?'completed':'failed';
    const item={type:'tool_call',callId:id,status,detail,error:exitCode===0?null:output};
    const update={toolCallId:id,status,rawInput,rawOutput:output,content};
    assert.deepEqual(missingReplay([update],[item]),[]);
    assert.equal(missingReplay([update],[{...item,detail:{...detail,output:''}}]).length,1);
  });
}

test('U4b zero remaining metadata budget omits subsequent text fields', () => {
  const unifiedDiff='🦊'.repeat(4000);
  const {output}=projectToolResult({tool_use_id:'edit',content:'edited'},
    {toolUseResult:{unifiedDiff,result:'more',stdout:'next',codeText:'ok'}},1);
  assert.deepEqual(output,{unifiedDiff,truncated:true});
});

test('approval cards reuse edit and shell details', () => {
  const events = [];
  const cards = new ApprovalCards('boundary', event => events.push(event));
  cards.open('native', () => {});
  cards.receive('_terminal_chat/permission_bind', {sessionId:'native', runId:'run'});
  for (const [requestId, title, rawInput] of [['one','Edit',{file_path:'demo.mjs',old_string:'a',new_string:'b'}],
    ['two','Bash',{command:'echo hello'}]]) {
    cards.receive('_terminal_chat/permission_requested', {sessionId:'native',runId:'run',requestId,questionIndex:0,
      toolCall:{title,rawInput},options:[{optionId:'allow',name:'Allow',kind:'allow_once'}]});
  }
  assert.deepEqual(events.map(event=>event.request.detail), [
    {type:'edit',filePath:'demo.mjs',oldString:'a',newString:'b'}, {type:'shell',command:'echo hello'},
  ]);
});

test('exit labels distinguish host loss, process exit, and explicit close', () => {
  const notices=[];
  for (const kind of ['worker_lost','process_exited','user_closed']) {
    const activity=new Activity({emit:notice=>notices.push(notice.params)});
    activity.terminalEnded({kind});
    activity.terminalEnded({kind});
  }
  assert.deepEqual(notices.map(({level,code})=>[level,code]), [
    ['error','worker_lost'],['error','process_exited'],['info','user_closed'],
  ]);
  assert.equal(new Set(notices.map(({message})=>message)).size,3);
});

const stage=fileURLToPath(new URL('../../stage/terminal-chat/',import.meta.url));

test('T-R5: rejected prompts emit a native error notice and an RPC failure', async t=>{
  const source=fs.readFileSync(path.join(stage,'bridge.mjs'),'utf8');
  const take=(from,to)=>{
    const first=source.indexOf(from),last=source.indexOf(to,first);
    assert.ok(first>=0&&last>first,from);
    return source.slice(first,last);
  };
  const create=new Function('deps',`
    const {send,noticeUpdate,readyManaged,saveImages,path,parseMessage,routeCommand,resumeGuard,promptRun,
      throwIfCancelled,pendingInteraction,announceMcpWait,log,missingRecoveryNotice}=deps;
    const directory='fixture', process={env:{}}, transportClosed=true;
    let currentPrompt;
    ${take('const emitUpdate=','function flushTools(')}
    ${take('async function handleSessionRequest(',"if(process.argv.includes('--terminal-chat-read-catalog'))")}
    return handleSessionRequest;
  `);
  const managed={runtime:{},async binding(){return {};},async hasPendingOptions(){return false;},async finishPrompt(){}};
  const image={type:'image',mimeType:'image/png',data:'invalid'};
  const cases=[
    {name:'unbound recovery',owner:{...managed,unbound:true},message:/缺少恢复信息/},
    {name:'options restart failure',owner:{...managed,async hasPendingOptions(){return true;},async discardBlockedMode(){return null;}},
      restartFails:true,message:/按新设置重开失败/},
    {name:'image save error',image,message:/图片无法保存/},
    {name:'missing delivery queue',noDelivery:true,message:/未连接终端/},
    {name:'previous send unresolved',owner:{...managed,async binding(){throw Object.assign(Error('fixture private'),{code:'NATIVE_RUN_SEND_UNRESOLVED'});}},message:/上一次操作结果待确认/},
  ];
  for(const scenario of cases)await t.test(scenario.name,async()=>{
    const frames=[];
    let restarts=0, imageSaves=0;
    const ctx={requests:{},managed:scenario.owner,boundAgentId:'agent',
      delivery:scenario.noDelivery?undefined:{inspect:async()=>({busy:false}),enqueue:()=>assert.fail('rejected prompt reached PTY queue')}};
    const handle=create({send:(_ctx,frame)=>frames.push(frame),noticeUpdate,path,
      readyManaged:async(ctx,restart)=>{if(restart){restarts++;throw Error('fixture private');}return {ctx};},
      saveImages:async()=>{imageSaves++;throw Error('fixture private');},parseMessage:body=>({body}),routeCommand:()=>null,
      resumeGuard:{intercept:()=>false},promptRun:ctx=>ctx,throwIfCancelled:signal=>signal.throwIfAborted(),
      pendingInteraction:()=>false,announceMcpWait(){},log(){},missingRecoveryNotice:'fixture missing recovery'});
    const params={sessionId:'terminal-fixture',messageId:'client-id',prompt:[{type:'text',text:'Send this'},...(scenario.image?[scenario.image]:[])]};
    await handle(ctx,{id:7,method:'session/prompt',params},params,0,()=>{});
    assert.equal(restarts,scenario.restartFails?1:0);
    assert.equal(imageSaves,scenario.image?1:0);
    assert.equal(frames.length,2);
    const [notice,error]=frames;
    const transformed=noticeTransformer().notification(notice);
    assert.equal(transformed?.item.type,'notification');
    assert.equal(transformed.item.level,'error');
    assert.match(transformed.item.message,scenario.message);
    assert.ok(transformed.item.message.length<=60);
    assert.doesNotMatch(JSON.stringify(frames),/end_turn|fixture private|NATIVE_RUN_SEND_UNRESOLVED/);
    assert.deepEqual(error,{jsonrpc:'2.0',id:7,error:{code:-32001,message:'发送失败',data:{type:'PromptNotSent'}}});
  });
});

test('D3: a pending approval received through the bridge vetoes idle stop', async t=>{
  let wire, reader, writer, provider;
  const stream={readable:new ReadableStream({start(controller){wire=controller;}}),writable:new WritableStream()};
  const startSdk=async({connector})=>{
    const connection=await connector();
    reader=connection.readable.getReader();
    writer=connection.writable.getWriter();
    return {onEvent:()=>()=>{},close:async()=>{},send:()=>writer.write({method:'session/load',params:{sessionId:'native'}})};
  };
  const connector=Object.assign(async()=>stream,{shutdown:async()=>{},exitStatus:()=>({code:0})});
  const key=Symbol.for('p6a-approval-test');
  globalThis[key]={startSdk,connector};
  t.after(()=>{delete globalThis[key];});
  const doubles=new Map([
    ['@getpaseo/plugin/server/acp',"export const runAcpProvider=options=>({connect:()=>globalThis[Symbol.for('p6a-approval-test')].startSdk(options)});"],
    ['@getpaseo/plugin/server/provider','export const PROVIDER_PROTOCOL_VERSION=1,negotiateProviderCapabilities=requested=>requested;'],
    ['./server/host-settings','export const registerHostSettings=()=>({settings:{read:async()=>({status:"ready",values:{}})}});'],
    ['./server/trusted-bootstrap','export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>({registry:"fixture",runtimeFile:"fixture"});'],
    ['./server/transport.mjs',"export const bridgeConnector=()=>globalThis[Symbol.for('p6a-approval-test')].connector; export function readProviderCatalog(){} export async function archiveProviderSession(){}"],
  ]);
  const hooks=registerHooks({resolve(specifier,context,next){
    if(doubles.has(specifier))return {url:'data:text/javascript,'+encodeURIComponent(doubles.get(specifier)),shortCircuit:true};
    if(specifier==='@getpaseo/plugin'||specifier==='zod')return next(specifier,{...context,parentURL:new URL('../../deploy/plugin-p1/package.json',import.meta.url).href});
    return next(specifier,context);
  }});
  let contribute;
  try{({default:contribute}=await import('../../stage/terminal-chat/index.server.ts'));}finally{hooks.deregister();}
  const dispose=contribute({handle(){},registerProvider(registration){provider=registration;}});
  const connection=await provider.connect({versions:[1],capabilities:['session.can_stop_runtime'],launch:{command:process.execPath,args:[],env:{}}});
  t.after(async()=>{await reader?.cancel();await writer?.close();await connection.close();await dispose();});
  const events=[];
  connection.onEvent(event=>events.push(event));
  await connection.send({type:'session.open',sessionId:'sid',requestId:'open',history:'skip',config:{cwd:stage,settings:{},env:{}}});
  const probe=async requestId=>{
    await connection.send({type:'session.can_stop_runtime',sessionId:'sid',requestId});
    return events.find(event=>event.type==='session.can_stop_runtime'&&event.requestId===requestId)?.canStop;
  };
  assert.equal(await probe('available'),true);
  const approval={sessionId:'native',runId:'run',requestId:'question',questionIndex:0};
  const send=async(method,params)=>{
    wire.enqueue({method,params});
    wire.enqueue({method:'fixture/barrier'});
    assert.equal((await reader.read()).value.method,'fixture/barrier');
  };
  await send('_terminal_chat/permission_bind',{sessionId:'native',runId:'run'});
  await send('_terminal_chat/permission_requested',{...approval,toolCall:{title:'Edit'},options:[{optionId:'deny',name:'Deny',kind:'reject_once'}]});
  assert.ok(events.some(event=>event.type==='session.permission'));
  assert.equal(await probe('pending'),false);
  await send('_terminal_chat/permission_resolved',approval);
  assert.equal(await probe('resolved'),true);
});

test('only assistant output and local command output use agent_message_chunk', ()=>{
  const hits=[];
  for(const entry of fs.readdirSync(stage,{recursive:true,withFileTypes:true})){
    const file=path.join(entry.parentPath,entry.name);
    const relative=path.relative(stage,file).split(path.sep).join('/');
    if(!entry.isFile()||relative.split('/').includes('node_modules')||!/\.[cm]?[jt]sx?$/.test(relative))continue;
    for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
      if(line.includes('agent_message_chunk'))hits.push([relative,line.trim()]);
    }
  }
  hits.sort(([one],[two])=>one.localeCompare(two));
  assert.deepEqual(hits,[
    ['bridge.mjs',"const text=(ctx,messageId,value,user=false)=>update(ctx,{sessionUpdate:user?'user_message_chunk':'agent_message_chunk',messageId,content:{type:'text',text:value}});"],
    ['streaming.mjs',"update(m,text){if(text)this.emit({sessionUpdate:'agent_message_chunk',messageId:'stream-'+m.key,content:{type:'text',text}});m.emitted+=text;}"],
  ]);
  const bridge=fs.readFileSync(path.join(stage,'bridge.mjs'),'utf8');
  const calls=bridge.split(/\r?\n/).filter(line=>/\btext\(ctx[,)]/.test(line));
  assert.equal(calls.length,2);
  assert.match(calls[0],/^function showLocalOutput\(.+\btext\(ctx,row.id,chosen.text\)/);
  assert.match(calls[1].trim(),/^else text\(ctx,id,row.text,row.kind==='user'\);$/);
});

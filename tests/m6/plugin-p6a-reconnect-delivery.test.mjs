import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import readline from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {PromptBinding} from '../../stage/terminal-chat/server/prompt-binding.mjs';
import {directFlag,directProcessIdentity} from '../../stage/terminal-chat/direct-mcp.mjs';
import {projectRun,directServers} from './project-run-fixture.mjs';

const bridgeSource=fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8');
const bridgePath=fileURLToPath(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url));

async function waitFor(read,label,timeout=12000){
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){
    const value=read();
    if(value)return value;
    await delay(25);
  }
  assert.fail(typeof label==='function'?label():label);
}

function startBridge(env){
  const child=spawn(process.execPath,[bridgePath,directFlag],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=once(child,'close');
  const messages=[];
  let stderr='',id=0;
  readline.createInterface({input:child.stdout}).on('line',line=>messages.push(JSON.parse(line)));
  child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
  return {child,closed,messages,request(method,params){
    const requestId=++id;
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:requestId,method,params})+'\n');
    return waitFor(()=>messages.find(message=>message.id===requestId&&!message.method),()=>`missing bridge reply ${method}: ${stderr}`);
  }};
}

test('a lost daemon client is closed and recreated only once for concurrent inspections', async () => {
  const original={isConnected:false,closed:0,async close(){this.closed++;}};
  const ctx={terminalClient:original};
  const connected=[];
  class DaemonClient {
    async connect(){this.isConnected=true;connected.push(this);}
    async close(){this.isConnected=false;}
  }
  const start=bridgeSource.indexOf(' async function ensureTerminalClient()');
  const end=bridgeSource.indexOf(' ctx.delivery=new DeliveryQueue',start);
  assert.ok(start>=0&&end>start);
  const create=new Function('ctx','DaemonClient','currentRun','localEndpoint','boundTerminalId',`
    let connecting,retryAt=0;
    ${bridgeSource.slice(start,end)}
    return ensureTerminalClient;
  `);
  const ensure=create(ctx,DaemonClient,()=>true,()=> 'ws://127.0.0.1:9/','term');
  const [one,two]=await Promise.all([ensure(),ensure()]);
  assert.equal(one,two);
  assert.equal(ctx.terminalClient,one);
  assert.equal(original.closed,1);
  assert.equal(connected.length,1);
});

test('a cancel received before the queued prompt starts does not discard that prompt', async () => {
  const start=bridgeSource.indexOf('async function handleSessionRequest(');
  const end=bridgeSource.indexOf("if(process.argv.includes('--terminal-chat-read-catalog'))",start);
  assert.ok(start>=0&&end>start);
  const create=new Function('deps',`
    const {parseMessage,routeCommand,resumeGuard,promptRun,throwIfCancelled,forwardNotice,holdAnswer,finishForeground,log}=deps;
    const directory=null, cancelEpoch=9;
    let currentPrompt;
    ${bridgeSource.slice(start,end)}
    return handleSessionRequest;
  `);
  const delivered=[];
  const ctx={requests:{},delivery:{enqueue:input=>{delivered.push(input.prompt[0].text);return [];}},activity:{open(){}}};
  const handle=create({parseMessage:body=>({body}),routeCommand:()=>null,resumeGuard:{intercept:()=>false},
    promptRun:ctx=>ctx,throwIfCancelled:signal=>signal.throwIfAborted(),forwardNotice:()=>null,holdAnswer:()=>{},finishForeground:()=>{},log:()=>{}});
  const prompt={id:1,method:'session/prompt',params:{prompt:[{type:'text',text:'queued after load'}]}};
  await handle(ctx,prompt,prompt.params,8,()=>{});
  assert.deepEqual(delivered,['queued after load']);
});

test('a cancelled unwritten message can be retried with the same identity', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'p6a-delivery-'));
  const queue = new DeliveryQueue({directory, terminalId:'terminal', runId:'run',
    inspect:async()=>({ready:false}), write:async()=>assert.fail('unexpected write'), emit:()=>{}});
  t.after(async()=>{ await queue.close(); fs.rmSync(directory, {recursive:true, force:true}); });
  const prompt = {messageId:'one', prompt:[{type:'text', text:'message'}]};
  const [first] = queue.enqueue(prompt, 'turn-1');
  queue.cancel();
  assert.equal(first.state, 'cancelled');
  const [retried] = queue.enqueue(prompt, 'turn-2');
  assert.equal(retried.state, 'queued');
  assert.equal(retried.id, first.id);
  assert.equal(queue.state.entries.length, 1);
  assert.equal(queue.enqueue(prompt, 'turn-3')[0], retried);
});

test('a disconnect after the paste does not submit or replay the uncertain message', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'p6a-write-'));
  const transcriptPath = path.join(directory,'transcript.jsonl');
  fs.writeFileSync(transcriptPath, '');
  const writes=[];
  let connection=1;
  let currentBinding=1;
  const queue = new DeliveryQueue({directory,terminalId:'term',runId:'run',emit:()=>{},
    inspect:async()=>{currentBinding=connection;return {ready:true,sessionId:'claude',transcriptPath};},
    pause:async()=>{},inputInvalidated:()=>currentBinding!==connection,
    watchWriteConnection:()=>{const used=currentBinding;return ()=>used!==connection;},
    write:async(_,bytes)=>{writes.push(bytes);if(bytes.includes('first'))connection++;}});
  queue.kick=()=>{};
  t.after(async()=>{await queue.close();fs.rmSync(directory,{recursive:true,force:true});});
  const enqueue=(id,text)=>queue.enqueue({messageId:id,prompt:[{type:'text',text}]},'turn')[0];
  const first=enqueue('one','first');
  await queue.step();
  assert.equal(first.state,'unverified');
  assert.equal(enqueue('one','first'),first);
  const next=enqueue('two','second');
  await queue.step();
  assert.equal(next.state,'verifying');
  assert.equal(writes.filter(bytes=>bytes.includes('first')).length,1);
  assert.equal(writes.filter(bytes=>bytes==='\r').length,1);
  queue.settle(next,'delivered');
  assert.equal(enqueue('two','second'),next);
  await queue.step();
  assert.equal(writes.length,3);
});

test('recovered queued messages keep their card identity and terminal states are observed', () => {
  const entries=[{id:'queued',state:'queued'},{id:'verifying',state:'verifying'}];
  const emitted=[];
  const activity=new Activity({queue:{state:{entries},findEntry:id=>entries.find(e=>e.id===id)},emit:u=>emitted.push(u)});
  activity.trackRecoveredDelivery();
  assert.equal(activity.pending('queued'),true);
  assert.equal(activity.pending('verifying'),true);
  entries[0].state='delivered';entries[1].state='unverified';
  activity.checkDelivery();
  assert.equal(activity.pending('queued'),false);
  assert.equal(activity.pending('verifying'),false);
  assert.equal(emitted[0].params.level,'warning');
});

test('T-R3: two queued messages survive bridge EOF and are submitted and completed in order after load', {timeout:45000}, async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'p6a-eof-pty-'));
  const bridges=[];
  t.after(async()=>{
    for(const {child,closed} of bridges){
      if(child.exitCode===null&&child.signalCode===null)child.kill();
      await closed;
    }
    fs.rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  const sid='terminal-'+randomUUID(), agentId=randomUUID();
  const run=await projectRun(directory,{hiddenTerminal:true,sid,agentId});
  const binding=JSON.parse(fs.readFileSync(run.file,'utf8'));
  const {terminalId,runId}=binding;
  const transcriptPath=run.event.transcript_path, sessionId=run.event.session_id;
  const sdk=path.join(directory,'sdk');
  const flag=path.join(directory,'pty-ready'), writes=path.join(directory,'pty.ndjson');
  const runtimeFile=path.join(directory,'runtime.json'), configFile=path.join(directory,'config.json');
  fs.mkdirSync(sdk);
  fs.writeFileSync(runtimeFile,JSON.stringify({...run.runtime,registry:directory}));
  fs.writeFileSync(configFile,'{}');
  fs.writeFileSync(path.join(directory,'coordinator.lock'),JSON.stringify({
    ...directProcessIdentity(process.pid),token:randomUUID(),directMcpReady:true,
  }));
  fs.writeFileSync(writes,'');
  fs.writeFileSync(path.join(sdk,'package.json'),'{"type":"module"}');
  fs.writeFileSync(path.join(sdk,'index.js'),'export const createPaseoApi=()=>({agents:{subscribe:()=>()=>{},list:async()=>[]},dispose:async()=>{}});');
  fs.writeFileSync(path.join(sdk,'daemon-client.js'),`
    import fs from 'node:fs';
    import {randomUUID} from 'node:crypto';
    const fixture=${JSON.stringify({flag,writes,terminalId,transcriptPath,sessionId,agentId})};
    let draft='';
    export class DaemonClient {
      constructor(options){this.clientId=options.clientId;}
      async connect(){this.isConnected=true;}
      async close(){this.isConnected=false;}
      getLastServerInfoMessage(){return {version:'0.18.0'};}
      subscribeConnectionStatus(){return ()=>{};}
      async fetchAgent(){return this.clientId==='managed-start-check'?{}:{agent:{id:fixture.agentId,status:'idle'}};}
      async fetchAgentTimeline(){return {entries:[],hasOlder:false,hasNewer:false};}
      async listTerminals(){return {terminals:[{id:fixture.terminalId,workspaceId:'background'}]};}
      async captureTerminal(){
        return {lines:fs.existsSync(fixture.flag)?['─'.repeat(60),'❯ '+draft,'─'.repeat(60),'']:['waiting for terminal']};
      }
      sendTerminalInput(id,{data}){
        if(id!==fixture.terminalId||!fs.existsSync(fixture.flag))throw Error('unexpected PTY write');
        fs.appendFileSync(fixture.writes,JSON.stringify(data)+'\\n');
        if(data.startsWith('\\x1b[200~')&&data.endsWith('\\x1b[201~'))draft=data.slice(6,-6);
        else if(data==='\\r'&&draft){
          fs.appendFileSync(fixture.transcriptPath,JSON.stringify({type:'user',uuid:randomUUID(),sessionId:fixture.sessionId,
            timestamp:new Date().toISOString(),message:{role:'user',content:draft}})+'\\n');
          draft='';
        }else throw Error('unexpected PTY bytes');
      }
      async updateAgent(){}
    }
  `);
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^(PASEO_|TERMINAL_CHAT_|NODE_TEST_|NODE_CHANNEL_|CLAUDE_)/i.test(name)));
  Object.assign(env,{NODE_OPTIONS:'',HOME:directory,USERPROFILE:directory,TERMINAL_CHAT_SDK_DIST:sdk,
    TERMINAL_CHAT_RUNTIME:runtimeFile,TERMINAL_CHAT_REGISTRY:directory,TERMINAL_CHAT_LOG_DIR:directory,
    TERMINAL_CHAT_DAEMON_URL:run.runtime.url,PASEO_AGENT_ID:agentId,TERMINAL_CHAT_PASEO_CONFIG:configFile,
    TERMINAL_CHAT_NO_WATCH:'1',TERMINAL_CHAT_FORMAL_PROVIDER:'1',TERMINAL_CHAT_READY_TIMEOUT_MS:'50'});
  const seed=new DeliveryQueue({directory,terminalId,runId,managed:true,inspect:async()=>({ready:false}),
    write:async()=>assert.fail('fixture seeding wrote to PTY'),emit:()=>{}});
  const prompts=[['first','First recovered message'],['second','Second recovered message']];
  for(const [messageId,text] of prompts)seed.enqueue({messageId,prompt:[{type:'text',text}]},'before-eof');
  await seed.close();
  const ledger=path.join(directory,'delivery',runId+'.json');
  const states=()=>JSON.parse(fs.readFileSync(ledger,'utf8')).entries.map(entry=>[entry.id,entry.state]);
  const load=async bridge=>{
    assert.ok((await bridge.request('initialize',{})).result);
    const response=await bridge.request('session/load',{sessionId:sid,cwd:directory,mcpServers:directServers(run.runtime.url,agentId)});
    assert.ok(response.result,JSON.stringify(response));
    await waitFor(()=>bridge.messages.some(message=>message.method==='_terminal_chat/permission_bind'),'bridge did not bind');
  };
  const old=startBridge(env);bridges.push(old);
  await load(old);
  for(const [id] of prompts)await waitFor(()=>old.messages.some(({params})=>
    params?.update?.toolCallId==='delivery-'+id&&params.update.status==='in_progress'),'missing queued delivery card: '+id);
  assert.deepEqual(states(),[['first','queued'],['second','queued']]);
  old.child.stdin.end();
  assert.deepEqual(await old.closed,[0,null]);
  assert.equal(fs.existsSync(path.join(directory,'terminal-writes',terminalId+'.archive')),false);
  assert.equal(fs.readFileSync(writes,'utf8'),'');
  assert.deepEqual(states(),[['first','queued'],['second','queued']]);
  fs.writeFileSync(flag,'');
  const reopened=startBridge(env);bridges.push(reopened);
  await load(reopened);
  for(const [id] of prompts)await waitFor(()=>reopened.messages.some(({params})=>
    params?.update?.toolCallId==='delivery-'+id&&params.update.status==='completed'),'missing completed delivery card: '+id);
  const delivered=[['first','delivered'],['second','delivered']];
  await waitFor(()=>JSON.stringify(states())===JSON.stringify(delivered),'delivered states were not durably saved');
  assert.deepEqual(states(),delivered);
  assert.deepEqual(fs.readFileSync(writes,'utf8').trimEnd().split('\n').map(line=>JSON.parse(line)),
    prompts.flatMap(([,text])=>['\x1b[200~'+text+'\x1b[201~','\r']));
  reopened.child.stdin.end();
  assert.deepEqual(await reopened.closed,[0,null]);
});

test('transport teardown rejects waiting admissions and preserves already serialized admission', async () => {
  const binding=new PromptBinding();
  await binding.admit('one',async()=>{
    const frame=binding.serialize({method:'session/prompt',id:1,params:{}});
    assert.equal(frame.params.messageId,'one');
    binding.close();
  });
  await assert.rejects(binding.admit('two',()=>assert.fail('closed transport wrote a prompt')),/transport is closed/);
});

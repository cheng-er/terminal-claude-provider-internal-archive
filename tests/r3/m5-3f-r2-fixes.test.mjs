import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {TakeoverWorker} from '../../stage/terminal-chat/takeover-worker.mjs';import {TitleSync} from '../../stage/terminal-chat/title-sync.mjs';import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {bridgeHarness,waitFor,pause} from './m5-3f-bridge-harness.mjs';
import {fakeSdkEnv} from '../support/fake-sdk.mjs';
import {spawn} from 'node:child_process';
const temp=t=>{const d=fs.mkdtempSync(path.join(import.meta.dirname,'.test-3f-r2-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;},put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v));};
test('Enter waits through intermediate prompt frames until our exact exit draft is stable',async t=>{
 const d=temp(t),worker=new TakeoverWorker({directory:d,runtime:{},log(){}}),writes=[],row={source:{terminalId:'t',runId:'r'},effects:{'1:exit-text':{status:'done'}}};let reads=0;
 worker.inspect=async()=>({terminalId:'t',runId:'r',present:true,ready:false,promptEmpty:false,promptText:++reads<3?'/exit x':'/exit'});
 const api=worker.api({sendTerminalInput:async(_id,{data})=>{writes.push(data);return {}; }},{bindings:{}},async()=>{});
 await api.d.terminal.write({key:'terminal-test',epoch:1,operationId:'op:1:exit-enter',assertCurrent:async()=>row},{terminalId:'t',runId:'r',input:{kind:'enter'}});
 assert.deepEqual(writes,['\r']);assert(reads>=4,'multiple stable captures must precede Enter');
});
test('missing title agent skips quietly; an actual query failure still rejects',async t=>{
 const s=new TitleSync({directory:temp(t),agentId:'missing'});let updates=0;
 assert.equal(await s.apply({fetchAgent:async()=>null,updateAgent:async()=>updates++},'auto'),false);assert.equal(updates,0);assert(!fs.existsSync(s.file));await s.apply({fetchAgent:async()=>({agent:{title:null,persistence:{metadata:{title:null}}}}),updateAgent:async()=>updates++},'auto');assert.equal(updates,1);await assert.rejects(s.apply({fetchAgent:async()=>{throw Error('offline');}},'auto'),/offline/);
});
test('recovery terminal refresh error skips only this item and lets a sibling start',async t=>{
 const d=temp(t),sid='terminal-a',b={acpSessionId:sid,agentId:'a',workspaceId:'w',cwd:d,state:'archived',nativeArchived:false,terminalId:'old',runId:'old-run'};
 put(d+'/intents/'+sid+'.json',{acpSessionId:sid,agentId:'a',restartRequest:'once',pendingOptions:defaults()});put(d+'/managed/'+sid+'.json',b);put(d+'/takeover/'+sid+'.json',{v:1,key:sid,source:{...b,sessionId:'uuid'},state:'failed',epoch:1,revision:1,recovery:{hiddenRestartReady:true}});put(d+'/intents/terminal-b.json',{acpSessionId:'terminal-b',agentId:'b',pendingOptions:defaults()});
 const logs=[],o=new ManagedOwner({directory:d,runtime:{claudePath:process.execPath},log:(...args)=>logs.push(args)});o.nextCleanup=Infinity;let creates=0;
 const c={fetchAgent:async({agentId:id})=>({agent:{id,provider:'terminal-claude',cwd:d,workspaceId:'w',persistence:{sessionId:'terminal-'+id}}}),listTerminals:async()=>({error:'temporary'}),createTerminal:async()=>{creates++;return {terminal:{id:'new'}};},renameTerminal:async()=>({})};
 await o.tick(c,[],{bindings:{}},async()=>{});await o.drain();assert.equal(creates,1);assert.equal(JSON.parse(fs.readFileSync(d+'/managed/'+sid+'.json')).state,'archived');assert(logs.some(x=>x[0]==='managed-terminal-refresh-skipped'));
});
test('failure event survives epoch changes without re-emission, and disappears after recovery',async t=>{
 const h=await bridgeHarness(t),notice='old failure',row={v:1,key:h.sid,operation:'op',state:'failed',epoch:1,revision:1,source:{runId:'hidden-run'},failure:{id:'failure-1',notice}};
 const count=()=>h.messages.filter(m=>m.params?.update?.content?.text===notice).length;h.put(h.dir+'/takeover/'+h.sid+'.json',row);await waitFor(()=>count()===1);
 h.put(h.dir+'/takeover/'+h.sid+'.json',{...row,epoch:2,revision:2});await pause(600);assert.equal(count(),1);
 const ack=JSON.parse(fs.readFileSync(h.dir+'/intents/'+h.sid+'.json')).takeoverNoticeAck;assert(ack&&!ack.includes('epoch'));
 h.child.stdin.end();await waitFor(()=>h.child.exitCode!==null);assert.equal(h.child.exitCode,0);
 const child=spawn(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,M5_3F_FIXTURE:h.dir,...fakeSdkEnv(h.dir+'/sdk'),TERMINAL_CHAT_RUNTIME:h.dir+'/runtime.json',TERMINAL_CHAT_REGISTRY:h.dir,TERMINAL_CHAT_DAEMON_URL:'ws://127.0.0.1:6960/ws',PASEO_AGENT_ID:h.agentId,TERMINAL_CHAT_PASEO_CONFIG:h.dir+'/config.json',TERMINAL_CHAT_NO_WATCH:'1'}});
 let buf='',stderr='';const messages=[];child.stdout.on('data',b=>{buf+=b;let n;while((n=buf.indexOf('\n'))>=0){messages.push(JSON.parse(buf.slice(0,n)));buf=buf.slice(n+1);}});child.stderr.on('data',b=>stderr+=b);
 const request=async(id,method,params={})=>{child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');return waitFor(()=>messages.some(m=>m.id===id));},newCount=()=>messages.filter(m=>m.params?.update?.content?.text===notice).length;
 try{await request(1,'initialize');await request(2,'session/load',{sessionId:h.sid,cwd:h.dir});await waitFor(()=>messages.some(m=>m.params?.update?.content?.text==='BEFORE canonical'));await pause(600);assert.equal(newCount(),0,'the persisted notice event must not replay in a new bridge');
  h.put(h.dir+'/takeover/'+h.sid+'.json',{...row,epoch:3,revision:3,failure:{id:'failure-2',notice}});await waitFor(()=>newCount()===1);h.put(h.dir+'/takeover/'+h.sid+'.json',{...row,epoch:4,revision:4,recovery:{hiddenRestartCompleted:true}});await pause(600);assert.equal(newCount(),1);
 }finally{child.stdin.end();await waitFor(()=>child.exitCode!==null,10000);assert.equal(child.exitCode,0,stderr);}
});
for(const scenario of ['exact exit','unknown draft','exit ignores Enter','identity changed','visible','not explicit'])test('explicit hidden restart: '+scenario,async t=>{
 const d=temp(t),sid='terminal-test',b={agentId:'agent',acpSessionId:sid,runId:'run',terminalId:'terminal',workspaceId:'project',terminalWorkspaceId:'hidden',cwd:d,claudeSessionId:'uuid',state:'running'},file=d+'/terminal.json';
 const reg={managedAgentId:'agent',managedSessionId:sid,runId:'run',terminalId:'terminal',sessionId:'uuid',transcriptPath:d+'/transcript.jsonl'};put(d+'/managed/'+sid+'.json',b);put(file,reg);fs.writeFileSync(reg.transcriptPath,'saved context');
 if(scenario==='visible')b.terminalVisible=true;
 const o=new ManagedOwner({directory:d,runtime:{hiddenTerminal:true},log(){}});let time=0,present=true;const writes=[],kills=[];o.now=()=>time;o.pause=async ms=>{time+=ms;};
 const lines=()=>['─'.repeat(60),'❯ '+(scenario==='unknown draft'?'foreign content':'/exit'),'─'.repeat(60),scenario==='exit ignores Enter'&&writes.length?'esc to interrupt':''];
 const client={listTerminals:async()=>({terminals:present?[{id:'terminal',workspaceId:'hidden'}]:[]}),captureTerminal:async()=>({lines:lines()}),sendTerminalInput:async(_id,{data})=>{writes.push(data);if(scenario==='exact exit'){put(file,{...reg,ended:true});present=false;}return {};},killTerminal:async id=>{kills.push(id);present=false;return {};} };
 if(scenario==='identity changed')put(file,{...reg,sessionId:'different'});
 if(scenario==='identity changed'){await assert.rejects(o.stop(client,b,[{id:'terminal'}],{explicitRestart:true}),/身份/);assert.equal(kills.length,0);assert.equal(writes.length,0);return;}
 await o.stop(client,b,[{id:'terminal'}],{explicitRestart:scenario!=='not explicit'});
 if(['visible','not explicit'].includes(scenario)){assert.equal(b.state,'close-timeout');assert.equal(kills.length,0);assert.equal(writes.length,0);return;}assert.equal(b.state,'archived');
 assert.deepEqual(writes,scenario==='unknown draft'?[]:['\r']);assert.equal(kills.length,scenario==='exact exit'?0:1);if(kills.length){assert.equal(b.pendingRestartNotice.text,'终端没有正常退出，已关闭并重开（保留上下文）。');assert.equal(fs.readFileSync(reg.transcriptPath,'utf8'),'saved context');}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {bridgeHarness,waitFor,pause} from './m5-3f-bridge-harness.mjs';

async function scenario(t,loss){
 const h=await bridgeHarness(t,{configure:({dir,dist})=>{
  fs.appendFileSync(dist+'/daemon-client.js',`
DaemonClient.prototype.isConnected=true;
DaemonClient.prototype.subscribeConnectionStatus=function(fn){this.listener=fn;};
const send=DaemonClient.prototype.sendTerminalInput;
DaemonClient.prototype.sendTerminalInput=function(id,input){send.call(this,id,input);if(input.data.startsWith('\\x1b[200~')&&${loss}){this.listener?.({status:'disconnected'});this.listener?.({status:'connected'});fs.appendFileSync(d+'/events.ndjson',JSON.stringify({event:'loss-restored'})+'\\n');}};
`);
  const preload=dir+'/activity-probe.mjs',activity=pathToFileURL(path.resolve(import.meta.dirname,'../../stage/terminal-chat/activity.mjs')).href;
  fs.writeFileSync(preload,`import fs from 'node:fs';import {Activity} from ${JSON.stringify(activity)};const poll=Activity.prototype.poll;Activity.prototype.poll=async function(){fs.appendFileSync(${JSON.stringify(dir+'/events.ndjson')},JSON.stringify({event:'activity-poll',writing:this.queue.state.entries.some(e=>e.state==='writing')})+'\\n');return poll.call(this);};`);
  return ['--import',pathToFileURL(preload).href];
 }});
 const captures=()=>fs.readFileSync(h.dir+'/captures','utf8').length;
 h.send({jsonrpc:'2.0',id:30,method:'session/prompt',params:{sessionId:h.sid,prompt:[{type:'text',text:'\u{1f600}'.repeat(20000)}]}});
 await waitFor(()=>h.writes().some(w=>w.data.startsWith('\x1b[200~')));
 const before=captures();
 await waitFor(()=>fs.existsSync(h.dir+'/events.ndjson')&&fs.readFileSync(h.dir+'/events.ndjson','utf8').includes('"writing":true'));
 const during=captures();
 await waitFor(()=>JSON.parse(fs.readFileSync(h.dir+'/delivery/hidden-run.json')).entries[0].state!=='writing');
 const writes=h.writes(),events=fs.readFileSync(h.dir+'/events.ndjson','utf8').trim().split('\n').map(JSON.parse);
 const evidence={loss,before,during,events,writes};
 fs.writeFileSync(path.join(process.env.M5_RUN_ROOT,'m5-3j-writing-'+(loss?'loss':'normal')+'.json'),JSON.stringify(evidence,null,2));
 assert(events.some(e=>e.event==='activity-poll'&&e.writing),'actual Activity.poll overlapped paste-to-Enter delay');
 assert.equal(during,before,'Activity must not recapture or replace input binding while writing');
 assert.deepEqual(writes.map(w=>w.data),loss?['\x1b[200~'+'\u{1f600}'.repeat(20000)+'\x1b[201~']:['\x1b[200~'+'\u{1f600}'.repeat(20000)+'\x1b[201~','\r'],'raw writes preserve loss baseline and single Enter');
 if(!loss){
  const previous=captures();
  h.send({jsonrpc:'2.0',id:31,method:'session/prompt',params:{sessionId:h.sid,prompt:[{type:'text',text:'after-writing'}]}});
  await waitFor(()=>h.writes().length===4);
  assert(captures()>previous,'non-writing inspect still captures');
  assert.deepEqual(h.writes().slice(2).map(w=>w.data),['\x1b[200~after-writing\x1b[201~','\r']);
 }
}
test('M5-3j Activity inspect cannot overwrite a restored connection loss baseline during writing',async t=>scenario(t,true));
test('M5-3j Activity writing guard preserves normal Enter and non-writing inspection',async t=>scenario(t,false));

async function inflightScenario(t,{arm,loss}){
 const h=await bridgeHarness(t,{configure:({dir,dist})=>{
  fs.appendFileSync(dist+'/daemon-client.js',`
const sleep=ms=>new Promise(r=>setTimeout(r,ms));const ev=x=>fs.appendFileSync(d+'/events.ndjson',JSON.stringify({...x,at:Date.now()})+String.fromCharCode(10));;
DaemonClient.prototype.isConnected=true;
DaemonClient.prototype.subscribeConnectionStatus=function(fn){this.listener=fn;};
const send=DaemonClient.prototype.sendTerminalInput;
DaemonClient.prototype.sendTerminalInput=function(id,input){send.call(this,id,input);if(input.data.startsWith('\x1b[200~')){globalThis.__pasted=true;ev({event:'paste'});if(${loss}){this.listener?.({status:'disconnected'});this.listener?.({status:'connected'});ev({event:'loss-restored'});}}};
const cap=DaemonClient.prototype.captureTerminal;
DaemonClient.prototype.captureTerminal=async function(...a){
 const armed=fs.existsSync(d+'/armed'),act=globalThis.__m5als?.getStore()==='activity';
 if(armed&&act&&!globalThis.__pasted){globalThis.__actStarted=true;ev({event:'activity-capture-start'});const end=Date.now()+5000;while(!globalThis.__pasted&&Date.now()<end)await sleep(10);ev({event:'activity-capture-end',pasted:!!globalThis.__pasted});}
 else if(armed&&!act&&!globalThis.__actStarted){const end=Date.now()+3000;while(!globalThis.__actStarted&&Date.now()<end)await sleep(10);ev({event:'delivery-capture-released',actStarted:!!globalThis.__actStarted});}
 return cap.apply(this,a);
};
`);
  const preload=dir+'/activity-probe.mjs',activity=pathToFileURL(path.resolve(import.meta.dirname,'../../stage/terminal-chat/activity.mjs')).href;
  fs.writeFileSync(preload,`import {AsyncLocalStorage} from 'node:async_hooks';import {Activity} from ${JSON.stringify(activity)};const als=new AsyncLocalStorage();globalThis.__m5als=als;const poll=Activity.prototype.poll;Activity.prototype.poll=function(){return als.run('activity',()=>poll.call(this));};`);
  return ['--import',pathToFileURL(preload).href];
 }});
 if(arm)fs.writeFileSync(h.dir+'/armed','1');
 h.send({jsonrpc:'2.0',id:30,method:'session/prompt',params:{sessionId:h.sid,prompt:[{type:'text',text:'short'}]}});
 await waitFor(()=>h.writes().some(w=>w.data.startsWith('\x1b[200~')),10000);
 await waitFor(()=>{const e=JSON.parse(fs.readFileSync(h.dir+'/delivery/hidden-run.json')).entries[0];return e&&!['queued','writing'].includes(e.state)&&e;},10000);
 await new Promise(r=>setTimeout(r,300));
 const writes=h.writes().map(w=>w.data),events=fs.existsSync(h.dir+'/events.ndjson')?fs.readFileSync(h.dir+'/events.ndjson','utf8').trim().split('\n').map(JSON.parse):[];
 const state=JSON.parse(fs.readFileSync(h.dir+'/delivery/hidden-run.json')).entries[0];
 const evidence={arm,loss,writes,events,entryState:state.state,entryReason:state.reason};
 fs.writeFileSync(path.join(process.env.M5_RUN_ROOT,'inflight-'+(arm?'armed':'plain')+'-'+(loss?'loss':'noloss')+'.json'),JSON.stringify(evidence,null,2));
 return evidence;
}
test('M5-3j in-flight control preserves loss baseline without Activity overlap',async t=>{const e=await inflightScenario(t,{arm:false,loss:true});assert.deepEqual(e.writes,['\x1b[200~short\x1b[201~']);});
test('M5-3j in-flight Activity capture after paste cannot reset connection loss baseline',async t=>{const e=await inflightScenario(t,{arm:true,loss:true});assert(e.events.some(x=>x.event==='activity-capture-end'&&x.pasted),'activity capture overlapped the paste');assert.deepEqual(e.writes,['\x1b[200~short\x1b[201~'],'Enter was sent after a connection loss: in-flight inspect replaced the loss baseline');});

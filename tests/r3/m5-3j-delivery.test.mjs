import {hiddenRun} from '../m6/hidden-retention-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {DeliveryQueue,cleanupDeliveryFiles} from '../../stage/terminal-chat/delivery.mjs';
import {beginArchive} from '../../stage/terminal-chat/terminal-lease.mjs';

function fixture(t){
 const directory=fs.mkdtempSync(path.join(process.env.TEMP,'m5-3j-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 return directory;
}
async function send(t,raw,{duringPause=()=>{},invalidated=()=>false}={}){
 const directory=fixture(t),transcriptPath=path.join(directory,'transcript.jsonl');fs.writeFileSync(transcriptPath,'');
 const received=[],pauses=[],inspectionsAtWrite=[];let inspections=0;
 const q=new DeliveryQueue({directory,terminalId:'t',runId:'r',emit(){},inputInvalidated:invalidated,
  inspect:async()=>{inspections++;return {ready:true,sessionId:'s',transcriptPath};},
  write:async(id,data)=>{inspectionsAtWrite.push(inspections);received.push({id,data});},pause:async ms=>{pauses.push(ms);await duringPause(q);}});
 q.kick=()=>{};const [entry]=q.enqueue({prompt:[{type:'text',text:raw}],messageId:'m'});
 await q.step();await q.close();return {received,pauses,inspections,inspectionsAtWrite,entry};
}
test('M5-3j Enter uses complete UTF-8 paste bytes for short Chinese emoji multiline and 20000 code points',async t=>{
 const samples=[['short','hello',501],['Chinese','中文',501],['emoji','😀',501],['multiline','a\r\n中\n😀',501],['Chinese limit','中'.repeat(20000),1438],['emoji limit','😀'.repeat(20000),1751],['sanitized','a\x03\r\n中',501],['envelope','<paseo-system version="1" kind="agent-message" message-id="m" source-agent-id="source" source-agent-title="'+'A'.repeat(100)+'">\n'+'😀'.repeat(20000)+'\n</paseo-system>',null]];
 for(const [name,raw,expected]of samples){const r=await send(t,raw),frame='\x1b[200~'+r.entry.body+'\x1b[201~',delay=500+Math.ceil(Buffer.byteLength(frame,'utf8')/64);
  assert.deepEqual(r.pauses,[delay],name);if(expected!==null)assert.equal(delay,expected,name);
  assert.deepEqual(r.received,[{id:'t',data:frame},{id:'t',data:'\r'}],name+' raw fake PTY writes');assert.deepEqual(r.inspectionsAtWrite,[2,2],'no capture between paste and Enter');
  if(name==='envelope')assert(delay>1751,'envelope bytes must not be capped');
 }
});
test('M5-3j ordinary cancellation and gate changes during delay still submit exactly once',async t=>{
 const r=await send(t,'cancel me',{duringPause:q=>{q.cancel();q.paused=true;beginArchive(q.directory,'t','r');}});
 assert.deepEqual(r.pauses,[501]);assert.deepEqual(r.received.map(x=>x.data),['\x1b[200~cancel me\x1b[201~','\r']);assert.deepEqual(r.inspectionsAtWrite,[2,2]);
});
test('M5-3j observed connection loss or identity replacement stops Enter without another capture',async t=>{
 for(const reason of ['connection-lost','identity-changed']){let observed=false;const r=await send(t,reason,{duringPause:()=>{observed=true;},invalidated:()=>observed&&reason});
  assert.deepEqual(r.received.map(x=>x.data),['\x1b[200~'+reason+'\x1b[201~']);assert.equal(r.entry.state,'unverified');assert.equal(r.inspections,2);assert.deepEqual(r.pauses,[501]);
 }
});
async function retention(t,{ended=false,binding=true,managed=true,pending=false,corrupt=false,switchEnd=false,onRunning}={}){
 const directory=fixture(t),put=(file,value)=>{fs.mkdirSync(path.dirname(path.join(directory,file)),{recursive:true});fs.writeFileSync(path.join(directory,file),JSON.stringify(value));};
 if(managed)await hiddenRun(directory,{ended,onRunning,endReason:switchEnd?'clear':'process-exit'});
 else{
  put('bindings.json',{v:1,bindings:binding?{t:{runId:'r',agentId:'a',archived:ended}}:{}});
  const reg={v:1,terminalId:'t',runId:'r',ended,endReason:ended?'process-exit':undefined};
  put('runs/r.json',reg);put('t.json',reg);
 }
 put('delivery/r.json',{v:1,terminalId:'t',runId:'r',entries:[{id:'m',state:pending?'verifying':'delivered'}]});put('delivery-replay/r.json',{v:1,entries:[{id:'old',state:'delivered'}]});
 if(corrupt)fs.writeFileSync(path.join(directory,'runs/r.json'),'{');
 for(const sub of ['delivery','delivery-replay'])fs.utimesSync(path.join(directory,sub,'r.json'),new Date(0),new Date(0));
 return directory;
}
test('M5-3j retention keeps expired ledgers for live runs',async t=>{
 for(const managed of [false,true]){const d=await retention(t,{managed});assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:7*86400000}),[]);assert(fs.existsSync(path.join(d,'delivery-replay/r.json')));}
 const d=await retention(t,{ended:true}),file=path.join(d,'bindings.json');
 const state=JSON.parse(fs.readFileSync(file)),row=state.bindings.t;
 assert.deepEqual([row.managed,row.archived,row.workspaceId],[true,true,'project']);
 row.archived=false;fs.writeFileSync(file,JSON.stringify(state));
 assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:7*86400000}),[],'unarchived managed projection independently prevents deletion');
 row.archived=true;fs.writeFileSync(file,JSON.stringify(state));
 assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:7*86400000}),['delivery/r.json','delivery-replay/r.json']);
 let running;
 const d2=await retention(t,{ended:true,onRunning:bytes=>{running=bytes;}}),bindingFile=path.join(d2,'managed/terminal-s.json');
 const archived=fs.readFileSync(bindingFile),binding=JSON.parse(archived);
 assert.deepEqual([binding.v,binding.agentId,binding.workspaceId,binding.terminalWorkspaceId,binding.state,binding.nativeArchived],
  [1,'a','project','background','archived',true]);
 assert.deepEqual([JSON.parse(running).state,JSON.parse(running).runId],['running',binding.runId]);
 fs.writeFileSync(bindingFile,running);
 assert.deepEqual(cleanupDeliveryFiles(d2,{olderThanMs:7*86400000}),[],'owner-written running binding retains both ledgers');
 fs.writeFileSync(bindingFile,JSON.stringify({...binding,state:'running'}));
 assert.deepEqual(cleanupDeliveryFiles(d2,{olderThanMs:7*86400000}),[],'running managed binding independently prevents deletion');
 fs.writeFileSync(bindingFile,archived);
 assert.deepEqual(cleanupDeliveryFiles(d2,{olderThanMs:7*86400000}),['delivery/r.json','delivery-replay/r.json']);
 const d3=await retention(t,{ended:true});
 fs.writeFileSync(path.join(d3,'t.json'),JSON.stringify({v:1,terminalId:'t',runId:'r',ended:false}));
 assert.deepEqual(cleanupDeliveryFiles(d3,{olderThanMs:7*86400000}),[],'t.json independently prevents deletion');
});
test('M5-3j retention keeps unknown identities and unsettled replay or delivery references',async t=>{
 for(const options of [{ended:true,corrupt:true},{ended:true,pending:true},{ended:true,switchEnd:true}]){const d=await retention(t,options);assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:7*86400000}),[]);}
 const d=fixture(t);fs.mkdirSync(path.join(d,'delivery'));fs.writeFileSync(path.join(d,'delivery/orphan.json'),'{}');fs.utimesSync(path.join(d,'delivery/orphan.json'),new Date(0),new Date(0));assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:1}),[]);
 for(const sub of ['delivery','delivery-replay']){const d=await retention(t,{ended:true});fs.writeFileSync(path.join(d,sub,'other.json'),JSON.stringify({v:1,entries:[{runId:'r',state:'verifying'}]}));assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:1}),[],sub+' unsettled cross-run reference');}
});
test('M5-3j ended runs retain the same seven-day threshold and explicit cleanup also checks eligibility',async t=>{
 const d=await retention(t,{ended:true});assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:Date.now()+86400000}),[]);assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:7*86400000}),['delivery/r.json','delivery-replay/r.json']);
 const live=await retention(t);assert.deepEqual(cleanupDeliveryFiles(live,{runId:'r'}),[]);
 const stopped=await retention(t,{ended:true,managed:true});assert.deepEqual(cleanupDeliveryFiles(stopped,{runId:'r'}),['delivery/r.json','delivery-replay/r.json']);
});

function exitLedger(d,state='delivered',verifyDeadline){
 for(const sub of ['delivery','delivery-replay']){
  fs.writeFileSync(path.join(d,sub,'r-exit.json'),JSON.stringify({v:1,terminalId:'t',runId:'r-exit',entries:[{id:'exit-r',state,verifyDeadline}]}));
  fs.utimesSync(path.join(d,sub,'r-exit.json'),new Date(0),new Date(0));
 }
}
test('M5-3j lifecycle exit ledgers and replay expire with their ended archived owner',async t=>{
 const d=await retention(t,{ended:true,managed:true});exitLedger(d);
 assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:7*86400000}).sort(),['delivery/r.json','delivery/r-exit.json','delivery-replay/r.json','delivery-replay/r-exit.json'].sort());
 const explicit=await retention(t,{ended:true});exitLedger(explicit);
 assert.deepEqual(cleanupDeliveryFiles(explicit,{runId:'r-exit'}),['delivery/r-exit.json','delivery-replay/r-exit.json']);
});
test('M5-3j lifecycle exit retention keeps live unknown unarchived and pending owners',async t=>{
 for(const options of [{},{ended:true,corrupt:true},{ended:true,pending:true}]){
  const d=await retention(t,options);exitLedger(d);assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:1}),[]);
 }
 for(const state of ['writing','verifying']){const d=await retention(t,{ended:true});exitLedger(d,state,Date.now()+60000);assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:1}),[]);}
 const d=await retention(t,{ended:true});exitLedger(d);fs.writeFileSync(path.join(d,'runs/r-exit.json'),JSON.stringify({v:1,runId:'r-exit',terminalId:'other',ended:false}));
 assert(fs.existsSync(path.join(d,'delivery/r-exit.json')));cleanupDeliveryFiles(d,{olderThanMs:1});
 assert(fs.existsSync(path.join(d,'delivery/r-exit.json')),'a real run whose name ends in -exit must retain its own identity');
});
test('M5-3j unverified entries expire only for positively ended archived runs',async t=>{
 for(const archived of [true,false,'unknown']){
  const d=await retention(t,{ended:true});exitLedger(d,'unverified');
  fs.writeFileSync(path.join(d,'delivery/r.json'),JSON.stringify({v:1,terminalId:'t',runId:'r',entries:[{id:'u',state:'unverified'}]}));fs.utimesSync(path.join(d,'delivery/r.json'),new Date(0),new Date(0));
  if(archived!==true)fs.writeFileSync(path.join(d,'bindings.json'),JSON.stringify({v:1,bindings:{t:{runId:'r',archived:archived===false?false:undefined}}}));
  const removed=cleanupDeliveryFiles(d,{olderThanMs:7*86400000});
  assert.equal(removed.length,archived===true?4:0,'unverified requires ended and archived evidence');
 }
});

test('M5-3j scene L expired verifying exit no longer retains its ended archived owner ledgers',async t=>{
 const d=await retention(t,{ended:true,managed:true});exitLedger(d,'verifying',Date.now()-1000);
 assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:7*86400000}).sort(),['delivery/r.json','delivery/r-exit.json','delivery-replay/r.json','delivery-replay/r-exit.json'].sort());
});

test('M5-3j expired verifying main and replay references use unchanged retention threshold',async t=>{
 for(const file of ['delivery/r.json','delivery-replay/r.json','delivery-replay/r-exit.json']){
  const d=await retention(t,{ended:true});exitLedger(d);
  const p=path.join(d,file),ledger=JSON.parse(fs.readFileSync(p));ledger.entries[0]={id:'pending',state:'verifying',verifyDeadline:Date.now()-1000};fs.writeFileSync(p,JSON.stringify(ledger));fs.utimesSync(p,new Date(0),new Date(0));
  assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:Date.now()+86400000}),[],'eligibility must not shorten retention');
  assert.equal(cleanupDeliveryFiles(d,{olderThanMs:7*86400000}).length,4,file);
 }
});

test('M5-3j verifying deadline boundary invalid values and unarchived or unknown runs remain protected',async t=>{
 const realNow=Date.now,now=realNow();Date.now=()=>now;t.after(()=>{Date.now=realNow;});
 for(const deadline of [now,now+1,undefined,null,String(now-1)]){
  const d=await retention(t,{ended:true});exitLedger(d,'verifying',deadline);assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:1}),[],'deadline '+deadline);
 }
 for(const mode of ['live','unarchived','unknown','no-archive-evidence','writing']){
  const d=await retention(t,{ended:mode!=='live',corrupt:mode==='unknown'});if(mode==='no-archive-evidence')fs.unlinkSync(path.join(d,'managed/terminal-s.json'));
  exitLedger(d,mode==='writing'?'writing':'verifying',now-1);
  if(mode==='unarchived'||mode==='no-archive-evidence')fs.writeFileSync(path.join(d,'bindings.json'),JSON.stringify({v:1,bindings:mode==='unarchived'?{t:{runId:'r',archived:false}}:{}}));
  assert.deepEqual(cleanupDeliveryFiles(d,{olderThanMs:1}),[],mode);
 }
});

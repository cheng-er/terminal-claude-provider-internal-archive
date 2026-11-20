import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFile, spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {saveImages} from '../../stage/terminal-chat/attachments.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {atomicJson,writeRegistration} from '../../stage/terminal-chat/registration.mjs';

const stage=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const preload=pathToFileURL(path.join(import.meta.dirname,'coordinator-flow-preload.mjs')).href;
const old='2020-01-01T00:00:00.000Z';
const image={type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0F0AAAAASUVORK5CYII='};
async function snapshot(root) {
  const hash=createHash('sha256');
  async function visit(dir) {
    for(const entry of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
      const file=path.join(dir,entry.name);
      hash.update(JSON.stringify(path.relative(root,file)));
      if(entry.isDirectory())await visit(file);
      else hash.update(createHash('sha256').update(await fs.readFile(file)).digest());
    }
  }
  try{await visit(root);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  return hash.digest('hex');
}
async function fixture(t,terminals=[]){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ordinary-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const directory=path.join(root,'registry'), runtime=path.join(root,'runtime.json'), calls=path.join(root,'calls.ndjson');
  await fs.mkdir(directory);
  await atomicJson(runtime,{registry:directory,managedEnabled:true,nativeMcpPrivateRoot:path.join(root,'keys')});
  const sdk=path.join(root,'sdk.json');
  await atomicJson(sdk,{terminals,calls,version:'0.16.2',agents:{}});
  const env={SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:root,TMP:root,USERPROFILE:root,HOME:root,
    TERMINAL_CHAT_RUNTIME:runtime,M6_COORDINATOR_FLOW_FIXTURE:sdk};
  const once=()=>promisify(execFile)(process.execPath,['--import',preload,path.join(stage,'coordinator.mjs'),
    '--registry',directory,'--url','ws://127.0.0.1:1/ws','--once'],{env,windowsHide:true,timeout:15000});
  const tick=async bindings=>{
    const owner=new ManagedOwner({directory,runtime:{},log(){}});
    try{await owner.tick({},[],{v:1,bindings},async()=>{});}finally{await owner.drain();}
  };
  return {root,directory,runtime,calls,env,once,tick};
}
async function images(directory,id){
  const root=path.join(directory,'attachments'), dir=path.join(root,id);
  await saveImages({agentId:id,messageKey:'first',blocks:[image]},{root});
  const orphan=path.join(dir,'orphan.png');
  await fs.writeFile(orphan,'historical bytes');
  await fs.utimes(orphan,new Date(0),new Date(0));
  return dir;
}
test('ordinary and unidentified attachments survive real coordinator restart and owner retention',async t=>{
  const f=await fixture(t);
  const bindings={term:{agentId:'ordinary',archived:true,archivedAt:old}};
  await atomicJson(path.join(f.directory,'bindings.json'),{v:1,bindings});
  const index={v:1,agents:{ordinary:{managed:false,archived:true,at:Date.parse(old),original:'preserve'}}};
  const indexPath=path.join(f.directory,'attachment-retention.json');
  await atomicJson(indexPath,index);
  const ordinary=await images(f.directory,'ordinary'), unknown=await images(f.directory,'unknown');
  const before=[await snapshot(ordinary),await snapshot(unknown)];
  async function verify(){
    assert.deepEqual([await snapshot(ordinary),await snapshot(unknown)],before);
    assert.deepEqual(JSON.parse(await fs.readFile(indexPath,'utf8')),index);
  }
  await f.once();await verify();
  await f.tick({});await verify();
});
test('owner evicts verified old managed attachments while preserving active and corrupt manifests',async t=>{
  const f=await fixture(t);
  for(const [id,state] of [['retired','archived'],['active','running'],['corrupt','archived']]){
    await images(f.directory,id);
    await atomicJson(path.join(f.directory,'managed','terminal-'+id+'.json'),{
      v:1,agentId:id,acpSessionId:'terminal-'+id,runId:'run-'+id,state,nativeArchived:state==='archived',terminalAt:old
    });
  }
  const dir=id=>path.join(f.directory,'attachments',id);
  const manifest=(await fs.readdir(dir('corrupt'))).find(name=>name.startsWith('.message-'));
  await fs.writeFile(path.join(dir('corrupt'),manifest),'{');
  const before=await snapshot(dir('corrupt'));
  await f.tick({});
  assert.equal(await snapshot(dir('retired')),null);
  const active=await fs.readdir(dir('active'));
  assert.equal(active.filter(name=>name.endsWith('.png')).length,1);
  assert.ok(!active.includes('orphan.png'));
  assert.equal(await snapshot(dir('corrupt')),before);
});
test('ordinary hook lifecycle and restarted coordinator preserve old registry, agents and terminal input',async t=>{
  const f=await fixture(t,[{id:'ordinary',workspaceId:'ws',name:'ordinary'}]);
  const transcript=path.join(f.root,'old.jsonl');
  await fs.writeFile(transcript,'synthetic original');
  const row={v:1,terminalId:'ordinary',runId:'old',workspaceId:'ws',sessionId:'old-uuid',transcriptPath:transcript,
    cwd:f.root,event:'SessionStart',updatedAt:new Date().toISOString(),generation:1,ended:false};
  await writeRegistration(f.directory,row);
  await atomicJson(path.join(f.directory,'bindings.json'),{v:1,bindings:{other:{agentId:'old-agent',runId:'old-other',original:true}}});
  const observe=async()=>Object.fromEntries(await Promise.all(['runs','intents','launch','keys'].map(async key=>
    [key,await snapshot(key==='keys'?path.join(f.root,key):path.join(f.directory,key))])));
  const before=await observe();
  const files=async()=>Promise.all(['ordinary.json','bindings.json'].map(name=>fs.readFile(path.join(f.directory,name),'utf8')));
  const original=await files();
  for(const event of ['SessionStart','UserPromptSubmit','SessionEnd','SessionStart']){
    const input={hook_event_name:event,source:'startup',session_id:'new-uuid',cwd:f.root,transcript_path:transcript};
    const result=spawnSync(process.execPath,[path.join(stage,'hook/register.mjs'),'--runtime',f.runtime],{
      input:JSON.stringify(input),encoding:'utf8',timeout:5000,env:{...f.env,PASEO_TERMINAL_ID:'ordinary',PASEO_WORKSPACE_ID:'ws'}});
    assert.deepEqual([result.status,result.stderr],[0,'']);
  }
  assert.deepEqual((await fs.readdir(f.directory)).sort(),['bindings.json','ordinary.json','runs']);
  await f.once();await f.once();
  const events=(await fs.readFile(f.calls,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter(r=>r.event==='connect').length,2);
  assert.equal(events.filter(r=>r.event==='create').length,0);
  assert.deepEqual(events.filter(r=>['create','createTerminal','refresh','archive','input'].includes(r.event)),[]);
  assert.deepEqual(await files(),original);
  assert.deepEqual(await observe(),before);
  assert.equal(await fs.readFile(transcript,'utf8'),'synthetic original');
  const broken=spawnSync(process.execPath,[path.join(stage,'hook/register.mjs'),'--runtime',path.join(f.root,'missing')],{
    input:'not json',encoding:'utf8',env:{...f.env,PASEO_TERMINAL_ID:'ordinary'}});
  assert.deepEqual([broken.status,broken.stderr],[0,'']);
});

test('preflight requires verified frozen bytes and inactive owner and PTY for a legacy run',async t=>{
  const {inspectRegistry}=await import('../../stage/terminal-chat/tools/rollback-preflight.mjs');
  const f=await fixture(t), file=name=>path.join(f.directory,name);
  const state={v:1,bindings:{ordinary:{agentId:'old-agent',runId:'old-run',archived:true}}};
  await atomicJson(file('bindings.json'),state);
  await writeRegistration(f.directory,{v:1,terminalId:'ordinary',runId:'old-run',sessionId:'old',ended:true});
  const digest=async name=>createHash('sha256').update(await fs.readFile(file(name))).digest('hex');
  const proof={agentId:'old-agent',runId:'old-run',ownerActive:false,terminalPresent:false,
    bindingsDigest:await digest('bindings.json'),registrationDigest:await digest('ordinary.json'),runDigest:await digest('runs/old-run.json')};
  assert.equal(inspectRegistry(f.directory).safe,false);
  for(const patch of [{ownerActive:true},{terminalPresent:true},{runDigest:'0'.repeat(64)}]){
    assert.equal(inspectRegistry(f.directory,new Map([['ordinary',{...proof,...patch}]])).safe,false);
  }
  const evidence=new Map([['ordinary',proof]]);
  const accepted=inspectRegistry(f.directory,evidence);
  assert.equal(accepted.safe,true);
  assert.deepEqual(accepted.frozenLegacy,['ordinary']);
  const ledger=file('delivery/old-run.json');
  for(const state of ['queued','unknown','verifying']){
    await atomicJson(ledger,{v:1,entries:[{state}]});
    assert.equal(inspectRegistry(f.directory,evidence).safe,false);
  }
  await fs.unlink(ledger);
  await fs.appendFile(file('runs/old-run.json'),' ');
  assert.equal(inspectRegistry(f.directory,evidence).safe,false);
  await fs.unlink(file('ordinary.json'));
  await fs.unlink(file('bindings.json'));
  assert.equal(inspectRegistry(f.directory).safe,false);
});
test('partial and conflicting managed identities cannot write a registration',async t=>{
  const f=await fixture(t), input=JSON.stringify({hook_event_name:'SessionStart',source:'startup',session_id:'s',cwd:f.root,transcript_path:path.join(f.root,'s.jsonl')});
  const env={...f.env,TERMINAL_MIRROR_REGISTRY:f.directory,TERMINAL_CHAT_MANAGED_AGENT:'owner',TERMINAL_CHAT_MANAGED_SESSION:'terminal-one',
    TERMINAL_CHAT_MANAGED_RUN:'run-one',PASEO_TERMINAL_ID:'pty',PASEO_WORKSPACE_ID:'ws'};
  await atomicJson(path.join(f.directory,'managed','terminal-one.json'),{v:1,agentId:'owner',acpSessionId:'terminal-one',terminalId:'elsewhere',runId:'run-one',workspaceId:'ws',state:'running'});
  for(const partial of [true,false]){
    const childEnv={...env};
    if(partial)delete childEnv.TERMINAL_CHAT_MANAGED_RUN;
    const child=spawnSync(process.execPath,[path.join(stage,'hook/register.mjs'),'--runtime',f.runtime],{env:childEnv,input,encoding:'utf8'});
    assert.match(child.stderr,partial?/REGISTER_IDENTITY_INVALID/:/REGISTER_IDENTITY_MISMATCH/);
    await assert.rejects(fs.access(path.join(f.directory,'pty.json')),{code:'ENOENT'});
    await assert.rejects(fs.access(path.join(f.directory,'runs')),{code:'ENOENT'});
  }
});

test('unknown managed SID with an empty legacy ID reaches normal recovery without opening a terminal',async t=>{
  const f=await fixture(t);
  const sessionId='terminal-no-record';
  const request={jsonrpc:'2.0',id:2,method:'session/load',params:{sessionId,cwd:f.root}};
  const result=spawnSync(process.execPath,[path.join(stage,'bridge.mjs')],{
    input:JSON.stringify(request)+'\n',encoding:'utf8',timeout:10000,
    env:{...f.env,PASEO_AGENT_ID:'managed-agent',TERMINAL_CHAT_ID:'',TERMINAL_CHAT_REGISTRY:f.directory}
  });
  assert.deepEqual([result.status,result.stderr],[0,'']);
  const rows=result.stdout.trim().split(/\r?\n/).map(JSON.parse);
  assert.ok(rows.find(row=>row.id===2)?.result?.configOptions);
  assert.ok(rows.some(row=>row.params?.update?.content?.text?.includes('找不到这个对话原来的 Claude 会话记录，没有启动终端')));
  for(const key of ['intents','launch'])await assert.rejects(fs.access(path.join(f.directory,key)),{code:'ENOENT'});
});

test('managed publication cannot overwrite an ordinary run with a colliding ID',async t=>{
  const f=await fixture(t);
  const original={v:1,terminalId:'ordinary',workspaceId:'ws',runId:'same-run',sessionId:'old',ended:true};
  await writeRegistration(f.directory,original);
  const run=path.join(f.directory,'runs/same-run.json'),before=await fs.readFile(run);
  const managed={...original,terminalId:'managed-pty',managedAgentId:'owner',managedSessionId:'terminal-one',sessionId:'new',ended:false};
  await assert.rejects(writeRegistration(f.directory,managed),{code:'REGISTER_IDENTITY_MISMATCH'});
  assert.deepEqual(await fs.readFile(run),before);
  await assert.rejects(fs.access(path.join(f.directory,'managed-pty.json')),{code:'ENOENT'});
});

test('one coordinator cycle preserves every ordinary or unattributed migration source',async t=>{
 const f=await fixture(t);
 const sid='terminal-old',staleSid='terminal-conflict';
 const row={agentId:'legacy',acpSessionId:sid,terminalId:'pty',runId:'r',archived:true};
 const reg={v:1,terminalId:'pty',runId:'r',sessionId:'claude',ended:true,endReason:'process-exit'};
 const collision={agentId:'different-owner',acpSessionId:'terminal-other',managed:true,runId:'other-run'};
 const bindings={pty:row,'busy-pty':collision};
 const busy={agentId:'verified-by-host',acpSessionId:'terminal-collided',terminalId:'busy-pty',runId:'wanted'};
 const seeds={
  'bindings.json':{v:1,bindings},
  'managed/terminal-collided.json':{v:1,...busy,state:'archived',nativeArchived:true,terminalAt:new Date().toISOString()},
  'intents/terminal-collided.json':{agentId:busy.agentId,acpSessionId:busy.acpSessionId},
  'runs/r.json':reg,'pty.json':reg,
  'delivery/r.json':{v:1,entries:[{state:'delivered'}]},'delivery-replay/r.json':{v:1,entries:[{state:'delivered'}]},
  'terminal-writes/stop-terminal-orphan.json':{v:1,binding:{acpSessionId:'terminal-orphan',agentId:'who',runId:'run',epoch:1}},
  'interactions/r/q.json':{id:'q',state:'pending',context:{runEpoch:'r',sessionId:sid}},'interactions/r/q.answer':'answer',
  'launch/unverified.exit.json':{runId:'unverified',exitedAt:'2020-01-01'},
  'terminal-writes/old.archive':{runId:'unverified'},
  'intents-done/terminal-orphan.json':{acpSessionId:'terminal-orphan'},
  'managed/terminal-bad.json':{state:'archived',terminalAt:'2020-01-01'},
  'recovery-access/terminal-bad.json':{accessedAt:0},
  ['intents/'+sid+'.json']:{agentId:'legacy',acpSessionId:sid,recoveryRequired:true},
  ['managed/'+staleSid+'.json']:{v:1,acpSessionId:staleSid,agentId:'real-owner',runId:'legitimate',state:'archived',nativeArchived:true,terminalAt:new Date().toISOString()},
  ['intents/'+staleSid+'.json']:{agentId:'different-agent',acpSessionId:staleSid}
 };

 Object.assign(seeds,{'streaming/r.json':{},'takeovers/r.json':{},'notifications/r/n.json':{},
  'interaction-corrupt/r/q.json':{},'interaction-owners/orphan.json':{},'delivery-attachments/r/img':{},
  'transcript.jsonl':{sessionId:'old'},'agents/legacy.json':{id:'legacy'},
  'snapshot/manifest.json':{},'snapshot/candidate.json':{},'snapshot/version.json':{},'snapshot/config.json':{},
  'snapshot/review.json':{},'snapshot/timeline.json':{}});
 for(const [name,value] of Object.entries(seeds)){
  const file=path.join(f.directory,name); await atomicJson(file,value); await fs.utimes(file,new Date(0),new Date(0));
 }
 await images(f.directory,'legacy');
 const roots=[...new Set([...Object.keys(seeds).map(n=>n.split('/')[0]),'attachments'])];
 const capture=async()=>Object.fromEntries(await Promise.all(roots.map(async n=>{
  const file=path.join(f.directory,n);
  return [n,(await fs.stat(file)).isDirectory()?await snapshot(file):createHash('sha256').update(await fs.readFile(file)).digest('hex')];
 })));
 const sdk=path.join(f.root,'sdk.json'),fake=JSON.parse(await fs.readFile(sdk));
 fake.agents.legacy={id:'legacy',provider:'terminal-claude',persistence:{sessionId:sid},cwd:f.root,workspaceId:'ws'};
 fake.agents[busy.agentId]={id:busy.agentId,provider:'terminal-claude',persistence:{sessionId:busy.acpSessionId},cwd:f.root,workspaceId:'ws'};
 await atomicJson(sdk,fake);
 const before=await capture();
 await f.once();
 const after=await capture();
 for(const n of roots)await t.test('preserves '+n,()=>assert.equal(after[n],before[n]));
 const diagnostics=[];
 const owner=new ManagedOwner({directory:f.directory,runtime:{},log:(event,data)=>diagnostics.push([event,data])});
 try{for(let i=0;i<2;i++)await owner.tick({},[],{bindings},async()=>assert.fail('unexpected save'));}
 finally{await owner.drain();}
 assert.deepEqual(await capture(),before);
 assert.equal(diagnostics.filter(([e])=>e==='managed-identity-conflict').length,3);
});
test('periodic cleanup removes only verified settled expired managed ledgers',async t=>{
 const f=await fixture(t),bindings={};
 for(const [id,state,age] of [['settled','delivered',0],['pending','queued',0],['fresh','delivered',Date.now()],['corrupt','delivered',0],['unknown','delivered',0]]){
  const sid='terminal-'+id;
  const reg={v:1,terminalId:id,runId:id,sessionId:'claude-'+id,ended:true,endReason:'exit',workspaceId:'ws',
    managedAgentId:id,managedSessionId:sid};
  await writeRegistration(f.directory,reg);
  if(id!=='unknown'){
   bindings[id]={agentId:id,acpSessionId:sid,runId:id,managed:true,archived:true};
   await atomicJson(path.join(f.directory,'managed',sid+'.json'),{v:1,agentId:id,acpSessionId:sid,runId:id,terminalId:id,workspaceId:'ws',state:'archived',nativeArchived:true,terminalAt:new Date().toISOString()});
  }
  for(const sub of ['delivery','delivery-replay']){
   const file=path.join(f.directory,sub,id+'.json');
   await atomicJson(file,{v:1,entries:[{state}]});
   if(id==='corrupt')await atomicJson(file,{v:1,entries:[{state:'invalid'}]});
   await fs.utimes(file,new Date(age),new Date(age));
  }
 }
 const interactions=path.join(f.directory,'interactions','settled');
 const writeInteraction=async(id,sessionId)=>atomicJson(path.join(interactions,id+'.json'),
  {id,state:'pending',context:{runEpoch:'settled',terminalId:'settled',claudeSessionId:'claude-settled',sessionId}});
 await writeInteraction('owned','terminal-settled');
 await writeInteraction('foreign','terminal-ordinary');
 const foreign=await fs.readFile(path.join(interactions,'foreign.json'));
 await atomicJson(path.join(f.directory,'bindings.json'),{v:1,bindings});
 await f.once();
 assert.deepEqual(await fs.readFile(path.join(interactions,'foreign.json')),foreign);
 assert.equal(JSON.parse(await fs.readFile(path.join(interactions,'owned.json'))).state,'cancelled');
 for(const sub of ['delivery','delivery-replay']){
  assert.deepEqual((await fs.readdir(path.join(f.directory,sub))).sort(),['corrupt.json','fresh.json','pending.json','unknown.json']);
 }
});

test('first intent without any binding dispatches the managed startup',async t=>{
 const f=await fixture(t),sid='terminal-first';
 const {defaults}=await import('../../stage/terminal-chat/managed-contract.mjs');
 const intent={agentId:'new-agent',acpSessionId:sid,activateRequest:'initial',pendingOptions:defaults(),
  daemonEnv:{PASEO_AGENT_ID:'new-agent',PASEO_WORKSPACE_ID:'ws',PASEO_AGENT_CWD:f.root}};
 await atomicJson(path.join(f.directory,'intents',sid+'.json'),intent);
 const agent={id:intent.agentId,persistence:{sessionId:sid},provider:'terminal-claude',cwd:f.root,workspaceId:'ws'};
 const runtime={url:'ws://127.0.0.1:1/ws',claudePath:process.execPath,paseoCli:{program:process.execPath,args:[]}};
 const owner=new ManagedOwner({directory:f.directory,runtime,log(){}});
 const created=t.mock.fn(async()=>({terminal:{id:'new-pty'}}));
 const client={fetchAgent:async()=>({agent}),createTerminal:created,renameTerminal:async()=>({})};
 try{await owner.tick(client,[],{bindings:{}},async()=>{});}
 finally{await owner.drain();}
 assert.equal(created.mock.callCount(),1);
 const saved=JSON.parse(await fs.readFile(path.join(f.directory,'managed',sid+'.json')));
 assert.deepEqual([saved.state,saved.terminalId,saved.agentId],['starting','new-pty',intent.agentId]);
 const job=JSON.parse(await fs.readFile(path.join(f.directory,'launch',saved.runId+'.json')));
 assert.deepEqual([job.runId,job.nativeIdentity.agentId],[saved.runId,agent.id]);
});
test('archived intent moves only after the current agent identity is confirmed',async t=>{
 const f=await fixture(t),sid='terminal-archived',intent={agentId:'owner',acpSessionId:sid,activateRequest:'open'};
 const file=path.join(f.directory,'intents',sid+'.json'),done=path.join(f.directory,'intents-done',sid+'.json');
 await atomicJson(file,intent);
 await atomicJson(path.join(f.directory,'managed',sid+'.json'),{v:1,...intent,state:'archived',nativeArchived:true,lastActivation:'open',terminalAt:new Date().toISOString()});
 const original=await fs.readFile(file);
 const agent={id:'wrong',provider:'terminal-claude',persistence:{sessionId:sid},archivedAt:old};
 const owner=new ManagedOwner({directory:f.directory,runtime:{},log(){}});
 const tick=()=>owner.tick({fetchAgent:async()=>({agent})},[],{bindings:{}},async()=>{});
 try{
  await tick();assert.deepEqual(await fs.readFile(file),original);
  await assert.rejects(fs.access(done),{code:'ENOENT'});
  agent.id='owner';await tick();
  assert.deepEqual(await fs.readFile(done),original);
  await assert.rejects(fs.access(file),{code:'ENOENT'});
 }finally{await owner.drain();}
});

import {legacyCases} from './legacy-takeover-fixture.mjs';
import {projectRun} from './project-run-fixture.mjs';
import {hiddenRun} from './hidden-retention-fixture.mjs';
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
async function fixture(t,terminals=[],{hiddenTerminal=false}={}){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ordinary-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const directory=path.join(root,'registry'), runtime=path.join(root,'runtime.json'), calls=path.join(root,'calls.ndjson');
  await fs.mkdir(directory);
  await atomicJson(runtime,{registry:directory,managedEnabled:true,hiddenTerminal,paseoInstallRoot:root,nativeMcpPrivateRoot:path.join(root,'keys')});
  const sdk=path.join(root,'sdk.json');
  await atomicJson(sdk,{terminals,calls,version:'0.16.2',agents:{}});
  const env={SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:root,TMP:root,USERPROFILE:root,HOME:root,
    TERMINAL_CHAT_RUNTIME:runtime,M6_COORDINATOR_FLOW_FIXTURE:sdk};
  const once=()=>promisify(execFile)(process.execPath,['--import',preload,path.join(stage,'coordinator.mjs'),
    '--terminal-chat-direct-mcp','--registry',directory,'--url','ws://127.0.0.1:1/ws','--once'],{env,windowsHide:true,timeout:15000});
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

for(const hiddenTerminal of [false,true])test('unknown managed SID with an empty legacy ID reaches normal recovery without opening a terminal'+(hiddenTerminal?' (hidden)':''),async t=>{
  const f=await fixture(t);
  await atomicJson(f.runtime,{...JSON.parse(await fs.readFile(f.runtime)),hiddenTerminal,url:'ws://127.0.0.1:31741/ws'});
  const {directProcessIdentity}=await import('../../stage/terminal-chat/direct-mcp.mjs');
  await atomicJson(path.join(f.directory,'coordinator.lock'),{...directProcessIdentity(process.pid),token:'fixture',directMcpReady:true});
  const sessionId='terminal-no-record';
  const request={jsonrpc:'2.0',id:2,method:'session/load',params:{sessionId,cwd:f.root,mcpServers:[{name:'paseo',type:'http',url:'http://127.0.0.1:31741/mcp/agents?callerAgentId=managed-agent',headers:[]}]}};
  const result=spawnSync(process.execPath,[path.join(stage,'bridge.mjs'),'--terminal-chat-direct-mcp'],{
    input:JSON.stringify(request)+'\n',encoding:'utf8',timeout:10000,
    env:{...f.env,PASEO_AGENT_ID:'managed-agent',TERMINAL_CHAT_ID:'',TERMINAL_CHAT_REGISTRY:f.directory}
  });
  assert.deepEqual([result.status,result.stderr],[0,'']);
  const rows=result.stdout.trim().split(/\r?\n/).map(JSON.parse);
  assert.ok(rows.find(row=>row.id===2)?.result?.configOptions);
  assert.ok(rows.some(row=>row.method==='_terminal_chat/notice'&&row.params?.level==='error'&&row.params?.message?.includes('缺少恢复信息，无法接回终端')));
  for(const key of ['intents','launch'])await assert.rejects(fs.access(path.join(f.directory,key)),{code:'ENOENT'});
});

test('load with an existing managed intent keeps publishing the direct open',async t=>{
  const f=await fixture(t,[],{hiddenTerminal:true}),agent='existing-agent';
  await atomicJson(f.runtime,{...JSON.parse(await fs.readFile(f.runtime)),url:'ws://127.0.0.1:31741/ws'});
  const fresh=await directRequest(f,agent),sid=fresh.result.sessionId;
  const file=path.join(f.directory,'intents',sid+'.json'),before=JSON.parse(await fs.readFile(file));
  const loaded=await directRequest(f,agent,'session/load',sid),after=JSON.parse(await fs.readFile(file));
  assert.ok(loaded.result?.configOptions,JSON.stringify(loaded));
  assert.notEqual(after.activateRequest,before.activateRequest);
  assert.deepEqual(after.directMcp,before.directMcp);
  await fs.access(after.directMcp.path);
});

test('unknown managed SID rejects a malformed formal MCP configuration before recovery',async t=>{
  const f=await fixture(t,[],{hiddenTerminal:true});
  await atomicJson(f.runtime,{...JSON.parse(await fs.readFile(f.runtime)),url:'ws://127.0.0.1:31741/ws'});
  const request={jsonrpc:'2.0',id:2,method:'session/load',params:{sessionId:'terminal-no-record',cwd:f.root,
    mcpServers:[{name:'paseo',type:'http',url:'http://127.0.0.1:31741/mcp/agents?callerAgentId=foreign',headers:[]}]}};
  const child=spawnSync(process.execPath,[path.join(stage,'bridge.mjs'),'--terminal-chat-direct-mcp'],{
    input:JSON.stringify(request)+'\n',encoding:'utf8',timeout:10000,env:{...f.env,PASEO_AGENT_ID:'managed-agent',TERMINAL_CHAT_REGISTRY:f.directory}
  });
  assert.equal(child.status,0);
  const reply=child.stdout.trim().split(/\r?\n/).map(JSON.parse).find(row=>row.id===2);
  assert.equal(reply.error?.data?.code,'MCP_OPEN_CONFIG_INVALID');
  for(const file of [path.join(f.root,'keys'),...['intents','launch','coordinator.lock'].map(name=>path.join(f.directory,name))])
    await assert.rejects(fs.access(file),{code:'ENOENT'});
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
 const f=await fixture(t,[],{hiddenTerminal:true}),bindings={};
 for(const [id,state,age] of [['settled','delivered',0],['pending','queued',0],['fresh','delivered',Date.now()],['corrupt','delivered',0],['unknown','delivered',0]]){
  const sid='terminal-'+id;
  if(id==='unknown'){
   await writeRegistration(f.directory,{v:1,terminalId:id,runId:id,sessionId:'claude-'+id,ended:true,endReason:'exit',
     workspaceId:'background',managedAgentId:id,managedSessionId:sid});
  }else{
   const seeded=await hiddenRun(f.directory,{terminalId:id,runId:id,agentId:id,sid});
   bindings[id]=seeded.state.bindings[id];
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

for(const hiddenTerminal of [false,true])test('first intent without any binding dispatches the managed startup'+(hiddenTerminal?' (hidden)':''),async t=>{
 const f=await fixture(t),sid='terminal-first';
 const {defaults}=await import('../../stage/terminal-chat/managed-contract.mjs');
 const {prepareDirectOpen}=await import('../../stage/terminal-chat/direct-mcp.mjs');
 const directMcp=prepareDirectOpen(path.join(f.root,'keys'),sid,{url:'http://127.0.0.1:1/mcp/agents?callerAgentId=new-agent',headers:{}});
 const intent={agentId:'new-agent',acpSessionId:sid,activateRequest:'initial',directMcp,pendingOptions:defaults(),
  daemonEnv:{PASEO_AGENT_ID:'new-agent',PASEO_WORKSPACE_ID:'ws',PASEO_AGENT_CWD:f.root}};
 await atomicJson(path.join(f.directory,'intents',sid+'.json'),intent);
 const agent={id:intent.agentId,persistence:{sessionId:sid},provider:'terminal-claude',cwd:f.root,workspaceId:'ws'};
 const runtime={hiddenTerminal,nativeMcpPrivateRoot:path.join(f.root,'keys'),url:'ws://127.0.0.1:1/ws',claudePath:process.execPath,paseoCli:{program:process.execPath,args:[]}};
 const owner=new ManagedOwner({directory:f.directory,runtime,log(){}});
 const created=t.mock.fn(async()=>({terminal:{id:'new-pty'}}));
 const client={createWorkspace:async()=>({workspace:{id:'background'}}),fetchAgent:async()=>({agent}),createTerminal:created,renameTerminal:async()=>({})};
 try{await owner.tick(client,[],{bindings:{}},async()=>{});}
 finally{await owner.drain();}
 assert.equal(created.mock.callCount(),1);
 const saved=JSON.parse(await fs.readFile(path.join(f.directory,'managed',sid+'.json')));
 assert.deepEqual([saved.state,saved.terminalId,saved.agentId],['starting','new-pty',intent.agentId]);
 assert.equal(saved.terminalWorkspaceId,hiddenTerminal?'background':'ws');
 const job=JSON.parse(await fs.readFile(path.join(f.directory,'launch',saved.runId+'.json')));
 assert.deepEqual([job.runId,job.nativeIdentity.agentId],[saved.runId,agent.id]);
});
for(const hiddenTerminal of [false,true])test('archived intent moves only after the current agent identity is confirmed'+(hiddenTerminal?' (hidden)':''),async t=>{
 const f=await fixture(t),sid='terminal-archived',intent={agentId:'owner',acpSessionId:sid,activateRequest:'open'};
 const file=path.join(f.directory,'intents',sid+'.json'),done=path.join(f.directory,'intents-done',sid+'.json');
 await atomicJson(file,intent);
 await atomicJson(path.join(f.directory,'managed',sid+'.json'),{v:1,...intent,state:'archived',nativeArchived:true,lastActivation:'open',terminalAt:new Date().toISOString()});
 let state={bindings:{}};
 if(hiddenTerminal){
  const seed=await hiddenRun(f.directory,{agentId:'owner',sid});
  seed.binding.lastActivation='open';
  await atomicJson(path.join(f.directory,'managed',sid+'.json'),seed.binding);
  state=seed.state;
 }
 const original=await fs.readFile(file);
 const agent={id:'wrong',provider:'terminal-claude',persistence:{sessionId:sid},archivedAt:old};
 const owner=new ManagedOwner({directory:f.directory,runtime:{},log(){}});
 const tick=()=>owner.tick({fetchAgent:async()=>({agent})},[],state,async()=>{});
 try{
  await tick();assert.deepEqual(await fs.readFile(file),original);
  await assert.rejects(fs.access(done),{code:'ENOENT'});
  agent.id='owner';await tick();
  assert.deepEqual(await fs.readFile(done),original);
  await assert.rejects(fs.access(file),{code:'ENOENT'});
 }finally{await owner.drain();}
});

test('hidden terminal upkeep verifies each workspace against its own authority',async t=>{
 const f=await fixture(t,[],{hiddenTerminal:true}),oldAt=new Date(Date.now()-30*86400000).toISOString();
 const {binding,reg,state,agent}=await hiddenRun(f.directory,{archivedAt:oldAt});
 const file=name=>path.join(f.directory,name);
 const pending={id:'q',state:'pending',context:{runEpoch:reg.runId,terminalId:reg.terminalId,claudeSessionId:reg.sessionId,sessionId:binding.acpSessionId}};
 const seed=async(name,row)=>{await atomicJson(file(name),row);await fs.utimes(file(name),new Date(oldAt),new Date(oldAt));};
 for(const sub of ['delivery','delivery-replay'])await seed(sub+'/r.json',{v:1,entries:[{state:'delivered'}]});
 await seed('interactions/r/q.json',pending);
 await seed('notifications/r/n.json',{id:'n',runId:'r',terminalId:'t',sessionId:reg.sessionId});
 for(const ext of ['.json','.exit.json'])await seed('launch/r'+ext,{...binding,startedAt:oldAt,exitedAt:oldAt});
 await seed('terminal-writes/t.archive',{runId:'r'});
 await f.once();
 for(const name of ['delivery/r.json','delivery-replay/r.json','launch/r.json','launch/r.exit.json','terminal-writes/t.archive']){
  await t.test(name,()=>assert.rejects(fs.access(file(name)),{code:'ENOENT'}));
 }
 await t.test('expired projection',async()=>assert.equal(JSON.parse(await fs.readFile(file('bindings.json'))).bindings.t,undefined));
 await t.test('orphan pending',async()=>assert.equal(JSON.parse(await fs.readFile(file('interactions/r/q.json'))).state,'cancelled'));
 const owner=new ManagedOwner({directory:f.directory,runtime:{hiddenTerminal:true},log(){}});
 try{
  await atomicJson(file('bindings.json'),state);
  const stopIntent={agentId:agent.id,acpSessionId:binding.acpSessionId,activateRequest:'stop'};
  await atomicJson(file('intents/'+binding.acpSessionId+'.json'),stopIntent);
  const stopClient={isConnected:true,fetchAgent:async()=>({agent:{...agent,archivedAt:oldAt}}),listTerminals:async()=>({terminals:[]})};
  owner.scheduleStop(stopClient,binding,[],state,async()=>{},stopIntent,file('managed/'+binding.acpSessionId+'.json'));
  await owner.stops.get(binding.acpSessionId);

  for(const name of ['interactions/r','notifications/r'])await t.test('stop clears '+name,()=>assert.rejects(fs.access(file(name)),{code:'ENOENT'}));
 }finally{await owner.drain();}
});

test('hidden terminal rejects swapped project and terminal workspaces before dispatch or cleanup',async t=>{
 const f=await fixture(t),{binding,reg,state,agent}=await hiddenRun(f.directory);
 const file=name=>path.join(f.directory,name);
 const owner=new ManagedOwner({directory:f.directory,runtime:{hiddenTerminal:true},log(){}});
 try{
  const {verifiedMaintenanceRun}=await import('../../stage/terminal-chat/registration.mjs');
  assert.ok(verifiedMaintenanceRun(f.directory,'r'));
  for(const [part,bad] of [['projection','background'],['registration','project']]){
   if(part==='projection')await atomicJson(file('bindings.json'),{v:1,bindings:{t:{...state.bindings.t,workspaceId:bad}}});
   else{
    await atomicJson(file('bindings.json'),state);
    for(const n of ['runs/r.json','t.json'])await atomicJson(file(n),{...reg,workspaceId:bad});
   }
   assert.equal(verifiedMaintenanceRun(f.directory,'r'),null,part);
  }
  for(const n of ['runs/r.json','t.json'])await atomicJson(file(n),reg);
  const intent={agentId:agent.id,acpSessionId:binding.acpSessionId,activateRequest:'open'};
  binding.lastActivation='open';await atomicJson(file('managed/'+binding.acpSessionId+'.json'),binding);
  const intentFile=file('intents/'+binding.acpSessionId+'.json');await atomicJson(intentFile,intent);
  state.bindings.t.workspaceId='background';
  await owner.tick({fetchAgent:async()=>({agent})},[],state,async()=>{});
  assert.deepEqual(JSON.parse(await fs.readFile(intentFile)),intent);
 }finally{await owner.drain();}
});

test('empty managed hook variables are ordinary, visible mismatches still require a takeover row',async t=>{
 const f=await fixture(t),input=JSON.stringify({hook_event_name:'SessionStart',source:'startup',session_id:'claude',cwd:f.root,transcript_path:path.join(f.root,'t.jsonl')});
 const base={...f.env,PASEO_TERMINAL_ID:'target',PASEO_WORKSPACE_ID:'project',TERMINAL_CHAT_TERMINAL_VISIBLE:'1',TERMINAL_MIRROR_REGISTRY:f.directory};
 const hook=extra=>spawnSync(process.execPath,[path.join(stage,'hook/register.mjs'),'--runtime',f.runtime],{env:{...base,...extra},input,encoding:'utf8'});
 await t.test('empty markers leave no diagnostics or files',async()=>{
  const before=await snapshot(f.directory),out=hook({TERMINAL_CHAT_MANAGED_SESSION:'',TERMINAL_CHAT_MANAGED_AGENT:'',TERMINAL_CHAT_MANAGED_RUN:''});
  assert.deepEqual([out.status,out.stderr,await snapshot(f.directory)],[0,'',before]);
 });
 await t.test('current binding cannot register a different terminal',async()=>{
  await hiddenRun(f.directory,{terminalId:'source',runId:'old-run',ended:false});
  const out=hook({TERMINAL_CHAT_MANAGED_SESSION:'terminal-s',TERMINAL_CHAT_MANAGED_AGENT:'a',TERMINAL_CHAT_MANAGED_RUN:'target-run'});
  assert.match(out.stderr,/REGISTER_IDENTITY_MISMATCH/);
  for(const n of ['target.json','runs/target-run.json'])await assert.rejects(fs.access(path.join(f.directory,n)),{code:'ENOENT'});
 });
});

test('a resolved intent conflict is reported again if it recurs',async t=>{
 const f=await fixture(t),{state,binding,agent}=await hiddenRun(f.directory);
 const intent={agentId:agent.id,acpSessionId:binding.acpSessionId},file=path.join(f.directory,'intents',binding.acpSessionId+'.json');
 await atomicJson(file,intent);
 const events=[],owner=new ManagedOwner({directory:f.directory,runtime:{hiddenTerminal:true},log:e=>events.push(e)});
 const tick=()=>owner.tick({fetchAgent:async()=>({agent})},[],state,async()=>{});
 try{
  agent.id='wrong';await tick();await tick();
  agent.id=intent.agentId;await tick();await atomicJson(file,intent);
  agent.id='wrong';await tick();await tick();
  assert.equal(events.filter(e=>e==='managed-identity-conflict').length,2);
  await fs.unlink(file);await tick();await atomicJson(file,intent);
  await tick();await tick();
  assert.equal(events.filter(e=>e==='managed-identity-conflict').length,3);
 }finally{await owner.drain();}
});

test('retired attachment cleanup distinguishes a missing reference and an unverified old row',async t=>{
 const f=await fixture(t);
 for(const id of ['missing','unverified']){
  const directory=await images(f.directory,id);
  const manifest=(await fs.readdir(directory)).find(n=>n.startsWith('.message-'));
  const record=JSON.parse(await fs.readFile(path.join(directory,manifest)));
  await fs.unlink(path.join(directory,record.files[0]));
  await atomicJson(path.join(f.directory,'managed','terminal-'+id+'.json'),{v:1,acpSessionId:'terminal-'+id,agentId:id,state:'archived',nativeArchived:true,terminalAt:old});
 }
 const index={managed:true,retired:true};await atomicJson(path.join(f.directory,'attachment-retention.json'),{v:1,agents:{unverified:index}});
 const unknown=path.join(f.directory,'attachments/unverified'),before=await snapshot(unknown);
 await f.tick({});
 await t.test('verified retired agent with a missing reference',()=>assert.rejects(fs.access(path.join(f.directory,'attachments/missing')),{code:'ENOENT'}));
 await t.test('legacy unverified row and directory retained',async()=>{
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.directory,'attachment-retention.json'))).agents.unverified,index);
  assert.equal(await snapshot(unknown),before);
 });
});

test('corrupt bindings preserve evidence and only proven identities advance after restart',async t=>{
 const f=await fixture(t),sid='terminal-proof',ordinary='terminal-ordinary';
 const seeded=await hiddenRun(f.directory,{sid,ended:false});
 const bytes=Buffer.from('{"v":1,"bindings":{"old":\r\n');
 const sdk=path.join(f.root,'sdk.json'),daemon=JSON.parse(await fs.readFile(sdk));
 daemon.terminals=[{id:'t',workspaceId:'background'}];
 daemon.agents={a:seeded.agent,legacy:{id:'legacy',provider:'terminal-claude',workspaceId:'project',cwd:f.root,persistence:{sessionId:ordinary}}};
 await atomicJson(sdk,daemon);
 await atomicJson(path.join(f.directory,'intents',sid+'.json'),{agentId:'a',acpSessionId:sid});
 const oldIntent=path.join(f.directory,'intents',ordinary+'.json');
 await atomicJson(oldIntent,{agentId:'legacy',acpSessionId:ordinary,recoveryRequired:true});
 const original=await fs.readFile(oldIntent);
 await fs.writeFile(path.join(f.directory,'bindings.json'),bytes);
 async function rejectUnknownLoad(){
  const before=await snapshot(f.directory);
  const request={jsonrpc:'2.0',id:2,method:'session/load',params:{sessionId:ordinary,cwd:f.root}};
  const child=spawnSync(process.execPath,[path.join(stage,'bridge.mjs'),'--terminal-chat-direct-mcp'],{
   env:{...f.env,TERMINAL_CHAT_LOG_DIR:f.directory,PASEO_AGENT_ID:'legacy'},input:JSON.stringify(request)+'\n',encoding:'utf8',timeout:8000});
  assert.equal(child.status,0,child.stderr);
  assert.equal(JSON.parse(child.stdout).error.data.code,'TYPE');
  assert.equal(await snapshot(f.directory),before);
 }
 await rejectUnknownLoad();
 await f.once();await f.once();
 const evidence=(await fs.readdir(f.directory)).filter(n=>n.startsWith('bindings.json.corrupt-'));
 assert.equal(evidence.length,1);
 assert.deepEqual(await fs.readFile(path.join(f.directory,evidence[0])),bytes);
 await rejectUnknownLoad();
 const rebuilt=JSON.parse(await fs.readFile(path.join(f.directory,'bindings.json')));
 assert.equal(rebuilt.bindings.t.agentId,'a');
 assert.equal(rebuilt.bindings.t.managed,true);
 assert.deepEqual(await fs.readFile(oldIntent),original);
 for(const n of ['managed','intents-done'])await assert.rejects(fs.access(path.join(f.directory,n,ordinary+'.json')),{code:'ENOENT'});
});

test('hidden expired projection and launch evidence are collected after the binding advances to a new run',async t=>{
 const f=await fixture(t,[],{hiddenTerminal:true}),at=new Date(Date.now()-30*86400000);
 const {binding}=await hiddenRun(f.directory,{archivedAt:at.toISOString()});
 await hiddenRun(f.directory,{runId:'next',terminalId:'new-pty',ended:false});
 for(const suffix of ['.json','.exit.json']){
  await atomicJson(path.join(f.directory,'launch','r'+suffix),{...binding,exitedAt:at.toISOString(),startedAt:at.toISOString()});
 }
 await f.once();
 const state=JSON.parse(await fs.readFile(path.join(f.directory,'bindings.json')));
 assert.equal(state.bindings.t,undefined);
 assert.equal(state.bindings['new-pty'].workspaceId,'project');
 for(const suffix of ['.json','.exit.json'])await assert.rejects(fs.access(path.join(f.directory,'launch','r'+suffix)),{code:'ENOENT'});
});

test('hidden retention verifies receipts and projection before removing the last aged binding',async t=>{
 const f=await fixture(t,[],{hiddenTerminal:true});
 const at=new Date(Date.now()-95*86400000).toISOString();
 const {binding}=await hiddenRun(f.directory,{archivedAt:at});
 const receipt=path.join(f.directory,'launch/r.exit.json');
 await atomicJson(receipt,{...binding,exitedAt:at});
 await f.once();
 const state=JSON.parse(await fs.readFile(path.join(f.directory,'bindings.json')));
 assert.equal(state.bindings.t,undefined);
 for(const name of ['managed/terminal-s.json','launch/r.exit.json'])await assert.rejects(fs.access(path.join(f.directory,name)),{code:'ENOENT'});
});

async function rebuiltFixture(t,bytes,seed=async()=>{},{interrupted=false}={}){
 const f=await fixture(t,[],{hiddenTerminal:true});
 const runtime={...JSON.parse(await fs.readFile(f.runtime)),url:'ws://127.0.0.1:31741/ws',claudePath:process.execPath,paseoCli:{program:process.execPath,args:[]}};
 await atomicJson(f.runtime,runtime);
 const stateFile=path.join(f.directory,'bindings.json');
 await seed(f);
 await fs.writeFile(interrupted?stateFile+'.corrupt-abcdef':stateFile,bytes);
 await f.once();
 const [backup]= (await fs.readdir(f.directory)).filter(n=>n.startsWith('bindings.json.corrupt-'));
 assert.deepEqual(await fs.readFile(path.join(f.directory,backup)),bytes);
 return {...f,settings:runtime,backup,stateFile,state:async()=>JSON.parse(await fs.readFile(stateFile))};
}

async function directRequest(f,agentId,method='session/new',sid){
 const {spawn}=await import('node:child_process');
 const {createInterface}=await import('node:readline');
 const {once}=await import('node:events');
 const {directProcessIdentity,directFlag}=await import('../../stage/terminal-chat/direct-mcp.mjs');
 const lease=path.join(f.directory,'coordinator.lock');
 await atomicJson(lease,{...directProcessIdentity(process.pid),token:'fixture',directMcpReady:true});
 const before=await snapshot(f.directory);
 const child=spawn(process.execPath,[path.join(stage,'bridge.mjs'),directFlag],{windowsHide:true,env:{
  ...f.env,TERMINAL_CHAT_LOG_DIR:f.directory,TERMINAL_CHAT_FORMAL_PROVIDER:'1',PASEO_AGENT_ID:agentId,
  PASEO_WORKSPACE_ID:'project',PASEO_AGENT_CWD:f.root
 }});
 const exited=once(child,'close'),lines=createInterface({input:child.stdout});
 let errors='';child.stderr.setEncoding('utf8').on('data',s=>errors+=s);
 const timer=setTimeout(()=>child.kill(),15000);
 try{
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method,params:{cwd:f.root,sessionId:sid,
   mcpServers:[{name:'paseo',type:'http',url:'http://127.0.0.1:31741/mcp/agents?callerAgentId='+agentId,headers:[]}]}})+'\n');
  for await(const line of lines){
   const reply=JSON.parse(line);
   if(reply.id!==1)continue;
   if(reply.error)assert.equal(await snapshot(f.directory),before,'rejection leaves the entire registry intact');
   return reply;
  }
  assert.fail('bridge exited without an ACP reply: '+errors);
 }finally{
  clearTimeout(timer);child.kill();await exited;await fs.unlink(lease);
 }
}

async function startFreshHiddenSession(f,round){
 const {randomUUID}=await import('node:crypto');
 const agentId=randomUUID(),reply=await directRequest(f,agentId);
 assert.match(reply.result?.sessionId??'',/^terminal-[a-f0-9-]+$/,JSON.stringify(reply));
 const sid=reply.result.sessionId,pty='pty-'+round;
 const intent=JSON.parse(await fs.readFile(path.join(f.directory,'intents',sid+'.json')));
 assert.deepEqual([intent.acpSessionId,intent.agentId],[sid,agentId]);
 await fs.access(path.join(f.directory,'recovery-access',sid+'.json'));
 const state=await f.state(),save=()=>atomicJson(f.stateFile,state);
 const agent={id:agentId,provider:'terminal-claude',cwd:f.root,workspaceId:'project',persistence:{sessionId:sid}};
 let creates=0;
 const client={fetchAgent:async({agentId:id})=>({agent:id===agentId?agent:null}),createWorkspace:async()=>({workspace:{id:'background'}}),
  createTerminal:async(...args)=>{assert.equal(args[3].workspaceId,'background');creates++;return {terminal:{id:pty}};},renameTerminal:async()=>({})};
 const owner=new ManagedOwner({directory:f.directory,runtime:f.settings,log(){}});
 try{
  await owner.tick(client,[],state,save);
  assert.equal(creates,1);
  const b=JSON.parse(await fs.readFile(path.join(f.directory,'managed',sid+'.json')));
  await writeRegistration(f.directory,{v:1,terminalId:pty,runId:b.runId,managedAgentId:agentId,managedSessionId:sid,
   workspaceId:'background',sessionId:'claude-'+round,startId:'start-'+round,ended:false});
  await owner.tick(client,[{id:pty,workspaceId:'background'}],state,save);
  const row=(await f.state()).bindings[pty];
  assert.deepEqual([row.managed,row.agentId,row.workspaceId,creates],[true,agentId,'project',1]);
  return {sid,agentId};
 }finally{await owner.drain();}
}

test('rebuilt hidden registry admits a fresh direct ACP open and first owner start on both sides of restart',async t=>{
 const original=Buffer.from('{"v":1,"bindings":{"old-projection":');
 const f=await rebuiltFixture(t,original,async f=>atomicJson(path.join(f.directory,'notifications/past.json'),{agentId:'past'}));
 const manifest=['notifications/past.json'];
 async function invariants(){
  const state=await f.state();
  assert.equal(state.unprovenBindings,true);
  assert.deepEqual(state.preRebuildFiles,manifest);
  const raw=await fs.readFile(f.stateFile);
  assert.ok(raw.includes(Buffer.from('"unprovenBindings":true')));
  assert.ok(raw.includes(Buffer.from('"preRebuildFiles":'+JSON.stringify(manifest))));
  assert.deepEqual(await fs.readFile(path.join(f.directory,f.backup)),original);
 }
 for(const round of [1,2]){
  if(round===2)await f.once();
  await startFreshHiddenSession(f,round);
  await invariants();
 }
 const logs=(await fs.readdir(f.directory)).filter(n=>/^terminal-chat-coordinator-\d+\.ndjson$/.test(n));
 assert.equal(logs.length,2);
 for(const file of logs){
  const events=(await fs.readFile(path.join(f.directory,file),'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.filter(e=>e.event==='bindings-rebuilt').map(e=>e.evidence),[[path.join(f.directory,f.backup)]]);
 }
});

test('empty quarantined table keeps old ordinary intents and access receipts across restart',async t=>{
 const sid='terminal-ordinary-old',agentId='old-agent';
 const filenames=['intents/'+sid+'.json','recovery-access/'+sid+'.json'];
 const original=Buffer.from(JSON.stringify({acpSessionId:sid,agentId,activateRequest:'first'}));
 const f=await rebuiltFixture(t,Buffer.alloc(0),async f=>{
  for(const n of filenames){const file=path.join(f.directory,n);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,original);}
 });
 const first=await f.state();await f.once();
 assert.ok(!(await fs.readFile(f.calls,'utf8')).includes(agentId),'ordinary intent never reaches host fetch');
 for(const n of filenames)assert.deepEqual(await fs.readFile(path.join(f.directory,n)),original);
 await assert.rejects(fs.access(path.join(f.directory,'managed',sid+'.json')),{code:'ENOENT'});
 assert.deepEqual(first.preRebuildFiles,filenames);
 assert.deepEqual(await f.state(),first);
 assert.deepEqual(await fs.readFile(path.join(f.directory,f.backup)),Buffer.alloc(0));
});

test('quarantine bytes deny an old agent new and an old SID first intent',async t=>{
 const agentId='11ab9988-b132-42ba-b550-2a86d3e52c14',sid='terminal-seen-in-bytes';
 const f=await rebuiltFixture(t,Buffer.from('{"truncated":"'+agentId+' '+sid));
 assert.equal((await directRequest(f,agentId)).error?.data?.code,'TYPE');
 const file=path.join(f.directory,'intents',sid+'.json');
 await atomicJson(file,{agentId:'different',acpSessionId:sid,activateRequest:'first'});
 const bytes=await fs.readFile(file);await f.once();
 assert.ok(!(await fs.readFile(f.calls,'utf8')).includes('different'),'quarantined SID never reaches host fetch');
 assert.deepEqual(await fs.readFile(file),bytes);
 await assert.rejects(fs.access(path.join(f.directory,'managed',sid+'.json')),{code:'ENOENT'});
 assert.deepEqual((await f.state()).preRebuildFiles,[]);
});

test('failed reconstruction scan omits the manifest and reports the failed scan only once',async t=>{
 const f=await rebuiltFixture(t,Buffer.alloc(0),async f=>fs.writeFile(path.join(f.directory,'notifications'),'not a directory'));
 assert.equal(Object.hasOwn(await f.state(),'preRebuildFiles'),false);
 const reply=await directRequest(f,'11ab9988-b132-42ba-b550-2a86d3e52c15');
 assert.equal(reply.error?.data?.code,'TYPE');
 const blockedSid='terminal-waiting',intentFile=path.join(f.directory,'intents',blockedSid+'.json');
 await atomicJson(intentFile,{acpSessionId:blockedSid,agentId:'waiting-agent',activateRequest:'first'});
 const owner=new ManagedOwner({directory:f.directory,runtime:f.settings,log(){}});
 let fetched=0;
 try{await owner.tick({fetchAgent:async()=>{fetched++;return {agent:null};}},[],await f.state(),async()=>{});}
 finally{await owner.drain();}
 assert.equal(fetched,0);
 await fs.unlink(path.join(f.directory,'notifications'));await f.once();
 assert.deepEqual((await f.state()).preRebuildFiles,['intents/'+blockedSid+'.json']);
 await startFreshHiddenSession(f,1);
 const events=[];
 for(const file of (await fs.readdir(f.directory)).filter(n=>/^terminal-chat-coordinator-\d+\.ndjson$/.test(n)))
  events.push(...(await fs.readFile(path.join(f.directory,file),'utf8')).trim().split('\n').map(JSON.parse));
 assert.equal(events.filter(e=>e.event==='bindings-rebuild-scan-error').length,1);
});


test('rebuild inventory checks migration paths and raw bytes, skips later files and fails closed on read errors',async t=>{
 const shallow=['runs','managed','delivery','delivery-replay'];
 const deep=['interactions','intents','intents-done','notifications','recovery-access','streaming','launch','attachments',
  'delivery-attachments','takeovers','terminal-writes','interaction-owners','interaction-corrupt'];
 const names=[...shallow.map(d=>d+'/record.json'),...deep.map(d=>d+'/nested/record.bin'),'pty.json'];
 const {captureRebuildFiles,hasRebuildTrace}=await import('../../stage/terminal-chat/registration.mjs');
 const f=await fixture(t,[],{hiddenTerminal:true});
 for(const name of names){
  const file=path.join(f.directory,name);
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,name==='pty.json'?JSON.stringify({v:1,terminalId:'pty',sessionId:'original'}):Buffer.from([0xff,0,1]));
 }
 const backup='bindings.json.corrupt-abcdef';await fs.writeFile(path.join(f.directory,backup),'orphan');
 const files=await captureRebuildFiles(f.directory);
 assert.deepEqual(files,names.sort());
 const probe=(sid,agent,log=()=>{})=>hasRebuildTrace(f.directory,files,{acpSessionId:sid,agentId:agent},log);
 assert.equal(await probe('terminal-new','record'),true,'relative path');
 await fs.appendFile(path.join(f.directory,'notifications/nested/record.bin'),'visible-in-bytes');
 assert.equal(await probe('terminal-new','visible-in-bytes'),true);
 await fs.unlink(path.join(f.directory,'notifications/nested/record.bin'));
 await atomicJson(path.join(f.directory,'intents/terminal-new.json'),{agentId:'fresh-agent'});
 assert.equal(await probe('terminal-new','fresh-agent'),false);
 const file=path.join(f.directory,'pty.json');await fs.unlink(file);await fs.mkdir(file);
 const errors=[];
 assert.equal(await probe('terminal-new','fresh-agent'),false,'first miss survives a later read error');
 const errorProbe=()=>probe('terminal-other','fresh-agent',event=>errors.push(event));
 assert.equal(await errorProbe(),true);
 await fs.rmdir(file);
 assert.equal(await errorProbe(),true,'read error remains a hit after the file disappears');
 assert.equal(await probe('terminal-new','visible-in-bytes'),true,'first hit survives removal of the original bytes');
 assert.deepEqual(errors,['bindings-rebuild-read-error']);
});


test('fresh rebuilt intents without a live matching agent never enter archive or recovery',async t=>{
 const f=await rebuiltFixture(t,Buffer.alloc(0));
 const state=await f.state(),name='terminal-first-archived',agentId='archived-agent';
 const file=path.join(f.directory,'intents',name+'.json');
 await atomicJson(file,{acpSessionId:name,agentId,activateRequest:'first'});
 const bytes=await fs.readFile(file);
 const owner=new ManagedOwner({directory:f.directory,runtime:f.settings,log(){}});
 let agent=null,now=Date.now();
 owner.now=()=>now;
 const client={fetchAgent:async()=>({agent})};
 try{
  for(const archived of [false,false,true]){
   if(archived)agent={id:agentId,provider:'terminal-claude',cwd:f.root,workspaceId:'project',persistence:{sessionId:name},archivedAt:old};
   await owner.tick(client,[],state,async()=>{});
   assert.deepEqual(await fs.readFile(file),bytes);
   await assert.rejects(fs.access(path.join(f.directory,'managed',name+'.json')),{code:'ENOENT'});
   now+=11000;
  }
 }finally{await owner.drain();}
});


test('coordinator renews its lease during reconstruction and only its owner publishes the manifest',async t=>{
 const f=await fixture(t,[],{hiddenTerminal:true}),marker=path.join(f.root,'lease-observation.json');
 const stateFile=path.join(f.directory,'bindings.json'),lock=path.join(f.directory,'coordinator.lock');
 const bytes=Buffer.from('{"bindings":');
 await fs.writeFile(stateFile,bytes);
 await fs.mkdir(path.join(f.directory,'notifications'));
 const preloadFile=path.join(f.root,'slow-scan.mjs');
 await fs.writeFile(preloadFile,`
  import fs from 'node:fs/promises';
  const read=fs.readdir.bind(fs);
  fs.readdir=async function(dir,...args){
   if(dir===${JSON.stringify(path.join(f.directory,'notifications'))}){
    const lock=${JSON.stringify(lock)},before=(await fs.stat(lock)).mtimeMs;
    await new Promise(resolve=>setTimeout(resolve,2400));
    const after=(await fs.stat(lock)).mtimeMs;
    await fs.writeFile(${JSON.stringify(marker)},JSON.stringify({before,after}));
    await fs.writeFile(lock,JSON.stringify({pid:process.pid,token:'replacement'}));
   }
   return read(dir,...args);
  };
 `);
 f.env.NODE_OPTIONS='--import='+pathToFileURL(preloadFile).href;
 const exit=await f.once().then(()=>0,e=>e.code);
 const {before,after}=JSON.parse(await fs.readFile(marker));
 assert.ok(after>before,'lease heartbeat did not run during inventory');
 assert.equal(exit,1);
 assert.equal(JSON.parse(await fs.readFile(lock)).token,'replacement');
 await assert.rejects(fs.access(stateFile),{code:'ENOENT'});
 const [backup]=(await fs.readdir(f.directory)).filter(n=>n.startsWith('bindings.json.corrupt-'));
 assert.deepEqual(await fs.readFile(path.join(f.directory,backup)),bytes);
 await fs.unlink(lock);
 await fs.unlink(marker);
 assert.equal(await f.once().then(()=>0,e=>e.code),1,'retry must recheck its lease');
 const retry=JSON.parse(await fs.readFile(marker));
 assert.ok(retry.after>retry.before,'retry renews its lease during inventory');
 assert.equal(JSON.parse(await fs.readFile(lock)).token,'replacement');
 await assert.rejects(fs.access(stateFile),{code:'ENOENT'});
 await fs.unlink(lock);
 delete f.env.NODE_OPTIONS;
 await f.once();
 assert.deepEqual(JSON.parse(await fs.readFile(stateFile)).preRebuildFiles,[]);
 assert.deepEqual(await fs.readFile(path.join(f.directory,backup)),bytes);
});

test('interrupted rebuild inventories history once, rejects both historical identities and starts a new hidden session',async t=>{
 const historicalSid='terminal-listed-before',agentId='11ab9988-b132-42ba-b550-2a86d3e52c14';
 const bytes=Buffer.from('{"broken":"'+historicalSid+' '+agentId);
 const f=await rebuiltFixture(t,bytes,f=>atomicJson(path.join(f.directory,'notifications/old.json'),{v:1}),{interrupted:true});
 const before=await fs.readFile(f.stateFile);
 assert.deepEqual((await f.state()).preRebuildFiles,['notifications/old.json']);
 assert.ok(before.includes(Buffer.from('"unprovenBindings":true')));
 assert.equal((await directRequest(f,agentId)).error?.data?.code,'TYPE');
 const file=path.join(f.directory,'intents',historicalSid+'.json');
 await atomicJson(file,{acpSessionId:historicalSid,agentId:'different-agent',activateRequest:'first'});
 const intent=await fs.readFile(file);
 await f.once();
 assert.deepEqual(await fs.readFile(f.stateFile),before);
 assert.deepEqual(await fs.readFile(path.join(f.directory,f.backup)),bytes);
 assert.ok(!(await fs.readFile(f.calls,'utf8')).includes('different-agent'));
 assert.deepEqual(await fs.readFile(file),intent);
 await assert.rejects(fs.access(path.join(f.directory,'managed',historicalSid+'.json')),{code:'ENOENT'});
 await startFreshHiddenSession(f,1);
});

test('owner shares first evidence read across repeated ticks for the same SID and agent',async t=>{
 const f=await rebuiltFixture(t,Buffer.from('{'),f=>atomicJson(path.join(f.directory,'notifications/witness.json'),{owner:'someone-else'}));
 const sid='terminal-no-host',agentId='absent-agent',state=await f.state();
 await atomicJson(path.join(f.directory,'intents',sid+'.json'),{acpSessionId:sid,agentId,activateRequest:'first'});
 const counts=new Map([f.backup,'notifications/witness.json'].map(n=>[path.join(f.directory,n),0]));
 const open=fs.open.bind(fs);
 t.mock.method(fs,'open',async(file,...args)=>{
  if(counts.has(file))counts.set(file,counts.get(file)+1);
  return open(file,...args);
 });
 let fetched=0;
 const client={fetchAgent:async()=>{fetched++;return {agent:null};}};
 const owner=new ManagedOwner({directory:f.directory,runtime:f.settings,log(){}});
 try{
  for(let i=0;i<3;i++)await owner.tick(client,[],state,async()=>{});
  assert.equal(fetched,3);
  assert.deepEqual([...counts.values()],[1,1]);
 }finally{await owner.drain();}
});

for(const [name,blocked,row] of legacyCases)test('legacy transaction '+name+' preserves its record and enforces ACP admission',async t=>{
 const f=await fixture(t,[],{hiddenTerminal:true});
 const stateFile=path.join(f.directory,'bindings.json');
 await atomicJson(stateFile,{v:1,bindings:{}});
 const settings={...JSON.parse(await fs.readFile(f.runtime)),url:'ws://127.0.0.1:31741/ws',claudePath:process.execPath,paseoCli:{program:process.execPath,args:[]}};
 await atomicJson(f.runtime,settings);
 const {sid,agentId}=await startFreshHiddenSession({...f,settings,stateFile,state:async()=>JSON.parse(await fs.readFile(stateFile))},'legacy');
 const file=path.join(f.directory,'takeover',sid+'.json');
 const bytes=JSON.stringify(row,(_key,value)=>value===row.key?sid:value===row.source.agentId?agentId:value);
 await atomicJson(file,JSON.parse(bytes));
 const before=await fs.readFile(file);
 const reply=await directRequest(f,agentId,'session/load',sid);
 if(blocked)assert.equal(reply.error?.data?.code,'TYPE');
 else assert.ok(reply.result,JSON.stringify(reply));
 assert.deepEqual(await fs.readFile(file),before);
});

test('legacy admission recognizes the full historical SID key space',async t=>{
 const f=await fixture(t,[],{hiddenTerminal:true}),sid='terminal-'+'a'.repeat(130);
 const row={...legacyCases[0][2],key:sid};
 await atomicJson(path.join(f.directory,'takeover',sid+'.json'),row);
 const {legacyOperationBlocks}=await import('../../stage/terminal-chat/managed-run.mjs');
 assert.equal(legacyOperationBlocks(f.directory,sid),true);
});

test('running hook identity requires matching agent, SID, run, PTY and terminal workspace',async t=>{
 const f=await fixture(t,[],{hiddenTerminal:true});
 const run=await projectRun(f.directory,{hiddenTerminal:true});
 t.after(()=>run.owner.drain());
 const reg=JSON.parse(await fs.readFile(path.join(f.directory,run.env.PASEO_TERMINAL_ID+'.json')));
 const {currentManagedRun}=await import('../../stage/terminal-chat/managed-run.mjs');
 assert.equal(currentManagedRun(f.directory,reg),true);
 for(const [key,value] of Object.entries({managedAgentId:'foreign',runId:'old-run',terminalId:'other-pty',workspaceId:'project'})){
  await t.test(key,()=>assert.equal(currentManagedRun(f.directory,{...reg,[key]:value}),false));
 }
 await t.test('binding acpSessionId at the same path',async()=>{
  const b=JSON.parse(await fs.readFile(run.file));
  await atomicJson(run.file,{...b,acpSessionId:'terminal-foreign'});
  assert.equal(currentManagedRun(f.directory,reg),false);
 });
});

test('starting owner accepts only the matching hook while its PTY assignment is pending',async t=>{
 const f=await fixture(t,[],{hiddenTerminal:true}),sid='terminal-early-hook';
 const {currentManagedRun}=await import('../../stage/terminal-chat/managed-run.mjs');
 const run=await projectRun(f.directory,{hiddenTerminal:true,sid,onCreate:async terminalId=>{
  const b=JSON.parse(await fs.readFile(path.join(f.directory,'managed',sid+'.json')));
  assert.equal(b.state,'starting');assert.equal(b.terminalId,null);
  const reg={terminalId,managedAgentId:b.agentId,managedSessionId:sid,runId:b.runId,workspaceId:b.terminalWorkspaceId,cwd:b.cwd};
  assert.equal(currentManagedRun(f.directory,reg),false);
  assert.equal(currentManagedRun(f.directory,reg,{staged:true}),true);
  assert.equal(currentManagedRun(f.directory,{...reg,workspaceId:b.workspaceId},{staged:true}),false);
 }});
 t.after(()=>run.owner.drain());
 assert.equal(JSON.parse(await fs.readFile(run.file)).state,'running');
});

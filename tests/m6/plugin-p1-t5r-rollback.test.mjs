import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import test from 'node:test';
import {preflight,preview,rollback,tree} from '../../deploy/engine.mjs';
import {sha} from '../../deploy/platform.mjs';
import {fixture,options} from '../../deploy/test-support.mjs';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {directProcessIdentity} from '../../stage/terminal-chat/direct-mcp.mjs';

const encode=value=>JSON.stringify(value,null,2)+'\n';
const nodePath=fs.realpathSync(process.execPath);
const at='2026-11-11T00:00:00.000Z';
const payload=id=>({version:1,data:{sessionId:'terminal-'+id}});
function put(file,value){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,typeof value==='string'?value:encode(value));
}
async function setup(t,{unverified=false}={}){
  const s=fixture(t);
  s.nodePath=nodePath;
  s.claudePath=nodePath;
  assert.equal((await preflight(s,options)).ok,true);
  const reviewed=await preview(s,options);
  const journal=path.join(s.evidence,'transaction.json');
  const registry=name=>path.join(s.registry,name);
  const agent=id=>path.join(s.home,'.paseo','agents','workspace','agent-'+id+'.json');
  const privateFile=name=>path.join(s.privateRoot,name);
  const ledger=registry('bindings.json');
  const add=(id,archived)=>{
    const sid='terminal-'+id, agentId='agent-'+id, terminalId=id==='independent'?id:'pty-'+id, runId='run-'+id;
    const sessionId=id==='a'?'00000000-0000-4000-8000-000000000001':'00000000-0000-4000-8000-000000000002';
    const reg={v:1,terminalId,runId,sessionId,managedAgentId:agentId,managedSessionId:sid,
      cwd:s.home,transcriptPath:path.join(s.home,'synthetic.jsonl'),startId:'start-'+id,workspaceId:'workspace',
      ended:true};
    put(registry(terminalId+'.json'),reg);
    put(registry('runs/'+runId+'.json'),reg);
    put(registry('managed/'+sid+'.json'),{v:1,agentId,acpSessionId:sid,terminalId,runId,claudeSessionId:sessionId,
      state:archived?'archived':'stopped',startedAt:at,workspaceId:'workspace',epoch:1});
    put(agent(id),{id:agentId,provider:'terminal-claude',cwd:s.home,createdAt:at,updatedAt:at,
      persistence:{provider:'terminal-claude',sessionId:archived?sid:'plugin:'+JSON.stringify(payload(id)),
        metadata:{retained:[1,2],...(archived?{}:{pluginProviderPersistence:payload(id)})}},unrelated:{title:'kept'}});
  };
  add('a',true);
  if(!unverified)add('independent',true);
  const owner=unverified?'':'"managed":true,"agentId":"agent-independent","acpSessionId":"terminal-independent","runId":"run-independent",';
  const ledgerBytes='{\r\n  "v":1, "history" : [{"terminalId":"older","archived":true}],\r\n'+
    '  "bindings" : { "pty-a" : {"agentId":"agent-a","acpSessionId":"terminal-a","runId":"run-a","managed":true,"archived":true}, '+
    '"independent" : {'+owner+'"archived":true,"unicode":"\\u0061","number":1e+2}  },\r\n  "unowned" : [ 1,2 ]\r\n}\r\n';
  put(ledger,ledgerBytes);
  const originalRegistry=tree(s.registry);
  for(const [name,digest] of Object.entries(originalRegistry)){
    const object=path.join(s.backup,'objects',digest+'.bin');
    if(!fs.existsSync(object))put(object,fs.readFileSync(registry(name),'utf8'));
  }
  put(journal,{version:1,phase:'apply',status:'applied',transactionId:'e59e51df-6a25-4518-b3dd-da84f65645ca',
    specHash:sha(encode(s)),reviewHash:reviewed.reviewHash,maintenanceIdentity:reviewed.maintenanceIdentity,
    ops:[],originalInstall:tree(s.install),originalRegistry});
  add('b',false);
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  return {s,journal,registry,agent,privateFile,ledger,ledgerBytes,read,preview:()=>rollback(s,options),
    apply:review=>rollback(s,{...options,apply:true,reviewHash:review.reviewHash})};
}

function verifyReaders(f){
  for(const id of ['a','b']){
    const row=f.read(f.agent(id)), sid='terminal-'+id;
    assert.equal(row.id,'agent-'+id);
    assert.equal(row.provider,'terminal-claude');
    assert.equal(row.persistence.provider,row.provider);
    assert.equal(row.persistence.sessionId,sid);
    assert.equal(row.persistence.nativeHandle,sid);
    assert.equal(terminalSessionId(row.persistence),sid);
    assert.equal(f.read(f.ledger).bindings['pty-'+id].agentId,row.id);
    assert.deepEqual(row.persistence.metadata,{retained:[1,2],pluginProviderPersistence:payload(id)});
  }
}

test('rollback retains both sessions and unrelated bytes, then repeats without a write',async t=>{
  const f=await setup(t);
  const before=tree(f.s.registry), beforeAgents=tree(path.join(f.s.home,'.paseo','agents'));
  const draft=await f.preview();
  assert.deepEqual(tree(f.s.registry),before);
  assert.deepEqual(tree(path.join(f.s.home,'.paseo','agents')),beforeAgents);
  assert.equal((await f.apply(draft)).ok,true);
  verifyReaders(f);
  const ledgerAfter=fs.readFileSync(f.ledger,'utf8');
  assert.equal(ledgerAfter.replace(/,"pty-b":\{[^}]*\}/,''),f.ledgerBytes);
  const after=tree(f.s.registry);
  for(const key of Object.keys(before).filter(key=>key!=='bindings.json'))assert.equal(after[key],before[key]);
  assert.deepEqual(Object.keys(after),Object.keys(before));
  const agents=tree(path.join(f.s.home,'.paseo','agents')), tx=fs.readFileSync(f.journal);
  assert.equal((await f.preview()).alreadyRolledBack,true);
  assert.deepEqual(tree(f.s.registry),after);
  assert.deepEqual(tree(path.join(f.s.home,'.paseo','agents')),agents);
  assert.deepEqual(fs.readFileSync(f.journal),tx);
});

test('rollback blocks an unverified archived binding and preserves its original bytes',async t=>{
  const f=await setup(t,{unverified:true});
  const before=tree(f.s.registry),journal=fs.readFileSync(f.journal);
  await assert.rejects(f.preview(),{code:'ROLLBACK_GATE_BLOCKED'});
  assert.deepEqual(tree(f.s.registry),before);
  assert.equal(fs.readFileSync(f.ledger,'utf8'),f.ledgerBytes);
  assert.deepEqual(fs.readFileSync(f.journal),journal);
});

test('unconfirmed direct launch blocks rollback with its receipts unchanged',async t=>{
  const f=await setup(t);
  const started=f.privateFile('launch/run-b.started.json'), exit=f.privateFile('launch/run-b.exit.json');
  put(started,{runId:'run-b',agentId:'agent-b',pid:12345,createdAt:'134123456789000000',terminalId:'pty-b'});
  put(exit,{runId:'run-b',agentId:'agent-b',pid:12346,code:0,exitedAt:at});
  const before=tree(f.s.privateRoot), journal=fs.readFileSync(f.journal), settings=fs.readFileSync(f.s.settings);
  await assert.rejects(f.preview(),{code:'UNRESOLVED_DIRECT_LAUNCH'});
  assert.deepEqual(tree(f.s.privateRoot),before);
  assert.deepEqual(fs.readFileSync(f.journal),journal);
  assert.deepEqual(fs.readFileSync(f.s.settings),settings);
});

test('confirmed receipt stays byte-identical and MCP keys stay outside the projection',async t=>{
  const f=await setup(t);
  const secret='SYNTHETIC-KEY-MUST-NOT-APPEAR';
  put(f.privateFile('mcp/synthetic.key'),secret);
  put(f.privateFile('launch/run-b.started.json'),{runId:'run-b',agentId:'agent-b',pid:12345,createdAt:'134123456789000000',terminalId:'pty-b'});
  put(f.privateFile('launch/run-b.exit.json'),{runId:'run-b',agentId:'agent-b',pid:12345,code:0,exitedAt:at});
  const before=tree(f.s.privateRoot);
  await f.apply(await f.preview());
  verifyReaders(f);
  assert.deepEqual(tree(f.s.privateRoot),before);
  for(const root of [f.s.registry,f.s.backup,f.s.evidence,f.s.home])for(const name of Object.keys(tree(root))){
    const value=fs.readFileSync(path.join(root,name));
    assert.equal(value.includes(secret),false);
    assert.equal(name.includes('synthetic.key'),false);
  }
});

test('a verified managed run can seed a missing legacy bindings ledger',async t=>{
  const f=await setup(t,{unverified:true});
  fs.unlinkSync(f.ledger);
  await f.apply(await f.preview());
  verifyReaders(f);
  assert.deepEqual(Object.keys(f.read(f.ledger).bindings),['pty-a','pty-b']);
});

test('the actual launcher registry receipt blocks until a matching exit is present',async t=>{
  const f=await setup(t);
  const started=f.registry('launch/run-b.started.json');
  const identity=currentIdentity();
  put(started,{...identity,runId:'run-b',agentId:'agent-b',terminalId:'pty-b'});
  const raw=fs.readFileSync(started);
  await assert.rejects(f.preview(),{code:'UNRESOLVED_DIRECT_LAUNCH'});
  const exit=f.registry('launch/run-b.exit.json');
  put(exit,{runId:'run-b',agentId:'agent-b',pid:identity.pid,code:0,exitedAt:new Date().toISOString()});
  const exitRaw=fs.readFileSync(exit);
  await f.apply(await f.preview());
  verifyReaders(f);
  assert.deepEqual(fs.readFileSync(started),raw);
  assert.deepEqual(fs.readFileSync(exit),exitRaw);
});

for(const exited of [true,false])test('identityPending '+(exited?'accepts a matching exit without rewriting receipts':'without exit remains unresolved'),async t=>{
  const f=await setup(t), started=f.registry('launch/run-b.started.json'), exit=f.registry('launch/run-b.exit.json');
  const run={runId:'run-b',agentId:'agent-b',pid:12345};
  put(started,{...run,terminalId:'pty-b',launcherPid:12344,identityPending:true});
  const original=fs.readFileSync(started);
  if(exited){
    put(exit,{...run,code:0,exitedAt:at});
    const originalExit=fs.readFileSync(exit);
    assert.equal((await f.apply(await f.preview())).ok,true);
    assert.deepEqual(fs.readFileSync(exit),originalExit);
  }else{
    await assert.rejects(f.preview(),{code:'UNRESOLVED_DIRECT_LAUNCH',diagnostic:'DIRECT_MCP_PROCESS_IDENTITY_PENDING'});
    assert.equal(fs.existsSync(exit),false);
  }
  assert.deepEqual(fs.readFileSync(started),original);
});

for(const [identity,fields] of [
  ['pending',{identityPending:true}],
  ['timed',{createdAt:'134123456789000000'}]
]){
  for(const [label,exitFields,accepted] of [
    ['missing',{},false],['string',{code:'0'},false],['fractional',{code:1.5},false],
    ['signal',{code:null},true],['zero',{code:0},true],['nonzero',{code:17},true]
  ])test('exit code for '+identity+' identity: '+label,async t=>{
    const f=await setup(t), started=f.registry('launch/run-b.started.json'), exit=f.registry('launch/run-b.exit.json');
    const run={runId:'run-b',agentId:'agent-b',pid:12345};
    put(started,{...run,terminalId:'pty-b',launcherPid:12344,...fields});
    put(exit,{...run,exitedAt:at,...exitFields});
    const startedRaw=fs.readFileSync(started), exitRaw=fs.readFileSync(exit);
    if(accepted){
      assert.equal((await f.apply(await f.preview())).ok,true);
    }else{
      await assert.rejects(f.preview(),{code:'UNRESOLVED_DIRECT_LAUNCH',diagnostic:'DIRECT_MCP_EXIT_CODE_INVALID'});
    }
    assert.deepEqual(fs.readFileSync(started),startedRaw);
    assert.deepEqual(fs.readFileSync(exit),exitRaw);
  });
}

function currentIdentity(pid=process.pid){
  const identity=directProcessIdentity(pid);
  assert.ok(identity);
  return {pid,createdAt:identity.createdAt};
}

for(const reused of [false,true])test('missing exit for a '+(reused?'reused PID':'finished process')+' is settled and journaled',async t=>{
  const f=await setup(t);
  let identity;
  if(reused){
    const live=currentIdentity();
    identity={...live,createdAt:String(BigInt(live.createdAt)-10000n)};
  }else{
    const child=spawn(nodePath,['-e','process.stdin.resume()'],{windowsHide:true,stdio:['pipe','ignore','ignore']});
    t.after(()=>child.stdin.end());
    const done=once(child,'exit');
    await once(child,'spawn');
    identity=currentIdentity(child.pid);
    child.stdin.end();
    assert.deepEqual(await done,[0,null]);
  }
  const file=f.registry('launch/run-b.started.json');
  put(file,{...identity,runId:'run-b',agentId:'agent-b',terminalId:'pty-b'});
  const raw=fs.readFileSync(file), proof=[{receipt:'registry/run-b.started.json',...identity,reason:'process-identity-gone'}];
  const draft=await f.preview();
  assert.deepEqual(draft.projection.processExits,proof);
  const done=await f.apply(draft);
  assert.deepEqual(done.processExits,proof);
  assert.deepEqual(f.read(f.journal).rollbackProjection.processExits,proof);
  assert.deepEqual(fs.readFileSync(file),raw);
  assert.equal(fs.existsSync(f.registry('launch/run-b.exit.json')),false);
});

for(const missing of [false,true])test('missing exit stays unresolved for '+(missing?'incomplete process identity':'the live process identity'),async t=>{
  const f=await setup(t), identity=currentIdentity();
  put(f.registry('launch/run-b.started.json'),{
    ...identity,createdAt:missing?undefined:identity.createdAt,runId:'run-b',agentId:'agent-b',terminalId:'pty-b'
  });
  const expected={code:'UNRESOLVED_DIRECT_LAUNCH',diagnostic:missing?'DIRECT_MCP_PROCESS_IDENTITY_INVALID':'DIRECT_MCP_PROCESS_STILL_ALIVE'};
  const before=tree(f.s.registry),journal=fs.readFileSync(f.journal),settings=fs.readFileSync(f.s.settings);
  await assert.rejects(f.preview(),expected);
  assert.deepEqual(tree(f.s.registry),before);
  assert.deepEqual(fs.readFileSync(f.journal),journal);
  assert.deepEqual(fs.readFileSync(f.s.settings),settings);
});

test('a general deployment journal operation cannot target a host agent record',async t=>{
  const f=await setup(t), tx=f.read(f.journal), file=f.agent('a'), raw=fs.readFileSync(file,'utf8'), hash=sha(raw);
  put(path.join(f.s.backup,'objects',hash+'.bin'),raw);
  tx.ops.push({label:'code',file,before:hash,after:hash,status:'applied'});
  put(f.journal,tx);
  await assert.rejects(f.preview(),{code:'ROLLBACK_OPERATION_OUTSIDE_SCOPE'});
  assert.equal(fs.readFileSync(file,'utf8'),raw);
});

for(const conflict of ['bare','encoded','nativeHandle','duplicateHistory','registration'])test('rejects conflicting '+conflict,async t=>{
  const f=await setup(t), b=f.read(f.agent('b'));
  if(conflict==='bare')b.persistence.sessionId='terminal-x';
  if(conflict==='encoded')b.persistence.sessionId='plugin:'+JSON.stringify(payload('x'));
  if(conflict==='nativeHandle')b.persistence.nativeHandle='terminal-x';
  if(conflict==='duplicateHistory'){
    const ledger=f.read(f.ledger);
    ledger.history.push({...ledger.bindings['pty-a'],terminalId:'pty-a'});
    put(f.ledger,ledger);
  }
  if(conflict==='registration'){
    const file=f.registry('runs/run-b.json');
    put(file,{...f.read(file),sessionId:'00000000-0000-4000-8000-000000000003'});
  }
  put(f.agent('b'),b);
  const before=tree(f.s.registry);
  await assert.rejects(f.preview(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
  assert.deepEqual(tree(f.s.registry),before);
});

test('interrupted projection reconciles a write that landed before the journal update',async t=>{
  const f=await setup(t), draft=await f.preview(), rename=fs.renameSync;
  const settings=fs.readFileSync(f.s.settings);
  let injected=false;
  t.mock.method(fs,'renameSync',(from,to)=>{
    rename(from,to);
    if(!injected&&to===f.agent('a')){
      injected=true;
      throw Error('SYNTHETIC_PROJECTION_INTERRUPTION');
    }
  });
  await assert.rejects(f.apply(draft),/SYNTHETIC_PROJECTION_INTERRUPTION/);
  assert.equal(injected,true);
  assert.equal(f.read(f.journal).status,'interrupted');
  assert.equal(Object.values(f.read(f.s.settings).hooks).flatMap(g=>g.flatMap(row=>row.hooks)).length,0);
  const landed=fs.readFileSync(f.agent('a'));
  await f.apply(await f.preview());
  verifyReaders(f);
  assert.deepEqual(fs.readFileSync(f.agent('a')),landed);
  assert.deepEqual(fs.readFileSync(f.s.settings),settings);
  assert.equal(f.read(f.journal).status,'rolledBack');
});

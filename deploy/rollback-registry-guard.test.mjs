import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {encode, preview, tree} from './engine.mjs';
import {classifyProcesses,sha} from './platform.mjs';
import {copyDeployWithRegistry, fixture, options, reviewedHostOptions} from './test-support.mjs';
import {onlineProductChanges} from './rollback-product-paths.mjs';
import {directProcessIdentity} from '../stage/terminal-chat/direct-mcp.mjs';

const guard=path.join(import.meta.dirname,'rollback-registry-guard.mjs');
const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
function setup(t,{reviewed=false}={}){
  const spec=fixture(t), cycle=spec.rehearsalRoot;
  if(!reviewed)spec.paseoInstallRoot=path.join(cycle,'paseo-test');
  spec.claudePath=path.join(cycle,'claude-test.exe');
  const tool=reviewed?path.join(copyDeployWithRegistry(cycle,reviewedHostOptions(spec).registryDir),path.basename(guard)):guard;
  fs.mkdirSync(spec.evidence,{recursive:true});
  const specFile=path.join(cycle,'spec.json'),names=path.join(cycle,'names.json');
  write(specFile,spec);
  write(names,[]);
  const runtime=path.join(spec.registry,'terminal-chat-runtime.json');
  fs.writeFileSync(runtime,'before');
  const b=tree(spec.registry);
  write(path.join(spec.evidence,'paused-baseline.json'),{
    version:1,fingerprint:sha(JSON.stringify(spec)),snapshot:{registry:b}
  });
  const call=mode=>{
    const result=spawnSync(process.execPath,[tool,mode,'--rehearsal','--spec',specFile,'--names',names],{
      windowsHide:true,encoding:'utf8',timeout:mode==='rollback'?60000:12000,env:{...process.env,NODE_OPTIONS:''}
    });
    assert.equal(result.error,undefined);
    assert.ok(result.stdout.trim(),result.stderr);
    return {status:result.status,...JSON.parse(result.stdout)};
  };
  return {call,spec,b,runtime};
}

test('pre-apply registry baseline refuses unjournaled differences from the paused baseline',t=>{
  const {call,spec}=setup(t);
  const late=path.join(spec.registry,'late.json');
  fs.writeFileSync(late,'new outside the cycle');
  const result=call('save');
  assert.equal(result.status,72);
  assert.deepEqual(result.differences,[{
    path:'late.json',change:'added',expectedSha256:null,currentSha256:sha('new outside the cycle')
  }]);
  assert.equal(fs.existsSync(path.join(spec.evidence,'pre-apply-registry.json')),false);
  assert.equal(fs.readFileSync(late,'utf8'),'new outside the cycle');
});

test('rollback gate requires an exact journal SHA even for a path owned by deploy',t=>{
  const {call,spec,b,runtime}=setup(t);
  assert.equal(call('save').status,0);
  const transactionId=randomUUID();
  write(path.join(spec.evidence,'transaction.json'),{
    version:1,phase:'apply',status:'interrupted',transactionId,
    specHash:sha(JSON.stringify(spec,null,2)+'\n'),originalRegistry:b,
    ops:[{file:runtime,before:sha('before'),after:sha('owned replacement'),status:'prepared'}]
  });
  for(const input of ['before','owned replacement']){
    fs.writeFileSync(runtime,input);
    assert.equal(call('check').status,0);
  }
  fs.writeFileSync(runtime,'outside replacement');
  const result=call('check');
  assert.equal(result.status,72);
  assert.equal(result.transactionId,transactionId);
  assert.deepEqual(result.differences,[{
    path:'terminal-chat-runtime.json',change:'modified',
    expectedSha256:sha('before'),currentSha256:sha('outside replacement')
  }]);
  assert.equal(fs.readFileSync(runtime,'utf8'),'outside replacement');
});

test('online baseline admits a product intent move but blocks an unrelated path',t=>{
  const {call,spec}=setup(t);
  const intent='intents/terminal-test.json',done='intents-done/terminal-test.json';
  const active=path.join(spec.registry,intent),archived=path.join(spec.registry,done);
  fs.mkdirSync(path.dirname(active),{recursive:true});
  fs.mkdirSync(path.dirname(archived),{recursive:true});
  write(active,{acpSessionId:'terminal-test',agentId:'agent-test',cwd:spec.home,pendingOptions:{}});
  const archivedBytes=fs.readFileSync(active);
  const files=tree(spec.registry),transactionId=randomUUID();
  write(path.join(spec.evidence,'paused-baseline.json'),{
    version:1,fingerprint:sha(JSON.stringify(spec)),snapshot:{registry:files}
  });
  assert.equal(call('save').status,0);
  write(path.join(spec.evidence,'transaction.json'),{
    version:1,phase:'apply',status:'applied',transactionId,specHash:sha(JSON.stringify(spec,null,2)+'\n'),
    originalRegistry:files,appliedRegistry:files,ops:[]
  });
  fs.mkdirSync(path.join(spec.backup,'objects'),{recursive:true});
  fs.writeFileSync(path.join(spec.backup,'objects',sha(archivedBytes)+'.bin'),archivedBytes);
  write(path.join(spec.evidence,'verify.json'),{ok:true,onlineVerified:false});
  assert.equal(call('save-online').status,0);
  fs.renameSync(active,archived);
  assert.equal(call('check').status,0);
  const managed=path.join(spec.registry,'managed');
  fs.mkdirSync(managed);
  const note='managed/other-project-notes.txt';
  const wrong='managed/terminal-'+randomUUID()+'.json';
  const wrongIdentity=Buffer.from(JSON.stringify({v:1,acpSessionId:'terminal-'+randomUUID(),agentId:randomUUID(),state:'archived',epoch:1}));
  const foreign=Buffer.from('unrelated project notes');
  fs.writeFileSync(path.join(spec.registry,note),foreign);
  fs.writeFileSync(path.join(spec.registry,wrong),wrongIdentity);
  assert.deepEqual(call('check').differences,[[note,foreign],[wrong,wrongIdentity]].map(([path,bytes])=>({
    path,change:'added',expectedSha256:null,currentSha256:sha(bytes)
  })));
});

test('strict rollback inventory recognizes a standalone Paseo daemon by its script path',t=>{
  const {spec}=setup(t);
  const node=spec.nodePath, daemon=path.join(spec.paseoInstallRoot,'resources','daemon','index.js');
  const row={pid:2147483,exe:node,command:'"'+node+'" "'+daemon+'"'};
  assert.deepEqual(classifyProcesses([row],spec),[]);
  assert.equal(classifyProcesses([row],spec,{includePaseoCommand:true})[0]?.kind,'daemon-app-plugin');
});

test('strict process classification fails closed for relative, bare and unresolved writer scripts',t=>{
  const {spec}=setup(t), node=spec.nodePath;
  const owned=path.join(spec.install,'bridge.mjs');
  const elsewhere=path.join(spec.home,'bridge.mjs');
  fs.writeFileSync(elsewhere,'// different installed location');
  const strict={includePaseoCommand:true,unresolvedProductWriters:true};
  function classify(script,extra=''){
    const input={pid:2147483,exe:node,command:'"'+node+'" "'+script+'" '+extra};
    return classifyProcesses([input],spec,strict)[0]?.kind;
  }
  for(const script of ['.\\bridge.mjs','bridge.mjs','hook/register.mjs','managed-bridge.mjs',
    'managed-launcher.mjs','paseo-runner.mjs',path.join(spec.home,'missing','bridge.mjs')]){
    assert.equal(classify(script),'unexpected-owned-process',script);
  }
  assert.equal(classify(owned),'bridge-launcher-claude');
  assert.equal(classify(elsewhere),undefined);
  assert.equal(classify(elsewhere,'--registry "'+spec.registry+'"'),'unexpected-owned-process');
});

test('product-path validation authenticates both sides and accepts title and exit record formats',t=>{
  const {spec}=setup(t), agent='agent-test', session='terminal-test';
  const title='titles/'+agent+'.json', terminal='managed/'+session+'.json', exit='launch/run-test.exit.json';
  const before={[terminal]:{v:1,acpSessionId:'terminal-someone-else',agentId:agent,state:'archived',epoch:0}};
  const after={
    [terminal]:{v:1,acpSessionId:session,agentId:agent,state:'archived',epoch:0},
    [title]:{defaultTitle:null,lastAuto:'published title'},
    'launch/run-test.json':{runId:'run-test',agentId:agent,acpSessionId:session,registry:spec.registry,program:spec.claudePath,args:[]},
    [exit]:{runId:'run-test',agentId:agent,code:null,error:'isolated startup failure'}
  };
  const bytes=source=>new Map(Object.entries(source).map(([name,row])=>[name,Buffer.from(JSON.stringify(row))]));
  const hashes=map=>Object.fromEntries([...map].map(([name,data])=>[name,sha(data)]));
  const a=bytes(before), b=bytes(after), x=hashes(a), y=hashes(b);
  const check=onlineProductChanges(spec,x,y,name=>a.get(name),name=>b.get(name));
  assert.equal(check(terminal,x[terminal],y[terminal]),false);
  assert.equal(check(title,null,y[title]),true);
  assert.equal(check(exit,null,y[exit]),true);
});

async function launchFixture(t,{interrupted=false}={}){
  const {call,spec,runtime}=setup(t,{reviewed:true});
  write(path.join(spec.evidence,'preflight.json'),{ok:true,specHash:sha(encode(spec)),namesHash:sha(encode([])),recordHash:'a'.repeat(64),processes:[]});
  const reviewed=await preview(spec,options);
  write(runtime,{});
  if(interrupted)write(spec.settings,{hooks:{}});
  const files=tree(spec.registry);
  const txFile=path.join(spec.evidence,'transaction.json');
  write(path.join(spec.evidence,'paused-baseline.json'),{
    version:1,fingerprint:sha(JSON.stringify(spec)),snapshot:{registry:files}
  });
  assert.equal(call('save').status,0);
  const tx={
    version:1,phase:'apply',status:'applied',transactionId:randomUUID(),specHash:sha(JSON.stringify(spec,null,2)+'\n'),
    reviewHash:reviewed.reviewHash,maintenanceIdentity:reviewed.maintenanceIdentity,
    originalRegistry:files,appliedRegistry:files,originalInstall:tree(spec.install),ops:[]
  };
  write(txFile,tx);
  write(path.join(spec.evidence,'verify.json'),{ok:true,onlineVerified:false});
  assert.equal(call('save-online').status,0);
  if(interrupted)write(txFile,{...tx,status:'interrupted',rollbackStarted:true});
  const put=(name,value)=>{
    const file=path.join(spec.registry,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,Buffer.from(JSON.stringify(value)+'\r\n'));
    return file;
  };
  const runId='run-test',agentId='agent-test',startName='launch/'+runId+'.started.json',exitName='launch/'+runId+'.exit.json';
  const start={runId,agentId,pid:12345,createdAt:'134123456789000000',terminalId:'terminal-test',future:{identity:true}};
  const exit={runId,agentId,pid:start.pid,code:0,exitedAt:'2026-11-19T00:00:00.000Z',future:{reaped:true}};
  put('launch/'+runId+'.json',{runId,agentId,acpSessionId:'terminal-test',registry:spec.registry,program:spec.claudePath,args:[],directMcp:{}});
  const startedFile=put(startName,start);
  const readTx=()=>JSON.parse(fs.readFileSync(txFile,'utf8'));
  return {call,spec,put,startName,exitName,start,exit,startedFile,readTx};
}

test('known pending launch reaches the engine and leaves maintenance and its receipt intact',async t=>{
  const f=await launchFixture(t,{interrupted:true});
  const identity=directProcessIdentity(process.pid);
  assert.ok(identity);
  f.put(f.startName,{...f.start,pid:identity.pid,createdAt:identity.createdAt});
  const before=tree(f.spec.registry), settings=fs.readFileSync(f.spec.settings);
  assert.equal(f.call('check').status,0);
  const result=f.call('rollback');
  assert.equal(result.status,72);
  assert.equal(result.code,'UNRESOLVED_DIRECT_LAUNCH');
  assert.equal(result.diagnostic,'DIRECT_MCP_PROCESS_STILL_ALIVE');
  assert.equal(f.readTx().status,'interrupted');
  assert.deepEqual(tree(f.spec.registry),before);
  assert.deepEqual(fs.readFileSync(f.spec.settings),settings);
});

for(const [name,code] of [['missing',undefined],['invalid','0']]){
  test('exit receipt with '+name+' code is unexplained registry drift',async t=>{
    const f=await launchFixture(t);
    const file=f.put(f.exitName,{...f.exit,code});
    const result=f.call('check');
    assert.equal(result.code,'UNEXPLAINED_REGISTRY_DIFFERENCE');
    assert.deepEqual(result.differences,[{
      path:f.exitName,change:'added',expectedSha256:null,currentSha256:sha(fs.readFileSync(file))
    }]);
  });
}

test('known exited launch rolls back and preserves both receipts byte for byte',async t=>{
  const f=await launchFixture(t);
  const exitFile=f.put(f.exitName,f.exit);
  const startedBytes=fs.readFileSync(f.startedFile),exitBytes=fs.readFileSync(exitFile);
  const result=f.call('rollback');
  assert.equal(result.status,0);
  assert.equal(result.ok,true);
  assert.equal(f.readTx().status,'rolledBack');
  assert.deepEqual(fs.readFileSync(f.startedFile),startedBytes);
  assert.deepEqual(fs.readFileSync(exitFile),exitBytes);
});

test('receipt filename, its run, and the launch job agent must agree',async t=>{
  const f=await launchFixture(t);
  const wrongExit=f.put(f.exitName,{...f.exit,agentId:'different-agent',code:0});
  const forged=f.call('check');
  assert.equal(forged.code,'UNEXPLAINED_REGISTRY_DIFFERENCE');
  assert.deepEqual(forged.differences.map(row=>row.path),[f.exitName]);
  assert.equal(forged.differences[0].currentSha256,sha(fs.readFileSync(wrongExit)));
  f.put(f.exitName,f.exit);
  f.put(f.startName,{...f.start,runId:'different-run'});
  const result=f.call('rollback');
  assert.equal(result.code,'UNEXPLAINED_REGISTRY_DIFFERENCE');
  assert.deepEqual(result.differences.map(row=>row.path),[f.startName]);
  assert.equal(f.readTx().status,'applied');
});

test('a recognized receipt does not admit an unknown file in its directory',async t=>{
  const f=await launchFixture(t);
  const name='launch/run-test.telemetry.json';
  const file=f.put(name,{...f.start});
  const result=f.call('rollback');
  assert.equal(result.code,'UNEXPLAINED_REGISTRY_DIFFERENCE');
  assert.deepEqual(result.differences,[{path:name,change:'added',expectedSha256:null,currentSha256:sha(fs.readFileSync(file))}]);
  assert.equal(f.readTx().status,'applied');
});

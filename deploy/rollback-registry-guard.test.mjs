import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {tree} from './engine.mjs';
import {classifyProcesses,sha} from './platform.mjs';
import {fixture} from './test-support.mjs';
import {onlineProductChanges} from './rollback-product-paths.mjs';

const guard=path.join(import.meta.dirname,'rollback-registry-guard.mjs');
const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
function setup(t){
  const spec=fixture(t), cycle=spec.rehearsalRoot;
  spec.paseoInstallRoot=path.join(cycle,'paseo-test');
  spec.claudePath=path.join(cycle,'claude-test.exe');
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
    const result=spawnSync(process.execPath,[guard,mode,'--rehearsal','--spec',specFile,'--names',names],{
      windowsHide:true,encoding:'utf8',timeout:12000,env:{...process.env,NODE_OPTIONS:''}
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

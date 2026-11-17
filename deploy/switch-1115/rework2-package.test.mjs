import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import test from 'node:test';

const pack=process.env.R5_SWITCH_PACKAGE;
const release=process.env.R5_RELEASE_TOOL;
const readTool=name=>import(pathToFileURL(path.join(release,'deploy',name)).href);
const {tree,reviewedCliFor}=await readTool('engine.mjs');
const {sha}=await readTool('platform.mjs');
const {fixture,options}=await readTool('test-support.mjs');
const head=spawnSync('git',['-C',release,'rev-parse','HEAD'],{encoding:'utf8'});
assert.equal(head.status,0,head.stderr);
const commit=head.stdout.trim();
const sid='terminal-test', terminalId='pty-test', runId='run-test', agentId='agent-test';
const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value)+'\n');return file;};
const get=file=>JSON.parse(fs.readFileSync(file));
const shaFile=file=>sha(fs.readFileSync(file));

function setup(t,nodePath=process.execPath){
  const s=fixture(t), at=new Date().toISOString();
  s.nodePath=nodePath;
  const old=get(s.oldRuntime), runtime=path.join(s.registry,'terminal-chat-runtime.json');
  put(runtime,old);fs.unlinkSync(s.oldRuntime);s.globalHooks='remove';
  put(s.legacyManifest,{v:2,status:'superseded-by-m6-d1',targets:[s.settings,s.config,runtime]});
  put(s.settings,{hooks:{}});
  put(s.config,{pluginsEnabled:true,daemon:{mcp:{injectIntoAgents:true}},plugins:{
    'terminal-claude-provider':{source:'directory',path:path.join(s.install,'provider'),enabled:true}
  },agents:{providers:{'terminal-claude':{command:[s.nodePath,path.join(s.install,'bridge.mjs')],env:{
    TERMINAL_CHAT_RUNTIME:runtime,TERMINAL_CHAT_REGISTRY:s.registry,TERMINAL_CHAT_DAEMON_URL:old.url,
    TERMINAL_CHAT_PASEO_CONFIG:s.config,TERMINAL_CHAT_LOG_DIR:s.registry
  }}}}});
  put(path.join(s.registry,'managed',sid+'.json'),{agentId,acpSessionId:sid,runId,terminalId,state:'running',epoch:1});
  put(path.join(s.registry,'bindings.json'),{v:1,bindings:{[terminalId]:{agentId,runId,managed:true,archived:false}}});
  const registration={v:1,managedAgentId:agentId,managedSessionId:sid,acpSessionId:sid,runId,terminalId,
    sessionId:'synthetic',transcriptPath:path.join(s.home,'missing-transcript'),ended:false};
  put(path.join(s.registry,terminalId+'.json'),registration);
  put(path.join(s.registry,'runs',runId+'.json'),registration);
  put(path.join(s.registry,'intents',sid+'.json'),{agentId,acpSessionId:sid,activateRequest:'activation'});
  put(path.join(s.registry,'interactions',runId,'x.json'),{id:'x',state:'pending',context:{}});
  fs.writeFileSync(path.join(s.registry,'interactions',runId,'x.answer'),'answer\n');
  const attemptId=randomUUID();
  put(path.join(s.registry,'native-send-receipts',sid,attemptId+'.json'),{
    version:1,attemptId,agentId,sessionId:sid,runId,ownerPid:999999,phase:'complete',result:'admitted'
  });
  put(path.join(s.registry,'coordinator.lock'),{pid:999999,token:'synthetic',startedAt:'2025-01-01T00:00:00.000Z'});
  const dir=path.join(s.evidence,'archive-proof'), agent=put(path.join(dir,agentId+'.json'),{
    Id:agentId,Status:'closed',Archived:true,ArchivedAt:'2025-01-01T00:00:00Z',Provider:'terminal-claude'
  });
  const terminals=put(path.join(dir,'terminals.json'),[]);
  const evidence=put(path.join(dir,'capture.json'),{version:1,capturedAt:at,agents:{[agentId]:shaFile(agent)},terminalsSha256:shaFile(terminals)});
  return {s,evidence};
}


const copy=(from,to)=>{fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(from,to);};
const baseline=s=>({config:shaFile(s.config),settings:shaFile(s.settings),state:tree(s.state),registry:tree(s.registry),install:tree(s.install)});

function packFixture(t,nodePath) {
  const {s,evidence}=setup(t,nodePath);
  s.claudePath=path.join(s.home,'fixture-claude.exe');
  s.paseoInstallRoot=path.join(s.rehearsalRoot,'paseo');
  const originalPin=get(s.reviewedCli);
  const relocated=reviewedCliFor(s,options);
  originalPin.admissionPin.files.forEach((file,index)=>copy(file.path,relocated.admissionPin.files[index].path));
  put(s.reviewedCli,relocated);
  const archive=put(path.join(s.rehearsalRoot,'archive.json'),get(s.config));
  const paused=get(s.config);
  delete paused.plugins['terminal-claude-provider'];
  delete paused.agents.providers['terminal-claude'];
  fs.writeFileSync(s.config,Buffer.from('\uFEFF'+JSON.stringify(paused,null,2).replaceAll('\n','\r\n')+'\r\n'));
  const cycle=path.join(s.rehearsalRoot,'cycle');
  const targetProof=path.join(s.evidence,'archive-proof');
  for(const file of fs.readdirSync(path.dirname(evidence)))copy(path.join(path.dirname(evidence),file),path.join(targetProof,file));
  put(path.join(cycle,'spec.json'),s);
  put(path.join(cycle,'names.json'),[]);
  put(path.join(cycle,'run-state.json'),{version:1,cycle,captureSha256:shaFile(path.join(targetProof,'capture.json'))});
  const cfg=put(path.join(cycle,'cfg.json'),{newCycle:cycle,newTool:release,newCommit:commit,rehearsalArchive:archive});
  return {s,cycle,cfg};
}

const unrelated='{"payload":"unrelated write during the cycle"}\n';
function checkPartialApply(t,change){
  const {s,cycle,cfg}=packFixture(t);
  const old=put(path.join(s.registry,'other-project','existing.json'),{payload:'paused independent file'});
  const oldSha=shaFile(old);
  const before=baseline(s);
  const extra=path.join(s.registry,'other-project','late.json');
  const windowChange=({'during-rollback':'added','during-modify':'modified','during-delete':'deleted'})[change];
  const affected=change==='added'||windowChange==='added'?extra:old;
  const vanished=change==='deleted'||windowChange==='deleted';
  const foreignLock=JSON.stringify({pid:process.pid,startedAt:new Date().toISOString(),token:'other-owner'});
  const lock=path.join(s.registry,'coordinator.lock');
  const worker=path.join(cycle,'writer.mjs'), endWriter=path.join(cycle,'writer-stop'), workerPid=path.join(cycle,'writer-pid');
  const writerScript=[
    "import fs from 'node:fs';import path from 'node:path';",
    "const stop=process.argv[2], log=path.join(path.dirname(stop),'step.log');",
    "const timer=setInterval(()=>{",
    "  if(fs.existsSync(stop)||fs.existsSync(log)&&fs.readFileSync(log,'utf8').includes('ROLLBACK_WRITER_PRESENT'))clearInterval(timer);",
    "},50);setTimeout(()=>clearInterval(timer),60000).unref();"
  ].join('\n');
  if(change==='writer-present')fs.writeFileSync(worker,writerScript);
  const preload=path.join(cycle,'apply-inject.mjs'),log=path.join(cycle,'step.log');
  const transaction=path.join(s.evidence,'transaction.json');
  const ordinary=['added','modified','deleted'].includes(change);
  const mutation=change==='deleted'?`fs.unlinkSync(${JSON.stringify(affected)});`:
    ordinary?`fs.writeFileSync(${JSON.stringify(affected)},${JSON.stringify(unrelated)},${change==='added'?"{flag:'wx'}":"{flag:'w'}"});`:'';
  fs.writeFileSync(preload,`
    import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
    const entry=path.basename(process.argv[1]??''), phase=process.argv[2];
    if(path.basename(process.argv[1]??'')==='terminal-chat-deploy.mjs'&&process.argv[2]==='apply'){
      let changed=0;
      const rename=fs.renameSync;
      fs.renameSync=function(from,to){
        if(typeof to==='string'&&to.startsWith(${JSON.stringify(s.install+path.sep)})&&changed++===1){
          ${mutation}
          if(${change==='writer-present'}){
            const child=spawn(process.execPath,[${JSON.stringify(worker)},${JSON.stringify(endWriter)},${JSON.stringify(path.join(s.install,'bridge.mjs'))}],
              {detached:true,stdio:'ignore',windowsHide:true,env:{...process.env,NODE_OPTIONS:''}});
            fs.writeFileSync(${JSON.stringify(workerPid)},String(child.pid));child.unref();
          }
          console.log('REVIEW_INJECT_APPLY_EIO_AFTER_CONFIRMED_CODE_RENAME');
          throw Object.assign(Error('failed to replace second install file'),{code:'EIO'});
        }
        return rename.call(fs,from,to);
      };
    }
    if(entry==='terminal-chat-deploy.mjs'&&phase==='apply'&&${change==='lock-held'}){
      const remove=fs.unlinkSync;
      fs.unlinkSync=function(file){
        const result=remove(file);
        if(file===${JSON.stringify(lock)})fs.writeFileSync(file,${JSON.stringify(foreignLock)},{flag:'wx'});
        return result;
      };
    }
    if((entry==='rollback-registry-guard.mjs'||entry==='terminal-chat-deploy.mjs'&&process.argv.includes('--apply'))&&phase==='rollback'&&${!!windowChange}){
      const rename=fs.renameSync;let injected=false;
      fs.renameSync=function(from,to){
        const result=rename(from,to);
        if(!injected&&to===${JSON.stringify(transaction)}){
          const tx=JSON.parse(fs.readFileSync(to,'utf8'));
          if(tx.rollbackRegistry&&tx.ops.some(op=>op.status==='undone')){
            if(${windowChange==='deleted'})fs.unlinkSync(${JSON.stringify(affected)});
            else fs.writeFileSync(${JSON.stringify(affected)},${JSON.stringify(unrelated)},{flag:${JSON.stringify(windowChange==='added'?'wx':'w')}});
            injected=true;
            console.log('REVIEW_INJECT_AFTER_ROLLBACK_SNAPSHOT_AND_FIRST_UNDO');
          }
        }
        return result;
      };
    }
  `);
  const invoke=(name,extraEnv={})=>spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',path.join(pack,name),'-ConfigFile',cfg,'-Log',log,'-Rehearsal'],
    {env:{...process.env,NODE_OPTIONS:'',...extraEnv},encoding:'utf8',timeout:120000,windowsHide:true});
  let result;
  try {
    result=invoke('update-steps.ps1',{NODE_OPTIONS:'--import='+pathToFileURL(preload).href});
  }finally{
    if(change==='writer-present'&&fs.existsSync(workerPid)){
      const pid=Number(fs.readFileSync(workerPid,'utf8'));
      fs.writeFileSync(endWriter,'stop');
      const deadline=Date.now()+5000;
      while(Date.now()<deadline) {
        try {process.kill(pid,0);}catch(error){if(error.code==='ESRCH')break;throw error;}
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,40);
      }
      assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    }
  }
  const steps=fs.readFileSync(log,'utf8');
  assert.ok(steps.includes('REVIEW_INJECT_APPLY_EIO_AFTER_CONFIRMED_CODE_RENAME'),result.stdout+'\n'+result.stderr);
  const tx=get(path.join(s.evidence,'transaction.json'));
  const present=fs.existsSync(affected);
  const current=present?shaFile(affected):null;
  console.log(JSON.stringify({change,exit:result.status,tx:tx.status,present,current,rollbackSnapshot:!!tx.rollbackRegistry}));
  if(!change){
    assert.equal(result.status,71,result.stdout+result.stderr);
    assert.equal(tx.status,'rolledBack');
    assert.deepEqual(baseline(s),before);
    return;
  }
  if(change==='lock-held'||change==='writer-present'){
    assert.equal(result.status,72,result.stdout+result.stderr);
    assert.equal(tx.status,'interrupted');
    assert.equal(tx.rollbackRegistry,undefined);
    const evidence=get(path.join(s.evidence,'rollback-registry-diff.json'));
    if(change==='lock-held'){
      assert.equal(fs.readFileSync(lock,'utf8'),foreignLock);
      assert.equal(evidence.code,'ROLLBACK_COORDINATOR_LOCK_HELD');
    }else{
      assert.equal(evidence.code,'ROLLBACK_WRITER_PRESENT');
      assert(evidence.writers.some(writer=>writer.pid===Number(fs.readFileSync(workerPid,'utf8'))&&writer.kind==='bridge-launcher-claude'));
    }
    return;
  }
  assert.equal(current,vanished?null:sha(unrelated),'unrelated current file must be preserved');
  if(windowChange){
    assert.equal(result.status,72,result.stdout+result.stderr);
    assert.equal(tx.status,'manualRequired');
    const relative='other-project/'+path.basename(affected);
    assert.equal(tx.rollbackRegistry[relative]??null,windowChange==='added'?null:oldSha);
    assert.equal(tx.rollbackBlocked.code,'ROLLBACK_REGISTRY_UNSNAPSHOTTED');
    assert.deepEqual(tx.rollbackBlocked.differences,[{
      path:relative,change:windowChange,expectedSha256:windowChange==='added'?null:oldSha,currentSha256:current
    }]);
    assert.match(steps,/REVIEW_INJECT_AFTER_ROLLBACK_SNAPSHOT_AND_FIRST_UNDO/);
    const diff=get(path.join(s.evidence,'rollback-registry-diff.json'));
    assert.deepEqual(diff.differences,tx.rollbackBlocked.differences);
    assert.equal(fs.existsSync(lock),false);
    return;
  }
  assert.equal(result.status,72,result.stdout+result.stderr);
  assert.equal(tx.status,'interrupted');
  assert.equal(tx.rollbackRegistry,undefined);
  const evidence=get(path.join(s.evidence,'rollback-registry-diff.json'));
  assert.deepEqual(evidence.differences,[{
    path:'other-project/'+path.basename(affected),change,expectedSha256:change==='added'?null:oldSha,currentSha256:current
  }]);
  if(change==='added')assert.equal(shaFile(old),oldSha);
  const pending=baseline(s);
  const retry=invoke('rollback-steps.ps1');
  assert.equal(retry.status,72,retry.stdout+retry.stderr);
  assert.deepEqual(baseline(s),pending);
}
test('automatic rollback preserves an unrelated file added after the first install write',t=>checkPartialApply(t,'added'));
test('automatic rollback preserves an unrelated modification after the first install write',t=>checkPartialApply(t,'modified'));
test('automatic rollback preserves an unrelated deletion after the first install write',t=>checkPartialApply(t,'deleted'));
test('automatic rollback still restores every paused SHA without unrelated registry writes',t=>checkPartialApply(t,null));

test('package preserves a write injected after the rollback snapshot and first undo',t=>checkPartialApply(t,'during-rollback'));
test('package refuses rollback while a foreign coordinator lock is held',t=>checkPartialApply(t,'lock-held'));
test('package refuses rollback while an installed bridge writer is running',t=>checkPartialApply(t,'writer-present'));

test('package preserves a modification made after the rollback snapshot and first undo',t=>checkPartialApply(t,'during-modify'));
test('package preserves a deletion made after the rollback snapshot and first undo',t=>checkPartialApply(t,'during-delete'));

test('package B2 refuses an unrelated filename and a mismatched managed identity in place',t=>{
  // update-steps.ps1 uses its pinned system Node even when the test runner is Node 24.
  const {s,cycle,cfg}=packFixture(t,'C:\\Program Files\\nodejs\\node.exe');
  // One deliberate installation change keeps this an actual apply without restaging 308 fixture files.
  fs.cpSync(s.source,s.install,{recursive:true});
  fs.appendFileSync(path.join(s.install,'bridge.mjs'),'\n// isolated previous install\n');
  const log=path.join(cycle,'step.log'), txFile=path.join(s.evidence,'transaction.json');
  const invoke=name=>spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',path.join(pack,name),'-ConfigFile',cfg,'-Log',log,'-Rehearsal'],
    {env:{...process.env,NODE_OPTIONS:''},encoding:'utf8',timeout:120000,windowsHide:true});
  const staged=invoke('update-steps.ps1');
  assert.equal(staged.status,0,fs.existsSync(log)?fs.readFileSync(log,'utf8'):staged.stdout+staged.stderr);
  const saved=spawnSync(process.execPath,[path.join(release,'deploy','rollback-registry-guard.mjs'),'save-online',
    '--rehearsal','--spec',path.join(cycle,'spec.json'),'--names',path.join(cycle,'names.json')],
  {env:{...process.env,NODE_OPTIONS:''},encoding:'utf8',timeout:30000,windowsHide:true});
  assert.equal(saved.status,0,saved.stdout+saved.stderr);
  const observations=[
    ['managed/other-project-notes.txt',Buffer.from('unrelated project notes\n')],
    ['managed/terminal-'+randomUUID()+'.json',Buffer.from(JSON.stringify({v:1,acpSessionId:'terminal-'+randomUUID(),
      agentId:randomUUID(),state:'archived',epoch:1}))]
  ];
  for(const [name,data] of observations)fs.writeFileSync(path.join(s.registry,name),data,{flag:'wx'});
  const preRollback=baseline(s);
  const rolled=invoke('rollback-steps.ps1');
  assert.equal(rolled.status,72,rolled.stdout+rolled.stderr);
  assert.equal(get(txFile).status,'applied');
  assert.equal(get(txFile).rollbackRegistry,undefined);
  assert.deepEqual(baseline(s),preRollback);
  const proof=get(path.join(s.evidence,'rollback-registry-diff.json'));
  assert.deepEqual(proof.differences,observations.map(([path,data])=>({path,change:'added',expectedSha256:null,currentSha256:sha(data)})));
  console.log(JSON.stringify({mode:'B2-identities',exit:rolled.status,differences:proof.differences}));
});

for(const script of ['.\\bridge.mjs','bridge.mjs'])test('real CIM rejects Node launched with '+script,async t=>{
  const {s,cycle}=packFixture(t);
  fs.writeFileSync(path.join(s.install,'bridge.mjs'),"process.stdout.write('ready');process.stdin.resume();");
  const child=spawn(process.execPath,[script],{cwd:s.install,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=once(child,'close');
  try{
    const [ready]=await once(child.stdout,'data');
    assert.equal(ready.toString(),'ready');
    const result=spawnSync(process.execPath,[path.join(release,'deploy','rollback-registry-guard.mjs'),'quiescent',
      '--rehearsal','--spec',path.join(cycle,'spec.json'),'--names',path.join(cycle,'names.json')],
    {env:{...process.env,NODE_OPTIONS:''},encoding:'utf8',timeout:30000,windowsHide:true});
    assert.equal(result.status,72,result.stdout+result.stderr);
    const proof=JSON.parse(result.stdout);
    assert.equal(proof.code,'ROLLBACK_WRITER_PRESENT');
    assert(proof.writers.some(writer=>writer.pid===child.pid&&writer.kind==='unexpected-owned-process'));
    console.log(JSON.stringify({mode:'CIM',script,exit:result.status,writers:proof.writers}));
  }finally{
    child.stdin.end();
    await closed;
  }
});

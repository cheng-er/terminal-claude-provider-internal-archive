import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {root,environment} from './d2-harness.mjs';
import * as m from './engine.mjs';
import * as p from './platform.mjs';
const repo=path.resolve(import.meta.dirname,'..'),base=path.join(root,'scenarios/faults'),write=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n');};
if(!fs.existsSync(path.join(root,'.d2-owner')))throw Error('ROOT_NOT_OWNED');
const env=environment();for(const k of Object.keys(process.env))delete process.env[k];Object.assign(process.env,env);
const phases=['suspend-hooks','stop-request','code','new-runtime','old-runtime','config','final-hooks','legacy-manifest'],tactics=['ctrl-c','close','kill'];
const selected=process.argv[2],pairs=selected?[selected.split(':')]:tactics.flatMap(t=>phases.map(q=>[t,q]));
for(const [t,q]of pairs)if(!tactics.includes(t)||!phases.includes(q))throw Error('CASE_INVALID');
const controller=path.join(import.meta.dirname,'d2-console-controller.ps1'),results={expected:pairs.length,tests:0,passed:0,failed:0,skipped:0,modelTurns:0,realOsInventory:true,engineSha256:p.sha(fs.readFileSync(path.join(import.meta.dirname,'engine.mjs'))),controllerSha256:p.sha(fs.readFileSync(controller)),cases:[]};
const output=path.join(base,'run-'+randomUUID()+'.json');
function observeIdentity(pid){try{return p.processIdentity(pid);}catch(e){if(e.code==='PROCESS_IDENTITY_INCOMPLETE')return 'unknown';throw e;}}
async function one(tactic,phase){
  const caseRoot=path.join(base,tactic+'-'+phase+'-'+randomUUID().slice(0,8)),f=n=>path.join(caseRoot,n),s=JSON.parse(fs.readFileSync(path.join(root,'spec.json')));delete s.rehearsalFakeClaude;
  fs.mkdirSync(path.dirname(caseRoot),{recursive:true});p.protect(caseRoot);
  for(const k of ['home','state','registry','install','backup','evidence','privateRoot'])s[k]=f(k);
  Object.assign(s,{settings:f('home/settings.json'),config:f('home/config.json'),oldRuntime:f('state/terminal-chat-runtime.json'),legacyManifest:f('state/backup-manifest.json')});
  for(const k of ['home','state','registry','evidence'])fs.mkdirSync(s[k],{recursive:true});fs.cpSync(s.source,s.install,{recursive:true,errorOnExist:true,force:false});fs.writeFileSync(path.join(s.install,'obsolete.fixture'),'owned synthetic prior file');
  const ports=JSON.parse(fs.readFileSync(path.join(root,'ports.json'))),command=`"${s.nodePath}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`,provider={extends:'acp',label:'D2 fault fixture',command:[s.nodePath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
  write(s.oldRuntime,{registry:s.registry,url:`ws://127.0.0.1:${ports.daemonPort}/ws`,hookPort:ports.hookPort,managedEnabled:true,hiddenTerminal:true,claudePath:s.claudePath});write(s.config,{daemon:{mcp:{injectIntoAgents:true}},agents:{providers:{'terminal-claude':provider}}});write(s.settings,{hooks:Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(e=>[e,[{hooks:[{type:'command',command,timeout:1}]}]]))});write(s.legacyManifest,{v:1,status:'active',targets:[s.settings,s.config,s.oldRuntime],owned:{command,provider}});write(path.join(s.registry,'bindings.json'),{v:1,bindings:{}});
  let coordinator,coordinatorIdentity;
  if(phase==='stop-request'){
    const token=randomUUID(),lock=path.join(s.registry,'coordinator.lock'),release=f('release-coordinator');
    fs.writeFileSync(path.join(s.install,'coordinator.mjs'),`import fs from 'node:fs';const lock=${JSON.stringify(lock)},token=${JSON.stringify(token)},release=${JSON.stringify(release)};fs.writeFileSync(lock,JSON.stringify({pid:process.pid,token,startedAt:new Date().toISOString()}),{flag:'wx'});const timer=setInterval(()=>{if(fs.existsSync(release)){if(JSON.parse(fs.readFileSync(lock)).token===token)fs.unlinkSync(lock);clearInterval(timer);process.exit(0);}},50);setTimeout(()=>process.exit(93),180000).unref();`);
    coordinator=spawn(s.nodePath,[path.join(s.install,'coordinator.mjs'),'--registry',s.registry],{env,cwd:caseRoot,windowsHide:true,stdio:'ignore'});
    coordinatorIdentity=p.processIdentity(coordinator.pid);if(!coordinatorIdentity||coordinator.pid===30336)throw Error('FAKE_COORDINATOR_IDENTITY_MISSING');write(f('coordinator-owner.json'),coordinatorIdentity);
    if(!fs.existsSync(lock))throw Error('FAKE_COORDINATOR_LOCK_MISSING');
  }
  const before=m.tree(s.install),settingsBefore=fs.readFileSync(s.settings),inode=fs.statSync(s.registry,{bigint:true}).ino.toString(),o={rehearsal:true,existingServerNames:[]};
  const worker=f('worker.mjs'),spec=f('spec.json');write(spec,s);
  fs.writeFileSync(worker,`import fs from 'node:fs';import path from 'node:path';import {apply} from ${JSON.stringify(pathToFileURL(path.join(repo,'deploy/engine.mjs')).href)};const [spec,reviewHash,phase]=process.argv.slice(2),base=path.dirname(spec);const keep=setInterval(()=>{},1000);const end=Date.now()+90000;while(!fs.existsSync(path.join(base,'start.gate'))){if(Date.now()>end)process.exit(94);await new Promise(r=>setTimeout(r,25));}try{await apply(JSON.parse(fs.readFileSync(spec)),{rehearsal:true,existingServerNames:[],reviewHash,boundaries:{afterWrite:async op=>{if(op.label===phase){fs.writeFileSync(path.join(base,'phase.ready'),JSON.stringify({pid:process.pid,phase}));await new Promise(()=>{});}}}});process.exit(95);}catch(e){fs.writeFileSync(path.join(base,'worker-error.json'),JSON.stringify({code:e.code,message:e.message}));process.exit(96);}finally{clearInterval(keep);}`);
  let controlError;
  try{
    if(!(await m.preflight(s,o)).ok)throw Error('CASE_PREFLIGHT_REJECTED');const preview=await m.preview(s,o);
    const script="$ErrorActionPreference='Stop';& "+"'"+controller.replaceAll("'","''")+"'";
    try{execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{env,input:JSON.stringify({node:s.nodePath,worker,spec,reviewHash:preview.reviewHash,phase,tactic,caseRoot,env}),encoding:'utf8',stdio:['pipe','pipe','pipe'],windowsHide:true,timeout:150000,maxBuffer:1024*1024});}catch(e){controlError=e.status??e.code;}
  }finally{
    if(coordinator){const current=observeIdentity(coordinator.pid);if(current&&current!=='unknown'&&current.createdAt!==coordinatorIdentity.createdAt)throw Error('FAKE_COORDINATOR_PID_REUSED');fs.writeFileSync(f('release-coordinator'),'release own test helper');let gone=false;for(let i=0;i<50;i++){const row=observeIdentity(coordinator.pid);if(row===null||row!=='unknown'&&row.createdAt!==coordinatorIdentity.createdAt){gone=true;break;}await new Promise(r=>setTimeout(r,100));}if(!gone)throw Error('FAKE_COORDINATOR_NOT_RELEASED');}
  }
  const record=JSON.parse(fs.readFileSync(f('controller-result.json')));if(controlError!==undefined||!record.complete){if(fs.existsSync(path.join(s.evidence,'transaction.json'))){const cleanup=await m.rollback(s,o);await m.rollback(s,{...o,apply:true,reviewHash:cleanup.reviewHash});write(f('failure-cleanup.json'),{rolledBack:true,controllerError:record.error??controlError});}throw Error('CONSOLE_CONTROL_FAILED_'+(record.error??controlError));}
  const interrupted=JSON.parse(fs.readFileSync(path.join(s.evidence,'transaction.json'))),r=await m.rollback(s,o);await m.rollback(s,{...o,apply:true,reviewHash:r.reviewHash});
  const restored=equal(before,m.tree(s.install))&&fs.readFileSync(s.settings).equals(settingsBefore)&&fs.statSync(s.registry,{bigint:true}).ino.toString()===inode;
  if(!restored||fs.existsSync(path.join(s.registry,'coordinator.lock')))throw Error('FAULT_ROLLBACK_NOT_EXACT');
  const result={phase,tactic,ok:true,caseRoot,pid:record.pid,createdAt:record.createdAt,commandSha256:p.sha(record.command),exitCode:record.exitCode,statusBeforeRollback:interrupted.status,errorBeforeRollback:interrupted.errorCode??null,restoredInstallAndSettings:true,sameRegistryInode:true,lockRemaining:false};write(f('result.json'),result);return result;
}
for(const [tactic,phase]of pairs){
  results.tests++;try{const result=await one(tactic,phase);results.cases.push(result);results.passed++;console.log('PASS '+tactic+':'+phase);}catch(e){results.failed++;results.cases.push({tactic,phase,ok:false,error:e.code??e.message});write(output,results);console.error('FAIL '+tactic+':'+phase+' '+(e.code??e.message));process.exitCode=1;break;}write(output,results);
}
results.ok=results.tests===results.expected&&results.passed===results.expected;write(output,results);console.log(JSON.stringify({report:output,tests:results.tests,passed:results.passed,failed:results.failed,skipped:results.skipped,ok:results.ok}));

// D2 isolated, real coordinator offline backoff; no model or process-kill path.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {root,environment} from './d2-harness.mjs';
import * as p from './platform.mjs';
import {tree,stopCoordinator,stopBudgetMs} from './engine.mjs';
const write=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n');};
if(JSON.parse(fs.readFileSync(path.join(root,'.d2-owner'))).root!==root)throw Error('OWNER_REQUIRED');
const env=environment();for(const k of Object.keys(process.env))delete process.env[k];Object.assign(process.env,env);
const main=JSON.parse(fs.readFileSync(path.join(root,'spec.json'))),ports=JSON.parse(fs.readFileSync(path.join(root,'ports.json')));
if(p.inventory(main).length||p.ports().listening.includes(ports.daemonPort))throw Error('OWNED_ENVIRONMENT_NOT_OFFLINE');
const results={modelTurns:0,realCoordinator:true,realOsInventory:true,warmupMs:180000,cases:[]};
for(const explicit of [false,true]){
  const base=path.join(root,'scenarios/stop-budget',`${explicit?'explicit':'default'}-${randomUUID()}`);fs.mkdirSync(path.dirname(base),{recursive:true});p.protect(base);
  const s={...main,install:path.join(base,'install'),registry:path.join(base,'registry'),backup:path.join(base,'backup'),evidence:path.join(base,'evidence')};
  if(explicit)s.stopTimeoutMs=180000;else delete s.stopTimeoutMs;
  p.protect(s.backup);fs.mkdirSync(s.registry);fs.cpSync(main.install,s.install,{recursive:true,force:false,errorOnExist:true});
  const runtime=path.join(base,'runtime.json');write(runtime,{registry:s.registry,url:`ws://127.0.0.1:${ports.daemonPort}/ws`,managedEnabled:false,hookPort:0});
  write(path.join(s.registry,'bindings.json'),{v:1,bindings:{}});
  const out=fs.openSync(path.join(base,'stdout.log'),'wx'),err=fs.openSync(path.join(base,'stderr.log'),'wx');
  const child=spawn(s.nodePath,[path.join(s.install,'coordinator.mjs'),'--registry',s.registry,'--url',`ws://127.0.0.1:${ports.daemonPort}/ws`],{env:{...env,TERMINAL_CHAT_RUNTIME:runtime},cwd:base,windowsHide:true,stdio:['ignore',out,err]});fs.closeSync(out);fs.closeSync(err);
  const identity=p.processIdentity(child.pid);if(!identity||child.pid===30336)throw Error('OWNER_IDENTITY_REQUIRED');write(path.join(base,'owner.json'),identity);
  results.cases.push({s,base,child,identity,startedAt:Date.now(),explicit,installHash:p.sha(JSON.stringify(tree(s.install)))});
}
console.log('Two owned coordinators are warming up offline for 180 seconds.');
await new Promise(r=>setTimeout(r,results.warmupMs));
for(const row of results.cases){
  const {s,base,child,identity}=row,current=p.processIdentity(child.pid);if(!current||JSON.stringify(current)!==JSON.stringify(identity))throw Error('OWNER_CHANGED');
  const observed=p.inventory(s),reviewed=observed.map(x=>({pid:x.pid,kind:x.kind,createdAt:x.createdAt,commandSha256:p.sha(x.command)}));
  if(observed.length!==1||observed[0].pid!==child.pid||observed[0].kind!=='coordinator')throw Error('EXPECTED_ONE_COORDINATOR');
  const logFile=path.join(s.registry,`terminal-chat-coordinator-${child.pid}.ndjson`),before=fs.readFileSync(logFile,'utf8');
  const t={version:1,transactionId:randomUUID(),phase:'d2-stop-budget',status:'prepared',ops:[]};
  const op=await stopCoordinator(s,{},reviewed,t);if(p.processIdentity(child.pid)||fs.existsSync(path.join(s.registry,'coordinator.lock')))throw Error('NOT_FULLY_STOPPED');
  const after=fs.readFileSync(op.file);if(p.sha(after)!==op.after||op.before!==null)throw Error('STOP_REQUEST_CHANGED');fs.unlinkSync(op.file);op.status='undone';
  t.status='complete';write(path.join(s.evidence,'transaction.json'),t);
  const log=fs.readFileSync(logFile,'utf8');fs.writeFileSync(path.join(base,'coordinator-public.log'),log);
  const result={ok:true,pid:child.pid,createdAt:identity.createdAt,commandSha256:identity.commandSha256,defaultBudget:!row.explicit,budgetMs:stopBudgetMs(s),warmupMs:Date.now()-row.startedAt-t.stopElapsedMs,stopElapsedMs:t.stopElapsedMs,connectionFailuresObserved:before.includes('error'),coordinatorLog:path.join(base,'coordinator-public.log'),lockReleased:true,processExited:true,stopRequestRemoved:true,installUnchanged:row.installHash===p.sha(JSON.stringify(tree(s.install))),modelTurns:0};
  if(!result.installUnchanged||!result.connectionFailuresObserved||result.stopElapsedMs>=result.budgetMs)throw Error('STOP_ASSERTION_FAILED');write(path.join(base,'result.json'),result);row.result=result;console.log(JSON.stringify(result));
}
write(path.join(root,'stop-budget.json'),{ok:true,tests:2,passed:2,failed:0,skipped:0,modelTurns:0,method:'Actual unchanged coordinator; isolated empty registry, managed=false and hookPort=0; daemon offline for >=180s; real engine stop-request and OS inventory, no clock injection or kill.',cases:results.cases.map(r=>r.result)});

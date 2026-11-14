// Real OS/process/lock boundaries. Only the write-observer is instrumented.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {root,environment} from './d2-harness.mjs';
import * as m from './engine.mjs';
import * as p from './platform.mjs';
const base=path.join(root,'scenarios/window'),f=n=>path.join(base,n),j=(file,v)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(v,null,2)+'\n');};
if(!fs.existsSync(path.join(root,'.d2-owner'))||fs.existsSync(base))throw Error('FRESH_OWNED_SCENARIO_REQUIRED');
const env=environment();for(const k of Object.keys(process.env))delete process.env[k];Object.assign(process.env,env);
const original=JSON.parse(fs.readFileSync(path.join(root,'spec.json'))),s={...original};delete s.rehearsalFakeClaude;
for(const k of ['home','state','registry','install','backup','evidence','privateRoot'])s[k]=f(k);
Object.assign(s,{oldRuntime:f('state/terminal-chat-runtime.json'),legacyManifest:f('state/backup-manifest.json'),settings:f('home/.claude/settings.json'),config:f('home/.paseo/config.json')});
for(const k of ['home','state','registry','evidence'])fs.mkdirSync(s[k],{recursive:true});
fs.cpSync(s.source,s.install,{recursive:true,errorOnExist:true,force:false});fs.writeFileSync(path.join(s.install,'obsolete.fixture'),'owned synthetic old file');
const before=m.tree(s.install),command=`"${s.nodePath}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`,provider={extends:'acp',label:'D2 hook window',command:[s.nodePath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
j(s.oldRuntime,{registry:s.registry,url:`ws://127.0.0.1:${JSON.parse(fs.readFileSync(path.join(root,'ports.json'))).daemonPort}/ws`,hookPort:JSON.parse(fs.readFileSync(path.join(root,'ports.json'))).hookPort,managedEnabled:true,hiddenTerminal:true,claudePath:s.claudePath});
j(s.legacyManifest,{v:1,status:'active',targets:[s.settings,s.config,s.oldRuntime],owned:{command,provider}});j(s.config,{daemon:{mcp:{injectIntoAgents:true}},agents:{providers:{'terminal-claude':provider}},plugins:{'better-paseo':{enabled:true}}});j(s.settings,{hooks:Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(e=>[e,[{hooks:[{type:'command',command,timeout:1}]}]]))});j(path.join(s.registry,'bindings.json'),{v:1,bindings:{}});
const o={rehearsal:true,existingServerNames:[]},terminalId='d2-window-'+randomUUID(),sessionId=randomUUID(),transcript=f('session.jsonl');fs.writeFileSync(transcript,'');
const hookEnv={...env,PASEO_TERMINAL_ID:terminalId,PASEO_WORKSPACE_ID:'d2-window-workspace',TERMINAL_MIRROR_REGISTRY:s.registry},payload={hook_event_name:'SessionStart',session_id:sessionId,transcript_path:transcript,cwd:f('home')};
const evidence={fake:true,modelTurns:0,realOsInventory:true,realPortsInventory:true,codeWindow:true};
let fired=false;
try{
  const pf=await m.preflight(s,o);if(!pf.ok)throw Error('PREFLIGHT_BLOCKED');const preview=await m.preview(s,o);let rejection;
  try{await m.apply(s,{...o,reviewHash:preview.reviewHash,boundaries:{afterWrite:async op=>{
    if(op.label!=='code'||fired)return;fired=true;
    const lockFile=path.join(s.registry,'coordinator.lock'),lock=JSON.parse(fs.readFileSync(lockFile)),beforeMtime=fs.statSync(lockFile).mtimeMs;
    const child=spawn(s.nodePath,[path.join(s.install,'hook/register.mjs'),'--runtime',s.oldRuntime],{env:hookEnv,cwd:f('home'),stdio:['pipe','ignore','ignore'],windowsHide:true});
    const completion=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    const identity=p.ps("$q=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$v.pid);if(!$q){throw 'NO_PROCESS'};@{pid=[int]$q.ProcessId;createdAt=$q.CreationDate.ToUniversalTime().ToString('o');command=$q.CommandLine}|ConvertTo-Json",{pid:child.pid});if(identity.pid===30336)throw Error('FORBIDDEN_PID');j(f('processes.json'),[identity]);
    child.stdin.end(JSON.stringify(payload));if(await completion!==0)throw Error('REGISTER_CLI_FAILED');
    evidence.registerWritten=fs.existsSync(path.join(s.registry,terminalId+'.json'));if(!evidence.registerWritten)throw Error('REGISTER_NOT_OBSERVED');
    p.protect(s.privateRoot);p.signMaterials(s.privateRoot);evidence.realOpenSsl=true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,17000);
    const after=JSON.parse(fs.readFileSync(lockFile));evidence.heartbeatAdvancedMs=fs.statSync(lockFile).mtimeMs-beforeMtime;evidence.sameToolOwner=after.pid===lock.pid&&after.token===lock.token;
    if(!evidence.sameToolOwner||evidence.heartbeatAdvancedMs<14000)throw Error('LEASE_NOT_PRESERVED');
  }}});}catch(e){rejection=e.code??e.message;}
  evidence.rejection=rejection;if(!fired||!['STALE_REGISTRY','PROCESS_REAPPEARED'].includes(rejection))throw Error('EXPECTED_WINDOW_REJECTION_MISSING');
  if(p.inventory(s).length)throw Error('OWNED_HOOK_PROCESS_REMAINS');
  const {register}=await import(pathToFileURL(path.join(s.install,'hook/register.mjs')));await register(JSON.stringify({...payload,hook_event_name:'SessionEnd',reason:'prompt_input_exit'}),hookEnv);
  const r=await m.rollback(s,o);await m.rollback(s,{...o,apply:true,reviewHash:r.reviewHash});evidence.installRestored=equal(before,m.tree(s.install));evidence.ok=evidence.installRestored;
  if(!evidence.ok)throw Error('SCENARIO_RESTORE_FAILED');j(f('result.json'),evidence);console.log(JSON.stringify(evidence));
}catch(e){evidence.ok=false;evidence.error=e.code??e.message;j(f('result.json'),evidence);throw e;}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {wrapFakeCli} from './m6-cli-admission-fixture.mjs';
import {captureNativeCliPin} from '../stage/terminal-chat/native-cli-admission.mjs';
import {createNativeMcpRunAdapter,nativeRunStatus,assertNativeRunLease} from '../stage/terminal-chat/native-run-guard.mjs';

const root=path.resolve('artifacts/m6-b/rework2-phases-'+Date.now()+'-'+process.pid),evidence=[];
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const barrier=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
async function until(check,ms=6000){const end=Date.now()+ms;while(!check()){if(Date.now()>end)throw Error('Fixture barrier timed out');await pause(10);}}
const alive=pid=>{try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}};
async function fixture(stage='request',{waitMs=80}={}){
 const directory=path.join(root,randomUUID());fs.mkdirSync(directory,{recursive:true});const file=n=>path.join(directory,n),wire=file('wire'),entered=file('entered.json'),release=file('release'),backend=file('backend.mjs');
 fs.writeFileSync(backend,`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(wire)},'one-write');${stage==='response'?`fs.writeFileSync(${JSON.stringify(entered)},JSON.stringify({pid:process.pid,at:Date.now()}));while(!fs.existsSync(${JSON.stringify(release)}))await new Promise(r=>setTimeout(r,10));`:''}`);
 const cli=await wrapFakeCli({program:process.execPath,args:[backend]},directory),entry=cli.args[0];
 const readySent=file('ready-sent.json');fs.writeFileSync(cli.admissionPin.clientModule,fs.readFileSync(cli.admissionPin.clientModule,'utf8').replace('async close(){}',`async close(){if(process.env.NATIVE_READY_MARKER&&!globalThis.__phaseReadyObserver){globalThis.__phaseReadyObserver=true;const fs=await import('node:fs'),send=process.send.bind(process);process.send=(m,...rest)=>{if(m.type==='ready')fs.writeFileSync(process.env.NATIVE_READY_MARKER,JSON.stringify({pid:process.pid,at:Date.now()}));return send(m,...rest);};}}`));
 const gate=`const fs=await import('node:fs');fs.writeFileSync(${JSON.stringify(entered)},JSON.stringify({pid:process.pid,at:Date.now()}));while(!fs.existsSync(${JSON.stringify(release)}))await new Promise(r=>setTimeout(r,10));`;
 if(stage==='pre-ready')fs.writeFileSync(cli.admissionPin.clientModule,fs.readFileSync(cli.admissionPin.clientModule,'utf8').replace('async close(){',`async close(){if(process.env.NATIVE_PHASE_BLOCK==='1'){${gate}}`));
 if(stage==='request')fs.writeFileSync(entry,`{${gate}}\n`+fs.readFileSync(entry,'utf8'));
 cli.admissionPin=await captureNativeCliPin({program:cli.program,args:cli.args,clientModule:cli.admissionPin.clientModule,hostModule:cli.admissionPin.hostModule,factorySpecifier:'./fixture-host.mjs'});
 const identity={agentId:'phase-agent',sessionId:'terminal-phases',runId:'phase-run',epoch:1},generation='formal:phase:1',period=new AbortController(),context={directory,sessionId:identity.sessionId};let current={identity,generation,state:'committed'},reader=(id,{lease})=>{assertNativeRunLease(context,lease);return current;};
 let upstreamReader=()=>({generation,upstream});let upstream={url:'http://127.0.0.1:9/mcp/agents?callerAgentId=phase-agent',headers:{}};
 const adapter=createNativeMcpRunAdapter({directory,waitMs,getRunSnapshot:(...args)=>reader(...args),getUpstreamSnapshot:(...args)=>upstreamReader(...args)}),runtime={identity,generation,command:{program:cli.program,prefixArgs:cli.args},pin:cli.admissionPin,env:{...process.env,NODE_OPTIONS:'',PASEO_AGENT_ID:identity.agentId,NATIVE_PHASE_BLOCK:stage==='pre-ready'?'1':'',NATIVE_READY_MARKER:readySent},cwd:directory,signal:period.signal,timeoutMs:5000,stdio:['ignore','ignore','ignore']};
 return {directory,entry,file,wire,entered,readySent,release,cli,identity,generation,period,context,adapter,runtime,setReader:v=>reader=v,setCurrent:v=>current=v,setUpstream:v=>upstream=v,setUpstreamReader:v=>upstreamReader=v};
}
async function ownCleanup(f){
 fs.writeFileSync(f.release,'go');const row=nativeRunStatus(f.context).find(r=>!r.channel),pid=row?.childPid??(fs.existsSync(f.entered)?JSON.parse(fs.readFileSync(f.entered,'utf8')).pid:null);if(!pid||!alive(pid))return;
 const command=process.platform==='win32'?execFileSync('powershell.exe',['-NoProfile','-Command',`[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`],{encoding:'utf8'}):execFileSync('ps',['-p',String(pid),'-o','args='],{encoding:'utf8'});
 if(alive(pid)){assert.ok(command.includes(f.entry),'Cleanup must verify this fixture entry before terminating its recorded PID');process.kill(pid,'SIGKILL');await until(()=>!alive(pid));}
}
async function begin(f){const requestRef=randomUUID();return {...await f.adapter.begin({identity:f.identity,requestRef,httpMethod:'POST',rpcMethod:'tools/call',onReceipt:()=>{}}),requestRef};}
const settle=(f,r,unknown=false)=>unknown?f.adapter.unknown({...r,identity:f.identity,reason:'SYNTHETIC_UNKNOWN'}):f.adapter.complete({...r,identity:f.identity,evidence:{kind:'rpc-result',httpStatus:200,rpcId:1}});

export {root,evidence,pause,barrier,until,alive,fixture,ownCleanup,begin,settle};

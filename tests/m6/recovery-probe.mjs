import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6');
const registry=path.join(root,'pty-registry');
const client=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-crash-recovery',clientType:'cli',appVersion:'0.16.0-beta.1',reconnect:{enabled:false}});
const results=[],snapshots=[];
setTimeout(()=>{console.error('Recovery deadline');process.exit(1);},65000).unref();
async function wait(label,read){for(let i=0;i<300;i++){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);}
try{
 await client.connect();const cwd=path.join(root,'recovery-project');fs.mkdirSync(cwd,{recursive:true});
 const agent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 bridge crash recovery'}});
 const sid=terminalSessionId(agent.persistence),messageId='recover-'+randomUUID();
 const state=async()=>{const response=await client.fetchAgent(agent.id);snapshots.push(response.agent);return response.agent;};
 const events=()=>fs.existsSync(path.join(root,'pty-fake/process.ndjson'))?fs.readFileSync(path.join(root,'pty-fake/process.ndjson'),'utf8').trim().split('\n').map(JSON.parse).filter(event=>event.agentId===agent.id):[];
 await client.sendAgentMessage(agent.id,'M6_LONG_TASK',{messageId});
 await wait('physical task started',()=>events().some(event=>event.event==='started'));
 const candidates=fs.readdirSync(registry).filter(name=>name.startsWith('terminal-chat-bridge-'+agent.id.slice(0,8)+'-')).filter(name=>fs.readFileSync(path.join(registry,name),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).some(row=>row.direction==='in'&&row.method==='session/prompt'&&row.params?.sessionId===sid));
 assert.equal(candidates.length,1);
 const start=JSON.parse(fs.readFileSync(path.join(registry,candidates[0]),'utf8').split('\n')[0]);
 const command=`$owned=Get-Content -Raw -Encoding UTF8 $env:M6_OWNED_LEDGER | ConvertFrom-Json
$rootProcess=Get-CimInstance Win32_Process -Filter "ProcessId=$($owned.ProcessId)"
if(-not $rootProcess -or $rootProcess.CommandLine -ne $owned.CommandLine){throw 'Owned daemon identity mismatch'}
$created=$rootProcess | Select-Object CreationDate | ConvertTo-Json | ConvertFrom-Json
if($created.CreationDate -ne $owned.CreationDate){throw 'Owned daemon creation changed'}
$all=@(Get-CimInstance Win32_Process);$ids=[Collections.Generic.HashSet[uint32]]::new();[void]$ids.Add([uint32]$owned.ProcessId)
do{$changed=$false;foreach($row in $all){if($ids.Contains([uint32]$row.ParentProcessId)-and $ids.Add([uint32]$row.ProcessId)){$changed=$true}}}while($changed)
$p=$all | Where-Object {$_.ProcessId -eq ${start.pid}}
if(-not $p -or -not $ids.Contains([uint32]$p.ProcessId) -or -not $p.CommandLine.Contains($env:M6_EXPECTED_BRIDGE) -or $p.CreationDate -lt $rootProcess.CreationDate){throw 'Bridge PID identity mismatch'}
$p | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json; Stop-Process -Id $p.ProcessId -ErrorAction Stop`;
 const receipt=execFileSync('powershell',['-NoProfile','-Command',command],{encoding:'utf8',env:{...process.env,M6_EXPECTED_BRIDGE:path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs'),M6_OWNED_LEDGER:path.join(root,'resources.json')},windowsHide:true});
 fs.writeFileSync(path.join(root,'crashed-owned-bridge.json'),receipt);
 await wait('bridge loss explicit error',async()=>(await state()).status==='error');
 await client.refreshAgent(agent.id);
 await wait('reopened physical task running',async()=>(await state()).status==='running');
 assert.equal(terminalSessionId((await state()).persistence),sid);
 assert.equal(events().filter(event=>event.event==='started').length,1);
 results.push({label:'recovery retains identity without repeat input',passed:true});
 await client.cancelAgent(agent.id);
 await wait('recovered task stop confirmed',()=>events().some(event=>event.event==='interrupted'));
 await wait('recovered task idle',async()=>(await state()).status==='idle');
 const before=snapshots.length;
 await client.refreshAgent(agent.id);
 await new Promise(resolve=>setTimeout(resolve,1000));
 assert.equal((await state()).status,'idle');
 results.push({label:'completed history refresh stays idle',passed:true,snapshotsBeforeRefresh:before});
 console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'recovery-results.json'),JSON.stringify({results,snapshots},null,2));await client.close();}

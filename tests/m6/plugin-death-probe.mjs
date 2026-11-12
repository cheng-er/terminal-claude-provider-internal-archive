import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),version=JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname,'../../stage/terminal-chat/vendor/VERSION.json'))).paseoVersion;
const client=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-plugin-death',clientType:'cli',appVersion:version,reconnect:{enabled:false}}),results=[];
setTimeout(()=>{console.error('Plugin death deadline');process.exit(1);},65000).unref();
async function wait(label,test){for(let i=0;i<200;i++){const v=await test();if(v){results.push({label,passed:true});return v;}await new Promise(r=>setTimeout(r,100));}throw Error('Timed out '+label);}
try{
 await client.connect();await client.reloadPlugin('terminal-claude-provider');const cwd=path.join(root,'plugin-death-project');fs.mkdirSync(cwd,{recursive:true});
 const agent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 owned plugin death'}}),sid=terminalSessionId(agent.persistence);
 const state=async()=>(await client.fetchAgent(agent.id)).agent;
 const events=()=>fs.existsSync(path.join(root,'pty-fake/process.ndjson'))?fs.readFileSync(path.join(root,'pty-fake/process.ndjson'),'utf8').trim().split('\n').map(JSON.parse).filter(x=>x.agentId===agent.id):[];
 await client.sendAgentMessage(agent.id,'M6_LONG_TASK',{messageId:'plugin-death-'+randomUUID()});await wait('physical work started',()=>events().some(x=>x.event==='started'));
 const script=`$owned=Get-Content -Raw -Encoding UTF8 $env:M6_OWNED_LEDGER | ConvertFrom-Json
$rootProcess=Get-CimInstance Win32_Process -Filter "ProcessId=$($owned.ProcessId)"
if(-not $rootProcess -or $rootProcess.CommandLine -ne $owned.CommandLine){throw 'Owned daemon identity mismatch'}
$created=$rootProcess | Select-Object CreationDate | ConvertTo-Json | ConvertFrom-Json
if($created.CreationDate -ne $owned.CreationDate){throw 'Owned daemon creation changed'}
$all=@(Get-CimInstance Win32_Process);$ids=[Collections.Generic.HashSet[uint32]]::new();[void]$ids.Add([uint32]$owned.ProcessId)
do{$changed=$false;foreach($p in $all){if($ids.Contains([uint32]$p.ParentProcessId)-and $ids.Add([uint32]$p.ProcessId)){$changed=$true}}}while($changed)
$expected='"C:\\Program Files\\Paseo\\Paseo.exe" "C:\\Program Files\\Paseo\\resources\\app.asar\\node_modules\\@getpaseo\\server\\dist\\server\\server\\plugins\\plugin-process.js"'
$plugins=@($all | Where-Object {$ids.Contains([uint32]$_.ProcessId) -and $_.CommandLine -eq $expected})
if($plugins.Count -ne 1){throw 'Expected exactly one isolated plugin child'}
$target=$plugins[0];if($target.CreationDate -lt $rootProcess.CreationDate){throw 'Plugin predates owned root'}
$target | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json
Stop-Process -Id $target.ProcessId -ErrorAction Stop`;
 const receipt=execFileSync('powershell',['-NoProfile','-Command',script],{encoding:'utf8',windowsHide:true,env:{...process.env,M6_OWNED_LEDGER:path.join(root,'resources.json')}});
 fs.writeFileSync(path.join(root,'crashed-owned-plugin.json'),receipt);
 const failure=await wait('plugin loss reports explicit native failure',async()=>{const a=await state();return ['error','closed'].includes(a.status)&&a.attentionReason==='error'&&a.lastError?.includes('Plugin process exited')?a:null;});
 results.push({label:'plugin failure status and reason',passed:true,status:failure.status,attentionReason:failure.attentionReason,error:failure.lastError});
 assert.equal(events().filter(x=>x.event==='started').length,1);results.push({label:'plugin loss does not repeat physical input',passed:true});
 await client.reloadPlugin('terminal-claude-provider');await client.refreshAgent(agent.id);await wait('replacement plugin restores working turn',async()=>(await state()).status==='running');assert.equal(terminalSessionId((await state()).persistence),sid);
 await client.cancelAgent(agent.id);await wait('replacement plugin confirms physical stop',()=>events().some(x=>x.event==='interrupted'));await wait('native idle after recovered stop',async()=>(await state()).status==='idle');
 console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'plugin-death-results.json'),JSON.stringify(results,null,2));await client.close();}

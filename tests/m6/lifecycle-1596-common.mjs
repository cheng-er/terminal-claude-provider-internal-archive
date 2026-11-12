import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
import {createNativeMcpPrivateStore} from '../../stage/terminal-chat/native-mcp-private-config.mjs';
const asar=file=>pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/'+file);
export const {DaemonClient}=await import(asar('@getpaseo/client/dist/daemon-client.js'));
const {Client}=await import(asar('@modelcontextprotocol/sdk/dist/esm/client/index.js')),{StreamableHTTPClientTransport}=await import(asar('@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js'));
export const work=path.resolve(import.meta.dirname,'../..'),root=path.join(work,'artifacts/m6'),registry=path.join(root,'pty-registry'),out=path.join(root,'lifecycle-1596');
fs.mkdirSync(out,{recursive:true});
export const sha=value=>createHash('sha256').update(value).digest('hex');
export const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
export const createClient=()=>new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-lifecycle-'+randomUUID(),clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
export const rows=sid=>nativeRunStatus({directory:registry,sessionId:sid});
export const binding=sid=>read(path.join(registry,'managed',sid+'.json'));
export const issued=sid=>read(path.join(registry,'recovery-access',sid+'.json'))?.issuedOpen;
export const context=()=>read(path.join(registry,'native-mcp-context.json'));
export const coordinatorLease=()=>read(path.join(registry,'coordinator.lock'));
export const events=id=>{const file=path.join(root,'pty-fake/process.ndjson');if(!fs.existsSync(file))return [];return fs.readFileSync(file,'utf8').split('\n').slice(0,-1).filter(Boolean).map(line=>JSON.parse(line)).filter(row=>row.agentId===id);};
export const deliveryIds=b=>(read(path.join(registry,'delivery',b.runId+'.json'))?.entries??[]).map(row=>row.id).sort();
export function unknownDigests(){
 const directory=path.join(registry,'native-send-receipts'),result={};if(!fs.existsSync(directory))return result;
 for(const sid of fs.readdirSync(directory)){for(const row of rows(sid))if(row.phase!=='complete'){const file=path.join(directory,sid,row.attemptId+'.json');result[sid+'/'+row.attemptId]={phase:row.phase,sha256:sha(fs.readFileSync(file))};}}
 return result;
}
export function processInfo(pid){
 assert(Number.isSafeInteger(pid)&&pid>0);const script=`[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}';if($p){$p|Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine|ConvertTo-Json -Compress}`;
 const value=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true}).trim();return value?JSON.parse(value):null;
}
export function checkedCoordinator(){
 const lease=coordinatorLease(),ctx=context();assert(lease&&ctx&&ctx.pid===lease.pid&&ctx.bootToken===lease.token);const process=processInfo(lease.pid);assert(process?.CommandLine.includes(path.join(work,'stage/terminal-chat/coordinator.mjs'))&&process.CommandLine.includes(registry));
 return {lease,context:ctx,process,safe:{pid:process.ProcessId,created:process.CreationDate,commandHash:sha(process.CommandLine),bootHash:sha(ctx.bootToken),nonceHash:ctx.connectionNonce?sha(ctx.connectionNonce):null}};
}
export function checkedPhysical(agentId,b){
 const starts=events(agentId).filter(row=>row.event==='started-process'&&row.runId===b.runId);assert.equal(starts.length,1);const fake=processInfo(starts[0].pid);assert(fake?.CommandLine.includes(path.join(work,'tests/m6/fake-claude.mjs'))&&fake.CommandLine.includes(b.runId));
 const launcher=processInfo(fake.ParentProcessId);assert(launcher?.CommandLine.includes(path.join(work,'stage/terminal-chat/managed-launcher.mjs'))&&launcher.CommandLine.includes(b.runId));
 return {terminalId:b.terminalId,runId:b.runId,epoch:b.epoch,claudeSessionId:b.claudeSessionId,fake:{pid:fake.ProcessId,created:fake.CreationDate,commandHash:sha(fake.CommandLine)},launcher:{pid:launcher.ProcessId,created:launcher.CreationDate,commandHash:sha(launcher.CommandLine)},starts:starts.length,submitted:events(agentId).filter(row=>row.event==='started').length,deliveryIds:deliveryIds(b)};
}
export async function localConfig(b){
 const runtime=read(path.join(registry,'terminal-chat-runtime.json')),store=await createNativeMcpPrivateStore({directory:registry,privateRoot:runtime.nativeMcpPrivateRoot}),ref=b.nativeMcpLaunchContext.runConfig,owner={agentId:b.agentId,sessionId:b.acpSessionId,runId:b.runId,epoch:b.epoch,generation:ref.generation};
 const verified=await store.verifyRunConfig(ref,{expectedOwner:owner}),auth=await store.readRunAuth(ref,{expectedOwner:owner});return {ref,auth,safe:{ref,routeHash:sha(auth.routePath),configHash:verified.sha256,aclEvidenceId:verified.aclEvidenceId}};
}
export async function sdkTools(local){
 const client=new Client({name:'M6 lifecycle read-only SDK',version:'1.0.0'});try{await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:19468'+local.auth.routePath),{requestInit:{headers:{Authorization:'Bearer '+local.auth.secret}}}));const result=await client.listTools();assert(result.tools.some(tool=>tool.name==='send_agent_prompt'));return {toolCount:result.tools.length};}finally{await client.close();}
}
export async function rawProbe(local){const response=await fetch('http://127.0.0.1:19468'+local.auth.routePath,{method:'POST',headers:{authorization:'Bearer '+local.auth.secret,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:'old-owned-route',method:'tools/list'})});await response.text();return response.status;}
export async function gate(agentId,hold){await atomicJson(path.join(out,'fresh-gates',agentId+'.json'),{hold});}
export function stageWait(scenario,results,outputDirectory=out){return async(label,read,{timeoutMs=20000,pollMs=75}={})=>{const start=Date.now();fs.appendFileSync(path.join(outputDirectory,scenario+'-stages.ndjson'),JSON.stringify({event:'begin',label,timeoutMs,at:start})+'\n');while(Date.now()-start<timeoutMs){const value=await read();if(value){const row={label,passed:true,elapsedMs:Date.now()-start};results.push(row);fs.appendFileSync(path.join(outputDirectory,scenario+'-stages.ndjson'),JSON.stringify({event:'passed',...row,at:Date.now()})+'\n');return value;}await new Promise(resolve=>setTimeout(resolve,pollMs));}throw Object.assign(Error('Timed out '+label),{code:'M6_STAGE_TIMEOUT'});};}
export async function createOwned(client,title,results,wait){
 const cwd=path.join(out,title.replaceAll(' ','-'));fs.mkdirSync(cwd,{recursive:true});const agent=await client.createAgent({config:{provider:'terminal-claude',cwd,title}}),sid=terminalSessionId(agent.persistence),messageId=randomUUID();await client.sendAgentMessage(agent.id,'M6 lifecycle warmup',{messageId});
 await wait('initial physical task started',()=>events(agent.id).some(row=>row.event==='started'));await wait('initial task idle',async()=>(await client.fetchAgent(agent.id)).agent.status==='idle');const b=await wait('initial managed run ready',()=>{const value=binding(sid);return value?.state==='running'&&value.nativeMcpLaunchContext?value:null;});
 assert(rows(sid).every(row=>row.phase==='complete'));const local=await localConfig(b);const tools=await sdkTools(local);await wait('initial MCP receipts settled',()=>rows(sid).length>0&&rows(sid).every(row=>row.phase==='complete'));results.push({label:'initial official read-only MCP tools',passed:true,...tools});return {agent,sid,b,local,messageId};
}
export async function settled(sid,wait){await wait('MCP receipts all complete',()=>rows(sid).every(row=>row.phase==='complete'));}
export {assert,fs,path,atomicJson};

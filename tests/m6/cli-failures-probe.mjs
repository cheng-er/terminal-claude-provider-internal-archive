// Actual official CLI + isolated daemon. A local WS proxy withholds one exact
// admission response; it neither retries nor logs frames/credentials.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {nativeRunStatus,withNativeRunChange} from '../../stage/terminal-chat/native-run-guard.mjs';
const {WebSocket,WebSocketServer}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/ws/wrapper.mjs'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),registry=path.join(root,'pty-registry'),saved=JSON.parse(fs.readFileSync(path.join(root,'direct-cli-agents.json'),'utf8'));
const sid=terminalSessionId(saved.caller.persistence),context={directory:registry,sessionId:sid},binding=JSON.parse(fs.readFileSync(path.join(registry,'managed',sid+'.json'))),runner=path.join(registry,'launch',binding.runId+'.bin/paseo-runner.mjs');
const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('PASEO_'))delete env[key];Object.assign(env,{ELECTRON_RUN_AS_NODE:'1',NODE_OPTIONS:'',PASEO_TERMINAL_ID:binding.terminalId,PASEO_WORKSPACE_ID:binding.terminalWorkspaceId});
const results=[],children=[],sockets=new Set();let proxy,wireCount=0,heldCount=0,heldRequestId,admissionAccepted=false;
const physical=()=>fs.readFileSync(path.join(root,'pty-fake/process.ndjson'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(row=>row.agentId===saved.target.id&&row.event==='started').length;
const physicalBefore=physical();
setTimeout(()=>{console.error('CLI failure probe deadline');process.exit(1);},70000).unref();
async function wait(label,test){for(let i=0;i<400;i++){const value=await test();if(value){results.push({label,passed:true});return value;}await new Promise(r=>setTimeout(r,100));}throw Error('Timed out '+label);}
function launch(args,label){const child=spawn(process.execPath,[runner,...args],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});children.push(child);let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);return {child,done:new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>{fs.writeFileSync(path.join(root,label+'.stdout.log'),stdout);fs.writeFileSync(path.join(root,label+'.stderr.log'),stderr);resolve({code,stdout,stderr});});})};}
const rows=()=>nativeRunStatus(context).filter(row=>row.runId===binding.runId);
try{
 const rejected=launch(['send',randomUUID(),'M6 isolated rejected target','--json'],'cli-real-rejected');const rejection=await rejected.done;assert.equal(rejection.code,1);
 assert(rows().some(row=>row.ownerPid===rejected.child.pid&&row.phase==='complete'&&row.result==='rejected'));await withNativeRunChange(context,async()=>{});results.push({label:'official rejected request settles as rejected and permits run reconciliation',passed:true});
 proxy=new WebSocketServer({host:'127.0.0.1',port:0,path:'/ws'});await new Promise((resolve,reject)=>{proxy.once('listening',resolve);proxy.once('error',reject);});
 proxy.on('connection',(down,request)=>{
  const protocols=request.headers['sec-websocket-protocol']?.split(',').map(s=>s.trim());
  const up=new WebSocket('ws://127.0.0.1:19660/ws',protocols,{headers:request.headers.authorization?{Authorization:request.headers.authorization}:{}});sockets.add(down);sockets.add(up);const pending=[];
  const close=()=>{down.terminate();up.terminate();sockets.delete(down);sockets.delete(up);};down.on('error',close);up.on('error',close);down.on('close',()=>{up.terminate();sockets.delete(down);sockets.delete(up);});
  down.on('message',(bytes,binary)=>{let frame;try{frame=JSON.parse(bytes.toString());}catch{}
   if(frame?.type==='session'&&frame.message?.type==='send_agent_message_request'){
    const m=frame.message;assert.equal(m.agentId,saved.target.id);assert.equal(m.sourceAgentId,saved.caller.id);assert.equal(typeof m.requestId,'string');heldRequestId=m.requestId;wireCount++;
   }
   if(up.readyState===WebSocket.OPEN)up.send(bytes,{binary});else pending.push([bytes,binary]);
  });up.on('open',()=>{for(const [bytes,binary]of pending)up.send(bytes,{binary});pending.length=0;});
  up.on('message',(bytes,binary)=>{let frame;try{frame=JSON.parse(bytes.toString());}catch{}
   if(frame?.type==='session'&&frame.message?.type==='send_agent_message_response'&&frame.message.payload?.requestId===heldRequestId){admissionAccepted=frame.message.payload.accepted===true;heldCount++;return;}
   if(down.readyState===WebSocket.OPEN)down.send(bytes,{binary});
  });
 });
 const address=proxy.address(),unknown=launch(['send',saved.target.id,'M6 actual unknown admission','--host','ws://127.0.0.1:'+address.port+'/ws','--json'],'cli-real-unknown');
 await wait('proxy withholds the exact original admission response',()=>heldCount===1);
 const pending=await wait('native guard records original request identity while result is pending',()=>rows().find(row=>row.ownerPid===unknown.child.pid&&row.phase==='in-flight'&&row.requestId===heldRequestId));
 assert(pending.clientMessageId);assert.equal(wireCount,1);
 const writer=execFileSync('powershell',['-NoProfile','-Command','$p=Get-CimInstance Win32_Process -Filter "ProcessId='+pending.childPid+'";if(-not $p -or $p.ParentProcessId -ne '+unknown.child.pid+'){throw "Owned CLI writer identity mismatch"};$p|Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine|ConvertTo-Json'],{encoding:'utf8',windowsHide:true});fs.writeFileSync(path.join(root,'cli-unknown-owned-writer.json'),writer);
 const failure=await unknown.done;assert.equal(failure.code,1);assert.equal(admissionAccepted,true);assert.equal(physical(),physicalBefore+1);
 const outcome=rows().find(row=>row.attemptId===pending.attemptId);assert.equal(outcome.phase,'unknown');results.push({label:'lost admission response remains unknown despite real daemon execution',passed:true});
 await assert.rejects(withNativeRunChange(context,async()=>{}),e=>e.code==='NATIVE_RUN_SEND_UNRESOLVED');
 const retry=launch(['send',saved.target.id,'M6 must never be automatically repeated','--json'],'cli-real-blocked-retry');assert.equal((await retry.done).code,1);assert.equal(wireCount,1);assert.equal(rows().filter(row=>row.phase==='unknown').length,1);assert.equal(physical(),physicalBefore+1);results.push({label:'unknown blocks later send and run changes without a second wire request',passed:true});
 fs.writeFileSync(path.join(root,'cli-unknown-receipt.json'),JSON.stringify(outcome,null,2));
 console.log(JSON.stringify(results,null,2));
}finally{
 for(const socket of sockets)socket.terminate();if(proxy)await new Promise(resolve=>proxy.close(resolve));
 fs.writeFileSync(path.join(root,'cli-failures-results.json'),JSON.stringify({results,wireCount,heldCount,admissionAccepted,physicalBefore,physicalAfter:physical()},null,2));
}

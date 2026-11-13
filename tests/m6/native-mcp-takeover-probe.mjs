import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {createNativeMcpPrivateStore} from '../../stage/terminal-chat/native-mcp-private-config.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(process.env.M6_HTTPS_ROOT??'');
if(!root||!fs.existsSync(path.join(root,'run.json')))throw Error('M6_HTTPS_ROOT required');
const exitFile=process.env.M6_PROBE_EXIT_FILE;process.on('exit',code=>{try{if(exitFile)fs.writeFileSync(exitFile,String(code));}catch{}});
const run=JSON.parse(fs.readFileSync(path.join(root,'run.json'),'utf8')),registry=path.join(root,'registry'),fake=path.join(root,'fake'),results=[];
const runtime=JSON.parse(fs.readFileSync(path.join(registry,'terminal-chat-runtime.json'),'utf8')),httpsExpectation={origin:'https://127.0.0.1:'+runtime.nativeMcpHttpsPort,tlsRef:runtime.nativeMcpTlsRef};
const client=new DaemonClient({url:run.daemonUrl,clientId:'m6-local-mcp-takeover',clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const wait=async(label,read)=>{const end=Date.now()+45000;while(Date.now()<end){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,75));}throw Error('Timed out '+label);};
let parent,gate;
try{
 await client.connect();const cwd=path.join(root,'mcp-takeover-project');fs.mkdirSync(cwd,{recursive:true});parent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 pending MCP refresh'}});
 const sid=terminalSessionId(parent.persistence),binding=()=>read(path.join(registry,'managed',sid+'.json')),row=()=>read(path.join(registry,'takeover',sid+'.json'));
 const events=()=>fs.readFileSync(path.join(fake,'process.ndjson'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(e=>e.agentId===parent.id);
 await client.sendAgentMessage(parent.id,'M6 before gated takeover');await wait('source running',async()=>(await client.fetchAgent(parent.id)).agent.status==='running');await wait('source idle',async()=>(await client.fetchAgent(parent.id)).agent.status==='idle');const source=binding();
 gate=path.join(fake,'mcp-sessionstart-gate-'+parent.id+'.json');await atomicJson(gate,{hold:true});await client.sendAgentMessage(parent.id,'/take-over');
 const paused=await wait('target passed launcher verify before SessionStart',()=>events().find(e=>e.event==='waiting-sessionstart'));
 const launching=row(),jobFile=path.join(registry,'launch',paused.runId+'.json'),jobHash=sha(jobFile),launchText=JSON.stringify(launching.launch);
 const receiptFile=path.join(registry,'takeover-effects',createHash('sha256').update(launching.operation+':launch').digest('hex')+'.json'),argText=JSON.stringify(read(receiptFile).arg);
 assert.equal(launching.state,'launching');assert.equal(launching.launch.runId,paused.runId);assert(read(receiptFile).status==='applied'||read(receiptFile).status==='pending'&&read(receiptFile).dispatched===true);
 await client.refreshAgent(parent.id);const refreshed=await wait('pending branch accepts genuine fresh open',()=>{const b=binding();return b.nativeMcpLaunchContext.openGeneration!==source.nativeMcpLaunchContext.openGeneration?b:null;});
 const runtimeFile=read(path.join(registry,'terminal-chat-runtime.json')),store=await createNativeMcpPrivateStore({directory:registry,privateRoot:runtime.nativeMcpPrivateRoot,tlsVerification:runtime.nativeMcpTlsVerification}),ref=launching.launch.nativeMcpLaunchContext.runConfig;
 const auth=await store.readRunAuth(ref,{expectedOwner:{agentId:parent.id,sessionId:sid,runId:paused.runId,epoch:refreshed.epoch,generation:ref.generation},https:httpsExpectation}),caPath=path.join(runtime.nativeMcpPrivateRoot,ref.id,'ca.pem'),before=nativeRunStatus({directory:registry,sessionId:sid}).length;
 const response=await new Promise((resolve,reject)=>{const request=https.request({hostname:'127.0.0.1',port:runtime.nativeMcpHttpsPort,path:auth.routePath,method:'POST',ca:fs.readFileSync(caPath),rejectUnauthorized:true,agent:false,headers:{authorization:'Bearer '+auth.secret,'content-type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve({status:res.statusCode}));});request.setTimeout(15000,()=>request.destroy(Error('M6_TAKEOVER_TIMEOUT')));request.on('error',reject);request.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'}));});assert.equal(response.status,503);assert.equal(nativeRunStatus({directory:registry,sessionId:sid}).length,before);results.push({label:'pending target has no business receipt or upstream admission',passed:true});
 await atomicJson(gate,{hold:false});const target=await wait('same physical target commits after fresh open',()=>{const b=binding();return b.terminalVisible&&b.runId===paused.runId&&row()?.state==='done'?b:null;});
 assert.equal(target.nativeMcpLaunchContext.openGeneration,refreshed.nativeMcpLaunchContext.openGeneration);assert.deepEqual(target.nativeMcpLaunchContext.runConfig,ref);assert.equal(sha(jobFile),jobHash);assert.equal(JSON.stringify(row().launch),launchText);assert.equal(JSON.stringify(read(receiptFile).arg),argText);assert.equal(events().filter(e=>e.event==='started-process'&&e.runId===paused.runId).length,1);results.push({label:'historical launch job and receipt argument remain unchanged',passed:true});
 const execute=async label=>{
  const resultFile=path.join(fake,'mcp-result-'+parent.id+'.json');try{fs.unlinkSync(resultFile);}catch(error){if(error.code!=='ENOENT')throw error;}
  fs.writeFileSync(path.join(fake,'mcp-request-'+parent.id+'.json'),'{}');await client.sendAgentMessage(parent.id,'M6_RUN_MCP');const value=await wait(label,()=>read(resultFile));assert.equal(value.code,0,value.stderr);await wait(label+' idle',async()=>(await client.fetchAgent(parent.id)).agent.status==='idle');
 };
 await execute('target local MCP uses new formal upstream');const beforeDone=binding();await client.refreshAgent(parent.id);const done=await wait('visible done branch accepts fresh open',()=>{const b=binding();return b.nativeMcpLaunchContext.openGeneration!==beforeDone.nativeMcpLaunchContext.openGeneration?b:null;});assert.equal(done.runId,target.runId);assert.deepEqual(done.nativeMcpLaunchContext.runConfig,ref);await execute('visible refreshed local MCP');
 await new Promise(resolve=>setTimeout(resolve,1200));assert.equal(events().filter(e=>e.event==='started-process'&&e.runId===paused.runId).length,1);assert.equal(sha(jobFile),jobHash);assert(nativeRunStatus({directory:registry,sessionId:sid}).every(r=>r.phase==='complete'));results.push({label:'repeated poll has one target and all real MCP receipts settle',passed:true});
 console.log(JSON.stringify(results,null,2));
}finally{if(gate)await atomicJson(gate,{hold:false});fs.writeFileSync(path.join(root,'native-mcp-takeover-results.json'),JSON.stringify({parentId:parent?.id,results},null,2));await client.close();}

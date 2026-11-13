import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {createNativeMcpPrivateStore} from '../../stage/terminal-chat/native-mcp-private-config.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(process.env.M6_HTTPS_ROOT??'');
if(!root||!fs.existsSync(path.join(root,'run.json')))throw Error('M6_HTTPS_ROOT required');
const exitFile=process.env.M6_PROBE_EXIT_FILE;process.on('exit',code=>{try{if(exitFile)fs.writeFileSync(exitFile,String(code));}catch{}});
const run=JSON.parse(fs.readFileSync(path.join(root,'run.json'),'utf8')),registry=path.join(root,'registry'),fake=path.join(root,'fake'),results=[];
const runtime=JSON.parse(fs.readFileSync(path.join(registry,'terminal-chat-runtime.json'),'utf8')),httpsExpectation={origin:'https://127.0.0.1:'+runtime.nativeMcpHttpsPort,tlsRef:runtime.nativeMcpTlsRef};
const client=new DaemonClient({url:run.daemonUrl,clientId:'m6-coordinator-restart',clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const wait=async(label,read,timeout=60000)=>{const end=Date.now()+timeout;while(Date.now()<end){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);};
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
const request=(routePath,ca,secret)=>new Promise(resolve=>{const req=https.request({hostname:'127.0.0.1',port:runtime.nativeMcpHttpsPort,path:routePath,method:'POST',ca,rejectUnauthorized:true,agent:false,headers:{authorization:'Bearer '+secret,'content-type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve({status:res.statusCode}));});req.setTimeout(5000,()=>req.destroy(Error('TIMEOUT')));req.on('error',error=>resolve({error:error.code??error.message}));req.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'}));});
let parent;
try{
 await client.connect();const cwd=path.join(root,'restart-project');fs.mkdirSync(cwd,{recursive:true});parent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 coordinator restart'}});
 const sid=terminalSessionId(parent.persistence),binding=()=>read(path.join(registry,'managed',sid+'.json'));
 const first=await wait('initial binding carries HTTPS context',()=>{const b=binding();return b?.state==='running'&&b.nativeMcpLaunchContext?b:null;});
 await wait('initial listener available',()=>{const s=read(path.join(registry,'native-mcp-status.json'));return s?.state==='available'?s:null;});
 const execute=async label=>{const resultFile=path.join(fake,'mcp-result-'+parent.id+'.json');try{fs.unlinkSync(resultFile);}catch(error){if(error.code!=='ENOENT')throw error;}fs.writeFileSync(path.join(fake,'mcp-request-'+parent.id+'.json'),'{}');await client.sendAgentMessage(parent.id,'M6_RUN_MCP');const result=await wait(label,()=>read(resultFile));assert.equal(result.code,0,result.stderr);return result;};
 await execute('initial MCP before restart');
 const ref=first.nativeMcpLaunchContext.runConfig,owner={agentId:parent.id,sessionId:sid,runId:first.runId,epoch:first.epoch,generation:ref.generation},store=await createNativeMcpPrivateStore({directory:registry,privateRoot:runtime.nativeMcpPrivateRoot,tlsVerification:runtime.nativeMcpTlsVerification});
 const auth=await store.readRunAuth(ref,{expectedOwner:owner,https:httpsExpectation}),verified=await store.verifyRunConfig(ref,{expectedOwner:owner,https:httpsExpectation}),caPath=verified.caPath,oldLock=read(path.join(registry,'coordinator.lock'));
 assert(oldLock?.pid);
 const beforeRequests=nativeRunStatus({directory:registry,sessionId:sid}).length;
 fs.writeFileSync(path.join(registry,'stop-request.json'),JSON.stringify({token:oldLock.token}));
 await wait('old coordinator exits',()=>!alive(oldLock.pid));
 await wait('old HTTPS listener closes',()=>!fs.existsSync(path.join(registry,'coordinator.lock')));
 try{fs.unlinkSync(path.join(registry,'stop-request.json'));}catch(error){if(error.code!=='ENOENT')throw error;}
 const stale=await request(auth.routePath,fs.readFileSync(caPath),auth.secret);assert.notEqual(stale.status,200);results.push({label:'old route is unavailable after coordinator exit',passed:true,result:stale});
 await client.refreshAgent(parent.id);
 const fresh=await wait('new coordinator publishes a different lease',()=>{const lock=read(path.join(registry,'coordinator.lock')),status=read(path.join(registry,'native-mcp-status.json'));return lock&&lock.token!==oldLock.token&&status?.pid===lock.pid&&status.state==='available'?{lock,status}:null;},90000);
 const currentRuntime=JSON.parse(fs.readFileSync(path.join(registry,'terminal-chat-runtime.json'),'utf8'));assert.equal(currentRuntime.nativeMcpHttpsPort,runtime.nativeMcpHttpsPort);assert.deepEqual(currentRuntime.nativeMcpTlsRef,runtime.nativeMcpTlsRef);
 const after=await binding();assert.equal(after.runId,first.runId);assert.deepEqual(after.nativeMcpLaunchContext.runConfig,ref);assert.deepEqual(verified.tlsRef,runtime.nativeMcpTlsRef);
 await execute('MCP after new formal open');
 const rows=nativeRunStatus({directory:registry,sessionId:sid});assert(rows.length>beforeRequests);assert(rows.every(row=>row.phase==='complete'));
 fs.writeFileSync(path.join(root,'logs','coordinator-restart.json'),JSON.stringify({oldLock,freshLock:fresh.lock,stale,route:auth.routePath,runId:first.runId,receipts:rows.length},null,2));
 console.log(JSON.stringify({results,passed:true},null,2));
}catch(error){fs.writeFileSync(path.join(root,'logs','coordinator-restart-error.json'),JSON.stringify({results,error:{name:error.name,code:error.code,message:error.message,stack:error.stack}},null,2));throw error;}
finally{try{const lock=read(path.join(registry,'coordinator.lock'));if(lock)fs.writeFileSync(path.join(registry,'stop-request.json'),JSON.stringify({token:lock.token}));}catch{}await client.close();}

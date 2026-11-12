import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import http from 'node:http';
import {spawnSync,execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {wrapFakeCli} from './m6-cli-admission-fixture.mjs';
import {createNativeMcpRunAdapter,nativeRunStatus,withNativeRunChange,withNativeAdmissionRecord,assertNativeRunLease} from '../stage/terminal-chat/native-run-guard.mjs';
import {runObservedNativeCli,captureNativeCliPin} from '../stage/terminal-chat/native-cli-admission.mjs';

const root=path.resolve('artifacts/m6-b/concurrent-cli-'+Date.now()+'-'+process.pid);
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
async function until(check,ms=8000){const end=Date.now()+ms;while(!check()){if(Date.now()>end)throw Error('Fixture barrier timeout');await new Promise(r=>setTimeout(r,10));}}
async function fixture(source){
 const directory=path.join(root,randomUUID());fs.mkdirSync(directory,{recursive:true});const marker=path.join(directory,'wire.json'),backend=path.join(directory,'backend.mjs');fs.writeFileSync(backend,source?source({directory,marker}):`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify(process.argv.slice(2)));`);
 const cli=await wrapFakeCli({program:process.execPath,args:[backend]},directory),identity={agentId:'concurrent-agent',sessionId:'terminal-concurrent-cli',runId:'run-one',epoch:1},period=new AbortController();let current={identity,generation:'formal:1',state:'committed'},reader=(id,{lease})=>{assertNativeRunLease({directory,sessionId:id.sessionId},lease);return current;},upstream={url:'http://127.0.0.1:12345/mcp/agents?callerAgentId=concurrent-agent',headers:{}};
 const options={directory,waitMs:40,getRunSnapshot:(id,ctx)=>reader(id,ctx),getUpstreamSnapshot:({generation})=>({generation,upstream})},adapter=createNativeMcpRunAdapter(options),runtime={identity,generation:'formal:1',command:{program:cli.program,prefixArgs:[...cli.args]},pin:cli.admissionPin,env:{...process.env,NODE_OPTIONS:'',PASEO_AGENT_ID:identity.agentId},cwd:directory,signal:period.signal,timeoutMs:5000,stdio:['ignore','ignore','ignore']};
 return {directory,marker,backend,cli,identity,period,options,adapter,runtime,context:{directory,sessionId:identity.sessionId},setCurrent:v=>{current=v;},setReader:v=>{reader=v;},setUpstream:v=>{upstream=v;}};
}
async function mcp(f){const requestRef=randomUUID();return {...await f.adapter.begin({identity:f.identity,requestRef,httpMethod:'POST',rpcMethod:'tools/call',onReceipt:()=>{}}),requestRef};}
const complete=(f,r)=>f.adapter.complete({...r,identity:f.identity,evidence:{kind:'rpc-result',httpStatus:200,rpcId:1}});
async function waiter(f){const file=path.join(f.directory,'wait.mjs'),ready=path.join(f.directory,'wait.ready'),go=path.join(f.directory,'wait.go');fs.writeFileSync(file,`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(ready)},'ready');while(!fs.existsSync(${JSON.stringify(go)}))await new Promise(r=>setTimeout(r,10));process.exitCode=23;`);return {file,ready,go};}

test('same real adapter admits canonical default send beside long MCP and releases its lock before the original wait',async()=>{
 const f=await fixture(),parent=await mcp(f),w=await waiter(f),sender=f.adapter.createCliSender({...f.runtime,env:{...f.runtime.env,NATIVE_TEST_WAIT_SCRIPT:w.file}});let ended=false;
 const running=sender.send(['send','target','" % ! & 中文\r\n多行']).finally(()=>{ended=true;});running.catch(()=>{});
 try{await until(()=>fs.existsSync(w.ready));assert.equal(nativeRunStatus(f.context).find(r=>!r.channel).result,'admitted');assert.equal(ended,false);await assert.rejects(()=>withNativeRunChange(f.context,()=>{}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
  const child=await mcp(f);await complete(f,child);await complete(f,parent);await withNativeRunChange(f.context,()=>{});f.period.abort();await new Promise(r=>setTimeout(r,30));assert.equal(ended,false);
 }finally{fs.writeFileSync(w.go,'go');}assert.equal((await running).code,23);assert.deepEqual(JSON.parse(fs.readFileSync(f.marker,'utf8')),['send','target','" % ! & 中文\r\n多行']);
});
test('old standalone CLI still rejects every unresolved MCP and never receives the private concurrent allowance',async()=>{
 const f=await fixture();await mcp(f);await assert.rejects(()=>runObservedNativeCli({...f.context,identity:f.identity,assertCurrent:()=>{},command:{...f.runtime.command,userArgs:['send','target','message']},pin:f.runtime.pin,env:f.runtime.env,cwd:f.directory,stdio:f.runtime.stdio}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});assert.equal(fs.existsSync(f.marker),false);assert.equal(nativeRunStatus(f.context).length,1);
});
for(const mode of ['revoke-active','abort','getter-error'])test(`initial async authority read ${mode} creates no new CLI receipt`,async()=>{
 const f=await fixture(),parent=await mcp(f),entered=deferred(),release=deferred();
 f.setReader(async id=>{entered.resolve();await release.promise;if(mode==='getter-error')throw Error('synthetic local IO failure');return {identity:id,generation:'formal:1',state:'committed'};});
 const outcome=f.adapter.createCliSender(f.runtime).send(['send','target','message']).then(value=>({value}),error=>({error}));
 try{await entered.promise;if(mode==='revoke-active')await assert.rejects(()=>complete(f,parent),/lease busy/);if(mode==='abort')f.period.abort();await assert.rejects(()=>withNativeRunChange(f.context,()=>{}, {waitMs:30}),/lease busy/);}finally{release.resolve();}
 assert.ok((await outcome).error);assert.equal(fs.existsSync(f.marker),false);assert.equal(nativeRunStatus(f.context).length,1);
});
test('unknown orphan wrong identity formal generation and another unresolved CLI all reject before spawn',async()=>{
 for(const mode of ['unknown','orphan','identity','generation','cli']){
  const f=await fixture(),r=await mcp(f);let adapter=f.adapter,runtime=f.runtime;
  if(mode==='unknown')await adapter.unknown({...r,identity:f.identity,reason:'SYNTHETIC_UNKNOWN'});
  if(mode==='orphan')adapter=createNativeMcpRunAdapter(f.options);
  if(mode==='identity')runtime={...runtime,identity:{...f.identity,runId:'other-run'}};
  if(mode==='generation')runtime={...runtime,generation:'formal:old'};
  if(mode==='cli'){await complete(f,r);await assert.rejects(()=>withNativeAdmissionRecord({...f.context,identity:f.identity,assertCurrent:()=>{}},()=>{throw Error('synthetic lost writer');}));}
  const sender=adapter.createCliSender(runtime);await assert.rejects(()=>sender.send(['send','target','message']));assert.equal(fs.existsSync(f.marker),false);assert.equal(nativeRunStatus(f.context).filter(r=>!r.channel&&r.phase==='complete').length,0);
 }
});
for(const mode of ['revoke-active','abort','period','getter-error'])test(`request-ack rechecks ${mode} after async authority reading without any original business write`,async()=>{
 const f=await fixture(),parent=await mcp(f),entered=deferred(),release=deferred();let reads=0;
 f.setReader(async(id,{lease})=>{assertNativeRunLease(f.context,lease);if(++reads===3){entered.resolve();await release.promise;assertNativeRunLease(f.context,lease);if(mode==='getter-error')throw Error('synthetic local IO failure');}return {identity:f.identity,generation:mode==='period'&&reads===3?'formal:new':'formal:1',state:'committed'};});
 const sender=f.adapter.createCliSender(f.runtime),outcome=sender.send(['send','target','message']).then(value=>({value}),error=>({error}));
 try{await Promise.race([entered.promise,outcome.then(v=>{throw v.error??Error('CLI finished before request validation');})]);if(mode==='revoke-active')await assert.rejects(()=>complete(f,parent),/lease busy/);if(mode==='abort')f.period.abort();await assert.rejects(()=>withNativeRunChange(f.context,()=>{}, {waitMs:30}),/lease busy/);}finally{release.resolve();}
 const result=await outcome;assert.equal(result.value?.receipt.result,'not-started',result.error?.stack);assert.equal(result.value.receipt.phase,'complete');assert.equal(fs.existsSync(f.marker),false);assert.equal(nativeRunStatus(f.context).find(r=>r.channel==='mcp').phase,'in-flight');
});
test('sender defensively copies trusted config rejects noncanonical commands and an old formal period',async()=>{
 const f=await fixture(),sender=f.adapter.createCliSender(f.runtime);f.runtime.command.program='missing';f.runtime.command.prefixArgs.length=0;f.runtime.env.PASEO_AGENT_ID='wrong';f.runtime.identity.runId='mutated';f.runtime.pin.files.length=0;
 for(const argv of [['run','task'],['wait','target'],['agent','send','target','message'],['daemon','start']])await assert.rejects(()=>sender.send(argv),{code:'NATIVE_CLI_COMMAND_REJECTED'});
 const original={agentId:'concurrent-agent',sessionId:f.identity.sessionId,runId:'run-one',epoch:1};f.setCurrent({identity:original,generation:'formal:1',state:'committed'});assert.equal((await sender.send(['send','target','copied-runtime'])).code,0);const before=fs.readFileSync(f.marker,'utf8');
 f.setCurrent({identity:original,generation:'formal:new',state:'committed'});await assert.rejects(()=>sender.send(['send','target','message']),{code:'MCP_RUN_REJECTED'});assert.equal(nativeRunStatus(f.context).length,1);assert.equal(fs.readFileSync(f.marker,'utf8'),before);
});
test('actual changed code pin and a forged allowance fail before any CLI writer record',async()=>{
 const f=await fixture(),sender=f.adapter.createCliSender(f.runtime);fs.appendFileSync(f.runtime.pin.clientModule,'\n// changed after construction');await assert.rejects(()=>sender.send(['send','target','message']),/hash differs/);assert.deepEqual(nativeRunStatus(f.context),[]);
 const g=await fixture();await assert.rejects(()=>runObservedNativeCli({...g.context,identity:g.identity,command:{...g.runtime.command,userArgs:['send','target','message']},pin:g.runtime.pin,env:g.runtime.env,cwd:g.directory,admission:{},stdio:g.runtime.stdio}),{code:'NATIVE_CLI_ADMISSION_REQUIRED'});assert.deepEqual(nativeRunStatus(g.context),[]);
});
test('a child exiting before the audited observer gate is verified remains unknown',async()=>{
 const f=await fixture(),file=f.runtime.pin.clientModule;fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('async close(){}',"async close(){if(process.env.NATIVE_TEST_PREFLIGHT_EXIT==='1')process.exit(7);}"));
 f.runtime.pin=await captureNativeCliPin({program:f.runtime.command.program,args:f.runtime.command.prefixArgs,clientModule:file,hostModule:f.runtime.pin.hostModule,factorySpecifier:'./fixture-host.mjs'});
 await assert.rejects(()=>f.adapter.createCliSender({...f.runtime,env:{...f.runtime.env,NATIVE_TEST_PREFLIGHT_EXIT:'1'}}).send(['send','target','message']),{code:'NATIVE_CLI_START_FAILED'});assert.equal(fs.existsSync(f.marker),false);assert.equal(nativeRunStatus(f.context)[0].phase,'unknown');
});
test('request-ack exempts only the exact original own CLI row after async IO',async()=>{
 const f=await fixture(),entered=deferred(),release=deferred();let reads=0;
 f.setReader(async id=>{if(++reads===3){entered.resolve();await release.promise;}return {identity:id,generation:'formal:1',state:'committed'};});
 const outcome=f.adapter.createCliSender(f.runtime).send(['send','target','message']).then(value=>({value}),error=>({error}));await entered.promise;
 const row=nativeRunStatus(f.context)[0],file=path.join(f.directory,'native-send-receipts',f.identity.sessionId,row.attemptId+'.json');fs.writeFileSync(file,JSON.stringify({...row,requestId:'forged-own-row'}));release.resolve();
 const r=await outcome;assert.equal(r.error?.code,'NATIVE_RUN_RECEIPT_WRITE_FAILED');assert.equal(r.error.cause.code,'NATIVE_CLI_RECEIPT_MISMATCH');assert.equal(nativeRunStatus(f.context)[0].phase,'in-flight');assert.equal(fs.existsSync(f.marker),false);await assert.rejects(()=>mcp(f),{code:'MCP_RUN_UNRESOLVED'});
});
for(const failure of ['initial','request-ids','complete'])test(`CLI ${failure} journal failure never publishes a premature write or settled ack`,async()=>{
 const f=await fixture(),sender=f.adapter.createCliSender(f.runtime),rename=fs.renameSync;
 fs.renameSync=(from,to)=>{if(String(to).includes('native-send-receipts')){const row=JSON.parse(fs.readFileSync(from,'utf8'));if(!row.channel&&((failure==='initial'&&row.phase==='in-flight'&&!row.childPid)||(failure==='request-ids'&&row.phase==='in-flight'&&row.requestId)||(failure==='complete'&&row.phase==='complete')))throw Object.assign(Error('synthetic receipt write failure'),{code:'EIO'});}return rename(from,to);};
 try{if(failure==='request-ids'){const r=await sender.send(['send','target','message']);assert.equal(r.receipt.result,'not-started');}else await assert.rejects(()=>sender.send(['send','target','message']),/receipt|write/i);}finally{fs.renameSync=rename;}
 assert.equal(fs.existsSync(f.marker),failure==='complete');const rows=nativeRunStatus(f.context);if(failure==='initial')assert.equal(rows.length,0);if(failure==='complete'){assert.equal(rows[0].phase,'unknown');await assert.rejects(()=>withNativeRunChange(f.context,()=>{}),{code:'NATIVE_RUN_SEND_UNRESOLVED'});}
});
test('timeout cannot release the scoped lease while the async request check is still executing',async()=>{
 const f=await fixture(),entered=deferred(),release=deferred();let reads=0,ended=false;
 f.setReader(async(id,{lease})=>{if(++reads===3){entered.resolve();await release.promise;assertNativeRunLease(f.context,lease);}return {identity:id,generation:'formal:1',state:'committed'};});
 const sender=f.adapter.createCliSender({...f.runtime,timeoutMs:1000}),outcome=sender.send(['send','target','message']).then(value=>({value}),error=>({error})).finally(()=>{ended=true;});
 try{await Promise.race([entered.promise,outcome.then(v=>{throw v.error??Error('ended before preparation');})]);await new Promise(r=>setTimeout(r,1100));assert.equal(ended,false);await assert.rejects(()=>withNativeRunChange(f.context,()=>{}, {waitMs:30}),/lease busy/);}finally{release.resolve();}
 const r=await outcome;assert.equal(r.value?.receipt.result,'not-started',r.error?.stack);assert.equal(r.value.receipt.errorCode,'NATIVE_CLI_ADMISSION_TIMEOUT');assert.equal(fs.existsSync(f.marker),false);
});
test('period cancellation after request ack keeps an unknown receipt even after the writer exits',async()=>{
 const f=await fixture(({directory,marker})=>`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(marker)},'one-write');while(!fs.existsSync(${JSON.stringify(path.join(directory,'wire.go'))}))await new Promise(r=>setTimeout(r,10));`),sender=f.adapter.createCliSender(f.runtime),outcome=sender.send(['send','target','message']).then(value=>({value}),error=>({error}));
 await until(()=>fs.existsSync(f.marker));f.period.abort();const r=await outcome;assert.equal(r.error?.code,'NATIVE_CLI_CANCELLED');const row=nativeRunStatus(f.context)[0];assert.equal(row.phase,'unknown');
 try{process.kill(row.childPid);}catch(e){if(e.code!=='ESRCH')throw e;}await until(()=>{try{process.kill(row.childPid,0);return false;}catch(e){if(e.code==='ESRCH')return true;throw e;}});
 assert.equal(nativeRunStatus(f.context)[0].phase,'unknown');assert.equal(fs.readFileSync(f.marker,'utf8'),'one-write');await assert.rejects(()=>sender.send(['send','target','again']),{name:'AbortError'});
 const freshSender=f.adapter.createCliSender({...f.runtime,signal:new AbortController().signal});await assert.rejects(()=>freshSender.send(['send','target','again']),{code:'MCP_RUN_UNRESOLVED'});assert.equal(fs.readFileSync(f.marker,'utf8'),'one-write');
});
const listen=server=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port));});
function rpc(port,id){return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path:'/native-mcp/concurrentroute',method:'POST',headers:{Authorization:'Bearer SYNTHETIC-LOCAL-RUN-SECRET-1234567890','Content-Type':'application/json'}},res=>{const body=[];res.on('data',c=>body.push(c));res.on('error',reject);res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(body).toString()}));});req.on('error',reject);req.end(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'synthetic'}}));});}
test('real C loopback long MCP and child report finish while canonical CLI waits outside the shared lease',async()=>{
 const f=await fixture(),entered=deferred(),release=deferred();let calls=0;
 const upstream=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const m=JSON.parse(body);calls++;if(m.id===1){entered.resolve();await release.promise;}if(!res.destroyed)res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{ok:true}}));});const port=await listen(upstream);f.setUpstream({url:`http://127.0.0.1:${port}/mcp/agents?callerAgentId=concurrent-agent`,headers:{}});
 const cfile=path.join(f.directory,'C-7e27d1c.mjs');fs.writeFileSync(cfile,execFileSync('git',['show','7e27d1c:stage/terminal-chat/native-mcp-transport.mjs']));const {createNativeMcpTransport}=await import(pathToFileURL(cfile));const transport=createNativeMcpTransport({routePath:'/native-mcp/concurrentroute',secret:'SYNTHETIC-LOCAL-RUN-SECRET-1234567890',identity:f.identity,adapter:f.adapter}),local=http.createServer((req,res)=>{void transport.handle(req,res);}),localPort=await listen(local),w=await waiter(f);let sending;
 try{const long=rpc(localPort,1);await entered.promise;sending=f.adapter.createCliSender({...f.runtime,env:{...f.runtime.env,NATIVE_TEST_WAIT_SCRIPT:w.file}}).send(['send','target','message']);sending.catch(()=>{});await until(()=>fs.existsSync(w.ready));assert.equal((await rpc(localPort,2)).status,200);assert.equal(calls,2);release.resolve();assert.equal((await long).status,200);fs.writeFileSync(w.go,'go');assert.equal((await sending).code,23);await until(()=>nativeRunStatus(f.context).every(r=>r.phase==='complete'));await withNativeRunChange(f.context,()=>{});
 }finally{release.resolve();fs.writeFileSync(w.go,'go');if(sending)await sending.catch(()=>{});await transport.close();local.closeAllConnections();upstream.closeAllConnections();await Promise.all([new Promise(r=>local.close(r)),new Promise(r=>upstream.close(r))]);}
});
test('duplicate request cannot enter concurrent async request validation or receive a late ack',async()=>{
 const f=await fixture(),entry=f.runtime.command.prefixArgs[0],original=fs.readFileSync(entry,'utf8');fs.writeFileSync(entry,`const oldSend=process.send.bind(process);process.send=(m,...rest)=>{if(m.type==='request')oldSend(m);return oldSend(m,...rest);};\n`+original);
 f.runtime.pin=await captureNativeCliPin({program:f.runtime.command.program,args:f.runtime.command.prefixArgs,clientModule:f.runtime.pin.clientModule,hostModule:f.runtime.pin.hostModule,factorySpecifier:'./fixture-host.mjs'});
 const entered=deferred(),release=deferred();let reads=0;f.setReader(async id=>{if(++reads===3){entered.resolve();await release.promise;}return {identity:id,generation:'formal:1',state:'committed'};});
 const sender=f.adapter.createCliSender(f.runtime),outcome=sender.send(['send','target','message']).then(value=>({value}),error=>({error}));
 try{await Promise.race([entered.promise,outcome.then(v=>{throw v.error??Error('CLI finished before request validation');})]);await new Promise(r=>setTimeout(r,30));await assert.rejects(()=>withNativeRunChange(f.context,()=>{}, {waitMs:30}),/lease busy/);}finally{release.resolve();}
 const r=await outcome;assert.equal(r.value?.receipt.result,'not-started',r.error?.stack);assert.equal(reads,3);assert.equal(fs.existsSync(f.marker),false);
});

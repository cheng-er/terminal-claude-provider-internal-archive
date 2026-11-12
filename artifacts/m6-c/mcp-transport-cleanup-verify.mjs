// Exactly two historical failure injections plus one normal suite per runtime.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
const dir=path.resolve('artifacts/m6-c'),root=path.join(dir,'mcp-transport-cleanup-snapshot');
const source=fs.readFileSync('tests/m6-mcp-transport.test.mjs','utf8'),product=fs.readFileSync('stage/terminal-chat/native-mcp-transport.mjs');
const digest=b=>createHash('sha256').update(b).digest('hex');
if(digest(product)!=='3a05fbbff5bdee06dfede9354a0a3c90746fee68dc42c9d40ba945c8f94cc548')throw Error('Product source changed');
fs.mkdirSync(path.join(root,'tests'),{recursive:true});fs.mkdirSync(path.join(root,'stage/terminal-chat'),{recursive:true});fs.writeFileSync(path.join(root,'stage/terminal-chat/native-mcp-transport.mjs'),product);
const original=JSON.parse(fs.readFileSync(path.join(dir,'mcp-transport-hang-results.json'),'utf8'));
if(!original.experiments[1].timedOut||!original.experiments[2].timedOut)throw Error('Historical red evidence missing');
const cases=[
 {name:'lower-bind-failure',pattern:'real HTTP preserves RPC id/status and uses only trusted credentials after lock release',error:'INJECTED_SECOND_LISTENER_FAILURE',source:source.replace("await listenRandom(lower,'lower listener');","throw Object.assign(Error('INJECTED_SECOND_LISTENER_FAILURE'),{code:'EACCES'});await listenRandom(lower,'lower listener');")},
 {name:'body-fails-with-pending-begin',pattern:'downstream abort before begin returns still settles every persisted receipt unknown',error:'INJECTED_ASSERTION_BEFORE_GATE_RELEASE',source:source.replace("await waitFor(started.promise,'begin started');client.destroy();","await waitFor(started.promise,'begin started');throw Error('INJECTED_ASSERTION_BEFORE_GATE_RELEASE');client.destroy();")},
];
async function run(name,executable,args,env,deadline){
 let stdout='',stderr='',controllerKill=false;const start=Date.now();
 const child=spawn(executable,args,{env,stdio:['ignore','pipe','pipe'],windowsHide:true});child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
 const timer=setTimeout(()=>{controllerKill=true;child.kill();},deadline);
 const status=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(exitCode,signal)=>resolve({exitCode,signal}));});clearTimeout(timer);
 fs.writeFileSync(path.join(dir,'mcp-transport-cleanup-'+name+'.log'),stdout+'\nSTDERR\n'+stderr);
 return {name,...status,controllerKill,deadlineMs:deadline,durationMs:Date.now()-start,stdout,stderr};
}
const rows=[];
for(const c of cases){
 if(c.source===source)throw Error('Injection did not apply');
 const file=path.join(root,'tests',c.name+'.test.mjs');
 const probe="\nprocess.on('beforeExit',()=>console.log('CLEANUP_PROBE '+JSON.stringify({networkResources:process.getActiveResourcesInfo().filter(n=>/TCP/.test(n)),networkHandles:process._getActiveHandles().filter(h=>h.constructor.name==='Server'&&h.listening||h.constructor.name==='Socket'&&h.localPort!==undefined&&!h.destroyed).map(h=>h.constructor.name)})));\n";
 fs.writeFileSync(file,c.source+probe);
 const r=await run(c.name,process.execPath,['--test','--test-isolation=none','--test-reporter=tap','--test-name-pattern='+c.pattern,file],process.env,20000);
 const probeMatch=r.stdout.match(/CLEANUP_PROBE (.+)/),probeResult=probeMatch?JSON.parse(probeMatch[1]):null;
 const accepted=r.exitCode===1&&r.signal===null&&!r.controllerKill&&r.stdout.includes(c.error)&&probeResult?.networkResources.length===0&&probeResult?.networkHandles.length===0&&/# fail 1\b/.test(r.stdout);
 const {stdout,stderr,...row}=r;rows.push({...row,originalError:c.error,originalErrorVisible:stdout.includes(c.error),probe:probeResult,accepted});
}
// No normal reruns: exactly one complete 52-test execution for each runtime.
if(rows.every(r=>r.accepted))for(const [name,executable,env]of [['node',process.execPath,process.env],['electron','C:/Program Files/Paseo/Paseo.exe',{...process.env,ELECTRON_RUN_AS_NODE:'1'}]]){
 const prelude='data:text/javascript,'+encodeURIComponent('console.log("TEST_RUNTIME "+process.version)');
 const r=await run(name,executable,['--test','--test-isolation=none','--test-timeout=45000','--test-reporter=tap','--import='+prelude,path.resolve('tests/m6-mcp-transport.test.mjs')],env,60000);
 const number=label=>Number(r.stdout.match(new RegExp('^# '+label+' (\\d+)$','m'))?.[1]??-1);
 const {stdout,stderr,...row}=r;rows.push({...row,runtime:stdout.match(/TEST_RUNTIME (v[\w.]+)/)?.[1]??null,tests:number('tests'),pass:number('pass'),fail:number('fail'),skipped:number('skipped'),cancelled:number('cancelled'),accepted:r.exitCode===0&&!r.controllerKill&&number('tests')===52&&number('pass')===52&&number('fail')===0&&number('skipped')===0&&number('cancelled')===0});
}
const result={testSHA256:digest(source),productSHA256:digest(product),historicalRedCommit:'09bb8db',realJointTriggerKnown:false,experiments:rows};
fs.writeFileSync(path.join(dir,'mcp-transport-cleanup-verification.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));if(rows.some(r=>!r.accepted))process.exitCode=1;

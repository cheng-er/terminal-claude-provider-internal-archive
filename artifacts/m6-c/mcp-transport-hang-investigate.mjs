// Finite, isolated fixture diagnosis. Never imports daemon or installed product.
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const commit='733c6a306f7b355d15699263b4bd0b8d6d0677d4';
const root=path.resolve('artifacts/m6-c/mcp-transport-hang-snapshot');
const evidence=path.resolve('artifacts/m6-c');
const load=ref=>{const r=spawnSync('git',['show',commit+':'+ref],{encoding:'utf8'});if(r.status!==0)throw Error(r.stderr);return r.stdout;};
const testSource=load('tests/m6-mcp-transport.test.mjs'),moduleSource=load('stage/terminal-chat/native-mcp-transport.mjs');
fs.mkdirSync(path.join(root,'tests'),{recursive:true});fs.mkdirSync(path.join(root,'stage/terminal-chat'),{recursive:true});
fs.writeFileSync(path.join(root,'stage/terminal-chat/native-mcp-transport.mjs'),moduleSource);
const first='real HTTP preserves RPC id/status and uses only trusted credentials after lock release';
const abort='downstream abort before begin returns still settles every persisted receipt unknown';
const cases=[
 {name:'baseline',pattern:first,source:testSource,timeout:5000},
 {name:'lower-bind-failure',pattern:first,source:testSource.replace("});await listenRandom(lower);","});throw Object.assign(Error('INJECTED_SECOND_LISTENER_FAILURE'),{code:'EACCES'});await listenRandom(lower);"),timeout:1600},
 {name:'body-fails-with-pending-begin',pattern:abort,source:testSource.replace('await started.promise;client.destroy();await pause(10);gate.resolve();',"await started.promise;throw Error('INJECTED_ASSERTION_BEFORE_GATE_RELEASE');client.destroy();await pause(10);gate.resolve();"),timeout:1600},
 {name:'one-bind-retry',pattern:first,source:testSource.replace("function deferred()", "let listenAttempts=0;const originalListen=http.Server.prototype.listen;http.Server.prototype.listen=function(...args){if(++listenAttempts===1){queueMicrotask(()=>this.emit('error',Object.assign(Error('INJECTED_BIND_COLLISION'),{code:'EADDRINUSE'})));return this;}return originalListen.apply(this,args);};\nfunction deferred()"),timeout:5000},
];
const results=[];
for(const c of cases){
 const snapshot=path.join(root,'tests',c.name+'.test.mjs');
 // The timer is diagnostic evidence only, bounded externally by this owner.
 const diagnostic="\nsetTimeout(()=>console.log('DIAGNOSTIC '+JSON.stringify({case:"+JSON.stringify(c.name)+",resources:process.getActiveResourcesInfo(),handles:process._getActiveHandles().map(h=>({type:h.constructor.name,listening:h.listening,localPort:h.localPort,destroyed:h.destroyed}))})),450).unref();\n";
 if(c.source===testSource&&c.name!=='baseline')throw Error('Injection did not apply');
 fs.writeFileSync(snapshot,c.source+diagnostic);
 const start=Date.now();let out='',err='',timedOut=false;
 const child=spawn(process.execPath,['--test','--test-isolation=none','--test-reporter=tap','--test-name-pattern='+c.pattern,snapshot],{stdio:['ignore','pipe','pipe'],windowsHide:true});
 child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
 const timer=setTimeout(()=>{timedOut=true;child.kill();},c.timeout);
 const status=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',(exitCode,signal)=>resolve({exitCode,signal}));});clearTimeout(timer);
 const row={name:c.name,...status,ownerDeadlineMs:c.timeout,timedOut,durationMs:Date.now()-start};
 fs.writeFileSync(path.join(evidence,'mcp-transport-hang-'+c.name+'.log'),out+'\nSTDERR\n'+err);
 results.push(row);
}
const result={commit,runtime:process.version,testSHA256:createHash('sha256').update(testSource).digest('hex'),moduleSHA256:createHash('sha256').update(moduleSource).digest('hex'),realStallReproduced:false,experiments:results};
fs.writeFileSync(path.join(evidence,'mcp-transport-hang-results.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
if(results[0].exitCode!==0||!results[1].timedOut||!results[2].timedOut||results[3].exitCode!==0)process.exitCode=1;

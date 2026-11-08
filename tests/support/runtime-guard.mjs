// Test-side path assertions and transport-boundary instrumentation. This does
// not change product source or turn void input calls into acknowledged RPCs.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import cp from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {syncBuiltinESMExports,registerHooks} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
const run=process.env.M5_RUN_ROOT,sut=process.env.M5_SUT,source=process.env.M5_SOURCE_ROOT;
if(!run||!sut||!source)throw Error('Missing runner path bindings');
const within=(base,p)=>{const r=path.relative(path.resolve(base),path.resolve(p));return r===''||(!r.startsWith('..')&&!path.isAbsolute(r));};
const forbidden=[path.resolve(source,'../../../terminal-chat'),path.resolve(source,'../../../terminal-chat-state'),...(process.env.M5_FORBIDDEN_PROFILE?['.claude','.paseo'].map(n=>path.join(process.env.M5_FORBIDDEN_PROFILE,n)):[])];
const filename=p=>p instanceof URL?fileURLToPath(p):typeof p==='string'?p:null;
const append=fs.appendFileSync.bind(fs),audit=path.join(run,'boundary-'+process.pid+'.ndjson');
const nativeRealpath=fs.realpathSync.bind(fs),nativeExists=fs.existsSync.bind(fs);
const event=(type,value)=>append(audit,JSON.stringify({at:new Date().toISOString(),pid:process.pid,type,...value})+'\n');
function check(p,write=false,metadata=false,noFollowLeaf=false){p=filename(p);if(!p)return;const abs=path.resolve(p);
 // ConPTY uses OS IPC handles, not product/runtime files. No other device path
 // is exempted; this only permits the terminal worker's generated pipe names.
 if(/^\\\\\.\\pipe\\conpty-[0-9.]+-(?:in|out)$/i.test(p)){event('conpty-ipc',{write});return;}
 if(metadata&&(within(abs,run)||within(abs,sut)))return;
 if(forbidden.some(base=>within(base,abs)))throw Error('LIVE_OR_USER_CONFIG_FORBIDDEN: '+abs);
 if(write&&!within(run,abs))throw Error('WRITE_OUTSIDE_RUN_ROOT: '+abs);
 if(write){let ancestor=noFollowLeaf?path.dirname(abs):abs;for(;;){try{if(!within(run,nativeRealpath(ancestor)))throw Error('WRITE_THROUGH_LINK_OUTSIDE_RUN_ROOT: '+abs);break;}catch(e){if(e.code!=='ENOENT'||path.dirname(ancestor)===ancestor)throw e;ancestor=path.dirname(ancestor);}}}
 if(!write&&within(source,abs)&&!within(run,abs)&&!within(sut,abs))throw Error('READ_OUTSIDE_FROZEN_INPUT: '+abs);
}
for(const name of ['readFileSync','readdirSync','statSync','lstatSync','realpathSync','existsSync']){const original=fs[name];fs[name]=function(p,...args){check(p,false,!['readFileSync','readdirSync'].includes(name));return original.call(this,p,...args);};}
for(const name of ['writeFileSync','appendFileSync','mkdirSync','rmSync','rmdirSync','unlinkSync','truncateSync','chmodSync','utimesSync']){const original=fs[name];fs[name]=function(p,...args){check(p,true,false,name==='unlinkSync');return original.call(this,p,...args);};}
for(const name of ['copyFileSync','cpSync']){const original=fs[name];fs[name]=function(src,dst,...args){check(src);check(dst,true);if(filename(src)&&String(src).replaceAll('\\','/').includes('/sut/terminal-chat'))src=fs.realpathSync(src);return original.call(this,src,dst,...args);};}
const rename=fs.renameSync;fs.renameSync=function(src,dst,...args){check(src,true);check(dst,true);return rename.call(this,src,dst,...args);};
for(const name of ['writeFile','appendFile','mkdir','rm','rmdir','unlink','truncate','chmod','utimes']){const original=fsp[name];fsp[name]=async function(p,...args){check(p,true,false,name==='unlink');return original.call(this,p,...args);};}
for(const name of ['readFile','readdir','stat','lstat','realpath','access']){const original=fsp[name];fsp[name]=async function(p,...args){check(p,false,!['readFile','readdir'].includes(name));return original.call(this,p,...args);};}
for(const name of ['cp','copyFile','rename']){const original=fsp[name];fsp[name]=async function(src,dst,...args){check(src,name==='rename');check(dst,true);return original.call(this,src,dst,...args);};}
const writing=flags=>typeof flags==='number'?(flags&(fs.constants.O_WRONLY|fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_APPEND))!==0:/[wa+]/.test(flags??'r');
for(const [object,name]of [[fs,'openSync'],[fs,'open'],[fsp,'open']]){const original=object[name];object[name]=function(p,flags,...args){check(p,writing(flags));return original.call(this,p,flags,...args);};}
for(const name of ['createReadStream','createWriteStream']){const original=fs[name];fs[name]=function(p,...args){check(p,name==='createWriteStream');return original.call(this,p,...args);};}
for(const name of ['writeFile','appendFile','mkdir','rm','rmdir','unlink','truncate','chmod','utimes','readFile','readdir']){const original=fs[name];fs[name]=function(p,...args){check(p,!['readFile','readdir'].includes(name),false,name==='unlink');return original.call(this,p,...args);};}
registerHooks({resolve(specifier,context,next){const r=next(specifier,context);if(r.url.startsWith('file:'))check(new URL(r.url));return r;}});
for(const name of ['spawn','spawnSync','execFile','execFileSync']){const original=cp[name];const wrapped=function(command,args,...rest){const cmd=String(command);if(/(?:^|[\\/])claude(?:\.exe|\.cmd|\.bat)?$/i.test(cmd))throw Error('REAL_CLAUDE_FORBIDDEN');if(Array.isArray(args))args=args.map(a=>typeof a==='string'&&a.replaceAll('\\','/').includes('/sut/terminal-chat')&&fs.existsSync(a)?fs.realpathSync(a):a);const child=original.call(this,command,args,...rest);event('process',{api:name,command:cmd,args,pid:child?.pid??null});return child;};for(const symbol of Object.getOwnPropertySymbols(original))Object.defineProperty(wrapped,symbol,Object.getOwnPropertyDescriptor(original,symbol));cp[name]=wrapped;}
syncBuiltinESMExports();
for(const key of ['TERMINAL_CHAT_RUNTIME','TERMINAL_CHAT_REGISTRY','TERMINAL_MIRROR_REGISTRY','TERMINAL_CHAT_LOG_DIR','TERMINAL_CHAT_PASEO_CONFIG','M5_FAKE_ROOT'])if(process.env[key])check(process.env[key],true);
if(process.env.TERMINAL_CHAT_SDK_DIST)check(process.env.TERMINAL_CHAT_SDK_DIST);
event('bindings',{sut,run,cwd:process.cwd(),mode:'fake-only'});
// A deliberate missing-SDK fixture must fail where the product imports the SDK,
// while an independent hook that never imports it must remain usable.
if(!process.env.TERMINAL_CHAT_SDK_DIST||nativeExists(path.join(process.env.TERMINAL_CHAT_SDK_DIST,'daemon-client.js'))){
const {DaemonClient}=await import(pathToFileURL(path.join(sut,'sdk.mjs')).href);
// Never let a daemon reach the Claude provider SDK just to populate a test menu.
const nativeList=DaemonClient.prototype.listCommands;
DaemonClient.prototype.listCommands=function(request,...rest){if(request?.draftConfig?.provider==='claude'){event('native-commands-fixture',{cwd:request.draftConfig.cwd});return Promise.resolve({payload:{commands:JSON.parse(fs.readFileSync(process.env.M5_NATIVE_COMMAND_FIXTURE??path.join(run,'native-commands-fixture.json'),'utf8'))}});}return nativeList.call(this,request,...rest);};

for(const name of ['sendTerminalInput','createTerminal','killTerminal'])if(typeof DaemonClient.prototype[name]==='function'){
 const original=DaemonClient.prototype[name];DaemonClient.prototype[name]=function(...args){event('transport',{method:name,args,...(name==='killTerminal'?{stack:new Error().stack}:{})});const result=original.apply(this,args);if(name==='createTerminal'&&result?.then)result.then(value=>event('terminal-created',{terminalId:value?.terminal?.id??null,error:value?.error??null}),error=>event('terminal-create-failed',{error:String(error)}));return result;};
}
if(process.env.M5_OBSERVE_RESTART==='1'){
 const original=DaemonClient.prototype.listTerminals;
 DaemonClient.prototype.listTerminals=function(...args){const callId=randomUUID();event('list-terminals-start',{callId,stack:new Error().stack});const result=original.apply(this,args);result.then(value=>event('list-terminals-result',{callId,terminalIds:value?.terminals?.map(t=>t.id),error:value?.error}),error=>event('list-terminals-error',{callId,error:String(error)}));return result;};
 const {ManagedOwner}=await import(pathToFileURL(path.join(sut,'managed-owner.mjs')).href),tick=ManagedOwner.prototype.tick;
 ManagedOwner.prototype.tick=function(...args){const tickId=randomUUID();event('managed-tick-start',{tickId,terminalIds:args[1]?.map(t=>t.id)});const result=tick.apply(this,args);result.then(()=>event('managed-tick-end',{tickId}),error=>event('managed-tick-error',{tickId,error:String(error)}));return result;};
}
}else event('unavailable-sdk-fixture',{path:process.env.TERMINAL_CHAT_SDK_DIST,instrumented:false});
if(/^(?:off-\d+|on-\d+|denied)$/.test(process.env.TERMINAL_CHAT_ID??'')){
 const original=process.stdout.write.bind(process.stdout);let buffer='';
 process.stdout.write=function(chunk,...args){buffer+=String(chunk);for(let i;(i=buffer.indexOf('\n'))>=0;){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);let m;try{m=JSON.parse(line);}catch{}if(m?.method==='session/update'){const u=m.params.update,shape={type:u.sessionUpdate,text:u.content?.text,tool:u.toolCallId,status:u.status},serialized=JSON.stringify(shape);event('replay-output',{id:process.env.TERMINAL_CHAT_ID,hash:createHash('sha256').update(serialized).digest('hex'),type:shape.type,tool:shape.tool,status:shape.status,textHead:shape.text?.slice(0,100)});}}return original(chunk,...args);};
}

import fs from 'node:fs';
import path from 'node:path';
import {ManagedOwner,managedPath} from '../../stage/terminal-chat/managed-owner.mjs';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {ownedDirectory} from '../support/owned.mjs';
const mode=process.argv[2],owned=ownedDirectory(process.env.M5_RUN_ROOT,'lease-'+mode+'-'),directory=owned.directory;
const sid='terminal-lease',file=managedPath(directory,sid),start=Date.now(),events=[],event=(name,data={})=>events.push({name,at:Date.now()-start,...data});
const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v));};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const intent={agentId:'agent',acpSessionId:sid,activateRequest:'activate',resumeRequest:'restart',restartRequest:'restart'};
const b={agentId:'agent',acpSessionId:sid,terminalId:'hidden',runId:'run',epoch:2,state:'running',nativeArchived:false,lastRestartRequest:'restart'};
if(mode==='pending')b.recoveryRestart={requestId:'restart',runId:'run',epoch:2,status:'pending'};
const unhandled=[];process.on('unhandledRejection',e=>{unhandled.push(String(e));event('unhandled',{error:String(e)});});
let ticker,release,tickTask;
try{
 put(file,b);put(path.join(directory,'intents',sid+'.json'),intent);
 const lock=path.join(directory,'terminal-writes','recovery-'+sid+'.lock');put(lock,{pid:process.pid,token:'live-holder'});event('lease-held');
 release=setTimeout(()=>{fs.unlinkSync(lock);event('lease-released');},13500);
 const owner=new ManagedOwner({directory,runtime:{},log:(name,data)=>event(name,data)});owner.nextCleanup=Infinity;
 const nativeStop=owner.stop.bind(owner);let synchronous=true;
 owner.stop=async(...args)=>{event('stop-called',{synchronous});if(mode==='pending'){const bridge=new ManagedBridge({directory,log(){}}),stale=JSON.parse(fs.readFileSync(file));try{event('ready-at-stop',{ready:bridge.restartReady(stale,'restart','previous')});}catch(e){event('ready-at-stop',{error:String(e)});}}return nativeStop(...args);};
 owner.scheduleStop({},b,[],{bindings:{}},async()=>{},intent,file);synchronous=false;
 // Drive real owner ticks; a persistence retry must not depend on a new intent.
 ticker=setInterval(()=>{if(!tickTask)tickTask=owner.tick({},[],{bindings:{}},async()=>{}).catch(e=>event('tick-error',{error:String(e)})).finally(()=>tickTask=null);},50);
 await pause(13900);
 const deadline=Date.now()+5000;while(owner.stops.size&&Date.now()<deadline)await pause(50);
 clearInterval(ticker);ticker=null;await tickTask;
 const final=JSON.parse(fs.readFileSync(file)),bridge=new ManagedBridge({directory,log(){}});
 let readyBeforeRelease;try{readyBeforeRelease=bridge.restartReady({...b,state:'running',recoveryRestart:{requestId:'restart',runId:'run',epoch:2,status:'ready'}},'restart','previous');}catch(e){readyBeforeRelease={error:String(e)};}
 console.log(JSON.stringify({mode,events,unhandled,final,readyBeforeRelease,pendingTasks:owner.stops.size}));
}finally{clearInterval(ticker);clearTimeout(release);const receipt=owned.cleanup();if(!receipt.ok)throw Error('probe cleanup failed');}

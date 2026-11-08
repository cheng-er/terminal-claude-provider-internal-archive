import fs from 'node:fs';import path from 'node:path';
import * as product from '../../stage/terminal-chat/managed-owner.mjs';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import assert from 'node:assert/strict';
import {ownedDirectory} from '../support/owned.mjs';
const mode=process.argv[2],owned=ownedDirectory(process.env.M5_RUN_ROOT,'stop-failure-'),directory=owned.directory,sid='terminal-failure',file=product.managedPath(directory,sid),events=[],unhandled=[],start=Date.now(),pause=ms=>new Promise(r=>setTimeout(r,ms));
const put=(p,v)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(v));},intent={agentId:'agent',acpSessionId:sid,activateRequest:'activate',resumeRequest:'resume'},b={agentId:'agent',acpSessionId:sid,runId:'run',epoch:1,terminalId:'hidden',workspaceId:'project',terminalWorkspaceId:'background',state:'running',nativeArchived:false};
put(file,b);put(path.join(directory,'intents',sid+'.json'),intent);put(path.join(directory,'hidden.json'),{managedAgentId:'agent',managedSessionId:sid,runId:'run',sessionId:'session'});
process.on('unhandledRejection',e=>unhandled.push(String(e)));
const owner=new product.ManagedOwner({directory,runtime:{},log:(name,data)=>events.push({name,...data,at:Date.now()-start})});owner.nextCleanup=Infinity;
const state={bindings:{}},save=async()=>{},used=[],scheduled={label:'scheduled'},current={label:'current'},terms=[{id:'hidden',workspaceId:'background'}];let calls=0,writes=0,clock=0;
if(mode==='persistent-stop')owner.stop=async()=>{calls++;throw Error('persistent stop failure');};
if(mode==='closed-client'){scheduled.listTerminals=async()=>{throw Error('client closed');};const stop=owner.stop.bind(owner);owner.stop=async(...args)=>{calls++;return stop(...args);};}
if(mode==='current-client')owner.stop=async(client,row)=>{calls++;used.push(client.label);if(calls===1)throw Error('Terminal write lease busy');if(client!==current)throw Error('stale client reused');row.state='archived';};
if(mode==='retry-limit'){owner.now=()=>clock;owner.stop=async(_client,row)=>{calls++;row.state='archived';};owner.persist=async()=>{writes++;throw Error('persistent managed write failure');};}
if(mode==='drain'){put(path.join(directory,'terminal-writes','recovery-'+sid+'.lock'),{pid:process.pid,token:'held-until-probe-exit'});owner.stop=async(_client,row)=>{calls++;row.state='archived';};}
owner.scheduleStop(scheduled,b,mode==='closed-client'?terms:[],state,save,intent,file);
if(mode==='persistent-stop'||mode==='closed-client'){for(let i=0;i<24;i++){await pause(100);owner.retryStops?.(current,terms);}}
if(mode==='current-client'){await pause(1100);await owner.tick(current,[],state,save);await pause(150);}
if(mode==='retry-limit'){for(let i=0;i<9;i++){await pause(50);clock+=1000;await owner.tick(current,[],state,save);}await pause(100);}
let drained=false;const drainStart=Date.now(),drain=owner.drain().then(()=>drained=true,e=>events.push({name:'drain-reject',error:String(e)}));
let timer;await Promise.race([drain,new Promise(r=>timer=setTimeout(r,mode==='drain'?17000:1500))]);clearTimeout(timer);
const raw=JSON.parse(fs.readFileSync(file)),journalFile=path.join(directory,'terminal-writes','stop-'+sid+'.json'),journal=fs.existsSync(journalFile)?JSON.parse(fs.readFileSync(journalFile)):null;
let visible=raw;if(product.readStopHandoff)visible=await product.readStopHandoff(directory,sid,raw);
if(journal){
 put(path.join(directory,'coordinator.lock'),{pid:process.pid,token:'fixture-live-coordinator'});
 const bridge=new ManagedBridge({directory,log(){}});Object.assign(bridge,{sid,intent:{...intent,recoveryRequired:false},booted:true});bridge.save=async()=>{throw Error('handoff view must bypass the held write lease');};
 visible=await bridge.binding();assert.equal(visible.state,journal.binding.state);
 const nextRun={...raw,runId:'new-run',epoch:2};put(file,nextRun);assert.equal(await product.readStopHandoff(directory,sid),undefined,'old handoff cannot suppress current run refresh');assert.deepEqual(await product.readStopHandoff(directory,sid,nextRun),nextRun);put(file,raw);
}
let replay=null;if(mode==='drain'&&drained){fs.unlinkSync(path.join(directory,'terminal-writes','recovery-'+sid+'.lock'));const next=new product.ManagedOwner({directory,runtime:{},log:(name,data)=>events.push({name,...data})});next.nextCleanup=Infinity;const client={fetchAgent:async()=>({agent:{id:'agent',provider:'terminal-claude',archivedAt:'archived',persistence:{sessionId:sid}}})};await next.tick(client,[],state,save);await next.drain();replay={binding:JSON.parse(fs.readFileSync(file)),journalRemoved:!fs.existsSync(journalFile)};}
const result={mode,calls,writes,used,unhandled,events,raw,visible,journal,drained,drainMs:Date.now()-drainStart,pending:owner.stops.size,replay};
const receipt=owned.cleanup();result.cleanup=receipt.ok;console.log(JSON.stringify(result));if(!drained)process.exit(0);

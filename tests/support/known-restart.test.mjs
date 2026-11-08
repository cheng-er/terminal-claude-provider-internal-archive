// B3G-RESTART-STALE-TERMINALS: permanent product regression.
// No expected-failure inversion, skip, product patch, daemon or real process.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {ownedDirectory} from './owned.mjs';
const {ManagedOwner,managedPath}=await import(pathToFileURL(path.join(process.env.M5_SUT,'managed-owner.mjs')).href);
const {registrationPath}=await import(pathToFileURL(path.join(process.env.M5_SUT,'registration.mjs')).href);
test('B3G-RESTART-STALE-TERMINALS: killed terminal must not block ordinary restart',async t=>{
 const owned=ownedDirectory(process.env.M5_RUN_ROOT,'known-restart-'),dir=owned.directory,events=[];
 t.after(()=>{const report=owned.cleanup();console.log(JSON.stringify({gapId:'B3G-RESTART-STALE-TERMINALS',cleanup:report}));});
 const sid='terminal-known-restart',agentId='fake-agent',terminalId='fake-terminal',workspaceId='fake-workspace',runId='fake-run';
 const record={v:1,agentId,acpSessionId:sid,state:'archived',nativeArchived:false,runId,terminalId,workspaceId,lastResumeRequest:'old',lastRestartRequest:'old',terminalWorkspaceId:workspaceId};
 const intent={agentId,acpSessionId:sid,resumeRequest:'new',restartRequest:'new',pendingOptions:{model:'claude-opus-4-6',effort:'high',mode:'default'}};
 for(const [file,value]of [[managedPath(dir,sid),record],[path.join(dir,'intents',sid+'.json'),intent],[registrationPath(dir,terminalId),{managedAgentId:agentId,managedSessionId:sid,runId,ended:true}]]){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value));}
 let live=[{id:terminalId,workspaceId}],release,entered;
 const fetchEntered=new Promise(resolve=>entered=resolve),fetchGate=new Promise(resolve=>release=resolve);
 const client={createTerminal:async()=>{events.push({event:'createTerminal'});return {terminal:{id:'replacement'}};},renameTerminal:async()=>({}),listTerminals:async()=>{events.push({event:'listTerminals',ids:live.map(t=>t.id)});return {terminals:[...live]};},killTerminal:async id=>{events.push({event:'kill',id});live=live.filter(t=>t.id!==id);return {};},fetchAgent:async()=>{events.push({event:'fetchAgent-await'});entered();await fetchGate;return {agent:{id:agentId,cwd:dir,title:'fake',provider:'terminal-claude',persistence:{sessionId:sid}}};}};
 const owner=new ManagedOwner({directory:dir,runtime:{claudePath:process.execPath},log:()=>{}});owner.nextCleanup=Infinity;
 const {terminals}=await client.listTerminals();events.push({event:'tick-start',ids:terminals.map(t=>t.id)});
 const running=owner.tick(client,terminals,{bindings:{}},async()=>{});await fetchEntered;
 await client.killTerminal(terminalId);release();await running;
 const result=JSON.parse(fs.readFileSync(managedPath(dir,sid)));events.push({event:'tick-end',state:result.state,error:result.error,liveIds:live.map(t=>t.id)});
 fs.writeFileSync(path.join(process.env.M5_RUN_ROOT,'s1t-known-restart-sequence.json'),JSON.stringify({gapId:'B3G-RESTART-STALE-TERMINALS',events,result},null,2));
 assert.equal(live.length,0);assert.notEqual(result.state,'start-failed','ordinary restart consumed a stale terminal snapshot after kill');assert.equal(result.state,'starting');assert.equal(events.filter(e=>e.event==='createTerminal').length,1);
});

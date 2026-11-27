import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {atomicJson,writeRegistration} from '../../stage/terminal-chat/registration.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {exportSnapshot,MIGRATION_COMPONENT_PINS} from '../../stage/terminal-chat/native-migration-export.mjs';
import {pathToFileURL} from 'node:url';


const installRoot = process.env.P3_HOST_COMPAT_ROOT;
if (!installRoot) throw new Error('USE_HOST_COMPAT_RUNNER');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'m6-u3c-export-'));
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const electron=path.join(installRoot, 'Paseo.exe');
const official=pathToFileURL(path.join(installRoot, "resources/app.asar/node_modules/@getpaseo/server/dist/server/server/agent/") + path.sep).href;
const pins0174={
 'dist/server/server/agent/agent-storage.js':'e554d3932434d1b88142d032ef90a7629891d314d34b28fbc5e95da20f2722b5',
 'dist/server/server/atomic-file.js':'93f2a6b26e04e019cd9c6a7490880dc46cc06a75020f6d05ba3ac29afc57f36c',
 'dist/server/server/agent/agent-projections.js':'62b459c1c9f8ccccad816c219d1294a981fbb830d6045373f97c4cb71afdc568'
};
const fixtureWriterPins={...MIGRATION_COMPONENT_PINS,'0.17.4':pins0174};
function officialRun(code){
 const check=`{const fs=require('fs'),crypto=require('crypto'),base=${JSON.stringify(path.join(installRoot, "resources/app.asar/node_modules/@getpaseo/server"))},pins=${JSON.stringify(fixtureWriterPins)},version=JSON.parse(fs.readFileSync(base+'/package.json')).version;if(!Object.hasOwn(pins,version))throw Error('OFFICIAL_VERSION_MISMATCH');for(const [f,h]of Object.entries(pins[version]))if(crypto.createHash('sha256').update(fs.readFileSync(base+'/'+f)).digest('hex')!==h)throw Error('OFFICIAL_HASH_MISMATCH');}\n`;
 const p=spawnSync(electron,['-'],{input:check+code,encoding:'utf8',env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});assert.equal(p.status,0,p.stderr);assert.ok(!p.stderr,p.stderr);return p.stdout;
}
async function traditionalSnapshot(dir,sessionId,previous){
 const transcriptPath=path.join(dir,'transcripts',sessionId+'.jsonl');
 const record={v:1,terminalId:'term-1',workspaceId:'ws-1',sessionId,transcriptPath,cwd:dir,hookCwd:dir,
  event:'SessionStart',source:previous?'clear':'resume',generation:(previous?.generation??0)+1,
  runId:previous?.runId??randomUUID(),startId:randomUUID(),updatedAt:'2026-11-11T00:00:00Z',
  ended:false,endReason:null,sessions:[...(previous?.sessions??[]),{sessionId,transcriptPath}]};
 await writeRegistration(path.join(dir,'registry'),record);
 return record;
}
async function fixture(){
 const dir=fs.mkdtempSync(path.join(root,'case-')),registry=path.join(dir,'registry'),agents=path.join(dir,'agents');
 fs.mkdirSync(path.join(dir,'transcripts'));fs.mkdirSync(path.join(dir,'timelines'));
 const transcript=path.join(dir,'transcripts/claude-1.jsonl');fs.writeFileSync(transcript,JSON.stringify({type:'user',uuid:'record-1',message:{content:'BODY-SENTINEL'}})+'\n');
 const reg=await traditionalSnapshot(dir,'claude-1');
 await atomicJson(path.join(registry,'bindings.json'),{v:1,bindings:{'term-1':{agentId:'agent-1',acpSessionId:'terminal-acp-1',runId:reg.runId,archived:false}},history:[]});
 const q=new DeliveryQueue({directory:registry,terminalId:'term-1',runId:reg.runId,inspect:()=>{throw Error('must not inspect')},write:()=>{throw Error('must not write terminal')},emit:()=>{}});
 q.state.entries=[{id:'message-1',state:'delivered',sessionId:'claude-1',body:'BODY-SENTINEL',display:'BODY-SENTINEL',finishedAt:Date.now()}];q.state.recordMap={'record-1':'message-1'};q.save();q.saveArchive();await q.close();
 officialRun(`(async()=>{const fs=require('fs');const {AgentStorage}=await import(${JSON.stringify(official+'agent-storage.js')});const {InMemoryAgentTimelineStore}=await import(${JSON.stringify(official+'agent-timeline-store.js')});const logger={child(){return this},error(){},warn(){}};const storage=new AgentStorage(${JSON.stringify(agents)},logger);await storage.initialize();await storage.upsert({id:'agent-1',provider:'terminal-claude',cwd:${JSON.stringify(dir)},workspaceId:'ws-1',createdAt:'2026-11-11T00:00:00Z',updatedAt:'2026-11-11T00:00:00Z',title:'BODY-SENTINEL',labels:{test:'kept'},metadata:{arbitrary:{keep:1}},lastStatus:'idle',resumeOnStartup:true,config:{model:'readonly'},launchEnv:{TOKEN:'SECRET-SENTINEL'},persistence:{provider:'terminal-claude',sessionId:'terminal-acp-1',nativeHandle:{keep:true},metadata:{custom:{keep:2}}},unknownFutureField:{keep:3}});await storage.flush();const timeline=new InMemoryAgentTimelineStore();timeline.initialize('agent-1');timeline.append('agent-1',{type:'user_message',text:'BODY-SENTINEL',clientMessageId:'message-1'});fs.writeFileSync(${JSON.stringify(path.join(dir,'timelines/agent-1.json'))},JSON.stringify(timeline.getRows('agent-1')));})().catch(e=>{console.error(e);process.exitCode=1});`);
 const put=(ref,v)=>{fs.mkdirSync(path.dirname(path.join(dir,ref)),{recursive:true});fs.writeFileSync(path.join(dir,ref),JSON.stringify(v));};
 put('snapshot.json',{v:1,productVersion:'0.17.4',registry:'registry',agents:'agents',timelines:{'agent-1':'timelines/agent-1.json'},transcriptMap:{}});
 put('candidate.json',{synthetic:true});put('version.json',{version:'0.17.4'});put('config.json',{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId',handleMode:'plugin-id',targetPaseoVersion:'0.17.4'});
 const options={snapshotRoot:dir,snapshotManifest:path.join(dir,'snapshot.json'),candidate:path.join(dir,'candidate.json'),version:path.join(dir,'version.json'),config:path.join(dir,'config.json')};
 return {dir,put,options};
}
test('authorized 0.17.4 snapshot version is supported explicitly',async()=>{
 const f=await fixture();
 const result=exportSnapshot(f.options);
 assert.equal(result.offlineChecksPassed,true,JSON.stringify(result.issues));
 assert.equal(result.actualPaseoVersion,'0.17.4');
 assert.equal(result.inventory.agents[0].bindingMode,'traditional');
 assert.equal(result.inventory.agents[0].handle.provider,'terminal-claude');
});

import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {TitleSync} from '../../stage/terminal-chat/title-sync.mjs';import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
const temp=t=>{const d=fs.mkdtempSync(path.join(import.meta.dirname,'.test-3f-r2-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;},put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v));};
test('missing title agent skips quietly; an actual query failure still rejects',async t=>{
 const s=new TitleSync({directory:temp(t),agentId:'missing'});let updates=0;
 assert.equal(await s.apply({fetchAgent:async()=>null,updateAgent:async()=>updates++},'auto'),false);assert.equal(updates,0);assert(!fs.existsSync(s.file));await s.apply({fetchAgent:async()=>({agent:{title:null,persistence:{metadata:{title:null}}}}),updateAgent:async()=>updates++},'auto');assert.equal(updates,1);await assert.rejects(s.apply({fetchAgent:async()=>{throw Error('offline');}},'auto'),/offline/);
});
for(const scenario of ['exact exit','unknown draft','exit ignores Enter','identity changed','visible','not explicit'])test('explicit hidden restart: '+scenario,async t=>{
 const d=temp(t),sid='terminal-test',b={agentId:'agent',acpSessionId:sid,runId:'run',terminalId:'terminal',workspaceId:'project',terminalWorkspaceId:'hidden',cwd:d,claudeSessionId:'uuid',state:'running'},file=d+'/terminal.json';
 const reg={managedAgentId:'agent',managedSessionId:sid,runId:'run',terminalId:'terminal',sessionId:'uuid',transcriptPath:d+'/transcript.jsonl'};put(d+'/managed/'+sid+'.json',b);put(file,reg);fs.writeFileSync(reg.transcriptPath,'saved context');
 if(scenario==='visible')b.terminalVisible=true;
 const o=new ManagedOwner({directory:d,runtime:{hiddenTerminal:true},log(){}});let time=0,present=true;const writes=[],kills=[];o.now=()=>time;o.pause=async ms=>{time+=ms;};
 const lines=()=>['─'.repeat(60),'❯ '+(scenario==='unknown draft'?'foreign content':'/exit'),'─'.repeat(60),scenario==='exit ignores Enter'&&writes.length?'esc to interrupt':''];
 const client={listTerminals:async()=>({terminals:present?[{id:'terminal',workspaceId:'hidden'}]:[]}),captureTerminal:async()=>({lines:lines()}),sendTerminalInput:async(_id,{data})=>{writes.push(data);if(scenario==='exact exit'){put(file,{...reg,ended:true});present=false;}return {};},killTerminal:async id=>{kills.push(id);present=false;return {};} };
 if(scenario==='identity changed')put(file,{...reg,sessionId:'different'});
 if(scenario==='identity changed'){await assert.rejects(o.stop(client,b,[{id:'terminal'}],{explicitRestart:true}),/身份/);assert.equal(kills.length,0);assert.equal(writes.length,0);return;}
 await o.stop(client,b,[{id:'terminal'}],{explicitRestart:scenario!=='not explicit'});
 if(['visible','not explicit'].includes(scenario)){assert.equal(b.state,'close-timeout');assert.equal(kills.length,0);assert.equal(writes.length,0);return;}assert.equal(b.state,'archived');
 assert.deepEqual(writes,scenario==='unknown draft'?[]:['\r']);assert.equal(kills.length,scenario==='exact exit'?0:1);if(kills.length){assert.equal(b.pendingRestartNotice.text,'终端没有正常退出，已关闭并重开（保留上下文）。');assert.equal(fs.readFileSync(reg.transcriptPath,'utf8'),'saved context');}
});

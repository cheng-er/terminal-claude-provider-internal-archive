import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';

test('M5-3j queued exit cannot be submitted again by historical stableExitDraft',async t=>{
 const directory=fs.mkdtempSync(path.join(process.env.TEMP,'m5-3j-exit-once-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const b={agentId:'agent',acpSessionId:'terminal-test',runId:'run',terminalId:'terminal',workspaceId:'project',terminalWorkspaceId:'hidden',cwd:directory,claudeSessionId:'uuid',state:'running'};
 const reg={v:1,managedAgentId:b.agentId,managedSessionId:b.acpSessionId,runId:b.runId,terminalId:b.terminalId,sessionId:b.claudeSessionId,transcriptPath:directory+'/transcript.jsonl'};
 fs.mkdirSync(directory+'/managed');fs.writeFileSync(directory+'/managed/'+b.acpSessionId+'.json',JSON.stringify(b));fs.writeFileSync(directory+'/terminal.json',JSON.stringify(reg));fs.writeFileSync(reg.transcriptPath,'');
 const received=[];let present=true,draft='',exitTimer;
 t.after(()=>clearTimeout(exitTimer));
 const client={isConnected:true,listTerminals:async()=>({terminals:present?[{id:b.terminalId,workspaceId:'hidden'}]:[]}),captureTerminal:async()=>({lines:['\u2500'.repeat(60),'\u276f '+draft,'\u2500'.repeat(60),'']}),
  sendTerminalInput(id,{data}){received.push({id,data,at:Date.now()});if(data.startsWith('\x1b[200~'))draft=data.slice(6,-6);if(data==='\r'&&!exitTimer){fs.appendFileSync(reg.transcriptPath,JSON.stringify({type:'user',uuid:'exit-receipt',sessionId:reg.sessionId,message:{role:'user',content:'/exit'}})+'\n');exitTimer=setTimeout(()=>{present=false;},450);}},
  killTerminal:async()=>{present=false;return {};}};
 const owner=new ManagedOwner({directory,runtime:{hiddenTerminal:true},log(){}});
 await owner.stop(client,b,[{id:b.terminalId}],{explicitRestart:true});await owner.drain();
 fs.writeFileSync(path.join(process.env.M5_RUN_ROOT,'m5-3j-exit-once.json'),JSON.stringify({received,closed:b.state==='archived',draftRemainsUntilExitMs:450},null,2));
 assert.equal(b.state,'archived');
 assert.deepEqual(received.map(r=>r.data),['\x1b[200~/exit\x1b[201~','\r'],'one complete paste and one Enter, with no historical draft resubmission');
});

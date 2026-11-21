import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {ApprovalCards} from '../../stage/terminal-chat/server/approval.mjs';

test('launcher emits one closed diagnostic and preserves the direct exit receipt bytes',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dg-launch-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const job={runId:'invalid-job',agentId:'dg-agent',registry:root,directMcp:{},program:'relative',args:[]};
  const file=path.join(root,'job.json');
  await fs.writeFile(file,JSON.stringify(job));
  const launcher=path.resolve(import.meta.dirname,'../../stage/terminal-chat/managed-launcher.mjs');
  const result=spawnSync(process.execPath,[launcher,file],{encoding:'utf8',windowsHide:true});
  assert.equal(result.status,1);
  const receipt=await fs.readFile(path.join(root,'launch',job.runId+'.exit.json'));
  assert.deepEqual(receipt,Buffer.from('{"runId":"invalid-job","agentId":"dg-agent","code":null,"error":"Invalid launch job"}'));
  assert.deepEqual(result.stderr.trim().split(/\r?\n/).map(line=>JSON.parse(line)),[
    {event:'terminal-chat-diagnostic',code:'PROBE_FAILED',message:'Probe failed'},
  ]);
  assert.doesNotMatch(await fs.readFile(launcher,'utf8'),/console\.error|programProof/);
});

test('approval counts retain local reasons and emit one closed diagnostic per event',t=>{
  const writes=t.mock.method(process.stderr,'write',()=>true);
  const cards=new ApprovalCards('sid',()=>{});
  const params={sessionId:'sid',runId:'run',requestId:'private-card-body',questionIndex:0};
  cards.receive('_terminal_chat/permission_requested',params);
  cards.open('sid',()=>{});
  cards.receive('_terminal_chat/permission_bind',params);
  for(let i=0;i<2;i++)cards.receive('_terminal_chat/permission_requested',params);
  assert.deepEqual([...cards.diagnostics],[['APPROVAL_BINDING_MISMATCH',1],['APPROVAL_INVALID_CARD',2]]);
  assert.deepEqual(writes.mock.calls.map(call=>JSON.parse(call.arguments[0])),
    Array.from({length:3},()=>({event:'terminal-chat-diagnostic',code:'TYPE',message:'Invalid input'})));
});

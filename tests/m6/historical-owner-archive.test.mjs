import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';

test('a historical non-direct managed session archives through /exit and cannot launch or resume',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'m6-historical-owner-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const archive=path.join(root,'owner.tar');
  execFileSync('git',['archive','--output',archive,'63c1488','stage/terminal-chat/*.mjs','tests/m6/project-run-fixture.mjs'],{cwd:path.resolve(import.meta.dirname,'../..'),windowsHide:true});
  execFileSync('tar',['-xf',archive,'-C',root],{windowsHide:true});
  const {projectRun}=await import(pathToFileURL(path.join(root,'tests/m6/project-run-fixture.mjs')));
  const directory=path.join(root,'registry');
  const run=await projectRun(directory,{hiddenTerminal:true});
  await run.owner.drain();
  const owner=new ManagedOwner({directory,runtime:run.runtime,log(){}});
  t.after(()=>owner.drain());
  const read=async()=>JSON.parse(await fs.readFile(run.file));
  const initial=await read(),agent=(await run.client.fetchAgent()).agent;
  assert.equal(initial.state,'running');
  assert.equal(Boolean(initial.directMcp),false);
  assert.equal(run.state.bindings[initial.terminalId].managed,true);
  let present=true, draft='';
  const writes=[];
  Object.assign(run.client,{isConnected:true,fetchAgent:async()=>({agent:{...agent,archivedAt:new Date().toISOString()}}),
    listTerminals:async()=>({terminals:present?run.terminals:[]}),
    captureTerminal:async()=>({lines:['────────────','❯ '+draft,'────────────']}),
    sendTerminalInput:async(id,{data})=>{
      assert.equal(id,initial.terminalId);
      writes.push(data);
      if(data==='\x1b[200~/exit\x1b[201~')draft='/exit';
      if(data==='\r')present=false;
      return {};
    }});
  await owner.tick(run.client,run.terminals,run.state,run.save);
  await Promise.all(owner.stops.values());
  assert.deepEqual(writes,['\x1b[200~/exit\x1b[201~','\r']);
  const archived=await read();
  assert.equal(archived.state,'archived');
  for(const options of [{},{recoverySourceRunId:initial.runId,directRestart:true}]){
    await assert.rejects(owner.start(run.client,archived,run.file,options),{code:'DIRECT_MCP_REQUIRED'});
  }
  assert.deepEqual(await read(),archived);
  assert.equal(run.creates(),1);
});

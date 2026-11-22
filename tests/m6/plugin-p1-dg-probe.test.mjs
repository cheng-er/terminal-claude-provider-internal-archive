import assert from 'node:assert/strict';
import test from 'node:test';
import cp from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {completeDirectLaunch,recordDirectLaunch} from '../../stage/terminal-chat/direct-mcp.mjs';

test('the first direct identity probe can finish after 800 ms within startup budget',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dg-probe-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const launch=await recordDirectLaunch(directory,{runId:'dg',agentId:'agent'},process.pid,'terminal');
  const calls=[];
  const probe=t.mock.method(cp,'execFile',(_file,_args,options,callback)=>{
    calls.push(options.timeout);
    setTimeout(()=>callback(options.timeout<800?Error('probe timeout'):null,'{"createdAt":"133000000000000000"}'),Math.min(800,options.timeout));
  });
  syncBuiltinESMExports();
  t.after(()=>{probe.mock.restore();syncBuiltinESMExports();});
  await completeDirectLaunch(directory,launch,AbortSignal.timeout(1800));
  const row=JSON.parse(await fs.readFile(path.join(directory,'launch','dg.started.json')));
  assert.equal(row.createdAt,'133000000000000000');
  assert.equal(calls.length,1);
});

test('completeDirectLaunch keeps retrying with backoff after startup budget expires until identity resolves',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dg-retry-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const launch=await recordDirectLaunch(directory,{runId:'retry',agentId:'agent'},process.pid,'terminal');
  const calls=[];
  const probe=t.mock.method(cp,'execFile',(_file,_args,options,callback)=>{
    calls.push(options.timeout);
    if(calls.length===1)setTimeout(()=>callback(Error('probe timeout')),80);
    else setTimeout(()=>callback(null,'{"createdAt":"133000000000000000"}'),20);
  });
  syncBuiltinESMExports();
  t.after(()=>{probe.mock.restore();syncBuiltinESMExports();});
  const start=performance.now();
  await completeDirectLaunch(directory,launch,AbortSignal.timeout(3000),Date.now()+60);
  const elapsed=performance.now()-start;
  const record=JSON.parse(await fs.readFile(path.join(directory,'launch','retry.started.json')));
  assert.equal(calls.length,2);
  assert.ok(calls[0]>0 && calls[0]<=60);
  assert.equal(calls[1],3000);
  assert.ok(elapsed>=160,`expected backoff retry >=160 ms, got ${elapsed.toFixed(1)} ms`);
  assert.equal(record.createdAt,'133000000000000000');
  assert.equal(record.identityPending,undefined);
});

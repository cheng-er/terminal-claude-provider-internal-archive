import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const subject=()=>import('../../stage/terminal-chat/direct-mcp.mjs');
const setup=async context=>{
 const base=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/t3a/fixtures'));
 await fs.mkdir(base,{recursive:true});
 const folder=await fs.mkdtemp(path.join(base,'direct-mcp-'));
 context.after(()=>fs.rm(folder,{recursive:true,force:true}));
 return path.join(folder,'private');
};
const upstream=marker=>({url:'http://127.0.0.1:31741/mcp/agents?callerAgentId=agent',headers:{authorization:marker,'x-example':'example'}});
const sessionId='terminal-direct-fixture';
const otherId='terminal-other-fixture';

async function sweepFixture(context,{live=false,unrelated=false}={}){
 const {prepareDirectOpen}=await subject(),root=await setup(context),directory=path.join(path.dirname(root),'registry'),runId=randomUUID(),agentId=randomUUID();
 const key=prepareDirectOpen(root,otherId,upstream(randomUUID()));
 const launch=path.join(directory,'launch');
 await fs.mkdir(launch,{recursive:true});
 await fs.writeFile(path.join(launch,runId+'.json'),JSON.stringify({runId,agentId,acpSessionId:otherId,directMcp:key}));
 if(live)await fs.writeFile(path.join(launch,runId+'.started.json'),JSON.stringify({runId,agentId,pid:process.pid}));
 const unknown=path.join(path.dirname(key.path),'unrelated.json');
 if(unrelated)await fs.writeFile(unknown,'unrelated');
 return {root,directory,key,unknown};
}

test('startup sweeps a key from another session without a live registered run',async context=>{
 const {sweepDirectKeysOnStartup}=await subject(),{root,directory,key}=await sweepFixture(context);
 await sweepDirectKeysOnStartup(root,directory);
 await assert.rejects(fs.stat(key.path),{code:'ENOENT'});
});

test('startup preserves a live key from another session while deleting an orphan',async context=>{
 const {prepareDirectOpen,sweepDirectKeysOnStartup}=await subject(),{root,directory,key}=await sweepFixture(context,{live:true});
 const orphan=prepareDirectOpen(root,sessionId,upstream(randomUUID()));
 await sweepDirectKeysOnStartup(root,directory);
 await fs.access(key.path);
 await assert.rejects(fs.stat(orphan.path),{code:'ENOENT'});
});

test('startup leaves unrelated filenames untouched',async context=>{
 const {sweepDirectKeysOnStartup}=await subject(),{root,directory,unknown}=await sweepFixture(context,{unrelated:true});
 await sweepDirectKeysOnStartup(root,directory);
 assert.equal(await fs.readFile(unknown,'utf8'),'unrelated');
});

test('a header-only change produces a new protected version',async context=>{
 const {prepareDirectOpen}=await subject(),root=await setup(context);
 const previous=prepareDirectOpen(root,sessionId,upstream(randomUUID()));
 const next=prepareDirectOpen(root,sessionId,upstream(randomUUID()),previous);
 assert.notEqual(next.sha256,previous.sha256);
 assert.notEqual(next.path,previous.path);
 await fs.access(previous.path);
});

test('equal normalized headers reuse the current version and absent open never writes a key',async context=>{
 const {prepareDirectOpen}=await subject(),root=await setup(context),marker=randomUUID();
 assert.equal(prepareDirectOpen(root,sessionId,null),null);
 await assert.rejects(fs.stat(root),{code:'ENOENT'});
 const previous=prepareDirectOpen(root,sessionId,upstream(marker));
 const equal=prepareDirectOpen(root,sessionId,{...upstream(marker),headers:{'x-example':'example',Authorization:marker}},previous);
 assert.deepEqual(equal,previous);
 assert.deepEqual(await fs.readdir(path.dirname(previous.path)),[path.basename(previous.path)]);
});

test('unsafe key-directory ACL prevents the first launch',async context=>{
 const {prepareDirectOpen}=await subject(),root=await setup(context),marker=randomUUID();
 await fs.mkdir(path.join(root,'mcp'),{recursive:true});
 let launches=0;
 assert.throws(()=>{prepareDirectOpen(root,sessionId,upstream(marker));launches++;},{code:'MCP_PRIVATE_ACL_FAILED'});
 assert.equal(launches,0);
 assert.deepEqual(await fs.readdir(path.join(root,'mcp')),[]);
});

test('synthetic marker exists in exactly one key file and never in reference or CLI arguments',async context=>{
 const {prepareDirectOpen,directLaunchArgs,removeDirectKey}=await subject(),root=await setup(context),marker=randomUUID();
 const ref=prepareDirectOpen(root,sessionId,upstream(marker));
 const args=directLaunchArgs(root,sessionId,ref,['--resume','fixture-uuid']);
 assert.deepEqual(args,['--resume','fixture-uuid','--mcp-config',ref.path]);
 assert.equal(JSON.stringify({args,ref}).includes(marker),false);
 const files=await fs.readdir(root,{recursive:true,withFileTypes:true});
 const matches=[];
 for(const file of files.filter(entry=>entry.isFile())){
  const filename=path.join(file.parentPath,file.name);
  if((await fs.readFile(filename,'utf8')).includes(marker))matches.push(filename);
 }
 assert.deepEqual(matches,[ref.path]);
 removeDirectKey(root,sessionId,ref);
 assert.deepEqual(await fs.readdir(path.dirname(ref.path)),[]);
});

const run={runId:'fixture-run',agentId:'fixture-agent'};
const exit={...run,pid:1729,exitedAt:'2026-11-19T08:00:00.000Z'};
test('a stalled exit never reaches the next launch',async()=>{
 const {settleDirectRun}=await subject(),events=[];
 await assert.rejects(async()=>{
  await settleDirectRun(run,{requestStop:async()=>events.push('stop'),readExit:async()=>({...exit,exitedAt:undefined}),wait:async()=>{},attempts:2});
  events.push('launch');
 },{code:'DIRECT_MCP_EXIT_UNCONFIRMED'});
 assert.deepEqual(events,['stop']);
});

for(const reason of ['close','archive','rotate'])test(`${reason} waits for the matching actual exit before key removal`,async()=>{
 const {settleDirectRun}=await subject(),events=[];
 await settleDirectRun(run,{requestStop:async()=>events.push('stop'),readExit:async()=>{
  if(!events.includes('stop'))return {...exit,agentId:'wrong'};
  events.push('exit');return exit;
 },wait:async()=>{},attempts:2});
 events.push('delete');
 if(reason==='rotate')events.push('launch');
 assert.deepEqual(events,reason==='rotate'?['stop','exit','delete','launch']:['stop','exit','delete']);
});

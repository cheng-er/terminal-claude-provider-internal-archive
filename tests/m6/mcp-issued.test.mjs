import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {recoveryLease,touchRecovery,accessPath,readIssuedOpen,issueMcpOpen,assertIssuedOpen} from '../../stage/terminal-chat/recovery-access.mjs';
const context={ready:true,bootToken:'boot',connectionNonce:'connection'};
async function fixture(){const directory=path.resolve('artifacts/m6/issued-'+randomUUID()),sid='terminal-issued';await fs.mkdir(directory,{recursive:true});return {directory,sid};}
test('touch preserves issued authority and an old instance cannot adopt a newer open',async()=>{
 const {directory,sid}=await fixture();let first,second;
 await recoveryLease(directory,sid,async lease=>{first=await issueMcpOpen(directory,sid,{agentId:'actor',lifecycleGeneration:'first',context,lease});await touchRecovery(directory,sid);assert.deepEqual(await readIssuedOpen(directory,sid),first);second=await issueMcpOpen(directory,sid,{agentId:'actor',lifecycleGeneration:'second',context,lease});});
 assert.equal(second.ordinal,first.ordinal+1);await assert.rejects(assertIssuedOpen(directory,sid,first),e=>e.code==='MCP_OPEN_SUPERSEDED');await assertIssuedOpen(directory,sid,second);
});
test('corrupt access metadata never initializes a replacement counter',async()=>{
 const {directory,sid}=await fixture(),file=accessPath(directory,sid);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,'{broken');
 await assert.rejects(touchRecovery(directory,sid),e=>e.code==='MCP_OPEN_RECORD_CORRUPT');assert.equal(await fs.readFile(file,'utf8'),'{broken');
});
test('ordinal overflow and foreign owner preserve the exact issued record',async()=>{
 const {directory,sid}=await fixture();await recoveryLease(directory,sid,async lease=>{
  const first=await issueMcpOpen(directory,sid,{agentId:'actor',lifecycleGeneration:'first',context,lease});const raw=JSON.parse(await fs.readFile(accessPath(directory,sid),'utf8'));raw.issuedOpen={...first,ordinal:Number.MAX_SAFE_INTEGER,generation:Number.MAX_SAFE_INTEGER+'_first:boot:connection'};await fs.writeFile(accessPath(directory,sid),JSON.stringify(raw));const before=await fs.readFile(accessPath(directory,sid));
  await assert.rejects(issueMcpOpen(directory,sid,{agentId:'actor',lifecycleGeneration:'next',context,lease}),e=>e.code==='MCP_OPEN_ORDINAL_EXHAUSTED');
  await assert.rejects(issueMcpOpen(directory,sid,{agentId:'other',lifecycleGeneration:'next',context,lease}),e=>e.code==='MANAGED_IDENTITY_CONFLICT');assert.deepEqual(await fs.readFile(accessPath(directory,sid)),before);
 });
});

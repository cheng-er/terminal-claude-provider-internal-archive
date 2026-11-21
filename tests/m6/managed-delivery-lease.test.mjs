import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {withTerminalLease,beginArchive} from '../../stage/terminal-chat/terminal-lease.mjs';

test('a writer waiting for the PTY lease observes the archive seal before writing',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'delivery-seal-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const writes=[],queue=new DeliveryQueue({directory,terminalId:'pty',runId:'run',write:async(...args)=>writes.push(args),emit(){}});
 t.after(()=>queue.close());
 const frame={box:true,busy:true};
 let writer,settled=false;
 await withTerminalLease(directory,'pty',async()=>{
  writer=queue.escape(frame).finally(()=>{settled=true;});
  await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(settled,false);
  beginArchive(directory,'pty','run');
 });
 assert.equal(await writer,false);
 assert.deepEqual(writes,[]);
});

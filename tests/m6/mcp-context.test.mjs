import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createMcpContext,openGeneration,matchesOpenGeneration} from '../../stage/terminal-chat/native-mcp-context.mjs';
const fixture=(extra={})=>createMcpContext({directory:path.resolve('artifacts/m6/context'),url:'ws://127.0.0.1:19660/ws',bootToken:'boot',processCreated:'created',write:async()=>{},...extra});
test('only current connected challenge accepts a freshly composed open generation',async()=>{
 let n=0;const context=fixture({nonce:()=>String(++n)}),first=await context.connecting();assert.throws(()=>openGeneration('open',context.snapshot()));await context.connected(first);
 const generation=openGeneration('open',context.snapshot());assert(context.matches(generation));await context.invalidate();assert(!context.matches(generation));
 const second=await context.connecting();await context.connected(second);assert(!context.matches(generation));assert(context.matches(openGeneration('new',context.snapshot())));
 assert(!matchesOpenGeneration(generation,{...context.snapshot(),bootToken:'new-boot'}));
});
test('failed publication never enables the new connection',async()=>{
 const context=fixture({write:async(_file,value)=>{if(value.ready)throw Error('injected write failure');}}),nonce=await context.connecting();
 await assert.rejects(context.connected(nonce),/injected/);assert.equal(context.snapshot().ready,false);
});
test('an old connection completion cannot reactivate after disconnect',async()=>{
 let release;const gate=new Promise(resolve=>release=resolve);const context=fixture({write:async(_file,value)=>{if(value.ready)await gate;}}),nonce=await context.connecting();
 const connected=context.connected(nonce);const outcome=connected.catch(error=>error);const invalidated=context.invalidate();release();assert.equal((await outcome).code,'MCP_UPSTREAM_UNAVAILABLE');await invalidated;assert.equal(context.snapshot().ready,false);
});
test('generation bounds reject without truncating or changing the caller value',()=>{
 const context={ready:true,bootToken:'b'.repeat(36),connectionNonce:'c'.repeat(36)};assert.equal(openGeneration('a'.repeat(36),context).length,110);assert.throws(()=>openGeneration('a'.repeat(128),context),e=>e.code==='MCP_UPSTREAM_UNAVAILABLE');
});
test('disconnect during initial publication cannot turn a null nonce into connected authority',async()=>{
 let release;const gate=new Promise(resolve=>release=resolve),context=fixture({write:async()=>gate});
 const connecting=context.connecting(),outcome=connecting.catch(error=>error);const invalidated=context.invalidate();release();
 assert.equal((await outcome).code,'MCP_UPSTREAM_UNAVAILABLE');await invalidated;
 await assert.rejects(context.connected(null),e=>e.code==='MCP_UPSTREAM_UNAVAILABLE');assert.equal(context.snapshot().ready,false);
});

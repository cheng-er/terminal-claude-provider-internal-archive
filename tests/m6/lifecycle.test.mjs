import test from 'node:test';
import assert from 'node:assert/strict';
import {wrapTerminalConnection} from '../../stage/terminal-chat/provider/server/lifecycle.mjs';

function fixture(options) {
  let accept;
  const sent = [];
  const base = {version: 1, capabilities: [], onEvent(fn) {accept = fn; return () => {};}, async send(input) {sent.push(input);if(input.type==='session.open'&&!options?.delayReady)accept({type:'session.ready',sessionId:input.sessionId});}, async close() {}};
  const wrapped = wrapTerminalConnection(base, {generationFactory:()=>'g',...options});
  const events = [];
  wrapped.connection.onEvent(event => {if(event.type!=='session.ready')events.push(event);});
  return {...wrapped, events, sent, accept: event => accept(event)};
}
test('unsolicited lifecycle rejects duplicates and old generations', async () => {
  const f = fixture();
  const event = {sessionId: 's', turnId: 't', generation: 'g', sequence: 1, state: 'started'};
  f.receive({...event,generation:'old'});
  await f.connection.send({type:'session.open',sessionId:'s',config:{env:{}}});
  await new Promise(resolve=>setTimeout(resolve,1));
  f.receive(event); f.receive(event);
  f.receive({...event, generation: 'old', sequence: 9, state: 'completed'});
  assert.equal(f.events.length, 1);
  f.receive({...event, sequence: 2, state: 'completed'});
  assert.equal(f.events.at(-1).state, 'completed');
  f.receive({...event, sequence: 3});
  assert.equal(f.events.length,2);
  f.receive({...event,turnId:'new',sequence:4});
  f.receive({...event,state:'failed',sequence:5});
  assert.equal(f.events.at(-1).turnId,'new');
  await f.connection.close();
});
test('verified open replaces generation and late old events cannot claim it',async()=>{
 let generation='first';const f=fixture({generationFactory:()=>generation});
 await f.connection.send({type:'session.open',sessionId:'s',config:{env:{}}});
  await new Promise(resolve=>setTimeout(resolve,1));
 generation='second';await f.connection.send({type:'session.open',sessionId:'s',config:{env:{}}});
  await new Promise(resolve=>setTimeout(resolve,1));
 f.receive({sessionId:'s',turnId:'late',generation:'first',sequence:10,state:'started'});
 f.receive({sessionId:'s',turnId:'current',generation:'second',sequence:1,state:'started'});
 assert.equal(f.events.length,1);assert.equal(f.events[0].turnId,'current');await f.connection.close();
});
test('interrupt acknowledgement waits for terminal confirmation', async () => {
  const f = fixture();
  f.accept({type: 'session.turn', sessionId: 's', turnId: 't', state: 'started'});
  await f.connection.send({type: 'session.interrupt', sessionId: 's', requestId: 'r'});
  f.accept({type: 'request.completed', requestId: 'r'});
  assert.equal(f.events.length, 1);
  f.accept({type: 'session.turn', sessionId: 's', turnId: 't', state: 'canceled'});
  assert.equal(f.events.at(-1).type, 'request.completed');
  await f.connection.close();
});
test('unconfirmed stop fails explicitly', async () => {
  const f = fixture({stopTimeoutMs: 5});
  f.accept({type: 'session.turn', sessionId: 's', turnId: 't', state: 'started'});
  await f.connection.send({type: 'session.interrupt', sessionId: 's', requestId: 'r'});
  f.accept({type: 'request.completed', requestId: 'r'});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f.events.at(-1).error.code, 'STOP_UNCONFIRMED');
  await f.connection.close();
});
test('failed interrupt clears timer and emits one failure',async()=>{
 const f=fixture({stopTimeoutMs:5});f.accept({type:'session.turn',sessionId:'s',turnId:'t',state:'started'});
 await f.connection.send({type:'session.interrupt',sessionId:'s',requestId:'r'});
 f.accept({type:'request.failed',requestId:'r',error:{message:'inspect failed'}});
 await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(f.events.filter(event=>event.type==='request.failed').length,1);await f.connection.close();
});
test('recovery events wait for ready and preserve order during the open boundary',async()=>{
 const f=fixture({delayReady:true});
 await f.connection.send({type:'session.open',sessionId:'s',config:{env:{}}});
 f.receive({sessionId:'s',turnId:'old',generation:'g',sequence:1,state:'started'});
 assert.equal(f.events.length,0);
 f.accept({type:'session.ready',sessionId:'s'});
 f.receive({sessionId:'s',turnId:'old',generation:'g',sequence:2,state:'completed'});
 f.receive({sessionId:'s',turnId:'new',generation:'g',sequence:3,state:'started'});
 await new Promise(resolve=>setTimeout(resolve,5));
 assert.deepEqual(f.events.map(event=>event.state),['started','completed','started']);
 await f.connection.close();
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';

const transportStub = `export async function archiveProviderSession(){}
export async function readProviderCatalog(){ return {modes:[], models:[]}; }
export function bridgeConnector(){
  let status = Object.freeze({started:false});
  const state = globalThis.__dgShutdownBudgetState;
  const connect = async () => {
    status = null;
    return {
      readable: new ReadableStream({ start(){} }),
      writable: new WritableStream({ write(){} }),
    };
  };
  return Object.assign(connect, {
    shutdown(){ state.shutdownCalls++; return state.hold(); },
    forceShutdown(){ state.forceCalls++; return state.hold(); },
    exitStatus: () => status,
    waitForExit: () => state.hold(),
  });
}
`;
const modules = new Map(Object.entries({
  '@getpaseo/plugin/server/acp': 'export const runAcpProvider=({connector})=>({connect:async()=>({onEvent:()=>()=>{},close:async()=>{},send:async()=>{await connector();}})});',
  '@getpaseo/plugin/server/provider': 'export const PROVIDER_PROTOCOL_VERSION=1,negotiateProviderCapabilities=()=>[];',
  './server/host-settings': 'export function registerHostSettings(){}',
  './server/trusted-bootstrap': 'export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>({registry:"unused",runtimeFile:"unused"});',
  './server/transport.mjs': transportStub,
}));
const hooks = registerHooks({
  resolve(key, context, next) {
    if (key === '@getpaseo/plugin' || key === 'zod') return next(key, {...context,parentURL:new URL('../../deploy/plugin-p1/package.json',import.meta.url).href});
    if (modules.has(key)) return {url: 'data:text/javascript,' + encodeURIComponent(modules.get(key)), shortCircuit: true};
    return next(key, context);
  },
});
const {default: contribute} = await import('../../stage/terminal-chat/index.server.ts');
hooks.deregister();

function createStallState(t) {
  const waiters = [];
  const state = {
    shutdownCalls: 0,
    forceCalls: 0,
    hold() {
      return new Promise(resolve => { waiters.push(resolve); });
    },
  };
  globalThis.__dgShutdownBudgetState = state;
  t.after(() => {
    for (const release of waiters) release();
    delete globalThis.__dgShutdownBudgetState;
  });
  return state;
}

test('aggregate.close enforces 1500 ms total shutdown budget and emits PROBE_FAILED when forceShutdown stalls', async t => {
  const state = createStallState(t);
  const writes = t.mock.method(process.stderr, 'write', () => true);
  let provider;
  contribute({handle(){},registerProvider(value) { provider = value; }});
  const connection = await provider.connect({versions: [1], capabilities: [], launch: {command: process.execPath, args: [], env: {}}});
  await connection.send({type: 'session.open', sessionId: 'dg-stall-close', requestId: 'open-1', config: {env: {}, settings: {}}});
  const start = performance.now();
  await connection.close();
  const elapsed = performance.now() - start;
  t.diagnostic('stalled_aggregate_close_ms=' + elapsed.toFixed(1));
  assert.equal(state.forceCalls, 1);
  assert.ok(elapsed >= 1350 && elapsed <= 1800, `expected ~1500 ms (<=1800 ms), got ${elapsed.toFixed(1)} ms`);
  assert.deepEqual(
    writes.mock.calls.map(call => JSON.parse(call.arguments[0])),
    [{event: 'terminal-chat-diagnostic', code: 'PROBE_FAILED', message: 'Probe failed'}],
  );
});

test('plugin dispose enforces 1500 ms total shutdown budget and emits PROBE_FAILED when forceShutdown stalls', async t => {
  const state = createStallState(t);
  const writes = t.mock.method(process.stderr, 'write', () => true);
  let provider;
  const dispose = contribute({handle(){},registerProvider(value) { provider = value; }});
  const connection = await provider.connect({versions: [1], capabilities: [], launch: {command: process.execPath, args: [], env: {}}});
  await connection.send({type: 'session.open', sessionId: 'dg-stall-dispose', requestId: 'open-2', config: {env: {}, settings: {}}});
  const start = performance.now();
  await dispose();
  const elapsed = performance.now() - start;
  t.diagnostic('stalled_dispose_ms=' + elapsed.toFixed(1));
  assert.equal(state.forceCalls, 1);
  assert.ok(elapsed >= 1350 && elapsed <= 1800, `expected ~1500 ms (<=1800 ms), got ${elapsed.toFixed(1)} ms`);
  assert.deepEqual(
    writes.mock.calls.map(call => JSON.parse(call.arguments[0])),
    [{event: 'terminal-chat-diagnostic', code: 'PROBE_FAILED', message: 'Probe failed'}],
  );
});

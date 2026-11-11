import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const {DaemonClient} = await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root = path.resolve(import.meta.dirname, '../../artifacts/m6');
setTimeout(() => {console.error('M6 probe exceeded 35 seconds');process.exit(1);}, 35000).unref();
const reopening = process.env.M6_REOPEN === '1';
const product = process.env.M6_PRODUCT === '1';
const saved = reopening ? JSON.parse(fs.readFileSync(path.join(root, 'agent.json'), 'utf8')) : null;
const cwd = saved?.cwd ?? path.join(root, 'session-' + randomUUID());
fs.mkdirSync(cwd, {recursive: true});
const client = new DaemonClient({url: 'ws://127.0.0.1:19660/ws', clientId: 'm6-isolated-probe', clientType: 'cli', appVersion: '0.16.0-beta.1', reconnect: {enabled: false}});
const results = [];
async function waitFor(label, predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await predicate();
    if (value) { results.push({label, passed: true}); return value; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('Timed out ' + label);
}
function event(value) {
  fs.writeFileSync(path.join(cwd, 'event.tmp'), JSON.stringify(value));
  fs.renameSync(path.join(cwd, 'event.tmp'), path.join(cwd, 'event.json'));
}
let agent;
const snapshots = [];
try {
  await client.connect();
  agent = saved ?? await client.createAgent({config: {provider: product ? 'terminal-claude' : 'm6-terminal-probe', cwd, title: 'M6 isolated synthetic probe'}});
  fs.writeFileSync(path.join(root, 'agent.json'), JSON.stringify(agent, null, 2));
  const id = agent.id;
  if (reopening) {
    const before = fs.readFileSync(path.join(cwd, 'opens.ndjson'), 'utf8').trim().split('\n').length;
    await client.sendAgentMessage(id, 'synthetic persistence probe');
    await waitFor('persistent session reopened', () => fs.readFileSync(path.join(cwd, 'opens.ndjson'), 'utf8').trim().split('\n').length > before);
    const reopened = JSON.parse(fs.readFileSync(path.join(cwd, 'opens.ndjson'), 'utf8').trim().split('\n').at(-1));
  if(!product)assert.deepEqual(reopened.persistence, {version: 1, data: {probe: true}});
    assert.equal(reopened.env.PASEO_AGENT_ID, id);
    results.push({label: 'persistence and identity retained', passed: true, ...reopened});
    console.log(JSON.stringify(results, null, 2));
    process.exitCode = 0;
  } else {
  async function snapshot() {
    const value = await client.fetchAgent(id);
    snapshots.push(value);
    return value.agent;
  }
  await waitFor('session.open', () => fs.existsSync(path.join(cwd, 'opens.ndjson')));
  const open = JSON.parse(fs.readFileSync(path.join(cwd, 'opens.ndjson'), 'utf8').trim().split('\n').at(-1));
  results.push({label: 'identity boundary', agentId: id, ...open});
  assert.equal(open.env.PASEO_AGENT_ID, id);
  event({type: 'session.turn', turnId: 'autonomous-1', state: 'started'});
  await waitFor('autonomous running', async () => (await snapshot()).status === 'running');
  event({type: 'session.permission', request: {id: 'permission-1', name: 'synthetic', kind: 'tool'}});
  await waitFor('permission pending', async () => (await snapshot()).pendingPermissions?.length > 0);
  const permission = (await snapshot()).pendingPermissions[0];
  await client.respondToPermission(id, permission.id, {behavior: 'allow'});
  await waitFor('permission resolved', async () => (await snapshot()).pendingPermissions?.length === 0);
  event({type: 'session.turn', turnId: 'autonomous-1', state: 'completed'});
  await waitFor('autonomous completed', async () => (await snapshot()).status === 'idle');
  event({type: 'session.turn', turnId: 'autonomous-2', state: 'started'});
  await waitFor('second autonomous running', async () => (await snapshot()).status === 'running');
  const cancel = client.cancelAgent(id);
  await waitFor('interrupt delivered', () => fs.existsSync(path.join(cwd, 'interrupts.ndjson')));
  const afterInterrupt = await snapshot();
  assert.equal(afterInterrupt.status, 'running');
  results.push({label: 'status before terminal confirmation', status: afterInterrupt.status, activeTurn: afterInterrupt.activeTurn});
  event({type: 'session.turn', turnId: 'autonomous-2', state: 'canceled'});
  await waitFor('canceled event consumed', () => !fs.existsSync(path.join(cwd, 'event.json')));
  const interrupt = JSON.parse(fs.readFileSync(path.join(cwd, 'interrupts.ndjson'), 'utf8').trim().split('\n').at(-1));
  if(!product)event({type: 'request.completed', requestId: interrupt.requestId});
  await cancel;
  await waitFor('canceled idle', async () => (await snapshot()).status === 'idle');
  event({type: 'session.turn', turnId: 'failure-1', state: 'started'});
  await waitFor('failure running', async () => (await snapshot()).status === 'running');
  event({type: 'session.turn', turnId: 'failure-1', state: 'failed', error: {message: 'Synthetic terminal failure'}});
  await waitFor('failure error', async () => (await snapshot()).status === 'error');
  if(product){
    await client.sendAgentMessage(id,'synthetic chat input');
    await waitFor('chat running',async ()=>(await snapshot()).status==='running');
    await waitFor('chat idle',async ()=>(await snapshot()).status==='idle');
  }
  assert(results.length > 5);
  }
} finally {
  fs.writeFileSync(path.join(root, reopening ? 'reopen-results.json' : 'probe-results.json'), JSON.stringify({results, snapshots}, null, 2));
  await client.close();
}
console.log(JSON.stringify(results, null, 2));

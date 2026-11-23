import test from 'node:test';
import assert from 'node:assert/strict';
import {compareVersions, upgradeNotice} from '../../stage/terminal-chat/sdk-artifact.mjs';
import {compareVersions as legacy} from '../../stage/terminal-chat/vendor-version.mjs';

const handshake = {version: '0.16.3', serverId: 'one', permissions: ['daemon.read'], protocolVersion: 1};
const status = async () => ({serverId: 'one'});
for (const [decision, info, rpc = status] of [
  ['AVAILABLE', handshake],
  ['INCOMPATIBLE', {...handshake, version: '0.16.1'}],
  ['WRONG_IDENTITY', {...handshake, serverId: 'two'}],
  ['MISSING_CAPABILITY', {...handshake, permissions: []}],
  ['UNKNOWN_ABI', {...handshake, protocolVersion: 2}],
  ['no_server_info', null],
  ['host_unreachable', handshake, async () => {throw Error('offline');}],
]) {
  test('plugin handshake ' + decision, async () => {
    const events = [], notices = [];
    const qualified = decision === 'AVAILABLE';
    const result = compareVersions({getLastServerInfoMessage: () => info, getDaemonStatus: rpc},
      (event, fields) => events.push([event, fields]), notice => notices.push(notice));
    assert.ok(result instanceof Promise);
    assert.equal(await result, qualified);
    assert.deepEqual(notices, qualified ? [] : [upgradeNotice]);
    const [[event, fields]] = events;
    assert.equal(events.length, 1);
    assert.equal(event, qualified ? 'host-qualified' : 'host-unqualified');
    assert.ok(Number.isInteger(fields.packages) && fields.packages > 0);
    assert.deepEqual(fields, {decision, artifact: '0.16.2', packages: fields.packages, source: 'https://registry.npmjs.org'});
  });
}

test('artifact rejection precedes all host access', async () => {
  let reads = 0;
  const events = [], notices = [];
  const client = new Proxy({}, {get() {reads++; throw Error('unexpected host access');}});
  assert.equal(await compareVersions(client, event => events.push(event), notice => notices.push(notice),
    {root: import.meta.filename, fresh: true}), false);
  assert.equal(reads, 0);
  assert.deepEqual(events, ['sdk-artifact-rejected']);
  assert.deepEqual(notices, [upgradeNotice]);
});

test('unexpected qualification errors return false and omit exception details', async () => {
  const info = {...handshake, get permissions() {throw Error('private detail');}};
  const events = [];
  assert.equal(await compareVersions({getLastServerInfoMessage: () => info, getDaemonStatus: status},
    (event, fields) => events.push([event, fields])), false);
  assert.deepEqual(events, [['host-check-error', {kind: 'exception'}]]);
});

test('a failing diagnostic sink cannot reject the version check', async () => {
  const events = [];
  assert.equal(await compareVersions({getLastServerInfoMessage: () => handshake, getDaemonStatus: status},
    event => {events.push(event); throw Error('sink failed');}), false);
  assert.deepEqual(events, ['host-qualified', 'host-check-error']);
});

test('r7b handshake returns promised booleans and vendor events', async () => {
  const events = [];
  for (const version of ['0.16.3', '0.16.1']) {
    const result = legacy({getLastServerInfoMessage: () => ({...handshake, version}), getDaemonStatus: status},
      event => events.push(event));
    assert.ok(result instanceof Promise);
    assert.equal(await result, version === '0.16.3');
  }
  assert.deepEqual(events, ['vendor-version-match', 'vendor-version-mismatch']);
});

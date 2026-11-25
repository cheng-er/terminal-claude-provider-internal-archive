import test from 'node:test';
import assert from 'node:assert/strict';
import {compareVersions, upgradeNotice} from '../../stage/terminal-chat/vendor-version.mjs';
import fs from 'node:fs';

const info = {version: '0.16.3', serverId: 'one', permissions: ['daemon.read'], protocolVersion: 1};
const override = !!process.env.TERMINAL_CHAT_SDK_DIST;
for (const [decision, handshake] of [
  ['AVAILABLE', info],
  ['AVAILABLE', {...info, version: '0.16.2'}],
  ['AVAILABLE', {...info, version: '0.17.4'}],
  ['INCOMPATIBLE', {...info, version: '0.16.1'}],
  ['WRONG_IDENTITY', {...info, serverId: 'two'}],
  ['MISSING_CAPABILITY', {...info, permissions: []}],
]) {
  test('r7b qualification: ' + decision + ' ' + handshake.version, async () => {
    const events = [], notices = [];
    const client = {getLastServerInfoMessage: () => handshake, getDaemonStatus: async () => ({serverId: 'one'})};
    const qualified = decision === 'AVAILABLE';
    assert.equal(await compareVersions(client, (event, fields) => events.push([event, fields]),
      notice => notices.push(notice)), qualified);
    assert.deepEqual(events, [[qualified ? 'vendor-version-match' : 'vendor-version-mismatch',
      {vendor: '0.17.4', decision, override}]]);
    assert.deepEqual(notices, qualified ? [] : [upgradeNotice]);
  });
}

test('r7b missing vendor precedes qualification', async context => {
  const read = fs.readFileSync;
  context.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (String(file).replaceAll('\\', '/').endsWith('/vendor/VERSION.json')) throw Error('missing');
    return read(file, ...args);
  });
  const events = [], notices = [];
  let reads = 0;
  const client = new Proxy({}, {get() {reads++; throw Error('unexpected host access');}});
  assert.equal(await compareVersions(client, (event, fields) => events.push([event, fields]),
    notice => notices.push(notice)), false);
  assert.equal(reads, 0);
  assert.deepEqual(events, [['vendor-version-unavailable', {vendor: null, override}]]);
  assert.deepEqual(notices, [upgradeNotice]);
});

test('r7b unexpected qualification error fails closed even if diagnostics reject', async () => {
  const client = {getLastServerInfoMessage: () => ({...info, get permissions() {throw Error('private');}}),
    getDaemonStatus: async () => ({serverId: 'one'})};
  const events = [];
  assert.equal(await compareVersions(client, async (event, fields) => {
    events.push([event, fields]);
    throw Error('sink failed');
  }), false);
  assert.deepEqual(events, [['vendor-version-check-error', {kind: 'exception'}]]);
});

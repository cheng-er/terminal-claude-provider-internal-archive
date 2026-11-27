import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifyHost, lastHostQualification} from '../../stage/terminal-chat/runtime/host-version-gate.ts';

const id = 'srv_Capability1';
const info = (version, extra = {}) => ({version, serverId: id, permissions: ['daemon.read'], protocolVersion: 1, ...extra});
const client = (value, status = async () => ({serverId: id})) => ({getLastServerInfoMessage: () => value, getDaemonStatus: status});

test('equal capabilities admit all product versions and retain version as diagnostic', async () => {
  for (const version of ['0.16.2', '0.17.4', '0.18.0', '9.9.9', 'unexpected', null]) {
    assert.equal(await qualifyHost(client(info(version))), 'AVAILABLE', String(version));
    assert.equal(lastHostQualification().version, version);
  }
});

test('missing methods, permissions, identity and protocol produce distinct diagnoses', async () => {
  const valid = info('9.9.9');
  for (const [input, expected] of [
    [{getDaemonStatus: async () => ({serverId: id})}, 'no_server_info'],
    [{getLastServerInfoMessage: () => valid}, 'MISSING_STATUS_METHOD'],
    [client(info('9.9.9', {permissions: []})), 'MISSING_CAPABILITY'],
    [client(info('9.9.9', {protocolVersion: 2})), 'UNKNOWN_ABI'],
    [client(valid, async () => ({})), 'WRONG_IDENTITY'],
    [client(valid, async () => ({serverId: 'other'})), 'WRONG_IDENTITY'],
    [client(valid, async () => {throw Error('offline');}), 'host_unreachable'],
  ]) assert.equal(await qualifyHost(input), expected);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {assertIsolatedTarget, assertNoForeignTargets, runWithCleanup} from '../../deploy/plugin-p1-e2e/ui-screenshot.mjs';

const port = 23536;

test('connection guard accepts the isolated loopback port', () => {
  assert.deepEqual(assertIsolatedTarget(`http://127.0.0.1:${port}/settings`, port), {protocol: 'http:', hostname: '127.0.0.1', port});
  assert.deepEqual(assertIsolatedTarget(`ws://localhost:${port}/ws`, port), {protocol: 'ws:', hostname: 'localhost', port});
  assert.deepEqual(assertIsolatedTarget(`ws://[::1]:${port}/ws`, port), {protocol: 'ws:', hostname: '::1', port});
  assert.deepEqual(assertIsolatedTarget('data:image/svg+xml;base64,AA==', port), {protocol: 'data:', hostname: '', port: null});
});

test('connection guard rejects 6767 and every other port', () => {
  for (const target of [
    'ws://localhost:6767/ws',
    'http://127.0.0.1:6767/',
    `http://127.0.0.1:${port + 1}/`,
    `https://127.0.0.1:${port + 1}/`,
  ]) {
    assert.throws(() => assertIsolatedTarget(target, port), error => error.code === 'SC1_CONNECTION_GUARD' && error.target === target);
  }
});

test('connection guard rejects non-loopback hosts', () => {
  for (const target of [
    `https://plugins.paseo.sh/index.json`,
    `http://192.168.1.5:${port}/`,
    `ws://example.com:${port}/ws`,
  ]) {
    assert.throws(() => assertIsolatedTarget(target, port), error => error.code === 'SC1_CONNECTION_GUARD');
  }
  assert.throws(() => assertNoForeignTargets([`http://127.0.0.1:${port}/`, 'ws://localhost:6767/ws'], port),
    error => error.code === 'SC1_CONNECTION_GUARD');
});

test('cleanup stops the daemon and removes the isolated root when capture fails midway', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sc1-cleanup-'));
  await fsp.writeFile(path.join(root, 'marker'), 'x');
  const calls = [];
  const state = {daemonStopped: false, rootDeleted: false};
  const failure = new Error('capture failed midway');
  await assert.rejects(runWithCleanup({
    create: async () => { calls.push('create'); return {root}; },
    start: async () => { calls.push('start'); },
    capture: async () => { calls.push('capture'); throw failure; },
    stop: async () => { calls.push('stop'); state.daemonStopped = true; },
    destroy: async resource => {
      calls.push('destroy');
      await fsp.rm(resource.root, {recursive: true, force: true});
      state.rootDeleted = !fs.existsSync(resource.root);
    },
  }), error => error === failure);
  assert.deepEqual(calls, ['create', 'start', 'capture', 'stop', 'destroy']);
  assert.equal(state.daemonStopped, true);
  assert.equal(state.rootDeleted, true);
  assert.equal(fs.existsSync(root), false);
});

test('cleanup still removes the isolated root when daemon stop fails', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sc1-cleanup-stop-'));
  const calls = [];
  await assert.rejects(runWithCleanup({
    create: async () => ({root}),
    start: async () => {},
    capture: async () => { throw new Error('startup failed midway'); },
    stop: async () => { calls.push('stop'); throw new Error('daemon stop failed'); },
    destroy: async resource => { calls.push('destroy'); await fsp.rm(resource.root, {recursive: true, force: true}); },
  }), error => error.message === 'startup failed midway' && error.cleanupErrors[0].message === 'daemon stop failed');
  assert.deepEqual(calls, ['stop', 'destroy']);
  assert.equal(fs.existsSync(root), false);
});

test('cleanup runs when startup fails before capture', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sc1-cleanup-start-'));
  const calls = [];
  await assert.rejects(runWithCleanup({
    create: async () => ({root}),
    start: async () => { calls.push('start'); throw new Error('daemon start failed'); },
    capture: async () => { calls.push('capture'); },
    stop: async () => { calls.push('stop'); },
    destroy: async resource => { calls.push('destroy'); await fsp.rm(resource.root, {recursive: true, force: true}); },
  }), /daemon start failed/);
  assert.deepEqual(calls, ['start', 'stop', 'destroy']);
  assert.equal(fs.existsSync(root), false);
});

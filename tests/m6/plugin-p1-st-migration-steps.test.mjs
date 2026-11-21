import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { syncBuiltinESMExports } from 'node:module';
import { writeTrustedRootsLocator } from '../../deploy/write-trusted-roots.mjs';
import { stagePlugin } from '../../stage/terminal-chat/tools/stage-plugin.mjs';
import { freezeLegacyHistory } from '../../stage/terminal-chat/server/legacy-history/indexer.mjs';

const stageDir = path.resolve(import.meta.dirname, '../../stage/terminal-chat');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function treeHash(root) {
  const hash = createHash('sha256');
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      hash.update(JSON.stringify([path.relative(root, file), stat.isDirectory(), stat.isSymbolicLink(), stat.size]));
      if (stat.isDirectory()) walk(file);
      else if (!stat.isSymbolicLink()) hash.update(fs.readFileSync(file));
    }
  }
  walk(root);
  return hash.digest('hex');
}

async function loadSteps() {
  return import('../../deploy/plugin-migration-steps.mjs');
}

function createLocatorFixture(t, { prefix = 'st-loc-', runtimeExtra = {} } = {}) {
  const base = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pluginRoot = path.join(root, 'plugin');
  const registry = path.join(root, 'registry');
  const stateRoot = path.join(root, 'state');
  const certificateRoot = path.join(root, 'cert');
  const privateRoot = path.join(root, 'private');
  fs.mkdirSync(registry, { recursive: true });
  fs.mkdirSync(stateRoot, { recursive: true });
  fs.mkdirSync(certificateRoot, { recursive: true });
  fs.mkdirSync(privateRoot, { recursive: true });
  stagePlugin(stageDir, pluginRoot);
  const runtimeFile = path.join(registry, 'terminal-chat-runtime.json');
  const runtimeBody = {
    hiddenTerminal: true,
    managedEnabled: true,
    url: 'ws://127.0.0.1:0',
    registry,
    stateRoot,
    trustedPluginRoot: pluginRoot,
    nativeMcpPrivateRoot: privateRoot,
    nativeMcpTlsRef: { id: '50bc837c-cb57-4749-ba57-9cca0e6a6ef9' },
    ...runtimeExtra,
  };
  fs.writeFileSync(runtimeFile, JSON.stringify(runtimeBody) + '\n', 'utf8');
  const protectedRootsFile = path.join(registry, 'terminal-chat-protected-roots.json');
  const locationFile = path.join(pluginRoot, 'server', 'trusted-roots-location.ts');
  return { root, pluginRoot, registry, runtimeFile, stateRoot, certificateRoot, protectedRootsFile, locationFile };
}

function createHistoryFixture(t, { prefix = 'st-hist-' } = {}) {
  const base = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, 'source');
  const archiveParent = path.join(root, 'archive');
  fs.mkdirSync(sourceRoot, { recursive: true });
  fs.mkdirSync(archiveParent, { recursive: true });
  const archiveRoot = path.join(archiveParent, 'legacy-history');

  function entry(id, { count = 2, raw, ref = id + '.jsonl', title = 'History ' + id, bodyText = 'text ' } = {}) {
    const identity = {
      agentId: id,
      acpSessionId: 'acp-' + id,
      terminalId: 'terminal-' + id,
      runId: 'run-' + id,
      claudeSessionId: 'claude-' + id,
    };
    const bytes = Buffer.from(
      raw ?? Array.from({ length: count }, (_, i) => JSON.stringify({
        type: i % 2 ? 'assistant' : 'user',
        sessionId: identity.claudeSessionId,
        message: { content: [{ type: 'text', text: bodyText + i }] },
      })).join('\r\n') + '\r\n',
    );
    if (ref === id + '.jsonl') fs.writeFileSync(path.join(sourceRoot, ref), bytes);
    return {
      id,
      title,
      time: '2026-11-19T12:34:56.000Z',
      binding: { ...identity, managed: false, archived: true },
      managed: null,
      run: { ...identity, ended: true },
      owner: { ...identity, active: false },
      transcript: { ref, sha256: sha256(bytes) },
    };
  }

  function input(entries) {
    const bytes = Buffer.from(JSON.stringify({ v: 1, entries }));
    fs.writeFileSync(path.join(sourceRoot, 'manifest.json'), bytes);
    return { sourceRoot, archiveParent, sourceDigest: sha256(bytes) };
  }

  return { root, sourceRoot, archiveParent, archiveRoot, entry, input };
}

test('trustedLocator: plan computes exact target bytes matching writeTrustedRootsLocator without writing', async t => {
  const { createTrustedLocatorStep } = await loadSteps();
  for (const withCert of [true, false]) {
    const f = createLocatorFixture(t, { runtimeExtra: { secretTag: 'PLAN_SECRET_BODY_9911' } });
    const opts = {
      pluginRoot: f.pluginRoot,
      runtimeFile: f.runtimeFile,
      stateRoot: f.stateRoot,
      ...(withCert ? { certificateRoot: f.certificateRoot } : {}),
    };
    const step = createTrustedLocatorStep(opts);
    assert.equal(step.name, 'write-trusted-locator');

    const beforeTree = treeHash(f.root);
    const planResult = await step.plan();
    assert.equal(planResult.ok, true);
    assert.equal(treeHash(f.root), beforeTree);
    assert.equal(fs.existsSync(f.protectedRootsFile), false);
    assert.equal(fs.existsSync(f.locationFile), false);

    const serialized = JSON.stringify(planResult.summary);
    assert.equal(serialized.includes('PLAN_SECRET_BODY_9911'), false);
    assert.equal(planResult.digest, sha256(canonicalJson(planResult.summary)));
    assert.equal(planResult.summary.files.protectedRoots.path, f.protectedRootsFile);
    assert.equal(planResult.summary.files.location.path, f.locationFile);
    assert.equal(planResult.summary.files.protectedRoots.existed, false);
    assert.equal(planResult.summary.files.protectedRoots.beforeSha256, null);
    assert.equal(planResult.summary.files.location.existed, false);
    assert.equal(planResult.summary.files.location.beforeSha256, null);

    await writeTrustedRootsLocator(f.pluginRoot, f.runtimeFile, {
      stateRoot: f.stateRoot,
      ...(withCert ? { certificateRoot: f.certificateRoot } : {}),
    });
    const actualProtected = fs.readFileSync(f.protectedRootsFile);
    const actualLocation = fs.readFileSync(f.locationFile);
    assert.equal(sha256(actualProtected), planResult.summary.files.protectedRoots.afterSha256);
    assert.equal(sha256(actualLocation), planResult.summary.files.location.afterSha256);
  }
});

test('trustedLocator: apply, verify, and rollback restore non-existent targets to absent', async t => {
  const { createTrustedLocatorStep } = await loadSteps();
  const f = createLocatorFixture(t);
  const step = createTrustedLocatorStep({
    pluginRoot: f.pluginRoot,
    runtimeFile: f.runtimeFile,
    stateRoot: f.stateRoot,
    certificateRoot: f.certificateRoot,
  });

  const planResult = await step.plan();
  assert.equal(planResult.ok, true);
  const applyResult = await step.apply(planResult);
  assert.equal(applyResult.ok, true);
  assert.equal(applyResult.journal.files.protectedRoots.existed, false);
  assert.equal(applyResult.journal.files.protectedRoots.beforeBase64, null);
  assert.equal(applyResult.journal.files.protectedRoots.afterSha256, planResult.summary.files.protectedRoots.afterSha256);
  assert.equal(applyResult.journal.files.location.existed, false);
  assert.equal(applyResult.journal.files.location.beforeBase64, null);
  assert.equal(applyResult.journal.files.location.afterSha256, planResult.summary.files.location.afterSha256);

  assert.equal(fs.existsSync(f.protectedRootsFile), true);
  assert.equal(fs.existsSync(f.locationFile), true);

  const verifyResult = await step.verify(planResult);
  assert.deepEqual(verifyResult, { ok: true, code: null });

  const rollbackResult = await step.rollback(applyResult.journal);
  assert.deepEqual(rollbackResult, { ok: true, code: null });
  assert.equal(fs.existsSync(f.protectedRootsFile), false);
  assert.equal(fs.existsSync(f.locationFile), false);

  const rollbackAgain = await step.rollback(applyResult.journal);
  assert.deepEqual(rollbackAgain, { ok: true, code: null });
});

test('trustedLocator: apply, verify, and rollback restore pre-existing targets byte-for-byte', async t => {
  const { createTrustedLocatorStep } = await loadSteps();
  const f = createLocatorFixture(t);
  const prevState = path.join(f.root, 'prev-state');
  const prevCert = path.join(f.root, 'prev-cert');
  fs.mkdirSync(prevState, { recursive: true });
  fs.mkdirSync(prevCert, { recursive: true });
  await writeTrustedRootsLocator(f.pluginRoot, f.runtimeFile, {
    stateRoot: prevState,
    certificateRoot: prevCert,
  });
  const oldProtectedBytes = fs.readFileSync(f.protectedRootsFile);
  const oldLocationBytes = fs.readFileSync(f.locationFile);

  const step = createTrustedLocatorStep({
    pluginRoot: f.pluginRoot,
    runtimeFile: f.runtimeFile,
    stateRoot: f.stateRoot,
    certificateRoot: f.certificateRoot,
  });

  const planResult = await step.plan();
  assert.equal(planResult.ok, true);
  assert.equal(planResult.summary.files.protectedRoots.existed, true);
  assert.equal(planResult.summary.files.protectedRoots.beforeSha256, sha256(oldProtectedBytes));
  assert.equal(planResult.summary.files.location.existed, true);
  assert.equal(planResult.summary.files.location.beforeSha256, sha256(oldLocationBytes));

  const applyResult = await step.apply(planResult);
  assert.equal(applyResult.ok, true);
  assert.equal(applyResult.journal.files.protectedRoots.beforeBase64, oldProtectedBytes.toString('base64'));
  assert.equal(applyResult.journal.files.location.beforeBase64, oldLocationBytes.toString('base64'));
  assert.notEqual(sha256(fs.readFileSync(f.protectedRootsFile)), sha256(oldProtectedBytes));

  const verifyResult = await step.verify(planResult);
  assert.deepEqual(verifyResult, { ok: true, code: null });

  const rollbackResult = await step.rollback(applyResult.journal);
  assert.deepEqual(rollbackResult, { ok: true, code: null });
  assert.deepEqual(fs.readFileSync(f.protectedRootsFile), oldProtectedBytes);
  assert.deepEqual(fs.readFileSync(f.locationFile), oldLocationBytes);
});

test('trustedLocator: interrupted mid-apply is idempotent when retried with same planResult', async t => {
  const { createTrustedLocatorStep } = await loadSteps();
  for (const preExisting of [false, true]) {
    const f = createLocatorFixture(t);
    const prevState = path.join(f.root, 'prev-state');
    if (preExisting) {
      fs.mkdirSync(prevState, { recursive: true });
      await writeTrustedRootsLocator(f.pluginRoot, f.runtimeFile, { stateRoot: prevState });
    }
    const beforeProtected = preExisting ? fs.readFileSync(f.protectedRootsFile) : null;
    const beforeLocation = preExisting ? fs.readFileSync(f.locationFile) : null;

    const step = createTrustedLocatorStep({
      pluginRoot: f.pluginRoot,
      runtimeFile: f.runtimeFile,
      stateRoot: f.stateRoot,
      certificateRoot: f.certificateRoot,
    });
    const planResult = await step.plan();
    assert.equal(planResult.ok, true);

    const realRename = fs.promises.rename;
    const interrupt = t.mock.method(fs.promises, 'rename', async (src, dst) => {
      if (path.resolve(dst).toLowerCase() === path.resolve(f.locationFile).toLowerCase()) {
        throw Object.assign(new Error('injected mid-apply failure at ' + dst), { code: 'EIO' });
      }
      return realRename(src, dst);
    });
    syncBuiltinESMExports();
    let firstApply;
    try {
      firstApply = await step.apply(planResult);
    } finally {
      interrupt.mock.restore();
      syncBuiltinESMExports();
    }

    assert.deepEqual(firstApply, { ok: false, code: 'TRUSTED_LOCATOR_IO_ERROR', detail: 'EIO' });
    assert.equal(sha256(fs.readFileSync(f.protectedRootsFile)), planResult.summary.files.protectedRoots.afterSha256);
    if (preExisting) {
      assert.deepEqual(fs.readFileSync(f.locationFile), beforeLocation);
    } else {
      assert.equal(fs.existsSync(f.locationFile), false);
    }

    const retryApply = await step.apply(planResult);
    assert.equal(retryApply.ok, true);
    assert.equal(sha256(fs.readFileSync(f.protectedRootsFile)), planResult.summary.files.protectedRoots.afterSha256);
    assert.equal(sha256(fs.readFileSync(f.locationFile)), planResult.summary.files.location.afterSha256);
    assert.equal(retryApply.journal.files.protectedRoots.existed, preExisting);
    assert.equal(
      retryApply.journal.files.protectedRoots.beforeBase64,
      preExisting ? beforeProtected.toString('base64') : null,
    );
    assert.equal(retryApply.journal.files.location.existed, preExisting);
    assert.equal(
      retryApply.journal.files.location.beforeBase64,
      preExisting ? beforeLocation.toString('base64') : null,
    );

    const verifyResult = await step.verify(planResult);
    assert.deepEqual(verifyResult, { ok: true, code: null });

    const rollbackResult = await step.rollback(retryApply.journal);
    assert.deepEqual(rollbackResult, { ok: true, code: null });
    if (preExisting) {
      assert.deepEqual(fs.readFileSync(f.protectedRootsFile), beforeProtected);
      assert.deepEqual(fs.readFileSync(f.locationFile), beforeLocation);
    } else {
      assert.equal(fs.existsSync(f.protectedRootsFile), false);
      assert.equal(fs.existsSync(f.locationFile), false);
    }
  }
});

test('trustedLocator: apply rejects drift after plan with TRUSTED_LOCATOR_DRIFT and zero writes', async t => {
  const { createTrustedLocatorStep } = await loadSteps();
  const f = createLocatorFixture(t);
  const step = createTrustedLocatorStep({
    pluginRoot: f.pluginRoot,
    runtimeFile: f.runtimeFile,
    stateRoot: f.stateRoot,
    certificateRoot: f.certificateRoot,
  });

  const planResult = await step.plan();
  assert.equal(planResult.ok, true);

  fs.writeFileSync(f.protectedRootsFile, '{"drifted":true}\n', 'utf8');
  const beforeTree = treeHash(f.root);
  const applyResult = await step.apply(planResult);
  assert.deepEqual(applyResult, { ok: false, code: 'TRUSTED_LOCATOR_DRIFT' });
  assert.equal(treeHash(f.root), beforeTree);
  assert.equal(fs.existsSync(f.locationFile), false);
});

test('trustedLocator: verify rejects missing or tampered files with TRUSTED_LOCATOR_MISMATCH', async t => {
  const { createTrustedLocatorStep } = await loadSteps();
  const f = createLocatorFixture(t);
  const step = createTrustedLocatorStep({
    pluginRoot: f.pluginRoot,
    runtimeFile: f.runtimeFile,
    stateRoot: f.stateRoot,
    certificateRoot: f.certificateRoot,
  });

  const planResult = await step.plan();
  assert.equal(planResult.ok, true);
  assert.deepEqual(await step.verify(planResult), { ok: false, code: 'TRUSTED_LOCATOR_MISMATCH' });

  const applyResult = await step.apply(planResult);
  assert.equal(applyResult.ok, true);
  assert.deepEqual(await step.verify(planResult), { ok: true, code: null });

  const savedLocation = fs.readFileSync(f.locationFile);
  fs.writeFileSync(f.locationFile, 'export const description = "tampered";\n', 'utf8');
  assert.deepEqual(await step.verify(planResult), { ok: false, code: 'TRUSTED_LOCATOR_MISMATCH' });

  fs.writeFileSync(f.locationFile, savedLocation);
  fs.unlinkSync(f.protectedRootsFile);
  assert.deepEqual(await step.verify(planResult), { ok: false, code: 'TRUSTED_LOCATOR_MISMATCH' });
});

test('trustedLocator: rollback rejects drift with TRUSTED_LOCATOR_DRIFT without overwriting', async t => {
  const { createTrustedLocatorStep } = await loadSteps();
  const f = createLocatorFixture(t);
  const step = createTrustedLocatorStep({
    pluginRoot: f.pluginRoot,
    runtimeFile: f.runtimeFile,
    stateRoot: f.stateRoot,
    certificateRoot: f.certificateRoot,
  });

  const planResult = await step.plan();
  const applyResult = await step.apply(planResult);
  assert.equal(applyResult.ok, true);

  fs.writeFileSync(f.locationFile, 'export const description = "third-party-edit";\n', 'utf8');
  const beforeTree = treeHash(f.root);
  const rollbackResult = await step.rollback(applyResult.journal);
  assert.deepEqual(rollbackResult, { ok: false, code: 'TRUSTED_LOCATOR_DRIFT' });
  assert.equal(treeHash(f.root), beforeTree);
});

test('trustedLocator: rejects hardlink and reparse point paths with TRUSTED_ROOTS_LINK', async t => {
  const { createTrustedLocatorStep } = await loadSteps();

  const f1 = createLocatorFixture(t);
  await writeTrustedRootsLocator(f1.pluginRoot, f1.runtimeFile, {
    stateRoot: f1.stateRoot,
    certificateRoot: f1.certificateRoot,
  });
  const alias = path.join(f1.root, 'locator-hardlink');
  fs.linkSync(f1.locationFile, alias);
  const step1 = createTrustedLocatorStep({
    pluginRoot: f1.pluginRoot,
    runtimeFile: f1.runtimeFile,
    stateRoot: f1.stateRoot,
    certificateRoot: f1.certificateRoot,
  });
  assert.deepEqual(await step1.plan(), { ok: false, code: 'TRUSTED_ROOTS_LINK' });

  const f2 = createLocatorFixture(t);
  const movedServer = path.join(f2.root, 'moved-server');
  fs.renameSync(path.join(f2.pluginRoot, 'server'), movedServer);
  fs.symlinkSync(
    movedServer,
    path.join(f2.pluginRoot, 'server'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const step2 = createTrustedLocatorStep({
    pluginRoot: f2.pluginRoot,
    runtimeFile: f2.runtimeFile,
    stateRoot: f2.stateRoot,
    certificateRoot: f2.certificateRoot,
  });
  assert.deepEqual(await step2.plan(), { ok: false, code: 'TRUSTED_ROOTS_LINK' });

  const step3 = createTrustedLocatorStep({
    pluginRoot: 'relative/plugin',
    runtimeFile: f1.runtimeFile,
    stateRoot: f1.stateRoot,
  });
  assert.deepEqual(await step3.plan(), { ok: false, code: 'TRUSTED_ROOTS_PATH' });
});

test('legacyFreeze: plan is read-only, double apply is zero-write idempotent, and verify passes with zero writes', async t => {
  const { createLegacyFreezeStep } = await loadSteps();
  const f = createHistoryFixture(t);
  const input = f.input([f.entry('alpha'), f.entry('beta')]);
  const step = createLegacyFreezeStep(input);
  assert.equal(step.name, 'freeze-legacy-history');

  const sourceBefore = treeHash(f.sourceRoot);
  const archiveParentBefore = treeHash(f.archiveParent);
  const plan1 = await step.plan();
  assert.equal(plan1.ok, true);
  assert.equal(treeHash(f.sourceRoot), sourceBefore);
  assert.equal(treeHash(f.archiveParent), archiveParentBefore);
  assert.equal(plan1.digest, sha256(canonicalJson(plan1.summary)));
  assert.deepEqual(plan1.summary, {
    step: 'freeze-legacy-history',
    sourceDigest: input.sourceDigest,
    archiveExists: false,
    existingIndexDigest: null,
  });

  const apply1 = await step.apply(plan1);
  assert.equal(apply1.ok, true);
  const expectedIndexDigest = sha256(fs.readFileSync(path.join(f.archiveRoot, 'index.json')));
  assert.deepEqual(apply1.journal, {
    step: 'freeze-legacy-history',
    sourceDigest: input.sourceDigest,
    indexDigest: expectedIndexDigest,
  });

  const plan2 = await step.plan();
  assert.equal(plan2.ok, true);
  assert.deepEqual(plan2.summary, {
    step: 'freeze-legacy-history',
    sourceDigest: input.sourceDigest,
    archiveExists: true,
    existingIndexDigest: expectedIndexDigest,
  });

  const archiveBeforeSecond = treeHash(f.archiveParent);
  const apply2 = await step.apply(plan1);
  assert.equal(apply2.ok, true);
  assert.deepEqual(apply2.journal, apply1.journal);
  assert.equal(treeHash(f.archiveParent), archiveBeforeSecond);
  assert.equal(treeHash(f.sourceRoot), sourceBefore);

  const verifyResult = await step.verify(plan1);
  assert.deepEqual(verifyResult, { ok: true, code: null });
  assert.equal(treeHash(f.archiveParent), archiveBeforeSecond);
});

test('legacyFreeze: verify rejects missing or tampered archive with zero writes', async t => {
  const { createLegacyFreezeStep } = await loadSteps();
  const f = createHistoryFixture(t);
  const item = f.entry('alpha');
  const input = f.input([item]);
  const step = createLegacyFreezeStep(input);

  const planResult = await step.plan();
  assert.equal(planResult.ok, true);
  const beforeParent = treeHash(f.archiveParent);
  const verifyMissing = await step.verify(planResult);
  assert.deepEqual(verifyMissing, { ok: false, code: 'LEGACY_FREEZE_MISMATCH' });
  assert.equal(fs.existsSync(f.archiveRoot), false);
  assert.equal(treeHash(f.archiveParent), beforeParent);

  const applyResult = await step.apply(planResult);
  assert.equal(applyResult.ok, true);
  assert.deepEqual(await step.verify(planResult), { ok: true, code: null });

  const objectFile = path.join(f.archiveRoot, 'objects', item.transcript.sha256 + '.jsonl');
  const originalObject = fs.readFileSync(objectFile);
  fs.appendFileSync(objectFile, ' ');
  assert.deepEqual(await step.verify(planResult), { ok: false, code: 'ARCHIVE_DIGEST_MISMATCH' });

  fs.writeFileSync(objectFile, originalObject);
  fs.appendFileSync(path.join(f.archiveRoot, 'index.json'), ' ');
  assert.deepEqual(await step.verify(planResult), { ok: false, code: 'LEGACY_FREEZE_CONFLICT' });
});

test('legacyFreeze: distinguishes archive conflict from I/O errors', async t => {
  const { createLegacyFreezeStep } = await loadSteps();
  const f = createHistoryFixture(t);
  const firstEntry = f.entry('first');
  const input1 = f.input([firstEntry]);
  await freezeLegacyHistory(input1);

  const input2 = f.input([firstEntry, f.entry('second')]);
  const conflictStep = createLegacyFreezeStep(input2);
  const conflictPlan = await conflictStep.plan();
  assert.equal(conflictPlan.ok, true);
  const conflictApply = await conflictStep.apply(conflictPlan);
  assert.deepEqual(conflictApply, { ok: false, code: 'LEGACY_FREEZE_CONFLICT' });

  const ioMissingStep = createLegacyFreezeStep({
    sourceRoot: f.sourceRoot,
    archiveParent: path.join(f.root, 'missing-parent'),
    sourceDigest: input2.sourceDigest,
  });
  const ioPlan = await ioMissingStep.plan();
  assert.deepEqual(ioPlan, { ok: false, code: 'LEGACY_FREEZE_IO_ERROR', detail: 'ENOENT' });

  const fIo = createHistoryFixture(t);
  const ioInput = fIo.input([fIo.entry('good')]);
  const ioStep = createLegacyFreezeStep(ioInput);
  const validPlan = await ioStep.plan();
  assert.equal(validPlan.ok, true);

  const injectIo = t.mock.method(fs.promises, 'mkdtemp', async target => {
    throw Object.assign(new Error('disk failure at ' + target), { code: 'EIO' });
  });
  syncBuiltinESMExports();
  let ioApply;
  try {
    ioApply = await ioStep.apply(validPlan);
  } finally {
    injectIo.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(ioApply, { ok: false, code: 'LEGACY_FREEZE_IO_ERROR', detail: 'EIO' });
  assert.notEqual(conflictApply.code, ioApply.code);
});

test('legacyFreeze: rollback keeps archive intact and returns LEGACY_FREEZE_KEPT', async t => {
  const { createLegacyFreezeStep } = await loadSteps();
  const f = createHistoryFixture(t);
  const input = f.input([f.entry('keepme')]);
  const step = createLegacyFreezeStep(input);

  const planResult = await step.plan();
  const applyResult = await step.apply(planResult);
  assert.equal(applyResult.ok, true);
  const archiveBefore = treeHash(f.archiveRoot);

  const rollbackResult = await step.rollback(applyResult.journal);
  assert.deepEqual(rollbackResult, { ok: true, code: 'LEGACY_FREEZE_KEPT' });
  assert.equal(fs.existsSync(f.archiveRoot), true);
  assert.equal(treeHash(f.archiveRoot), archiveBefore);
});

test('error sanitization: serialized outputs and errors never leak fixture paths or body markers', async t => {
  const { createTrustedLocatorStep, createLegacyFreezeStep } = await loadSteps();
  const pathMarker = 'st-secret-path-7a3c9e';
  const bodyMarkers = [
    'BODY_MARKER_RUNTIME_11A',
    'BODY_MARKER_CORRUPT_22B',
    'BODY_MARKER_TRANSCRIPT_33C',
    'BODY_MARKER_MANIFEST_44D',
    'BODY_MARKER_IO_55E',
  ];

  function assertNoLeak(value, { allowPath = false } = {}) {
    const text = JSON.stringify(value);
    assert.equal(Object.hasOwn(value, 'message'), false);
    assert.equal(Object.hasOwn(value, 'stack'), false);
    if (!allowPath) assert.equal(text.includes(pathMarker), false, 'leaked path in ' + text);
    for (const marker of bodyMarkers) {
      assert.equal(text.includes(marker), false, 'leaked body marker ' + marker + ' in ' + text);
    }
  }

  const loc = createLocatorFixture(t, {
    prefix: pathMarker + '-loc-',
    runtimeExtra: { marker: bodyMarkers[0] },
  });
  const locStep = createTrustedLocatorStep({
    pluginRoot: loc.pluginRoot,
    runtimeFile: loc.runtimeFile,
    stateRoot: loc.stateRoot,
    certificateRoot: loc.certificateRoot,
  });

  const locPlan = await locStep.plan();
  assert.equal(locPlan.ok, true);
  assertNoLeak(locPlan, { allowPath: true });

  const locApply = await locStep.apply(locPlan);
  assert.equal(locApply.ok, true);
  assertNoLeak(locApply);

  const locVerify = await locStep.verify(locPlan);
  assertNoLeak(locVerify);

  const locRollback = await locStep.rollback(locApply.journal);
  assertNoLeak(locRollback);

  fs.writeFileSync(loc.runtimeFile, '{broken ' + bodyMarkers[1] + ' ' + loc.runtimeFile, 'utf8');
  const corruptRuntimePlan = await locStep.plan();
  assert.equal(corruptRuntimePlan.ok, false);
  assertNoLeak(corruptRuntimePlan);

  const missingRuntimeStep = createTrustedLocatorStep({
    pluginRoot: loc.pluginRoot,
    runtimeFile: path.join(loc.registry, 'absent-runtime.json'),
    stateRoot: loc.stateRoot,
  });
  const missingRuntimePlan = await missingRuntimeStep.plan();
  assert.equal(missingRuntimePlan.ok, false);
  assertNoLeak(missingRuntimePlan);

  const hist = createHistoryFixture(t, { prefix: pathMarker + '-hist-' });
  const histInput = hist.input([
    hist.entry('secret-item', { title: bodyMarkers[2], bodyText: bodyMarkers[2] + '-' }),
  ]);
  const histStep = createLegacyFreezeStep(histInput);

  const histPlan = await histStep.plan();
  assert.equal(histPlan.ok, true);
  assertNoLeak(histPlan);

  const histApply = await histStep.apply(histPlan);
  assert.equal(histApply.ok, true);
  assertNoLeak(histApply);

  const histVerify = await histStep.verify(histPlan);
  assertNoLeak(histVerify);

  const histRollback = await histStep.rollback(histApply.journal);
  assertNoLeak(histRollback);

  const corruptHist = createHistoryFixture(t, { prefix: pathMarker + '-bad-' });
  const badManifestBytes = Buffer.from('{bad ' + bodyMarkers[3] + ' ' + corruptHist.sourceRoot);
  fs.writeFileSync(path.join(corruptHist.sourceRoot, 'manifest.json'), badManifestBytes);
  const badHistStep = createLegacyFreezeStep({
    sourceRoot: corruptHist.sourceRoot,
    archiveParent: corruptHist.archiveParent,
    sourceDigest: sha256(badManifestBytes),
  });
  const badHistPlan = await badHistStep.plan();
  assert.equal(badHistPlan.ok, false);
  assertNoLeak(badHistPlan);

  const injectIo = t.mock.method(fs.promises, 'readFile', async () => {
    throw Object.assign(
      new Error('failed reading ' + loc.runtimeFile + ' with ' + bodyMarkers[4]),
      { code: 'EACCES', path: loc.runtimeFile },
    );
  });
  syncBuiltinESMExports();
  let ioErr;
  try {
    ioErr = await locStep.plan();
  } finally {
    injectIo.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(ioErr, { ok: false, code: 'TRUSTED_LOCATOR_IO_ERROR', detail: 'EACCES' });
  assertNoLeak(ioErr);
});

test('trustedLocator: fresh step resumes from JSON-serialized planResult across all 4 existence/interruption cases', async t => {
  const { createTrustedLocatorStep, createLegacyFreezeStep } = await loadSteps();
  for (const preExisting of [false, true]) {
    for (const interrupted of [false, true]) {
      const f = createLocatorFixture(t);
      const prevState = path.join(f.root, 'prev-state');
      const prevCert = path.join(f.root, 'prev-cert');
      if (preExisting) {
        fs.mkdirSync(prevState, { recursive: true });
        fs.mkdirSync(prevCert, { recursive: true });
        await writeTrustedRootsLocator(f.pluginRoot, f.runtimeFile, {
          stateRoot: prevState,
          certificateRoot: prevCert,
        });
      }
      const beforeProtected = preExisting ? fs.readFileSync(f.protectedRootsFile) : null;
      const beforeLocation = preExisting ? fs.readFileSync(f.locationFile) : null;
      const stepOpts = {
        pluginRoot: f.pluginRoot,
        runtimeFile: f.runtimeFile,
        stateRoot: f.stateRoot,
        certificateRoot: f.certificateRoot,
      };

      const step1 = createTrustedLocatorStep(stepOpts);
      const planResult = await step1.plan();
      assert.equal(planResult.ok, true);
      assert.equal(planResult.digest, sha256(canonicalJson(planResult.summary)));
      assert.ok(planResult.restore && typeof planResult.restore === 'object');
      const persistedPlan = JSON.parse(JSON.stringify(planResult));

      if (interrupted) {
        const realRename = fs.promises.rename;
        const failRename = t.mock.method(fs.promises, 'rename', async (src, dst) => {
          if (path.resolve(dst).toLowerCase() === path.resolve(f.locationFile).toLowerCase()) {
            throw Object.assign(new Error('injected failure at ' + dst), { code: 'EIO' });
          }
          return realRename(src, dst);
        });
        syncBuiltinESMExports();
        let firstApply;
        try {
          firstApply = await step1.apply(persistedPlan);
        } finally {
          failRename.mock.restore();
          syncBuiltinESMExports();
        }
        assert.deepEqual(firstApply, { ok: false, code: 'TRUSTED_LOCATOR_IO_ERROR', detail: 'EIO' });
        assert.equal(sha256(fs.readFileSync(f.protectedRootsFile)), persistedPlan.summary.files.protectedRoots.afterSha256);
        if (preExisting) {
          assert.deepEqual(fs.readFileSync(f.locationFile), beforeLocation);
        } else {
          assert.equal(fs.existsSync(f.locationFile), false);
        }
      }

      const freshApplyStep = createTrustedLocatorStep(stepOpts);
      const applyResult = await freshApplyStep.apply(persistedPlan);
      assert.equal(applyResult.ok, true);
      assert.equal(sha256(fs.readFileSync(f.protectedRootsFile)), persistedPlan.summary.files.protectedRoots.afterSha256);
      assert.equal(sha256(fs.readFileSync(f.locationFile)), persistedPlan.summary.files.location.afterSha256);
      assert.equal(applyResult.journal.files.protectedRoots.existed, preExisting);
      assert.equal(
        applyResult.journal.files.protectedRoots.beforeBase64,
        preExisting ? beforeProtected.toString('base64') : null,
      );
      assert.equal(applyResult.journal.files.location.existed, preExisting);
      assert.equal(
        applyResult.journal.files.location.beforeBase64,
        preExisting ? beforeLocation.toString('base64') : null,
      );

      const persistedJournal = JSON.parse(JSON.stringify(applyResult.journal));
      const freshVerifyStep = createTrustedLocatorStep(stepOpts);
      assert.deepEqual(await freshVerifyStep.verify(persistedPlan), { ok: true, code: null });

      const freshRollbackStep = createTrustedLocatorStep(stepOpts);
      assert.deepEqual(await freshRollbackStep.rollback(persistedJournal), { ok: true, code: null });
      if (preExisting) {
        assert.deepEqual(fs.readFileSync(f.protectedRootsFile), beforeProtected);
        assert.deepEqual(fs.readFileSync(f.locationFile), beforeLocation);
      } else {
        assert.equal(fs.existsSync(f.protectedRootsFile), false);
        assert.equal(fs.existsSync(f.locationFile), false);
      }
    }
  }

  const hf = createHistoryFixture(t);
  const hInput = hf.input([hf.entry('cross-proc')]);
  const hPlan = await createLegacyFreezeStep(hInput).plan();
  assert.equal(hPlan.ok, true);
  assert.equal(hPlan.digest, sha256(canonicalJson(hPlan.summary)));
  assert.ok(hPlan.restore && typeof hPlan.restore === 'object');
  const persistedHistPlan = JSON.parse(JSON.stringify(hPlan));
  const hApply = await createLegacyFreezeStep(hInput).apply(persistedHistPlan);
  assert.equal(hApply.ok, true);
  const hVerify = await createLegacyFreezeStep(hInput).verify(
    persistedHistPlan,
    JSON.parse(JSON.stringify(hApply.journal)),
  );
  assert.deepEqual(hVerify, { ok: true, code: null });
});

test('legacyFreeze: exported conflict and IO code lists are frozen, disjoint, and cover every returned error code', async t => {
  const {
    createLegacyFreezeStep,
    LEGACY_FREEZE_CONFLICT_CODES,
    LEGACY_FREEZE_IO_CODES,
  } = await loadSteps();

  assert.equal(Array.isArray(LEGACY_FREEZE_CONFLICT_CODES), true);
  assert.equal(Object.isFrozen(LEGACY_FREEZE_CONFLICT_CODES), true);
  assert.equal(Array.isArray(LEGACY_FREEZE_IO_CODES), true);
  assert.equal(Object.isFrozen(LEGACY_FREEZE_IO_CODES), true);
  assert.ok(LEGACY_FREEZE_CONFLICT_CODES.length > 0);
  assert.ok(LEGACY_FREEZE_IO_CODES.length > 0);

  const conflictSet = new Set(LEGACY_FREEZE_CONFLICT_CODES);
  const ioSet = new Set(LEGACY_FREEZE_IO_CODES);
  assert.equal(conflictSet.size, LEGACY_FREEZE_CONFLICT_CODES.length);
  assert.equal(ioSet.size, LEGACY_FREEZE_IO_CODES.length);
  for (const code of conflictSet) {
    assert.equal(ioSet.has(code), false, 'duplicate code across lists: ' + code);
  }
  for (const expectedConflict of [
    'LEGACY_FREEZE_CONFLICT',
    'LEGACY_FREEZE_MISMATCH',
    'LEGACY_FREEZE_INVALID_PLAN',
    'ARCHIVE_DIGEST_MISMATCH',
    'INVALID_INDEX',
    'FILE_CHANGED',
    'FILE_TYPE',
    'REPARSE_POINT',
    'FILE_TOO_LARGE',
    'INVALID_ROOT',
    'INVALID_SOURCE_DIGEST',
    'OVERLAPPING_ROOTS',
    'INVALID_MANIFEST',
    'SOURCE_DIGEST_MISMATCH',
    'ARCHIVE_TOO_LARGE',
    'INDEX_TOO_LARGE',
  ]) {
    assert.equal(conflictSet.has(expectedConflict), true, 'missing conflict code: ' + expectedConflict);
  }
  assert.equal(ioSet.has('LEGACY_FREEZE_IO_ERROR'), true);

  function assertClassified(result, expectedKind) {
    assert.equal(result.ok, false);
    const inConflict = conflictSet.has(result.code);
    const inIo = ioSet.has(result.code);
    assert.equal(inConflict !== inIo, true, 'code must belong to exactly one list: ' + result.code);
    if (expectedKind === 'conflict') assert.equal(inConflict, true, 'expected conflict class: ' + result.code);
    if (expectedKind === 'io') assert.equal(inIo, true, 'expected io class: ' + result.code);
  }

  const f = createHistoryFixture(t);
  const e1 = f.entry('one');
  const inp1 = f.input([e1]);

  assertClassified(await createLegacyFreezeStep({ sourceRoot: 'rel', archiveParent: f.archiveParent }).plan(), 'conflict');
  assertClassified(await createLegacyFreezeStep({ ...inp1, sourceDigest: 'bad' }).plan(), 'conflict');
  assertClassified(await createLegacyFreezeStep({ ...inp1, sourceDigest: '0'.repeat(64) }).plan(), 'conflict');
  assertClassified(await createLegacyFreezeStep({
    sourceRoot: f.sourceRoot,
    archiveParent: path.dirname(f.sourceRoot),
    sourceDigest: inp1.sourceDigest,
  }).plan(), 'conflict');
  assertClassified(await createLegacyFreezeStep(inp1).apply(null), 'conflict');

  const validStep = createLegacyFreezeStep(inp1);
  const validPlan = await validStep.plan();
  assert.equal(validPlan.ok, true);
  assertClassified(await validStep.verify(validPlan), 'conflict');

  const applied = await validStep.apply(validPlan);
  assert.equal(applied.ok, true);

  const objPath = path.join(f.archiveRoot, 'objects', e1.transcript.sha256 + '.jsonl');
  const savedObj = fs.readFileSync(objPath);
  fs.appendFileSync(objPath, ' ');
  assertClassified(await validStep.verify(validPlan), 'conflict');
  fs.writeFileSync(objPath, savedObj);

  const indexPath = path.join(f.archiveRoot, 'index.json');
  const savedIndex = fs.readFileSync(indexPath);
  fs.writeFileSync(indexPath, '{bad');
  assertClassified(await validStep.plan(), 'conflict');
  fs.writeFileSync(indexPath, savedIndex);

  const inp2 = f.input([e1, f.entry('two')]);
  const conflictStep = createLegacyFreezeStep(inp2);
  const conflictPlan = await conflictStep.plan();
  assert.equal(conflictPlan.ok, true);
  assertClassified(await conflictStep.apply(conflictPlan), 'conflict');

  const badManifestFixture = createHistoryFixture(t);
  const badManifestBytes = Buffer.from('{bad-manifest');
  fs.writeFileSync(path.join(badManifestFixture.sourceRoot, 'manifest.json'), badManifestBytes);
  assertClassified(await createLegacyFreezeStep({
    sourceRoot: badManifestFixture.sourceRoot,
    archiveParent: badManifestFixture.archiveParent,
    sourceDigest: sha256(badManifestBytes),
  }).plan(), 'conflict');

  assertClassified(await createLegacyFreezeStep({
    sourceRoot: f.sourceRoot,
    archiveParent: path.join(f.root, 'no-such-parent'),
    sourceDigest: inp2.sourceDigest,
  }).plan(), 'io');

  const fJunction = createHistoryFixture(t);
  const jInp = fJunction.input([fJunction.entry('j1')]);
  const realArchive = path.join(fJunction.root, 'real-archive');
  fs.mkdirSync(realArchive);
  fs.symlinkSync(realArchive, fJunction.archiveRoot, process.platform === 'win32' ? 'junction' : 'dir');
  assertClassified(await createLegacyFreezeStep(jInp).plan(), 'conflict');

  const stepsSource = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../deploy/plugin-migration-steps.mjs'),
    'utf8',
  );
  const classifyStart = stepsSource.indexOf('function classifyLegacyError');
  const classifyEnd = stepsSource.indexOf('function inside', classifyStart);
  const factoryStart = stepsSource.indexOf('export function createLegacyFreezeStep');
  const legacySection = stepsSource.slice(classifyStart, classifyEnd) + '\n' + stepsSource.slice(factoryStart);
  const returnedCodes = new Set();
  for (const match of legacySection.matchAll(/code:\s*'([A-Z0-9_]+)'/g)) {
    if (match[1] !== 'LEGACY_FREEZE_KEPT') returnedCodes.add(match[1]);
  }
  assert.ok(returnedCodes.size >= 4);
  for (const code of returnedCodes) {
    assert.equal(conflictSet.has(code) !== ioSet.has(code), true, 'unlisted code in source: ' + code);
  }
});

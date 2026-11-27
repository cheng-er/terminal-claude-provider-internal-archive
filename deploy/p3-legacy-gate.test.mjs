import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {encode, preflight, preview, apply, verify, rollback, resolveCloseTimeout, rollbackCloseTimeout, tree} from './engine.mjs';
import {sha} from './platform.mjs';
import {pathToFileURL} from 'node:url';
import {ownRoot, repo} from './test-support.mjs';

function setup(t) {
  const root = ownRoot(t);
  const s = Object.fromEntries(['home', 'state', 'registry', 'install', 'backup', 'evidence', 'privateRoot'].map(key => [key, path.join(root, key)]));
  for (const key of ['home', 'state', 'registry', 'install', 'evidence']) fs.mkdirSync(s[key], {recursive:true});
  Object.assign(s, {source:path.join(repo, 'stage/terminal-chat'), oldRuntime:path.join(s.state, 'runtime.json'), settings:path.join(s.home, 'settings.json'), config:path.join(s.home, 'config.json'), legacyManifest:path.join(s.state, 'manifest.json'), reviewedCli:path.join(root, 'reviewed-cli.json'), nodePath:process.execPath, claudePath:process.execPath, claudeMinVersion:'2.1.323', rehearsalRoot:root, paseoInstallRoot:path.join(root, 'unreviewed-host')});
  fs.mkdirSync(s.paseoInstallRoot);
  for (const file of [s.oldRuntime, s.settings, s.config, s.legacyManifest, s.reviewedCli]) fs.writeFileSync(file, '{}');
  fs.writeFileSync(path.join(s.registry, 'bindings.json'), '{}');
  fs.writeFileSync(path.join(s.evidence, 'transaction.json'), encode({version:1, phase:'apply', status:'interrupted', specHash:sha(encode(s)), reviewHash:'a'.repeat(64), transactionId:'test', ops:[], originalInstall:{}}));
  const options = {rehearsal:true, readIdentity:() => ({productVersion:'9.9.9', paseoExe:{sha256:'a'.repeat(64)}, appAsar:{sha256:'b'.repeat(64)}}), boundaries:{inventory:() => [], ports:() => ({listening:[], reserved:[]})}};
  return {root, s, options};
}

for (const [name, run] of Object.entries({rollback, resolveCloseTimeout, rollbackCloseTimeout})) {
  test(`P3 legacy ${name} rejects unknown host without changing durable bytes`, async t => {
    const {root, s, options} = setup(t);
    const before = tree(root);
    await assert.rejects(run(s, options), {code:'REVIEWED_HOST_UNKNOWN'});
    assert.deepEqual(tree(root), before);
  });
}

function setupReviewed(t) {
  const {root, s, options} = setup(t);
  const host = s.paseoInstallRoot, asar = path.join(host, 'resources', 'app.asar');
  const runner = path.join(host, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js');
  fs.mkdirSync(path.dirname(runner), {recursive:true});
  fs.writeFileSync(path.join(host, 'Paseo.exe'), 'legacy-test-exe');
  fs.writeFileSync(asar, 'legacy-test-asar');
  fs.writeFileSync(runner, 'legacy-test-runner');
  const entry = JSON.parse(fs.readFileSync(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json'), 'utf8'));
  const old = path.dirname(entry.cli.program), oldUrl = pathToFileURL(old).href, newUrl = pathToFileURL(host).href;
  const relocate = value => typeof value === 'string' ? (value.startsWith(old + '\\') ? host + value.slice(old.length) : value.startsWith(oldUrl + '/') ? newUrl + value.slice(oldUrl.length) : value) : Array.isArray(value) ? value.map(relocate) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k,v]) => [k,relocate(v)])) : value;
  entry.cli = relocate(entry.cli);
  entry.installIdentity.paseoExe.sha256 = sha('legacy-test-exe');
  entry.installIdentity.appAsar.sha256 = sha('legacy-test-asar');
  entry.cli.admissionPin.files[0].sha256 = entry.installIdentity.paseoExe.sha256;
  entry.cli.admissionPin.files[1].sha256 = entry.installIdentity.appAsar.sha256;
  entry.cli.admissionPin.files[2].sha256 = sha('legacy-test-runner');
  const registryDir = path.join(root, 'reviewed');
  fs.mkdirSync(registryDir);
  fs.writeFileSync(path.join(registryDir, '0.17.4.json'), JSON.stringify(entry));
  fs.writeFileSync(s.reviewedCli, JSON.stringify(entry.cli));
  options.registryDir = registryDir;
  options.readIdentity = () => entry.installIdentity;
  return {root,s,options,entry};
}

test('P3 legacy close-timeout preview reviews identity while holding its maintenance lock', async t => {
  const {root,s,options,entry} = setupReviewed(t);
  const managed = path.join(s.registry, 'managed', 'terminal-test.json');
  const agent = path.join(s.home, '.paseo', 'agents', 'agent-test.json');
  fs.mkdirSync(path.dirname(managed), {recursive:true});
  fs.mkdirSync(path.dirname(agent), {recursive:true});
  fs.writeFileSync(managed, JSON.stringify({state:'close-timeout', acpSessionId:'terminal-test', agentId:'agent-test'}));
  fs.writeFileSync(agent, JSON.stringify({id:'agent-test', archivedAt:'2026-01-01T00:00:00Z'}));
  let lockedReads = 0;
  options.registryDir = registryDir;
  options.readIdentity = () => {
    if (fs.existsSync(path.join(s.evidence, 'migration.lock'))) lockedReads++;
    return entry.installIdentity;
  };
  const command = `"${process.execPath}" "${path.join(s.install, 'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
  const provider = {extends:'acp',command:[process.execPath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
  fs.writeFileSync(s.oldRuntime, JSON.stringify({registry:s.registry,url:'ws://127.0.0.1:29660/ws',hookPort:28468,managedEnabled:true,hiddenTerminal:true,claudePath:process.execPath}));
  fs.writeFileSync(s.settings, JSON.stringify({hooks:Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(event=>[event,[{hooks:[{type:'command',command,timeout:1}]}]]))}));
  fs.writeFileSync(s.config, JSON.stringify({daemon:{mcp:{injectIntoAgents:true}},agents:{providers:{'terminal-claude':provider}},plugins:{}}));
  fs.writeFileSync(s.legacyManifest, JSON.stringify({v:1,status:'active',targets:[s.settings,s.config,s.oldRuntime],owned:{command,provider}}));
  const preflight = {ok:true,specHash:sha(encode(s)),namesHash:sha(encode([])),recordHash:'a'.repeat(64),processes:[]};
  fs.writeFileSync(path.join(s.evidence,'preflight.json'), JSON.stringify(preflight));
  lockedReads = 0;
  const deploymentPreview = await preview(s, options);
  assert.equal(deploymentPreview.dryRun, true);
  assert.ok(lockedReads > 0);
  assert.deepEqual(deploymentPreview.maintenanceIdentity?.host, {version:'0.17.4',exe:entry.installIdentity.paseoExe.sha256,asar:entry.installIdentity.appAsar.sha256});
  const beforeDeployment = tree(root);
  options.readIdentity = () => ({productVersion:'0.18.0',paseoExe:{sha256:'a'.repeat(64)},appAsar:{sha256:'b'.repeat(64)}});
  await assert.rejects(apply(s, {...options,reviewHash:deploymentPreview.reviewHash}), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), beforeDeployment);
  const transactionFile = path.join(s.evidence, 'transaction.json');
  const originalTransaction = fs.readFileSync(transactionFile);
  fs.writeFileSync(transactionFile, encode({version:1,phase:'apply',status:'applied',specHash:sha(encode(s)),reviewHash:deploymentPreview.reviewHash,maintenanceIdentity:deploymentPreview.maintenanceIdentity,installed:deploymentPreview.inputs.source,ops:[]}));
  const beforeVerify = tree(root);
  await assert.rejects(verify(s, options), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), beforeVerify);
  fs.writeFileSync(transactionFile, encode({version:1,phase:'apply',status:'interrupted',specHash:sha(encode(s)),reviewHash:deploymentPreview.reviewHash,maintenanceIdentity:deploymentPreview.maintenanceIdentity,transactionId:'test',ops:[],originalInstall:{}}));
  const beforeRollback = tree(root);
  await assert.rejects(rollback(s, options), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), beforeRollback);
  fs.writeFileSync(transactionFile, originalTransaction);
  options.readIdentity = () => {
    if (fs.existsSync(path.join(s.evidence, 'migration.lock'))) lockedReads++;
    return entry.installIdentity;
  };
  fs.unlinkSync(path.join(s.evidence,'preflight.json'));
  fs.unlinkSync(path.join(s.evidence,'preview.json'));
  const result = await resolveCloseTimeout(s, options);
  assert.equal(result.dryRun, true);
  assert.deepEqual(result.maintenanceIdentity?.host, {version:'0.17.4', exe:entry.installIdentity.paseoExe.sha256, asar:entry.installIdentity.appAsar.sha256});
  assert.ok(lockedReads > 0);
  assert.equal(fs.existsSync(path.join(s.evidence, 'migration.lock')), false);
  const before = tree(root);
  options.readIdentity = () => ({productVersion:'0.18.0', paseoExe:{sha256:'a'.repeat(64)}, appAsar:{sha256:'b'.repeat(64)}});
  await assert.rejects(resolveCloseTimeout(s, {...options, apply:true, reviewHash:result.reviewHash}), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), before);
  options.readIdentity = () => {
    if (fs.existsSync(path.join(s.evidence, 'migration.lock'))) lockedReads++;
    return entry.installIdentity;
  };
  fs.unlinkSync(path.join(s.evidence, 'transaction.json'));
  const originalManaged = fs.readFileSync(managed);
  const fresh = await resolveCloseTimeout(s, options);
  await resolveCloseTimeout(s, {...options, apply:true, reviewHash:fresh.reviewHash});
  lockedReads = 0;
  const rollbackPreview = await rollbackCloseTimeout(s, options);
  assert.equal(rollbackPreview.dryRun, true);
  assert.ok(lockedReads > 0);
  const afterApply = tree(root);
  options.readIdentity = () => ({productVersion:'0.18.0', paseoExe:{sha256:'a'.repeat(64)}, appAsar:{sha256:'b'.repeat(64)}});
  await assert.rejects(rollbackCloseTimeout(s, {...options, apply:true, reviewHash:rollbackPreview.reviewHash}), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), afterApply);
  options.readIdentity = () => entry.installIdentity;
  await rollbackCloseTimeout(s, {...options, apply:true, reviewHash:rollbackPreview.reviewHash});
  assert.deepEqual(fs.readFileSync(managed), originalManaged);
});

test('P3 legacy deployment verifies and rolls back an isolated transaction with a reviewed host', async t => {
  const {s, options} = setupReviewed(t);
  fs.unlinkSync(path.join(s.evidence, 'transaction.json'));
  fs.writeFileSync(path.join(s.install, 'bridge.mjs'), 'old code\r\n');
  fs.writeFileSync(path.join(s.registry, 'bindings.json'), JSON.stringify({v:1,bindings:{}}));
  const command = `"${process.execPath}" "${path.join(s.install, 'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
  const provider = {extends:'acp',command:[process.execPath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
  fs.writeFileSync(s.oldRuntime, JSON.stringify({registry:s.registry,url:'ws://127.0.0.1:29660/ws',hookPort:28468,managedEnabled:true,hiddenTerminal:true,claudePath:process.execPath}));
  fs.writeFileSync(s.settings, JSON.stringify({hooks:Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(event=>[event,[{hooks:[{type:'command',command,timeout:1}]}]]))}));
  fs.writeFileSync(s.config, JSON.stringify({daemon:{mcp:{injectIntoAgents:true}},agents:{providers:{'terminal-claude':provider}},plugins:{}}));
  fs.writeFileSync(s.legacyManifest, JSON.stringify({v:1,status:'active',targets:[s.settings,s.config,s.oldRuntime],owned:{command,provider}}));
  const original = Object.fromEntries([s.settings,s.config,s.oldRuntime,s.legacyManifest].map(file=>[file,fs.readFileSync(file)]));
  const pf = await preflight(s,options);
  assert.equal(pf.ok,true,JSON.stringify(pf.blockers));
  const plan = await preview(s,options);
  const applied = await apply(s,{...options,reviewHash:plan.reviewHash});
  assert.equal(applied.ok,true);
  assert.equal((await verify(s,options)).ok,true);
  const reverse = await rollback(s,options);
  const result = await rollback(s,{...options,apply:true,reviewHash:reverse.reviewHash});
  assert.equal(result.ok,true);
  for(const [file,bytes] of Object.entries(original))assert.deepEqual(fs.readFileSync(file),bytes,file);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createRequire, registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';

const stage = path.resolve(import.meta.dirname, '../../stage/terminal-chat');
const temp = t => {
  const base = fs.existsSync('D:/CCSwitch/tmp') ? 'D:/CCSwitch/tmp' : os.tmpdir();
  const root = fs.mkdtempSync(path.join(base, 'p5-hot-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
};
const id = 'terminal-claude-provider';
const commit1 = '1'.repeat(40);
const commit2 = '2'.repeat(40);
const json = (file, data) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(data));
};
const runNode = (file, args, options = {}) => spawnSync(process.execPath, [file, ...args],
  {encoding:'utf8', timeout:15000, windowsHide:true, ...options});
const managed = (home, generation) => path.join(home, 'plugins', id, generation, 'checkout', 'stage', 'terminal-chat');
function testHome(t, home) {
  const prior = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  t.after(() => {if (prior === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = prior;});
}

test('managed bridge arguments follow the installed version, preserving custom launch commands', async () => {
  const {bridgeLaunch} = await import('../../stage/terminal-chat/server/bridge-launch.mjs');
  const trusted = {pluginRoot: path.join(stage, 'new')};
  for (const args of [[], [path.join(stage, 'old', 'bridge.mjs'), '--extra']]) {
    const launch = {command: process.execPath, args};
    assert.deepEqual(bridgeLaunch(launch, trusted).args, [
      path.join(trusted.pluginRoot, 'bridge.mjs'), ...args.slice(1),
    ]);
  }
  const custom = {command: process.execPath, args: ['custom.mjs', 'option']};
  assert.deepEqual(bridgeLaunch(custom, trusted), custom);
});

test('the build stamp refuses to modify a source checkout', t => {
  const root = temp(t);
  const stamp = path.join(stage, 'tools', 'stamp-instance.mjs');
  const result = spawnSync(process.execPath, [stamp], {encoding: 'utf8', env: {...process.env, PASEO_HOME: root}});
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /managed plugin staging/);
  assert.equal(fs.existsSync(path.join(stage, '.instance-nonce.json')), false);
});

test('v2 selects the unique bundled nonce with both managed generations on disk', {skip:process.platform!=='win32'}, async t => {
  const root = temp(t);
  const home = path.join(root, 'home');
  testHome(t, home);
  const first = managed(home, 'v1');
  const next = managed(home, 'v2');
  const registry = path.join(root, 'registry');
  const stateRoot = path.join(root, 'state');
  const runtimeFile = path.join(registry, 'terminal-chat-runtime.json');
  const nonce = 'a'.repeat(64);
  json(runtimeFile, {registry, nativeMcpPrivateRoot: path.join(root, 'private')});
  json(path.join(home, 'plugin-data', id, 'trusted-roots.json'),
    {v:2, kind:'terminal-chat-protected-roots', runtimeFile, stateRoot});
  json(path.join(home, 'config.json'), {plugins: {[id]: {path:first}}});
  json(path.join(first, '.instance-nonce.json'), {v:1, nonce:'b'.repeat(64), commit:commit1});
  json(path.join(next, '.instance-nonce.json'), {v:1, nonce, commit:commit2});
  const deps = createRequire(path.resolve(stage, '../../deploy/plugin-p1/package.json'));
  const externals = new Map(['@getpaseo/plugin','zod'].map(name => [name,pathToFileURL(deps.resolve(name)).href]));
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (externals.has(specifier)) {
        return {url:externals.get(specifier), shortCircuit:true};
      }
      if (context.parentURL?.includes('/trusted-bootstrap.ts')) {
        if (specifier === './trusted-roots-location') return {url: 'data:text/javascript,export%20const%20description%3Dnull', shortCircuit:true};
        if (specifier === './build-instance.ts') {
          const source = `export const INSTANCE_NONCE="${nonce}",INSTANCE_COMMIT="${commit2}"`;
          return {url:'data:text/javascript,'+encodeURIComponent(source), shortCircuit:true};
        }
        if (specifier === '../shared/settings-contract') return next('../shared/settings-contract.ts', context);
      }
      return next(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const {resolveTrustedRuntime} = await import('../../stage/terminal-chat/server/trusted-bootstrap.ts?p5');
  assert.equal(resolveTrustedRuntime().pluginRoot, next);
  assert.equal(resolveTrustedRuntime().pluginCommit, commit2);
  assert.equal(resolveTrustedRuntime().stateRoot, stateRoot);
  json(path.join(first, '.instance-nonce.json'), {v:1, nonce, commit:commit1});
  assert.equal(resolveTrustedRuntime(), null);
  fs.unlinkSync(path.join(first, '.instance-nonce.json'));
  fs.renameSync(next, next+'-real');
  fs.symlinkSync(next+'-real', next, 'junction');
  assert.equal(resolveTrustedRuntime(), null);
});

test('all three stable shims route to the new checkout after the old UUID is deleted', async t => {
  const root = temp(t);
  const home = path.join(root, 'home');
  testHome(t, home);
  const state = path.join(root, 'state');
  fs.mkdirSync(state);
  const {syncCurrentPlugin} = await import('../../stage/terminal-chat/server/plugin-shims.mjs');
  const first = managed(home, 'v1');
  const second = managed(home, 'v2');
  for (const [version, directory] of [[1, first], [2, second]]) {
    json(path.join(directory,'sdk','manifest.json'), {});
    fs.writeFileSync(path.join(directory, 'bridge.mjs'), '');
    fs.mkdirSync(path.join(directory, 'hook'));
    for (const entry of ['register','notify']) {
      fs.writeFileSync(path.join(directory,'hook',entry+'.mjs'), `console.log(${JSON.stringify(entry+version)});\n`);
    }
    fs.writeFileSync(path.join(directory, 'native-identity.mjs'), `export function runNativeCli(job,args){console.log(JSON.stringify([job,args,${version}]));}`);
  }
  await syncCurrentPlugin(state, first, commit1);
  const shim = name => path.join(state, 'shims', name+'-shim.mjs');
  const unchanged = fs.statSync(shim('hook-register')).mtimeMs;
  await syncCurrentPlugin(state, second, commit2);
  fs.rmSync(path.resolve(first, '../../..'), {recursive:true});
  assert.equal(fs.statSync(shim('hook-register')).mtimeMs, unchanged);
  for (const entry of ['register','notify']) {
    const result = runNode(shim('hook-'+entry), []);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), entry+'2');
  }
  const runner = path.join(root,'runner.mjs');
  fs.writeFileSync(runner,`import {runNativeCli} from "${pathToFileURL(shim('native-cli')).href}"; await runNativeCli('job',['--version']);`);
  const result = runNode(runner, []);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ['job',['--version'],2]);
  json(path.join(state,'current-plugin.json'),{v:1,pluginRoot:root,commit:commit1});
  const blocked = runNode(shim('hook-register'), []);
  assert.notEqual(blocked.status,0);
  assert.match(blocked.stderr,/PLUGIN_SHIM_INVALID_ROOT/);
});

test('coordinator handoff preserves the lease on timeout and boots only after release', async t => {
  const registry = temp(t);
  const lock = path.join(registry, 'coordinator.lock');
  const request = path.join(registry, 'stop-request.json');
  const pluginRoot = path.join(registry,'next');
  fs.mkdirSync(pluginRoot);
  const {handoffCoordinatorIfNeeded} = await import('../../stage/terminal-chat/server/coordinator-handoff.mjs');
  const old = {pid:process.pid, token:'old', protocolVersion:1, directMcpReady:true, pluginRoot:path.join(registry,'old'), pluginCommit:commit1};
  const next = {...old, token:'next', pluginRoot, pluginCommit:commit2};
  const options = {registry,stateRoot:registry,pluginRoot,pluginCommit:commit2,runtimeFile:path.join(registry,'runtime.json'),
    url:'ws://127.0.0.1:22000',nodePath:process.execPath,timeoutMs:1000};
  assert.deepEqual(await handoffCoordinatorIfNeeded(options), {status:'none'});
  json(lock, {...old,protocolVersion:2});
  assert.deepEqual(await handoffCoordinatorIfNeeded(options), {status:'incompatible',code:'COORDINATOR_PROTOCOL_INCOMPATIBLE'});
  assert(!fs.existsSync(request));
  json(lock, old);
  assert.deepEqual(await handoffCoordinatorIfNeeded({...options,timeoutMs:70}),
    {status:'timeout',code:'COORDINATOR_HANDOFF_TIMEOUT'});
  assert.deepEqual(JSON.parse(fs.readFileSync(lock,'utf8')),old);
  assert(!fs.existsSync(request));
  fs.writeFileSync(path.join(pluginRoot,'managed-boot.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(lock)}, ${JSON.stringify(JSON.stringify(next))});`);
  const start = Date.now();
  const handoff = handoffCoordinatorIfNeeded(options);
  while (!fs.existsSync(request) && Date.now()-start<500) await wait(10);
  const record = JSON.parse(fs.readFileSync(request,'utf8'));
  assert.equal(record.token,old.token);
  assert.equal(record.reason,'plugin-upgrade');
  assert.equal(record.nextPluginRoot,pluginRoot);
  fs.unlinkSync(lock);
  assert.deepEqual(await handoff,{status:'handed-off'});
  assert(Date.now()-start<1000);
  assert.deepEqual(await handoffCoordinatorIfNeeded(options), {status:'current'});
});

test('detach closes the real bridge with exit code 0 within the shutdown window', async t => {
  const root = temp(t);
  const {stagePlugin} = await import('../../stage/terminal-chat/tools/stage-plugin.mjs');
  const install = stagePlugin(stage, path.join(root,'plugin'));
  const child = spawn(process.execPath,[path.join(install,'bridge.mjs'),'--terminal-chat-direct-mcp'],
    {stdio:['pipe','pipe','pipe'], windowsHide:true, env:{...process.env,TERMINAL_CHAT_LOG_DIR:root,TERMINAL_CHAT_REGISTRY:root}});
  t.after(() => {if (child.exitCode === null) child.kill();});
  const closed = once(child,'close');
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize'})+'\n');
  const [ready] = await once(child.stdout,'data');
  assert.equal(JSON.parse(ready).id,1);
  const started = Date.now();
  child.stdin.end(JSON.stringify({jsonrpc:'2.0',method:'_terminal_chat/detach'})+'\n');
  assert.deepEqual(await closed,[0,null]);
  assert(Date.now()-started<500);
  const log = fs.readdirSync(root).find(name=>name.endsWith('.ndjson'));
  assert.match(fs.readFileSync(path.join(root,log),'utf8'),/"reason":"plugin-detach"/);
  assert(!fs.readdirSync(root).some(name=>name.endsWith('.archive')));
});

test('publishes an immutable tag and advances only a temporary bare release branch', t => {
  const root=temp(t);
  const source=path.join(root,'src');
  const bare=path.join(root,'release.git');
  const git = (...args) => {
    const result=spawnSync('git',['-C',source,...args],{encoding:'utf8',windowsHide:true});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim();
  };
  json(path.join(source,'stage','terminal-chat','paseo-plugin.json'),{id});
  git('init');
  const commit = () => {
    git('add','.');
    git('-c','user.name=P5','-c','user.email=p5@example.invalid','-c','commit.gpgsign=false','commit','-m','Test release');
    return git('rev-parse','HEAD');
  };
  const first=commit();
  const publish=tag=>runNode(path.resolve(stage,'../../deploy/publish-release.mjs'),['--source',source,'--repo',bare,'--tag',tag,'--init']);
  assert.deepEqual(JSON.parse(publish('v1').stdout),{commit:first,tag:'v1',bareRepo:bare});
  fs.writeFileSync(path.join(source,'change'),'v2');
  assert.match(publish('v2').stderr,/worktree is dirty/);
  const second=commit();
  assert.match(publish('v1').stderr,/tag is immutable/);
  const upgraded=publish('v2');
  assert.equal(upgraded.status,0,upgraded.stderr);
  assert.equal(JSON.parse(upgraded.stdout).commit,second);
  assert.equal(fs.readFileSync(path.join(bare,'HEAD'),'utf8').trim(),'ref: refs/heads/release');
});

test('hot update waits for approvals, force bypasses busy state, and rollback uses the prior commit', {skip:process.platform!=='win32'}, async t => {
  const root=temp(t);
  const home=path.join(root,'home');
  const state=path.join(root,'state');
  const registry=path.join(root,'registry');
  const card=path.join(registry,'interactions','run','permission.json');
  const foreground=path.join(registry,'managed','foreground.json');
  json(path.join(home,'plugin-data',id,'trusted-roots.json'),{v:2,runtimeFile:path.join(registry,'runtime.json')});
  json(path.join(state,'current-plugin.json'),{v:1,commit:commit1});
  json(card,{state:'pending',deadline:Date.now()+30000});
  json(foreground,{state:'foreground',pid:process.pid});
  const {activeUpgradeWork,hotUpdate}=await import('../../deploy/hot-update.mjs');
  assert.deepEqual(activeUpgradeWork(registry).map(row=>row.kind),['foreground','approval']);
  const cli=path.join(root,'paseo.cmd');
  const fixture=path.join(root,'cli.mjs');
  fs.writeFileSync(cli,`@"${process.execPath}" "${fixture}" %*\r\n`);
  fs.writeFileSync(fixture,`const args=process.argv.slice(2);
if(args[0]!=='plugin'||args[1]!=='update'||args[2]!=='${id}')process.exit(42);
const ref=args.indexOf('--ref');
console.log(JSON.stringify([{id:'${id}',outcome:args.includes('--check')?'update':'updated',plugin:{installation:{currentRevision:ref<0?'${commit2}':args[ref+1]}}}]));`);
  const options={home,'paseo-cmd':cli,'state-root':state,'wait-timeout':'0'};
  const history=path.join(state,'hot-update-history.json');
  assert.equal((await hotUpdate({...options,check:true})).busy.length,2);
  assert(!fs.existsSync(history));
  await assert.rejects(hotUpdate(options),{code:'PLUGIN_BUSY'});
  assert(!fs.existsSync(history));
  fs.unlinkSync(foreground);
  const waiting=hotUpdate({...options,'wait-timeout':'4000'});
  await wait(100);
  assert(!fs.existsSync(history));
  fs.unlinkSync(card);
  assert.equal((await waiting).toCommit,commit2);
  json(path.join(state,'current-plugin.json'),{v:1,commit:commit2});
  json(card,{state:'pending'});
  const back=await hotUpdate({...options,force:true,rollback:true});
  assert.equal(back.toCommit,commit1);
  assert.equal(back.ref,commit1);
  assert.deepEqual(JSON.parse(fs.readFileSync(history,'utf8')).map(row=>row.action),['update','rollback']);
});

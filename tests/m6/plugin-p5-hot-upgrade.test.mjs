import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createRequire, registerHooks, stripTypeScriptTypes} from 'node:module';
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

test('pure Node rejects actual Windows junction, directory and file symlinks, and hardlinks', {skip:process.platform!=='win32'}, async t => {
  const root = temp(t);
  const ordinary = path.join(root, 'real');
  const file = path.join(ordinary, 'entry.mjs');
  fs.mkdirSync(ordinary);
  fs.writeFileSync(file, '');
  const junction = path.join(root, 'junction');
  const result = spawnSync(process.env.ComSpec, ['/d','/c','mklink','/J',junction,ordinary],
    {encoding:'utf8', windowsHide:true});
  assert.equal(result.status,0,result.stderr);
  const directoryLink = path.join(root, 'dir-link');
  const fileLink = path.join(root, 'file-link.mjs');
  fs.symlinkSync(ordinary, directoryLink, 'dir');
  fs.symlinkSync(file, fileLink, 'file');
  const hardlink = path.join(root, 'hardlink.mjs');
  fs.linkSync(file, hardlink);

  const {checkShimEntry} = await import('../../stage/terminal-chat/server/plugin-shims.mjs');
  const check = file => checkShimEntry(fs,path,file);
  const evidence = Object.fromEntries([['junction ancestor',path.join(junction,'entry.mjs')],
    ['directory symlink ancestor',path.join(directoryLink,'entry.mjs')],['file symlink',fileLink],['hardlink',hardlink]]
    .map(([name, entry]) => {
      assert.throws(() => check(entry), /PLUGIN_SHIM_INVALID_PATH/, name);
      return [name, 'rejected'];
    }));
  fs.unlinkSync(hardlink);
  assert.doesNotThrow(() => check(file));
  console.log(JSON.stringify(evidence));
});

test('managed layout rejects another drive and all aliases outside its version directory', {skip:process.platform!=='win32'}, async t => {
  const home = 'C:\\p5-review-fakehome';
  testHome(t, home);
  const root = path.join(home, 'plugins', id);
  const {usesManagedShims} = await import('../../stage/terminal-chat/server/plugin-shims.mjs');
  for (const candidate of ['D:\\checkout\\stage\\terminal-chat',root,'.','..','foo','C:foo',path.dirname(root)]) {
    assert.equal(usesManagedShims(candidate), false, candidate);
  }
  for (const candidate of [managed(home,'uuid'),path.join(root,'uuid')]) assert.equal(usesManagedShims(candidate),true);
});

test('a failed managed release is retried by the next session', async () => {
  const source = fs.readFileSync(path.join(stage,'index.server.ts'),'utf8');
  const start = source.indexOf('  function initializeManagedRelease(');
  const end = source.indexOf('  async function shutdownBridge(', start);
  assert(start >= 0 && end > start);
  const definition = stripTypeScriptTypes(source.slice(start,end));
  let handoffs=0, commits=0;
  const load = new Function('fs','preparePluginShims','commitCurrentPlugin','handoffCoordinatorIfNeeded','emitDiagnostic',
    'let startup, stopping=false; const upgrade=new AbortController();\n'+definition+'return initializeManagedRelease;');
  const initialize = load({readFileSync:()=>JSON.stringify({url:'ws://127.0.0.1:1/ws'})},async()=>{},async()=>{commits++;},
    async()=>++handoffs===1 ? {code:'COORDINATOR_HANDOFF_TIMEOUT'} : {status:'current'},()=>{});
  await assert.rejects(initialize({}), /COORDINATOR_HANDOFF_TIMEOUT/);
  assert.equal(commits,0);
  await initialize({});
  assert.equal(handoffs,2);
  assert.equal(commits,1);
});

test('shutdown sends a detach frame on stdin before EOF, and ordinary close sends no frame', async t => {
  const root=temp(t);
  const file=path.join(root,'stdin-fixture.mjs');
  fs.writeFileSync(file,`import fs from 'node:fs';
let input='';
for await (const chunk of process.stdin) input+=chunk.toString();
fs.writeFileSync(process.env.P5_STDIN_PROOF,input);`);
  const {bridgeConnector}=await import('../../stage/terminal-chat/server/transport.mjs');
  for (const pluginShutdown of [true,false]) {
    const proof = path.join(root,String(pluginShutdown));
    const connector=bridgeConnector({command:process.execPath,args:[file],env:process.env},
      {P5_STDIN_PROOF:proof},{close(){}});
    await connector();
    await connector.shutdown(pluginShutdown);
    assert.equal(fs.readFileSync(proof,'utf8'),pluginShutdown ? '{"jsonrpc":"2.0","method":"_terminal_chat/detach"}\n' : '');
  }
});

async function until(testCondition, timeout=5000) {
  const deadline=Date.now()+timeout;
  while (Date.now()<deadline) {
    const value=await testCondition();
    if (value) return value;
    await wait(25);
  }
  assert.fail('Timed out waiting for isolated fixture');
}

function coordinatorFixture(t) {
  const registry=temp(t);
  const lock=path.join(registry,'coordinator.lock');
  const stop=path.join(registry,'stop-request.json');
  const runtimeFile=path.join(registry,'terminal-chat-runtime.json');
  const fixture=path.join(registry,'fixture.json');
  const unblock=path.join(registry,'unblock-owner');
  json(runtimeFile,{nativeMcpPrivateRoot:path.join(registry,'private')});
  json(fixture,{calls:path.join(registry,'calls.ndjson'),version:'0.18.0',terminals:[],agents:{}});
  const regular=pathToFileURL(path.join(import.meta.dirname,'coordinator-flow-preload.mjs')).href;
  const stalled=path.join(registry,'owner-preload.mjs');
  fs.writeFileSync(stalled,`
import ${JSON.stringify(regular)};
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
const interval=globalThis.setInterval;
globalThis.setInterval=(work,ms,...args)=>interval(work,ms===2000?60000:ms,...args);
const read=fs.readFile;
fs.readFile=(file,...args)=>file===${JSON.stringify(stop)}&&!existsSync(${JSON.stringify(unblock)})
  ? Promise.reject(Object.assign(Error('fixture holds the owner'),{code:'ENOENT'}))
  : read(file,...args);`);
  const start=({hold=false}={})=>{
    const child=spawn(process.execPath,['--import',hold?pathToFileURL(stalled).href:regular,
      path.join(stage,'coordinator.mjs'),'--registry',registry,'--url','ws://127.0.0.1:1/ws','--terminal-chat-direct-mcp'],
    {env:{...process.env,NODE_OPTIONS:'',TERMINAL_CHAT_RUNTIME:runtimeFile,M6_COORDINATOR_FLOW_FIXTURE:fixture},
      windowsHide:true,stdio:'ignore'});
    const exited=once(child,'exit');
    t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;});
    return {child,exited};
  };
  function lease() {
    try{return JSON.parse(fs.readFileSync(lock,'utf8'));}
    catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
  }
  const ready=process=>until(()=>{
    const row=lease();
    return row?.pid===process.pid&&row.directMcpReady&&row;
  },12000);
  const age=()=>{const old=new Date(Date.now()-3600000);fs.utimesSync(lock,old,old);};
  return {registry,lock,stop,runtimeFile,unblock,start,lease,ready,age};
}

for (const [label, identity] of [['dead legacy',{pid:4000000}],['reused PID',{pid:process.pid,createdAt:'100000000000000000'}]]) {
  test(`coordinator reclaims an hour-old ${label} lease and removes the stale file`, {skip:process.platform!=='win32'}, async t => {
    const f=coordinatorFixture(t);
    json(f.lock,{token:'previous-lease',...identity});
    f.age();
    const {child,exited}=f.start();
    const outcome=await until(()=>{
      const row=f.lease();
      if(row?.pid===child.pid&&row.directMcpReady)return row;
      if(child.exitCode!==null||child.signalCode!==null)return {exitCode:child.exitCode,signal:child.signalCode};
    },12000);
    assert.equal(outcome.pid,child.pid,JSON.stringify(outcome));
    assert(!fs.readdirSync(f.registry).some(name=>name.startsWith('coordinator.lock.stale-')));
    json(f.stop,{token:outcome.token});
    assert.deepEqual(await exited,[0,null]);
  });
}

test('coordinator preserves a confirmed live stalled owner even with an expired heartbeat', {skip:process.platform!=='win32'}, async t => {
  const f=coordinatorFixture(t);
  const owner=f.start({hold:true});
  const settled=await f.ready(owner.child);
  assert.match(settled.createdAt,/^\d+$/);
  f.age();
  const bytes=fs.readFileSync(f.lock,'utf8');
  try{
    const newcomer=f.start();
    assert.deepEqual(await newcomer.exited,[0,null]);
    const {handoffCoordinatorIfNeeded}=await import('../../stage/terminal-chat/server/coordinator-handoff.mjs');
    assert.deepEqual(await handoffCoordinatorIfNeeded({
      registry:f.registry,stateRoot:f.registry,pluginRoot:path.join(f.registry,'next'),pluginCommit:commit2,
      runtimeFile:f.runtimeFile,url:'ws://127.0.0.1:1/ws',nodePath:process.execPath,timeoutMs:150,
    }),{status:'timeout',code:'COORDINATOR_HANDOFF_TIMEOUT'});
    assert.equal(fs.readFileSync(f.lock,'utf8'),bytes);
    assert.equal(owner.child.exitCode,null);
  }finally{
    json(f.stop,{token:settled.token});
    fs.writeFileSync(f.unblock,'');
    assert.deepEqual(await owner.exited,[0,null]);
  }
});

test('coordinator takeover starts the real managed boot after the old process dies leaving a fresh lease', {skip:process.platform!=='win32'}, async t => {
  const registry=temp(t);
  const lock=path.join(registry,'coordinator.lock');
  const stop=path.join(registry,'stop-request.json');
  const runtimeFile=path.join(registry,'terminal-chat-runtime.json');
  json(runtimeFile,{nativeMcpPrivateRoot:path.join(registry,'private')});
  const fixture=path.join(registry,'fixture.json');
  json(fixture,{calls:path.join(registry,'calls.ndjson'),version:'0.18.0',terminals:[],agents:{}});
  const old=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
  const oldExit=once(old,'exit');
  t.after(async()=>{if(old.exitCode===null&&old.signalCode===null)old.kill();await oldExit;});
  await once(old,'spawn');
  json(lock,{pid:old.pid,token:'crash-fixture',protocolVersion:1,pluginRoot:path.join(registry,'previous')});
  const vars={NODE_OPTIONS:'--import '+pathToFileURL(path.join(import.meta.dirname,'coordinator-flow-preload.mjs')).href,
    M6_COORDINATOR_FLOW_FIXTURE:fixture};
  const previous=Object.fromEntries(Object.keys(vars).map(key=>[key,process.env[key]]));
  Object.assign(process.env,vars);
  const restore=()=>{for (const [key,value] of Object.entries(previous)) {
    if (value===undefined) delete process.env[key];else process.env[key]=value;
  }};
  const {handoffCoordinatorIfNeeded}=await import('../../stage/terminal-chat/server/coordinator-handoff.mjs');
  try {
    const handoff=handoffCoordinatorIfNeeded({registry,stateRoot:registry,pluginRoot:stage,pluginCommit:null,
      runtimeFile,url:'ws://127.0.0.1:1/ws',nodePath:process.execPath,timeoutMs:5000});
    await until(()=>fs.existsSync(stop));
    old.kill();
    await oldExit;
    assert.deepEqual(await handoff,{status:'handed-off'});
    const ready=JSON.parse(fs.readFileSync(lock,'utf8'));
    assert.notEqual(ready.pid,old.pid);
    assert.equal(ready.pluginRoot,stage);
    assert.equal(ready.directMcpReady,true);
  } finally {
    restore();
    if (fs.existsSync(lock)) {
      const owner=JSON.parse(fs.readFileSync(lock,'utf8'));
      if (owner.pid!==old.pid) {
        json(stop,{token:owner.token});
        await until(()=>!fs.existsSync(lock));
      }
    }
  }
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
  assert(fs.existsSync(request));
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

function updateFixture(t, {listing = false, wrongRevision = false} = {}) {
  const root=temp(t);
  const home=path.join(root,'home');
  const state=path.join(root,'state');
  const registry=path.join(root,'registry');
  const card=path.join(registry,'interactions','run','permission.json');
  const foreground=path.join(registry,'foreground',randomUUID()+'.json');
  json(path.join(home,'plugin-data',id,'trusted-roots.json'),{v:2,runtimeFile:path.join(registry,'runtime.json')});
  json(path.join(state,'current-plugin.json'),{v:1,commit:commit1});
  const cli=path.join(root,'paseo.cmd');
  const fixture=path.join(root,'cli.mjs');
  const installed=path.join(home,'installed.json');
  fs.writeFileSync(cli,`@"${process.execPath}" "${fixture}" %*\r\n`);
  fs.writeFileSync(fixture,`import fs from 'node:fs';
import path from 'node:path';
const args=process.argv.slice(2);
const installed=path.join(process.env.PASEO_HOME,'installed.json');
if(${listing}&&args.join(' ')==='plugin ls --json'){
 const row=fs.existsSync(installed)?[{id:'${id}',installation:{currentRevision:JSON.parse(fs.readFileSync(installed))}}]:[];
 console.log(JSON.stringify(row));
 process.exit(0);
}
if(args[0]!=='plugin'||args[1]!=='update'||args[2]!=='${id}')process.exit(42);
const ref=args.indexOf('--ref');
const revision=ref<0?'${commit2}':${wrongRevision}?'3'.repeat(40):args[ref+1];
if(!args.includes('--check'))fs.writeFileSync(installed,JSON.stringify(revision));
console.log(JSON.stringify([{id:'${id}',outcome:args.includes('--check')?'update':'updated',plugin:{installation:{currentRevision:revision}}}]));`);
  const options={home,'paseo-cmd':cli,'state-root':state,'wait-timeout':'0'};
  const history=path.join(state,'hot-update-history.json');
  return {root,state,registry,card,foreground,options,history,installed};
}

test('hot update waits for approvals, force bypasses busy state, and rollback uses the prior commit', {skip:process.platform!=='win32'}, async t => {
  const {state,registry,card,foreground,options,history}=updateFixture(t);
  json(card,{state:'pending',deadline:Date.now()+30000});
  const {processCreated}=await import('../../stage/terminal-chat/process-created.mjs');
  json(foreground,{v:1,state:'foreground',pid:process.pid,processCreated:await processCreated(process.pid)});
  const {activeUpgradeWork,hotUpdate}=await import('../../deploy/hot-update.mjs');
  assert.deepEqual((await activeUpgradeWork(registry)).map(row=>row.kind),['foreground','approval']);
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

for(const listing of [true,false]){
  test('cold crash rollback with '+(listing?'the host installation list':'only update history'), {skip:process.platform!=='win32'}, async t => {
    const {state,options,history,installed}=updateFixture(t,{listing});
    const {hotUpdate}=await import('../../deploy/hot-update.mjs');
    const pointer=path.join(state,'current-plugin.json');
    const beforePointer=fs.readFileSync(pointer,'utf8');
    const update=await hotUpdate(options);
    assert.equal(update.toCommit,commit2);
    assert.equal(fs.readFileSync(pointer,'utf8'),beforePointer);
    if(listing)json(history,[update,{action:'update',fromCommit:commit1,toCommit:'3'.repeat(40)}]);
    const {at,...rollback}=await hotUpdate({...options,rollback:true});
    assert.deepEqual(rollback,{action:'rollback',fromCommit:commit2,toCommit:commit1,ref:commit1});
    assert.deepEqual(JSON.parse(fs.readFileSync(history,'utf8')).at(-1),{at,...rollback});
    assert.equal(JSON.parse(fs.readFileSync(installed)),commit1);
    assert.equal(fs.readFileSync(pointer,'utf8'),beforePointer);
  });
}

test('rollback refuses a different acknowledged commit', {skip:process.platform!=='win32'}, async t => {
  const {options,history}=updateFixture(t,{listing:true,wrongRevision:true});
  const {hotUpdate}=await import('../../deploy/hot-update.mjs');
  const update=await hotUpdate(options);
  await assert.rejects(hotUpdate({...options,rollback:true}),{code:'PASEO_UPDATE_UNCONFIRMED'});
  assert.deepEqual(JSON.parse(fs.readFileSync(history,'utf8')),[update]);
});

test('Windows default Paseo discovery uses the user installation if ProgramFiles has none', {skip:process.platform!=='win32'}, t => {
  const {root,options}=updateFixture(t);
  const programFiles=path.join(root,'program-files');
  const local=path.join(root,'local');
  const cli=path.join(local,'Programs','Paseo','resources','bin','paseo.cmd');
  fs.mkdirSync(path.dirname(cli),{recursive:true});
  fs.copyFileSync(options['paseo-cmd'],cli);
  const moduleUrl=new URL('../../deploy/hot-update.mjs',import.meta.url).href;
  const defaults={...options,check:true};
  delete defaults['paseo-cmd'];
  const code=`import {hotUpdate} from ${JSON.stringify(moduleUrl)};
process.env.ProgramFiles=${JSON.stringify(programFiles)};
process.env.LOCALAPPDATA=${JSON.stringify(local)};
console.log(JSON.stringify(await hotUpdate(${JSON.stringify(defaults)})));`;
  const result=spawnSync(process.execPath,['--input-type=module','--eval',code],{encoding:'utf8',timeout:15000,windowsHide:true});
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).action,'check');
});

test('degraded foreground leases protect live turns and expire without blocking upgrades', async t => {
  const {registry,foreground,options}=updateFixture(t);
  const {ManagedOwner}=await import('../../stage/terminal-chat/managed-owner.mjs');
  const {activeUpgradeWork,hotUpdate}=await import('../../deploy/hot-update.mjs');
  const owner=new ManagedOwner({directory:registry,runtime:{},log:()=>{}});
  const row={v:1,pid:process.pid,state:'foreground'};
  json(foreground,row);
  const backdate=ms=>{const date=new Date(Date.now()-ms);fs.utimesSync(foreground,date,date);};
  backdate(3000);
  assert.deepEqual(await activeUpgradeWork(registry),[{kind:'foreground',id:path.basename(foreground)}]);
  if(process.platform==='win32')await assert.rejects(hotUpdate(options),{code:'PLUGIN_BUSY'});
  await owner.sweepForeground();
  assert(fs.existsSync(foreground));
  backdate(16000);
  assert.deepEqual(await activeUpgradeWork(registry),[]);
  await owner.sweepForeground();
  assert(!fs.existsSync(foreground));

  const bridge=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
  const exit=once(bridge,'exit');
  await once(bridge,'spawn');
  const pid=bridge.pid;
  bridge.kill();
  await exit;
  for(const invalid of [{...row,pid},{...row,processCreated:null}]){
    json(foreground,invalid);
    assert.deepEqual(await activeUpgradeWork(registry),[]);
    if(invalid.pid===process.pid){
      await owner.sweepForeground();
      assert(fs.existsSync(foreground));
      backdate(3000);
    }
    await owner.sweepForeground();
    assert(!fs.existsSync(foreground));
  }
});

test('foreground records do not block owner cleanup or pollute registry classification; abandoned records are removed', async t => {
  const registry=temp(t);
  const managedDir=path.join(registry,'managed');
  const agentsRoot=path.join(registry,'agents');
  for(const dir of [managedDir,agentsRoot,path.join(registry,'terminal-writes')])fs.mkdirSync(dir);
  const {ManagedOwner}=await import('../../stage/terminal-chat/managed-owner.mjs');
  const {classifyRegistry}=await import('../../stage/terminal-chat/maintenance/registry-classes.mjs');
  const {processCreated}=await import('../../stage/terminal-chat/process-created.mjs');
  const {activeUpgradeWork}=await import('../../deploy/hot-update.mjs');
  const file=()=>path.join(registry,'foreground',randomUUID()+'.json');
  const live = file(), orphan = file(), reused = file(), corrupt = file();
  const marker=(pid,created)=>({v:1,pid,processCreated:created,state:'foreground'});
  json(live,marker(process.pid,await processCreated(process.pid)));
  const bridge=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
  const exit=once(bridge,'exit');
  try{
    await once(bridge,'spawn');
    json(orphan,marker(bridge.pid,await processCreated(bridge.pid)));
  }finally{
    bridge.kill();
    await exit;
  }
  json(reused,marker(process.pid,'1'));
  fs.writeFileSync(corrupt,'{');
  const old=new Date(Date.now()-3000);
  fs.utimesSync(corrupt,old,old);
  assert.deepEqual(await activeUpgradeWork(registry),[{kind:'foreground',id:path.basename(live)}]);
  for(const entry of [orphan,reused,corrupt])assert(fs.existsSync(entry));
  const logs=[];
  const owner=new ManagedOwner({directory:registry,runtime:{},log:(event,detail)=>logs.push({event,...detail})});
  let ran=false;
  owner.cleanupLocked=async()=>{ran=true;};
  await owner.cleanup({v:1,bindings:{}},async()=>{});
  assert(ran);
  assert(!JSON.stringify(logs).includes('NATIVE_RUN_INVALID'));
  assert(!JSON.stringify(await classifyRegistry({registry,agentsRoot})).includes('INVALID_MANAGED_RECORD'));
  assert.deepEqual(fs.readdirSync(path.dirname(live)),[path.basename(live)]);
});

test('fatal bridge exit clears foreground records before exiting', async () => {
  const source=fs.readFileSync(path.join(stage,'bridge.mjs'),'utf8');
  const start=source.indexOf('async function exitOnError(');
  const end=source.indexOf('let detached=',start);
  assert(start>=0&&end>start);
  const events=[];
  const load=new Function('process','clearForeground','enableProcessLog','emitDiagnostic','classifyError','log',
    'flushBeforeExit','sink','let fatalExit=false;\n'+source.slice(start,end)+'return exitOnError;');
  const exit=load({exit:code=>events.push(code)},()=>events.push('clear'),
    ()=>{},()=>{},()=>{},()=>{},async()=>{},{});
  await exit(Error('isolated'),'fault');
  assert.deepEqual(events,['clear',1]);
});

test('process identity lookup retries a failed query and caches the successful timestamp', async () => {
  const {createProcessIdentity}=await import('../../stage/terminal-chat/process-created.mjs');
  let attempts=0;
  const identity=createProcessIdentity({
    query:async()=>{if(++attempts===1)throw Error('temporary fixture failure');return '123';},
    log:()=>{},
  });
  assert.equal(await identity.read(process.pid),null);
  assert.equal(await identity.read(process.pid),'123');
  assert.equal(await identity.read(process.pid),'123');
  assert.equal(attempts,2);
});

test('a usable bridge prompt survives missing foreground identity and failed marker writes', async () => {
  const source=fs.readFileSync(path.join(stage,'bridge.mjs'),'utf8');
  const helpers=source.slice(source.indexOf('const foregroundRecords='),source.indexOf('async function flushBeforeExit('));
  const start=source.indexOf('async function handleSessionRequest(');
  const end=source.indexOf("if(process.argv.includes('--terminal-chat-read-catalog'))result",start);
  assert(start>=0&&end>start);
  const instantiate=new Function('deps',`
    const {process,parseMessage,routeCommand,resumeGuard,promptRun,processCreated,throwIfCancelled,
      path,directory,randomUUID,fs,setInterval,clearInterval,emitDiagnostic,log,forwardNotice,holdAnswer,send,missingRecoveryNotice}=deps;
    let currentPrompt, cancelEpoch=0, fatalExit=false, transportClosed=false;
    ${helpers}
    ${source.slice(start,end)}
    return {handleSessionRequest,foregroundRecords};`);
  const prompt={id:1,method:'session/prompt',params:{prompt:[{type:'text',text:'isolated fixture'}]}};
  const outcomes=[];
  const payloads=[];
  const logs=[];
  for(const failWrite of [false,true]){
    const lifecycle=[];
    let heartbeat;
    const ctx={
      requests:{byId:new Map([[prompt.id,prompt]])},
      delivery:{enqueue:(payload)=>{heartbeat?.();outcomes.push({delivered:payload.prompt[0].text});return [];}},
      activity:{open:()=>{}},
    };
    const {handleSessionRequest,foregroundRecords}=instantiate({
      process:{pid:process.pid,stdout:{destroyed:false},env:{TERMINAL_CHAT_HOT_STATE_ROOT:'fixture'}},
      parseMessage:body=>({body}),routeCommand:()=>null,resumeGuard:{intercept:()=>false},
      promptRun:ctx=>ctx,processCreated:async()=>null,throwIfCancelled:signal=>signal.throwIfAborted(),
      path,directory:stage,randomUUID,
      fs:{
        mkdirSync(){},
        writeFileSync(file,row){
          payloads.push(JSON.parse(row));
          if(failWrite)throw Object.assign(Error('fixture could not write'),{code:'EACCES'});
        },
        renameSync(from,to){assert(from.startsWith(to+'.'));lifecycle.push(['publish',to]);},
        utimesSync(file){lifecycle.push(['renew',file]);},
        unlinkSync(file){lifecycle.push(['unlink',file]);},
      },
      setInterval(callback,ms){
        assert.equal(ms,2500);
        heartbeat=callback;
        return {unref:()=>lifecycle.push(['unref'])};
      },
      clearInterval(timer){assert(timer);lifecycle.push(['clear']);heartbeat=null;},
      emitDiagnostic:code=>assert.fail(code),log:(event,detail)=>logs.push({event,detail}),
      forwardNotice:()=>null,
      holdAnswer:()=>{},send:(ctx,msg)=>outcomes.push({error:msg.error?.message}),
      missingRecoveryNotice:'not this fixture',
    });
    await handleSessionRequest(ctx,prompt,prompt.params,0,()=>{});
    assert.equal(foregroundRecords.size,0);
    const file=lifecycle[0]?.[1];
    assert.deepEqual(lifecycle,failWrite?[]:[['publish',file],['unref'],['renew',file],['clear'],['unlink',file]]);
  }
  assert.deepEqual(outcomes,Array(2).fill({delivered:'isolated fixture'}));
  assert.deepEqual(payloads,Array(2).fill({v:1,pid:process.pid,state:'foreground'}));
  assert.equal(logs.filter(row=>row.event==='foreground-record-error').length,1);
});

test('hot update reclaims a killed waiter and malformed stale locks, but preserves an active owner', {skip:process.platform!=='win32'}, async t => {
  const {state,card,options}=updateFixture(t);
  const {hotUpdate}=await import('../../deploy/hot-update.mjs');
  const lock=path.join(state,'hot-update.lock');
  const pointer=path.join(state,'current-plugin.json');
  const tool=path.resolve(stage,'../../deploy/hot-update.mjs');
  const args=[tool,'--home',options.home,'--paseo-cmd',options['paseo-cmd'],'--state-root',state,'--wait-timeout','60000','--json'];
  json(card,{state:'pending'});
  const waiter=spawn(process.execPath,args,{stdio:'ignore',windowsHide:true});
  const ended=once(waiter,'exit');
  let deadOwner;
  try {
    const row=await until(()=>{
      if(!fs.existsSync(lock))return;
      try{return JSON.parse(fs.readFileSync(lock,'utf8'));}catch{}
    });
    assert.equal(row.pid,waiter.pid);
    assert.match(row.processCreated,/^\d+$/);
    assert.equal(row.v,1);
    deadOwner=fs.readFileSync(lock,'utf8');
    await assert.rejects(hotUpdate({...options,force:true}),error=>
      error.code==='HOT_UPDATE_LOCKED'&&error.message.includes(String(waiter.pid))&&error.message.includes(lock));
    assert.equal(fs.readFileSync(lock,'utf8'),deadOwner);
  } finally {
    if(waiter.exitCode===null&&waiter.signalCode===null)waiter.kill();
    await ended;
  }
  assert(fs.existsSync(lock));
  fs.unlinkSync(card);
  assert.equal((await hotUpdate(options)).toCommit,commit2);
  fs.writeFileSync(lock,deadOwner);
  assert.equal((await hotUpdate({...options,force:true})).toCommit,commit2);
  assert(!fs.existsSync(lock));

  json(pointer,{v:1,commit:commit2});
  fs.writeFileSync(lock,deadOwner);
  assert.equal((await hotUpdate({...options,rollback:true})).toCommit,commit1);
  assert(!fs.existsSync(lock));
  fs.writeFileSync(lock,'');
  await assert.rejects(hotUpdate({...options,rollback:true}),{code:'HOT_UPDATE_LOCKED'});
  const stale=new Date(Date.now()-3000);
  fs.utimesSync(lock,stale,stale);
  assert.equal((await hotUpdate({...options,rollback:true})).toCommit,commit1);
  assert(!fs.existsSync(lock));
});

test('SIGINT and SIGTERM clear the CLI lock while waiting for idle', {skip:process.platform!=='win32'}, t => {
  const {root,state,card,options}=updateFixture(t);
  const preload=path.join(root,'interrupt.mjs');
  const lock=path.join(state,'hot-update.lock');
  const tool=path.resolve(stage,'../../deploy/hot-update.mjs');
  json(card,{state:'pending'});
  fs.writeFileSync(preload,`import fs from 'node:fs';
const timer=setInterval(()=>{
 if (!fs.existsSync(process.env.P5_LOCK_FILE)) return;
 clearInterval(timer);
 process.emit(process.env.P5_SIGNAL);
},10);`);
  for (const signal of ['SIGINT','SIGTERM']) {
    const result=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,tool,'--home',options.home,
      '--paseo-cmd',options['paseo-cmd'],'--state-root',state,'--wait-timeout','60000','--json'],
    {env:{...process.env,P5_LOCK_FILE:lock,P5_SIGNAL:signal},encoding:'utf8',windowsHide:true,timeout:12000});
    assert.equal(result.status,1,result.stderr);
    assert.equal(JSON.parse(result.stderr).code,'HOT_UPDATE_INTERRUPTED');
    assert(!fs.existsSync(lock));
  }
});

test('coordinator handoff resolves real node.exe when hosted inside Paseo.exe and never spawns Paseo.exe', {skip:process.platform!=='win32'}, async t => {
  const root = temp(t);
  const home = path.join(root, 'home');
  const registry = path.join(root, 'registry');
  const pluginRoot = path.join(root, 'next');
  fs.mkdirSync(home, {recursive: true});
  fs.mkdirSync(registry, {recursive: true});
  fs.mkdirSync(pluginRoot, {recursive: true});
  const fakeHost = path.join(root, 'Paseo.exe');
  fs.writeFileSync(fakeHost, '');
  const configNode = path.join(root, 'config-node.exe');
  fs.copyFileSync(process.execPath, configNode);
  const oldNode = path.join(root, 'old-node.exe');
  fs.copyFileSync(process.execPath, oldNode);
  const fallbackNode = path.join(root, 'fallback-node.exe');
  fs.copyFileSync(process.execPath, fallbackNode);
  const linkedNode = path.join(root, 'link-node.exe');
  fs.symlinkSync(configNode, linkedNode, 'file');
  const {resolveCoordinatorNodePath, handoffCoordinatorIfNeeded} = await import('../../stage/terminal-chat/server/coordinator-handoff.mjs');

  assert.equal(resolveCoordinatorNodePath(process.execPath, null, {paseoHome: home, fallbackCandidates: []}), process.execPath);
  json(path.join(home, 'config.json'), {agents: {providers: {'terminal-claude': {command: [configNode, 'bridge.mjs']}}}});
  assert.equal(resolveCoordinatorNodePath(fakeHost, oldNode, {paseoHome: home, fallbackCandidates: [fallbackNode]}), configNode);
  json(path.join(home, 'config.json'), {agents: {providers: {'terminal-claude': {command: [linkedNode, 'bridge.mjs']}}}});
  assert.equal(resolveCoordinatorNodePath(fakeHost, oldNode, {paseoHome: home, fallbackCandidates: [fallbackNode]}), oldNode);
  assert.equal(resolveCoordinatorNodePath(fakeHost, fakeHost, {paseoHome: home, fallbackCandidates: [fallbackNode]}), fallbackNode);
  assert.equal(resolveCoordinatorNodePath(fakeHost, fakeHost, {paseoHome: home, fallbackCandidates: []}), null);

  testHome(t, home);
  json(path.join(home, 'config.json'), {agents: {providers: {'terminal-claude': {command: [configNode, 'bridge.mjs']}}}});
  const lock = path.join(registry, 'coordinator.lock');
  const stop = path.join(registry, 'stop-request.json');
  const proof = path.join(root, 'boot-proof.json');
  const old = {pid: process.pid, token: 'old-host-token', protocolVersion: 1, directMcpReady: true, image: fakeHost, pluginRoot: path.join(root, 'old'), pluginCommit: commit1};
  const next = {...old, token: 'next-host-token', image: configNode, pluginRoot, pluginCommit: commit2};
  json(lock, old);
  fs.writeFileSync(path.join(pluginRoot, 'managed-boot.mjs'),
    `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(proof)}, JSON.stringify({execPath: process.execPath, electronAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null})); fs.writeFileSync(${JSON.stringify(lock)}, ${JSON.stringify(JSON.stringify(next))});`);
  const handoff = handoffCoordinatorIfNeeded({
    registry, stateRoot: root, pluginRoot, pluginCommit: commit2, runtimeFile: path.join(registry, 'runtime.json'),
    url: 'ws://127.0.0.1:22000', nodePath: fakeHost, timeoutMs: 5000,
  });
  await until(() => fs.existsSync(stop));
  fs.unlinkSync(lock);
  assert.deepEqual(await handoff, {status: 'handed-off'});
  const observed = JSON.parse(fs.readFileSync(proof, 'utf8'));
  assert.equal(observed.execPath.toLowerCase(), configNode.toLowerCase());
  assert.equal(observed.electronAsNode, null);
});

test('coordinator handoff overwrites stale or corrupt stop-request.json while preserving same-token requests', async t => {
  const registry = temp(t);
  const lock = path.join(registry, 'coordinator.lock');
  const request = path.join(registry, 'stop-request.json');
  const pluginRoot = path.join(registry, 'next');
  fs.mkdirSync(pluginRoot);
  const {handoffCoordinatorIfNeeded} = await import('../../stage/terminal-chat/server/coordinator-handoff.mjs');
  const old = {pid: process.pid, token: 'live-token', protocolVersion: 1, directMcpReady: true, pluginRoot: path.join(registry, 'old'), pluginCommit: commit1};
  const next = {...old, token: 'next-token', pluginRoot, pluginCommit: commit2};
  fs.writeFileSync(path.join(pluginRoot, 'managed-boot.mjs'),
    `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(lock)}, ${JSON.stringify(JSON.stringify(next))});`);
  const options = {
    registry, stateRoot: registry, pluginRoot, pluginCommit: commit2,
    runtimeFile: path.join(registry, 'runtime.json'), url: 'ws://127.0.0.1:22000', nodePath: process.execPath, timeoutMs: 2000,
  };

  for (const seed of [() => json(request, {token: 'stale-previous-token'}), () => fs.writeFileSync(request, '{broken')]) {
    json(lock, old);
    seed();
    const handoff = handoffCoordinatorIfNeeded(options);
    await until(() => {
      try { return JSON.parse(fs.readFileSync(request, 'utf8')).token === old.token; } catch { return false; }
    });
    fs.unlinkSync(lock);
    assert.deepEqual(await handoff, {status: 'handed-off'});
    assert.equal(fs.existsSync(request), false);
  }

  json(lock, old);
  const external = {token: old.token, reason: 'external-maintenance'};
  json(request, external);
  const handoff = handoffCoordinatorIfNeeded(options);
  await wait(80);
  assert.deepEqual(JSON.parse(fs.readFileSync(request, 'utf8')), external);
  fs.unlinkSync(lock);
  assert.deepEqual(await handoff, {status: 'handed-off'});
  assert.deepEqual(JSON.parse(fs.readFileSync(request, 'utf8')), external);
});

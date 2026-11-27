import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import test from 'node:test';


const installRoot = process.env.P3_HOST_COMPAT_ROOT;
if (!installRoot) throw new Error('USE_HOST_COMPAT_RUNNER');
const fixtures = process.env.PLUGIN_P1_TEST_ROOT ?? path.resolve(import.meta.dirname,'../../runs/t3c1/fixtures');

test('Paseo compiles staged settings, gates activation and derives the four writer roots', async () => {
  if (!process.versions.electron) {
    fs.mkdirSync(fixtures,{recursive:true});
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^NODE_TEST_|^NODE_CHANNEL_/.test(key)));
    const result = spawnSync(path.join(installRoot, 'Paseo.exe'),[import.meta.filename],{
      env:{...env,ELECTRON_RUN_AS_NODE:'1',PLUGIN_P1_TEST_ROOT:fixtures}, encoding:'utf8', windowsHide:true,
    });
    assert.equal(result.status,0,result.stdout+result.stderr);
    assert.match(result.stdout,/T3c H6 verified/);
    return;
  }
  const stage = path.resolve(import.meta.dirname,'../../stage/terminal-chat');
  const {writeTrustedRootsLocator} = await import('../../deploy/write-trusted-roots.mjs');
  const {stagePlugin} = await import(pathToFileURL(path.join(stage,'tools/stage-plugin.mjs')));
  const {resolveBridgeRegistry} = await import(pathToFileURL(path.join(stage,'bridge.mjs')));
  const {resolveCoordinatorRuntimeFile} = await import(pathToFileURL(path.join(stage,'coordinator.mjs')));
  assert.equal(typeof resolveBridgeRegistry,'function');
  assert.equal(typeof resolveCoordinatorRuntimeFile,'function');
  const asar = path.join(installRoot, "resources/app.asar/node_modules/@getpaseo/server/dist/server/server/plugins");
  const {compileDirectoryPlugin} = await import(pathToFileURL(path.join(asar,'compiler-build.js')));
  const {evaluateBundle} = await import(pathToFileURL(path.join(asar,'bundle-evaluator.js')));
  const root = fs.mkdtempSync(path.join(fixtures,'t3c-settings-'));
  const plugin = path.join(root,'plugin');
  const state = path.join(root,'writer-state'), registry = path.join(root,'registry');
  const privateRoot = path.join(root,'renamed-837');
  const tlsId = '50bc837c-cb57-4749-ba57-9cca0e6a6ef9';
  const runtime = path.join(registry,'terminal-chat-runtime.json');
  fs.mkdirSync(registry,{recursive:true});
  stagePlugin(stage,plugin);
  async function load() {
    const handlers = new Map(), providers = [];
    const bundle = await compileDirectoryPlugin(plugin,'0.16.2');
    evaluateBundle(bundle.serverBundle)({
      registerSettings(){return {read:async()=>({status:'invalid',revision:'fixture',error:'fixture'})};},
      registerProvider(provider){providers.push(provider);},
      handle(contract, handler){handlers.set(contract.name,handler);},
    });
    return {bundle,handlers,providers};
  }
  try {
    let result = await load();
    assert.equal(result.providers.length,1);
    assert.equal((await result.handlers.get('settings.runtime.candidates')({})).status,'probe_failed');
    fs.writeFileSync(runtime,JSON.stringify({registry,stateRoot:path.join(root,'unrelated-state'),trustedPluginRoot:plugin,
      nativeMcpPrivateRoot:privateRoot,nativeMcpTlsRef:{id:tlsId}}));
    await writeTrustedRootsLocator(plugin,runtime,{stateRoot:state});
    result = await load();
    assert.equal(result.providers.length,1);
    const outside = path.join(root,'outside','renamed-837');
    const homePath = process.env.PATH;
    fs.mkdirSync(privateRoot);
    fs.mkdirSync(outside,{recursive:true});
    for (const dir of [privateRoot,outside]) fs.writeFileSync(path.join(dir,'claude.cmd'),'fixture');
    try {
      process.env.PATH = [privateRoot,outside].join(path.delimiter);
      const candidates = await result.handlers.get('settings.runtime.candidates')({});
      assert.deepEqual(candidates.candidates.filter(candidate=>candidate.field==='claudePath').map(candidate=>candidate.value),
        [path.join(outside,'claude.cmd')]);
    } finally {
      process.env.PATH = homePath;
    }
    fs.writeFileSync(path.join(plugin,'index.server.ts'),[
      "import {runtime} from './server/trusted-bootstrap';",
      "export default function contribute(server) { server.roots(runtime.protectedRoots); return ()=>{}; }",
    ].join('\n'));
    const {serverBundle} = await compileDirectoryPlugin(plugin,'0.16.2');
    const actual = JSON.parse(fs.readFileSync(resolveCoordinatorRuntimeFile(undefined,registry),'utf8'));
    const writerRegistry = resolveBridgeRegistry(undefined,actual,stage);
    assert.equal(resolveBridgeRegistry(registry,actual,stage),writerRegistry);
    const writerRoots = [actual.nativeMcpPrivateRoot,writerRegistry,state,path.join(actual.nativeMcpPrivateRoot,tlsId)];
    evaluateBundle(serverBundle)({roots:roots=>assert.deepEqual(roots,writerRoots)});
    const {nativeMcpTlsRef, ...withoutTls} = actual;
    fs.writeFileSync(runtime,JSON.stringify(withoutTls));
    evaluateBundle(serverBundle)({roots:roots=>assert.deepEqual(roots,writerRoots.slice(0,3))});
    fs.writeFileSync(runtime,JSON.stringify({...actual,nativeMcpTlsRef:{id:'invalid'}}));
    evaluateBundle(serverBundle)({roots:roots=>assert.equal(roots,null)});
    fs.writeFileSync(runtime,JSON.stringify(actual));
    const location = path.join(plugin,'server','trusted-roots-location.ts');
    const savedLocation = fs.readFileSync(location);
    fs.writeFileSync(location,'export const description = "relative";\n');
    assert.equal((await loadRoots()).roots,null);
    fs.writeFileSync(location,savedLocation);
    const link = path.join(root,'locator-hardlink');
    fs.linkSync(location,link);
    try {
      assert.equal((await loadRoots()).roots,null);
      await assert.rejects(writeTrustedRootsLocator(plugin,runtime,{stateRoot:state}),/TRUSTED_ROOTS_LINK/);
    } finally {
      fs.unlinkSync(link);
    }
    fs.linkSync(runtime,link);
    try {
      assert.equal((await loadRoots()).roots,null);
    } finally {
      fs.unlinkSync(link);
    }
    for (const value of ['invalid JSON',null]) {
      if (value === null) fs.unlinkSync(runtime); else fs.writeFileSync(runtime,value);
      evaluateBundle(serverBundle)({roots:roots=>assert.equal(roots,null)});
    }
    const {stateRoot,trustedPluginRoot,...oldWriter} = actual;
    fs.writeFileSync(runtime,JSON.stringify(oldWriter));
    await writeTrustedRootsLocator(plugin,runtime,{stateRoot:state});
    assert.equal(JSON.parse(fs.readFileSync(path.join(registry,'terminal-chat-protected-roots.json'),'utf8')).stateRoot,state);
    assert.deepEqual((await loadRoots()).roots,writerRoots);
    const prep = path.join(root,'prestage');
    fs.mkdirSync(path.join(prep,'server'),{recursive:true});
    fs.mkdirSync(path.join(prep,'vendor'));
    fs.mkdirSync(path.join(prep,'tools','plugin-files'),{recursive:true});
    fs.writeFileSync(path.join(prep,'vendor','VERSION.json'), '{"files":{}}');
    for (const name of ['sdk.mjs','vendor-version.mjs','vendor-sync.mjs','provisional-title.mjs']) {
      fs.writeFileSync(path.join(prep,'tools','plugin-files',name),'');
    }
    fs.copyFileSync(location,path.join(prep,'server','trusted-roots-location.ts'));
    const restaged = stagePlugin(prep,path.join(root,'restaged'));
    assert.equal(fs.existsSync(path.join(restaged,'server','trusted-roots-location.ts')),false);
    async function loadRoots() {
      const bundle = await compileDirectoryPlugin(plugin,'0.16.2');
      const found = {};
      evaluateBundle(bundle.serverBundle)({roots:roots=>{found.roots=roots;}});
      return found;
    }
    console.log('T3c H6 verified');
  } finally {
    assert.equal(path.dirname(root),path.resolve(fixtures));
    fs.rmSync(root,{recursive:true,force:true});
  }
});

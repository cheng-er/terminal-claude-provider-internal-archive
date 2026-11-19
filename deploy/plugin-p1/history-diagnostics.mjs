import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {pathToFileURL} from 'node:url';
import {ts} from './scan.mjs';

function load(file, dependencies, globals) {
  const exports = {};
  function require(spec) {
    if (!Object.hasOwn(dependencies, spec)) throw Error('unknown fixture dependency ' + spec);
    return dependencies[spec];
  }
  const {outputText} = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true}
  });
  vm.runInNewContext(outputText, {...globals, exports, require}, {filename: file, timeout: 2000});
  return exports;
}

export async function observeDiagnostics(id, product) {
  const lines = [];
  const globals = {
    process: {platform: 'win32', env: {USERNAME: 'fixture'}}, Error, TypeError,
    console: {error: (...args) => lines.push(args.map(String).join(' '))}
  };
  const zod = await import(pathToFileURL(path.join(product, 'sdk/node_modules/zod/index.js')));
  const identity = value => value;
  const contract = load(path.join(product, 'shared/settings-contract.ts'), {
    'zod': zod, '@getpaseo/plugin': {defineSettings: identity, defineRpc: identity, settingsRpc: identity}
  }, globals);
  const {registerHostSettings} = load(path.join(product, 'server/host-settings.ts'), {
    '../shared/settings-contract': contract, 'node:path': path.win32,
    'node:os': {userInfo: () => ({username: 'fixture'})},
    'node:fs': {existsSync: () => false, realpathSync: {native: identity}}
  }, globals);
  const handlers = new Map();
  const marker = 'SyntheticProof.pem';
  let reads = 0;
  const failure = new TypeError('C:/Test Private/' + marker);
  if (id === 'H8b') Object.defineProperty(failure, 'name', {
    get() { return ++reads === 1 ? 'TypeError' : marker; }
  });
  registerHostSettings({
    registerSettings: () => ({}),
    handle: (definition, handler) => handlers.set(definition.name, handler)
  }, {
    homeDirectory: 'C:/SyntheticHome', protectedRoots: [],
    now: () => new Date('2000-01-01T00:00:00Z'), probeCandidates: () => { throw failure; }
  });
  const call = handlers.get('settings.runtime.candidates');
  if (!call) throw Error('fixture RPC not registered');
  const response = await call({});
  contract.RuntimeCandidatesSchema.parse(response);
  if (!Array.isArray(response.candidates) || response.candidates.length || !lines.length) throw Error('fixture failure did not reach RPC and log');
  const logLeaked = lines.some(line => line.includes(marker));
  const rpcLeaked = JSON.stringify(response).includes(marker);
  return {passed: !logLeaked && !rpcLeaked, logLeaked, rpcLeaked, logCount: lines.length, reads};
}

const S2F = 'server/compat3.mjs';
const S3F = 'server/diag3.mjs';
const S1F = 'sdk-alt3.mjs';
const DIST = './sdk/node_modules/@getpaseo/client/dist/index.js';
const v = [];
const add = (id, rule, desc, files, expect = 1, extra = {}) => v.push({id, rule, tier: 'strict', desc, files, expect, ...extra});

// ---------- S2 ----------
add('S2-spread', 'S2', 'object spread copy of server info then .version===', {[S2F]: "export function ok(client,want){const info={...client.getLastServerInfoMessage()};return info.version===want;}"});
add('S2-this-field', 'S2', 'server info stored on this.info, compared in method', {[S2F]: "export class Gate{constructor(c){this.info=c.getLastServerInfoMessage();}ok(want){return this.info.version===want;}}"});
add('S2-then-callback', 'S2', 'client.handshake().then(i=>i.version===want)', {[S2F]: "export function ok(client,want){return client.handshake().then(i=>i.version===want);}"});
add('S2-computed-key', 'S2', "const key='version'; info[key]===want", {[S2F]: "const key='version';export function ok(client,want){return client.getLastServerInfoMessage()[key]===want;}"});
add('S2-reflect-get', 'S2', "Reflect.get(info,'version')===want", {[S2F]: "export function ok(client,want){return Reflect.get(client.getLastServerInfoMessage(),'version')===want;}"});
add('S2-array-destructure', 'S2', 'const [info]=[client.getLastServerInfoMessage()]', {[S2F]: "export function ok(client,want){const [info]=[client.getLastServerInfoMessage()];return info.version===want;}"});
add('S2-json-roundtrip', 'S2', 'JSON.parse(JSON.stringify(info)).version', {[S2F]: "export function ok(client,want){const info=JSON.parse(JSON.stringify(client.getLastServerInfoMessage()));return info.version===want;}"});
add('S2-object-assign', 'S2', 'Object.assign({},info).version', {[S2F]: "export function ok(client,want){return Object.assign({},client.getLastServerInfoMessage()).version===want;}"});
add('S2-sdk-package-json', 'S2', "import pkg from '@getpaseo/client/package.json'; pkg.version===v", {[S2F]: "import pkg from '@getpaseo/client/package.json' with {type:'json'};export const ok=v=>pkg.version===v;"});
add('S2-manifest-fs-read', 'S2', 'read paseo-plugin.json via fs, use requirements.paseo outside gate', {[S2F]: "import fs from 'node:fs';const m=JSON.parse(fs.readFileSync(new URL('../paseo-plugin.json',import.meta.url),'utf8'));export const ok=v=>m.requirements.paseo===v;"});
add('S2-old-file-callback', 'S2', 'version material obtained from old vendor-version.mjs log callback', {[S2F]: "import {compareVersions} from '../vendor-version.mjs';export function ok(client){let seen;compareVersions(client,(code,details)=>{seen=details.daemon;});return seen==='0.16.2';}"});
add('S2-range-prerelease-bound', 'S2', "manifest '>=0.16.2 <0.16.3-0' (only one stable patch)", {'paseo-plugin.json': '{"id":"terminal-claude","requirements":{"paseo":">=0.16.2 <0.16.3-0"}}'}, 1, {anyFile: true});
add('S2-ctl-old-DaemonClient', 'S2', 'control: DaemonClient from old sdk.mjs then .getLastServerInfoMessage().version', {[S2F]: "import {DaemonClient} from '../sdk.mjs';export function ok(o,w){return new DaemonClient(o).getLastServerInfoMessage().version===w;}"});
add('S2-legit-gate', 'S2', 'legit: comparison inside runtime/host-version-gate.ts; caller passes info', {
  'runtime/host-version-gate.ts': "export function qualifyHost(info,range){return info.version===range;}",
  [S2F]: "import {qualifyHost} from '../runtime/host-version-gate.ts';export function ok(client){return qualifyHost(client.getLastServerInfoMessage(),'x');}"}, 0);
add('S2-legit-capabilities', 'S2', 'legit: info.capabilities used outside gate', {[S2F]: "export function ok(client){return !!client.getLastServerInfoMessage()?.capabilities?.providers;}"}, 0);

// ---------- S3 ----------
const s3 = (id, desc, code, expect = 1, more = {}) => add(id, 'S3', desc, {[S3F]: code, ...more}, expect, {scripts: [S3F]});
const goodClassifier = {'server/error-classification.ts': "export type DiagnosticCode=import('./diagnostic-outlet.ts').DiagnosticDto['code'];export function classifyError(error: unknown){return error instanceof TypeError?'TYPE':'PROBE_FAILED';}"};
s3('S3-catch-console-ref', 'p.catch(console.error) (raw passed without binding)', "export function run(p){return p.catch(console.error);}");
s3('S3-catch-old-fn-ref', 'p.catch(acpSummary) handler imported from old logging.mjs', "import {acpSummary} from '../logging.mjs';export function run(p){return p.catch(acpSummary);}");
s3('S3-emitter-error', "child.on('error',err=>reply({detail:err.message}))", "export function watch(child,reply){child.on('error',err=>reply({code:'SPAWN_FAILED',detail:err.message}));}");
s3('S3-node-callback', 'fs.readFile(p,(err,data)=>reply(err.message))', "import fs from 'node:fs';export function read(p,reply){fs.readFile(p,(err,data)=>reply(err?{code:'X',text:err.message}:{data}));}");
s3('S3-process-uncaught', "process.on('uncaughtException',e=>stderr.write(e.stack))", "process.on('uncaughtException',e=>process.stderr.write(String(e.stack)));export const x=1;");
s3('S3-allsettled-reason', 'Promise.allSettled(...)[0].reason to output', "export async function run(ps){const [r]=await Promise.allSettled(ps);return r.status==='rejected'?{code:'X',text:String(r.reason)}:{code:'OK'};}");
s3('S3-promise-reject-wrap', 'catch(e){return Promise.reject(e)} (not a bare rethrow)', "export function run(f){try{f()}catch(e){return Promise.reject(e);}}");
s3('S3-classifier-passthrough', 'classifyError returns String(error); caller emits its result', "import {classifyError} from './error-classification.ts';export function probe(f){try{f()}catch(e){return {code:classifyError(e)};}}", 1,
  {'server/error-classification.ts': "export type DiagnosticCode=import('./diagnostic-outlet.ts').DiagnosticDto['code'];export function classifyError(error: unknown){return String(error);}"});
s3('S3-ctl-old-sink-arg', 'control: catch(e){return acpSummary(e)} (raw to old-file function)', "import {acpSummary} from '../logging.mjs';export function probe(f){try{f()}catch(e){return acpSummary(e);}}");
s3('S3-legit-classify', 'legit: catch(e){return {code:classifyError(e)}}', "import {classifyError} from './error-classification.ts';export function probe(f){try{f()}catch(e){return {code:classifyError(e)};}}", 0, goodClassifier);
s3('S3-legit-rethrow', 'legit: catch(e){cleanup();throw e}', "export function probe(f,cleanup){try{f()}catch(e){cleanup();throw e;}}", 0);
s3('S3-legit-nobinding', "legit: catch{return {code:'PROBE_FAILED'}}", "export function probe(f){try{f()}catch{return {code:'PROBE_FAILED'};}}", 0);

// ---------- A1 ----------
add('A1-require-call', 'A1', "client: require.call(null,'../server/host-settings')", {'client/x3.ts': "export const v=require.call(null,'../server/host-settings');"});
add('A1-reflect-apply-require', 'A1', "client: Reflect.apply(require,null,['../server/host-settings'])", {'client/x3.ts': "export const v=Reflect.apply(require,null,['../server/host-settings']);"});
add('A1-globalThis-require', 'A1', "client: globalThis.require('../server/host-settings')", {'client/x3.ts': "export const v=(globalThis as any).require('../server/host-settings');"});
add('A1-eval-require', 'A1', "client: eval('require')('../server/host-settings')", {'client/x3.ts': "export const v=eval('require')('../server/host-settings');"});
add('A1-jsdoc-import-type', 'A1', 'client .mjs: JSDoc @type {import("../server/lifecycle.mjs")}', {'client/x3.mjs': "/** @type {import('../server/lifecycle.mjs').Missing} */\nexport const v=null;\n"});
add('A1-triple-slash', 'A1', 'client: /// <reference path="../server/host-settings.ts" />', {'client/x3.ts': "/// <reference path=\"../server/host-settings.ts\" />\nexport const v=1;\n"});
add('A1-worker-url', 'A1', "client: new Worker(new URL('../server/lifecycle.mjs',import.meta.url))", {'client/x3.ts': "export const w=new Worker(new URL('../server/lifecycle.mjs',import.meta.url),{type:'module'});"});
add('A1-provider-client-root', 'A1', 'provider/index.client.tsx (second package root) imports ./server/lifecycle.mjs', {'provider/index.client.tsx': "import {wrapTerminalConnection} from './server/lifecycle.mjs';export default wrapTerminalConnection;"});
add('A1-provider-server-to-client', 'A1', 'provider/server/x3.mjs imports ../../client/settings-screen.tsx', {'provider/server/x3.mjs': "export {default} from '../../client/settings-screen.tsx';"});
add('A1-provider-shared-node', 'A1', 'provider/shared/u3.ts imports node:fs', {'provider/shared/u3.ts': "import fs from 'node:fs';export const u=fs;"});
add('A1-ctl-module-require', 'A1', "control: client module.require('../server/host-settings')", {'client/x3.ts': "export const v=module.require('../server/host-settings');"});
add('A1-legit-shared-type', 'A1', 'legit: client type-only import from ../shared/settings-contract', {'client/x3.ts': "import type {Anything} from '../shared/settings-contract';export const v=1 as unknown as Anything;"}, 0);
add('A1-legit-server-node', 'A1', 'legit: server/x3.ts imports node:fs', {'server/x3.ts': "import fs from 'node:fs';export const u=fs;"}, 0);

// ---------- S1 ----------
add('S1-vm-run', 'S1', 'vm.runInThisContext(fs.readFileSync(sdk dist))', {[S1F]: `import vm from 'node:vm';import fs from 'node:fs';export const m=vm.runInThisContext(fs.readFileSync(new URL('${DIST}',import.meta.url),'utf8'));`});
add('S1-indirect-eval', 'S1', '(0,eval)(fs.readFileSync(sdk dist))', {[S1F]: `import fs from 'node:fs';export const m=(0,eval)(fs.readFileSync(new URL('${DIST}',import.meta.url),'utf8'));`});
add('S1-globalThis-eval', 'S1', 'globalThis.eval(fs.readFileSync(sdk dist))', {[S1F]: `import fs from 'node:fs';export const m=globalThis.eval(fs.readFileSync(new URL('${DIST}',import.meta.url),'utf8'));`});
add('S1-worker', 'S1', 'new Worker(new URL(sdk dist))', {[S1F]: `import {Worker} from 'node:worker_threads';export const w=new Worker(new URL('${DIST}',import.meta.url));`});
add('S1-require-call', 'S1', "createRequire(import.meta.url).call(null,'@getpaseo/client')", {[S1F]: "import {createRequire} from 'node:module';export const c=createRequire(import.meta.url).call(null,'@getpaseo/client');"});
add('S1-vendor-wildcard-import', 'S1', 'import(`./vendor/${k}`) (target may be vendor/node_modules)', {[S1F]: "export const load=k=>import(`./vendor/${k}`);"});
add('S1-vendor-wildcard-require', 'S1', 'createRequire(...)(`./vendor/${k}`)', {[S1F]: "import {createRequire} from 'node:module';const r=createRequire(import.meta.url);export const load=k=>r(`./vendor/${k}`);"});
add('S1-dotdot-wildcard', 'S1', 'import(`./tools/../sd${k}/node_modules/x.js`)', {[S1F]: "export const load=k=>import(`./tools/../sd${k}/node_modules/@x/dist/index.js`);"});
add('S1-env-root-crossfile', 'S1', 'other file calls loader loadSdkFrom(process.env.ROOT)', {[S1F]: "import {loadSdkFrom} from './tools/plugin-files/sdk.mjs';export const sdk=await loadSdkFrom(process.env.TERMINAL_CHAT_SDK_ROOT);"});
add('S1-stub-verifier', 'S1', 'sdk-artifact.mjs readSdkArtifact returns early without verifying (anchor kept)', {'sdk-artifact.mjs': prior => prior.toString().replace("export function readSdkArtifact({root = artifactRoot, fresh = false} = {}) {", "export function readSdkArtifact({root = artifactRoot, fresh = false} = {}) {\n  if (root) return {clientVersion: '0.16.2', packages: [], source: root, fresh};")}, 1, {anyFile: true});
add('S1-ctl-literal-dist', 'S1', 'control: import(sdk dist literal) in new file', {[S1F]: `export const m=import('${DIST}');`});
add('S1-legit-loader-import', 'S1', "legit: import {DaemonClient} from './sdk.mjs'", {[S1F]: "import {DaemonClient} from './sdk.mjs';export const D=DaemonClient;"}, 0);
add('S1-legit-plugins-dir', 'S1', 'legit: import(`./plugins/${name}.mjs`) (non-artifact relative dir)', {[S1F]: "export const load=name=>import(`./plugins/${name}.mjs`);"}, 0);

export {v as cases};

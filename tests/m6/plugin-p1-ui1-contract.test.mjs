import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import * as outlet from '../../stage/terminal-chat/server/diagnostic-outlet.ts';

const root = new URL('../../stage/terminal-chat/', import.meta.url);
const read = file => readFileSync(new URL(file, root));
const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const {z} = require('zod');

test('插件清单按包内路径加载批准的 PNG', () => {
  const manifest = JSON.parse(read('paseo-plugin.json'));
  assert.equal(manifest.name, '终端 Claude');
  assert.equal(manifest.description, '在 Paseo 里使用原版 Claude 终端');
  assert.deepEqual(manifest.requirements, {paseo: '>=0.16.2'});
  assert.equal(manifest.icon, 'assets/icon.png');
  assert.equal(createHash('sha256').update(read(manifest.icon)).digest('hex'),
    '498903beddf8946c95a0ac4f3eb00165f3dd53de5ba5b02d32ddbb7429282c85');
});

test('单色图标是 24 像素视口的 currentColor 星芒加命令行框，管理页图标与它逐字一致', () => {
  const svg = read('provider/icon.svg').toString();
  const trimmed = svg.trim();
  assert.match(trimmed, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24" fill="currentColor">[\s\S]*<\/svg>$/);
  assert.doesNotMatch(svg, /<(?:script|style|foreignObject|image|use)\b|\son\w+\s*=|href\s*=|#[a-f\d]{3,8}\b|rgba?\(|url\(/i);
  assert.doesNotMatch(svg, /\s(?:stroke|fill)="(?!currentColor")/);
  const paths = [...svg.matchAll(/<path\b([^>]*)\/>/g)].map(match => match[1]);
  assert.equal(paths.length, 2);
  assert.match(paths[0], /^ d="M[\d. L]+Z"$/);
  assert.match(paths[1], /fill-rule="evenodd"/);
  assert.match(paths[1], /H22a2 2 0 0 1 2 2V22a2 2 0 0 1-2 2h-9\.2/);
  assert.equal(trimmed.replace(/<path\b[^>]*\/>/g, ''), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"></svg>');
  const ts = require('typescript');
  const code = ts.transpileModule(read('client/admin-icon.ts').toString(), {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const icon = {};
  new Function('exports', code)(icon);
  assert.deepEqual(Object.keys(icon.adminIcon), ['svg']);
  assert.equal(icon.adminIcon.svg, trimmed);
});

test('注册的只读 RPC 校验输出并封闭同步和异步错误', async () => {
  const rpc = {name: 'overview'};
  const schema = z.strictObject({count: z.number()});
  for (const [handler, expected] of [
    [() => ({count: 3}), {count: 3}],
    [() => ({count: 3, secret: 'private'}), {code: 'PROBE_FAILED', message: 'Probe failed'}],
    [() => {throw new TypeError('private');}, {code: 'TYPE', message: 'Invalid input'}],
    [async () => {throw Error('private');}, {code: 'PROBE_FAILED', message: 'Probe failed'}],
  ]) {
    let invoke;
    outlet.registerReadModel({handle(definition, callback) {
      assert.equal(definition, rpc);
      invoke = callback;
    }}, rpc, schema, handler);
    assert.deepEqual(await invoke({}, {}), expected);
  }
});

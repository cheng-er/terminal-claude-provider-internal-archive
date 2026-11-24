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

test('单色图标完整保留十二道星芒与命令行框', () => {
  const svg = read('provider/icon.svg').toString();
  assert.equal((svg.match(/<path /g) ?? []).length, 14);
  assert.equal((svg.match(/<rect /g) ?? []).length, 1);
  assert.match(svg, /currentColor/);
  assert.match(svg, /M312 334 L354 364 L312 394/);
  assert.match(svg, /M374 398 H428/);
  assert.doesNotMatch(svg, /<(?:script|style|foreignObject)|\son\w+\s*=|href\s*=|#[a-f\d]{3,8}/i);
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

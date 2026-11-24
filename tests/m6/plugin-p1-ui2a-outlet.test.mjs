import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import * as outlet from '../../stage/terminal-chat/server/diagnostic-outlet.ts';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const {z} = require('zod');
const rpc = {name:'sessions.archive'};
const schema = {
  input:z.strictObject({id:z.string()}),
  output:z.strictObject({ok:z.literal(true)}),
};
const secret = 'private failure details';

function register(handler) {
  let callback;
  const host = {handle(definition, invoke) {
    assert.equal(definition, rpc);
    callback = invoke;
  }};
  outlet.registerAction(host, rpc, schema, handler);
  return callback;
}

test('写操作拒绝非法请求，且不调用处理器', async () => {
  let calls = 0;
  const invoke = register(() => {calls++;return {ok:true};});
  assert.deepEqual(await invoke({unexpected:secret}, {}), {code:'PROBE_FAILED',message:'Probe failed'});
  assert.equal(calls, 0);
});

test('写操作拒绝带额外字段的返回值', async () => {
  const invoke = register(() => ({ok:true, detail:secret}));
  assert.deepEqual(await invoke({id:'terminal-example'}, {}), {code:'PROBE_FAILED',message:'Probe failed'});
});

test('写操作封闭同步异常', async () => {
  const invoke = register(() => {throw new TypeError(secret);});
  assert.deepEqual(await invoke({id:'terminal-example'}, {}), {code:'TYPE',message:'Invalid input'});
});

test('写操作封闭异步拒绝', async () => {
  const invoke = register(async () => {throw new Error(secret);});
  assert.deepEqual(await invoke({id:'terminal-example'}, {}), {code:'PROBE_FAILED',message:'Probe failed'});
});

test('写操作把合法请求和宿主上下文交给处理器', async () => {
  const context = {};
  const invoke = register((input, received) => {
    assert.deepEqual(input, {id:'terminal-example'});
    assert.equal(received, context);
    return {ok:true};
  });
  assert.deepEqual(await invoke({id:'terminal-example'}, context), {ok:true});
});

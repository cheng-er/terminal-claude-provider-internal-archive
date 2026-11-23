import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {stagePlugin} from '../../stage/terminal-chat/tools/stage-plugin.mjs';
import {bridgeConnector} from '../../stage/terminal-chat/server/transport.mjs';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {managedPath} from '../../stage/terminal-chat/managed-owner.mjs';
import {setThinkingOption} from '../../stage/terminal-chat/vendor/claude-thinking-rules.mjs';
import {THINKING_APPLIES_NEXT_TURN_NOTICE as notice} from '../../stage/terminal-chat/vendor/provider-notices.mjs';

const stage = path.resolve(import.meta.dirname, '../../stage/terminal-chat');
const sample = '甲\u2028乙\u2029丙\n\\u2028';
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'u2-rules-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  return dir;
}
function checkFrame(raw) {
  assert.doesNotMatch(raw, /[\u2028\u2029]/);
  assert.ok(raw.endsWith('\n'));
  assert.equal(raw.trimEnd().split('\n').length, 1);
  return JSON.parse(raw);
}

test('reviewed rules and staged plugin share a rules-only inventory', t => {
  const out = stagePlugin(stage, path.join(temp(t), 'plugin'));
  for (const dir of [stage, out]) {
    const vendor = path.join(dir, 'vendor');
    const version = JSON.parse(fs.readFileSync(path.join(vendor, 'VERSION.json')));
    assert.equal(version.paseoVersion, '0.17.3');
    assert.equal(version.sdkArtifact, 'sdk/manifest.json');
    assert.deepEqual(Object.keys(version.files).sort(), ['LICENSE','NOTICE','claude-model-manifest.mjs','claude-thinking-rules.mjs','claude-usage-rules.mjs','provider-notices.mjs','task-state.mjs']);
    assert.deepEqual(version.pureRules.entries.toSorted(), Object.keys(version.files).filter(f=>f.endsWith('.mjs')).sort());
    for (const field of ['packages','excludedOptionalPeers','entries']) assert.equal(version[field], undefined);
    for (const [file, hash] of Object.entries(version.files)) {
      assert.equal(createHash('sha256').update(fs.readFileSync(path.join(vendor,file))).digest('hex'),hash,file);
    }
  }
  assert.equal(fs.existsSync(path.join(out,'vendor/node_modules')),false);
});

test('0.17.3 setter toggles coupled ultracode and preserves independent ultracode',async()=>{
  for (const independentUltracode of [true,false]) {
    const events=[], applied=[];
    const ctx={config:{model:'claude-opus-4-6',thinkingOptionId:'high',providerOptions:{}}, independentUltracode,
      cachedRuntimeInfo:{},pushEvent:e=>events.push(e),applyEffortToRunningQuery:previous=>{applied.push(previous);return false;}};
    assert.equal(await setThinkingOption.call(ctx,'ultracode'),undefined);
    assert.equal(ctx.config.providerOptions.ultracode,true);
    assert.equal(ctx.cachedRuntimeInfo,null);
    ctx.activeForegroundTurnId='active';
    assert.deepEqual(await setThinkingOption.call(ctx,'low'),notice);
    assert.equal(ctx.config.providerOptions.ultracode,independentUltracode);
    assert.deepEqual(events.map(e=>e.patch.ultracode),independentUltracode?[true]:[true,false]);
    assert.deepEqual(applied,['high','ultracode']);
    assert.equal(ctx.queryRestartNeeded,true);
  }
});

test('managed effort is staged for the next message without a live SDK query and preserves running and idle notices',async t=>{
  const directory=temp(t), bridge=new ManagedBridge({directory,directMcp:true,log(){}});
  bridge.sid='terminal-fixture';
  const file=managedPath(directory,bridge.sid);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const idle=await bridge.set('effort','medium');
  assert.equal(idle._meta,undefined);
  fs.writeFileSync(file,JSON.stringify({state:'running',effectiveOptions:bridge.options}));
  const running=await bridge.set('effort','low');
  assert.deepEqual(running._meta['terminal-chat/native-notice'],notice);
  assert.equal(bridge.intent.pendingOptions.effort,'low');
});

test('ACP transport sends one escaped frame with the original text',async t=>{
  const directory=temp(t), script=path.join(directory,'echo.cjs');
  fs.writeFileSync(script,"process.stdin.on('data',chunk=>process.stdout.write(JSON.stringify(chunk.toString())+'\\n'));");
  const connect=bridgeConnector({command:process.execPath,args:[script],env:process.env},{},{serialize:m=>m,close(){}});
  const stream=await connect();
  try {
    await stream.writable.getWriter().write({text:sample});
    const {value}=await stream.readable.getReader().read();
    assert.equal(checkFrame(value).text,sample);
  } finally {await connect.shutdown();}
});

test('ACP bridge initialize echoes a separator-bearing id in one escaped frame',t=>{
  const directory=temp(t);
  const result=spawnSync(process.execPath,[path.join(stage,'bridge.mjs'),'--terminal-chat-direct-mcp'],{
    env:{...process.env,TERMINAL_CHAT_PASEO_CONFIG:path.join(directory,'config.json'),TERMINAL_CHAT_LOG_DIR:directory},
    input:JSON.stringify({jsonrpc:'2.0',id:sample,method:'initialize'}).replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')+'\n',encoding:'utf8',timeout:15000,windowsHide:true});
  assert.equal(result.status,0,String(result.error??result.stderr));
  assert.equal(checkFrame(result.stdout).id,sample);
});

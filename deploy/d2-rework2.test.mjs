import './test-support.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {fixture,options,repo} from './test-support.mjs';import * as m from './engine.mjs';import {createLogger} from '../stage/terminal-chat/logging.mjs';
import {seedLog,LOG_LIMIT} from './d2-rework2-support.mjs';
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
test('N-1 actual product logger rotates near 5 MiB without modifying the previous bytes',async t=>{
  const s=fixture(t),file=path.join(s.registry,`terminal-chat-coordinator-${process.pid}.ndjson`);
  const max=LOG_LIMIT;seedLog(file,process.pid);const original=fs.readFileSync(file),log=createLogger(file);log('stop',{offlineMs:0});await log.flushCounts();
  assert.ok(fs.existsSync(file+'.1'));assert.deepEqual(fs.readFileSync(file+'.1'),original);assert.ok(fs.statSync(file+'.1').size<=max);assert.ok(fs.readFileSync(file,'utf8').includes('"event":"stop"'));assert.equal(log.stats().disabled,false);
});
test('N-3 rotation during verified shutdown rejects rollback, removes hooks, and fresh preview restores old bytes',async t=>{
  const s=fixture(t),before={settings:fs.readFileSync(s.settings),config:fs.readFileSync(s.config)};await m.preflight(s,options);const a=await m.preview(s,options);await m.apply(s,{...options,reviewHash:a.reviewHash});
  const pid=987003,createdAt='2026-11-13T00:00:00.000Z',row={pid,createdAt,kind:'coordinator',command:`node "${path.join(s.install,'coordinator.mjs')}" --registry "${s.registry}"`},lock=path.join(s.registry,'coordinator.lock'),log=path.join(s.registry,`terminal-chat-coordinator-${pid}.ndjson`);fs.writeFileSync(lock,JSON.stringify({pid,token:'owned-rotation-fixture',startedAt:createdAt}));fs.writeFileSync(log,JSON.stringify({at:createdAt,pid,event:'start',direction:'start',message:{}})+'\n');let stopped=false;
  const o={...options,boundaries:{...options.boundaries,inventory:()=>{if(stopped)return [];if(!fs.existsSync(path.join(s.registry,'stop-request.json')))return [row];fs.unlinkSync(lock);fs.renameSync(log,log+'.1');fs.writeFileSync(log,JSON.stringify({at:new Date().toISOString(),pid,offlineMs:0,event:'stop',direction:'stop',message:{offlineMs:0}})+'\n');stopped=true;return [];}}};
  const first=await m.rollback(s,o);await assert.rejects(m.rollback(s,{...o,apply:true,reviewHash:first.reviewHash}),{code:'STALE_REGISTRY'});assert.equal(stopped,true);assert.equal(fs.existsSync(lock),false);
  const settings=read(s.settings);assert.equal(Object.values(settings.hooks).flatMap(gs=>gs.flatMap(g=>g.hooks)).filter(h=>h.command?.includes('--terminal-chat-owned-v1')).length,0);assert.equal(read(path.join(s.evidence,'transaction.json')).status,'applied');
  const second=await m.rollback(s,options);await m.rollback(s,{...options,apply:true,reviewHash:second.reviewHash});assert.equal(read(path.join(s.evidence,'transaction.json')).status,'rolledBack');assert.deepEqual(fs.readFileSync(s.settings),before.settings);assert.deepEqual(fs.readFileSync(s.config),before.config);
});
test('N-2 handbook explains rollback-tls cannot restore applied after full rollback starts',()=>{const v=fs.readFileSync(path.join(repo,'M6-切换手册.md'),'utf8');assert.match(v,/完整回退一旦开始[\s\S]*rollback-tls[\s\S]*不能回到 applied[\s\S]*完整回退做完/);});
test('N-3 handbook explains temporary unavailability and re-preview after stale registry or rotation',()=>{const v=fs.readFileSync(path.join(repo,'M6-切换手册.md'),'utf8');for(const text of ['hook 已摘','coordinator 已停','新旧两种方式都暂时不能用','重新 preview 再回退','日志轮换'])assert.ok(v.includes(text),text);});
test('N-3 hidden terminal /mcp is not a release criterion',()=>{const v=fs.readFileSync(path.join(repo,'M6-切换手册.md'),'utf8');assert.match(v,/隐藏受管终端[\s\S]*\/mcp[\s\S]*未验证[\s\S]*以 `verify -Online` 为准/);assert.ok(!v.includes('查看 `/mcp`'));});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const repo=path.resolve(import.meta.dirname,'..'),read=n=>fs.readFileSync(path.join(repo,n),'utf8');
test('I-2 manual gives all real scenarios, failure criteria and review-bound switch/renew/rollback commands',()=>{
  assert.ok(fs.existsSync(path.join(repo,'M6-切换手册.md')),'M6-切换手册.md must exist');const manual=read('M6-切换手册.md');
  for(let i=1;i<=9;i++)assert.ok(manual.includes('R0'+i));
  for(const value of ['-Phase preflight','-Phase preview','-Phase apply','-Phase verify','-Online','-Phase renew-tls','-Phase rollback','-ReviewHash','ExistingServerNames','close-timeout','/restart-terminal','30 天','7 天','15 分钟','图片','审批','失败','显示名','桌面通知','退出联动'])assert.ok(manual.includes(value),value);
});
test('M-1 README points certificate rotation to renew-tls without contradictory separate-cycle wording',()=>{
  const value=read('deploy/README.md');assert.ok(!value.includes('轮换需另开受审周期'));assert.match(value,/-Phase renew-tls/);
});
test('M-4 portable evidence includes raw stop timestamps, journals and cycle before/after hash tables',()=>{
  const f=path.join(repo,'artifacts/m6-d2/rework1/real-cycle.json');assert.ok(fs.existsSync(f),'raw real-cycle evidence required');const r=JSON.parse(fs.readFileSync(f));
  assert.equal(r.ok,true);for(const phase of ['apply','renew-tls','rollback']){const p=r.phases.find(x=>x.phase===phase);assert.ok(p);assert.ok(p.owner.pid&&p.owner.createdAt&&p.owner.commandSha256);assert.ok(Date.parse(p.requestedAt)<=Date.parse(p.exitedAt));assert.ok(p.journal&&p.hashesBefore&&p.hashesAfter);assert.ok(p.shutdownRows.some(x=>x.event==='stop'));}
});
test('M-5 report corrects previous stop-owner bypass and separates auxiliary S11 from tool-owned main stop',()=>{
  const r=read('M6-D2-演练报告.md');assert.match(r,/stop-owner/);assert.match(r,/返工 1/);assert.match(r,/原四个主循环.*没有.*工具.*停/);
});

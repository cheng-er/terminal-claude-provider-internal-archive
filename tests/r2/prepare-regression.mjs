import fs from 'node:fs';import path from 'node:path';
const root=import.meta.dirname,source=path.resolve(root,'../m3'),out=root+'/regression';fs.mkdirSync(out+'/logs/r5',{recursive:true});
const names=['gate0-contract.test.mjs','bridge.test.mjs','deployment.test.mjs','readiness.test.mjs','r1-hook.test.mjs','vendor.test.mjs','r3-bridge.test.mjs','r3-coordinator.test.mjs','r3-deployment.test.mjs','r5-real.test.mjs','r4-regressions.test.mjs','r5-logging.test.mjs','r5-performance.test.mjs','r3-support.mjs','r5-log-read.mjs','r5-log-seed.mjs','r5-log-worker.mjs','r3-clock.cjs'];
for(const name of names){let s=fs.readFileSync(source+'/'+name,'utf8').replaceAll('../../../terminal-chat','../../stage/terminal-chat').replaceAll('6956','6960').replaceAll('18456','18460');
 if(name==='bridge.test.mjs')s=s.replace("test('F11: prompt/cancel only return read-only notice and leave transcript unchanged'","test('F11 revised M4: prompt completes immediately; offline terminal never receives text'").replace("assert.ok(h.has('只读模式：请在终端里输入'));","assert.equal(h.messages.find(m=>m.id===4).result.stopReason,'end_turn');assert.ok(fs.existsSync(h.dir+'/delivery/unit.json'));");
 fs.writeFileSync(out+'/'+name,s);
}
fs.mkdirSync(out+'/review',{recursive:true});fs.cpSync(source+'/review/real',out+'/review/real',{recursive:true});
console.log(JSON.stringify({files:names,changes:['paths redirected into M4','only allowed ports','F11 readonly notice superseded by immediate queue completion']}));

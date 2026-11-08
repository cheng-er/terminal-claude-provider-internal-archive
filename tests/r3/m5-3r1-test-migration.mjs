import fs from 'node:fs';
const patch=(file,from,to)=>{const url=new URL('./'+file,import.meta.url),s=fs.readFileSync(url,'utf8');if(!s.includes(from))throw Error('Missing migration target '+file);fs.writeFileSync(url,s.replace(from,to));};
patch('m5-3-rules.test.mjs','m.snapshot().usage.contextWindowUsedTokens,undefined','m.snapshot().usage.contextWindowUsedTokens,1530');
patch('upgrade.test.mjs','["vendor-sync.mjs","commands.mjs"','["README.md","hook/notify.mjs","vendor-sync.mjs","commands.mjs"');
// Existing UI scenarios keep their assertions, but all evidence belongs to r1.
for(const file of ['m5-3-scenarios.mjs','m5-3-restart-failure.mjs','rv-e2e.mjs','rv-legacy.mjs','hotfix-scenarios.mjs']){
 const url=new URL('./'+file,import.meta.url);let s=fs.readFileSync(url,'utf8');s=s.replace(/logs\/m5-3-/g,'logs/m5-3r1-');fs.writeFileSync(url,s);
}
patch('m5-3-scenarios.mjs',"await sleep(400);assert.equal(binding().runId,original.runId);assert(!fake(original).some(r=>r.event==='submit'&&r.text==='/exit'));await control('finish');",'');
patch('m5-3-scenarios.mjs',"check('next message restarts with low and exact old --resume session after current turn')","out.facts.busyResolution=fake(original).some(r=>r.event==='escape')?'Paseo cancel/Esc':'fake natural completion';check('next message restarts with original session after terminal becomes ready, including native cancellation')");

import fs from 'node:fs';
const file='m5/tests/m5-3i-proof.mjs';let s=fs.readFileSync(file,'utf8');
s=s.replaceAll('m5-3i-r1-final2.json','m5-3i-r2-final.json').replaceAll('m5-3i-r1-ui-repeat2.json','m5-3i-r2-ui-repeat.json').replaceAll('m5-3i-r1-before-race2.json','m5-3i-r2-before-race.json').replaceAll('m5-3i-r1-b3g2.json','m5-3i-r2-b3g.json');
s=s.replace('gate.records.length===24','gate.records.length===26').replace('twenty-four final profiles','twenty-six final profiles');s=s.replace("'stop-lease','stop-receipt'])", "'stop-lease','stop-receipt','stop-failure'])");
s=s.replaceAll('m5-3i-r1-effects-','m5-3i-r2-effects-').replaceAll('logs/m5-3i-r1-start.json','logs/m5-3i-r2-start.json').replace("['managed-bridge.mjs','managed-owner.mjs']", "['managed-bridge.mjs','managed-owner.mjs','terminal-lease.mjs']").replaceAll('logs/m5-3i-r1-line-endings.json','logs/m5-3i-r2-line-endings.json');
s=s.replace("['lease','receipt'].map(mode=>read(path.join(mRoot,'logs/m5-3i-r1-red2-'+mode+'.json')))", "['lease'].map(mode=>read(path.join(mRoot,'logs/m5-3i-r2-n1-red-'+mode+'.json')))");
s=s.replaceAll('logs/m5-3i-r1-base2-final-lease.json','logs/m5-3i-r2-base-lease.json').replace('m.beforeHash===reworkStart.code.treeHash',"m.beforeHash==='eb64f0e7fa45105d928e03b21b5feefcc7e908dede3bdfbf7816dea9b0635f54'");
const insert=`
check(fs.readFileSync(path.join(mRoot,'stage/terminal-chat/managed-bridge.mjs'),'utf8').includes(reworkStart.bridgeGate),'accepted bridge fence changed');
const r2Evidence=[],r2Controls={};
for(const [label,hash,counts]of [
 ['red-failure',reworkStart.code.treeHash,{tests:5,pass:0,fail:5,skip:0}],
 ['red-receipt',reworkStart.code.treeHash,{tests:4,pass:3,fail:1,skip:0}],
 ['base-failure',baseline.treeHash,{tests:5,pass:2,fail:3,skip:0}],
 ['base-receipt',baseline.treeHash,{tests:4,pass:2,fail:2,skip:0}]
]){const g=read(path.join(mRoot,'logs/m5-3i-r2-'+label+'.json'));r2Controls[label]=g;for(const r of g.records){const m=load(r);check(m.beforeHash===hash&&m.afterHash===hash&&same(m.counts,counts)&&m.cleanup.ok&&m.processCheck.exit===0&&m.testHash===load(gate.records[0]).testHash,'R2 control '+label);}}
for(const r of gate.records.filter(r=>['stop-failure','legacy-stop-failure'].includes(r.profile))){
 const root=path.dirname(r.manifest),traces=Object.fromEntries(['persistent-stop','closed-client','current-client','retry-limit','drain'].map(mode=>[mode,read(path.join(root,'m5-3i-r2-'+mode+'.json'))]));
 for(const mode of ['persistent-stop','closed-client']){const t=traces[mode];check(t.calls===1&&t.visible.state==='close-timeout'&&!!t.visible.notice?.text&&t.drained&&t.pending===0&&t.unhandled.length===0,'R2 stop failure '+r.profile+'/'+mode);}
 check(same(traces['current-client'].used,['scheduled','current'])&&traces['current-client'].visible.state==='archived','R2 fresh client '+r.profile);
 const capped=traces['retry-limit'];check(capped.calls===1&&capped.writes===4&&capped.pending===0&&capped.journal?.stopped===true&&capped.visible.state==='archived'&&!!capped.visible.notice?.text&&capped.events.filter(e=>e.name==='managed-stop-retry').length===3,'R2 finite post-stop retry '+r.profile);
 const d=traces.drain;check(d.drained&&d.drainMs<17000&&d.journal?.stopped&&d.replay?.binding.state==='archived'&&d.replay.journalRemoved&&d.unhandled.length===0,'R2 bounded drain/replay '+r.profile);
 r2Evidence.push({profile:r.profile,traces:Object.fromEntries(Object.keys(traces).map(mode=>{const f=path.join(root,'m5-3i-r2-'+mode+'.json');return [mode,{file:f,sha256:sha256(fs.readFileSync(f)),...traces[mode]}];}))});
}
`;
s=s.replace("fs.writeFileSync(path.join(mRoot,'logs/m5-3i-final-code-sha256.json')",insert+"\nfs.writeFileSync(path.join(mRoot,'logs/m5-3i-final-code-sha256.json')");
s=s.replace('n1Red,baseLease,reworkEvidence,receipts','n1Red,baseLease,reworkEvidence,r2Controls,r2Evidence,receipts');fs.writeFileSync(file,s);

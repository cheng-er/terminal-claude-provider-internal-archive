import fs from 'node:fs';
const file='m5/tests/m5-3i-proof.mjs';let s=fs.readFileSync(file,'utf8');
for(const [a,b]of [['r2-final.json','r2-final2.json'],['r2-ui-repeat.json','r2-ui-repeat2.json'],['r2-before-race.json','r2-before-race2.json'],['r2-b3g.json','r2-b3g2.json'],['r2-n1-red-','r2-n1-red2-'],['r2-base-lease.json','r2-base2-lease.json']])s=s.replaceAll(a,b);
s=s.replace("'red-failure',reworkStart", "'red2-failure',reworkStart").replace("'red-receipt',reworkStart", "'red2-receipt',reworkStart").replace("'base-failure',baseline", "'base2-failure',baseline").replace("'base-receipt',baseline", "'base2-receipt',baseline");
fs.writeFileSync(file,s);

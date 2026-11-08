import fs from 'node:fs';
const root=import.meta.dirname;
for(const name of ['exitdraft','native-recovery','takeover-scenes']){
 let s=fs.readFileSync(root+'/m5-3f-r2-'+name+'.mjs','utf8').replaceAll('m5-3f-r2-','m5-3f-r3-').replaceAll("shot('r2-","shot('r3-");
 if(name==='native-recovery')s=s.replace("await shot('r3-native-recovered');",`await idle();const forced='终端没有正常退出，已关闭并重开（保留上下文）。';const count=(await assistant()).join('\\n').split(forced).length-1;assert.equal(count,1,'forced restart explanation occurs once across timeline');out.facts.forcedNoticeCount=count;await shot('r3-native-recovered');`);
 fs.writeFileSync(root+'/m5-3f-r3-'+name+'.mjs',s);
}
const suite=fs.readFileSync(root+'/m5-3f-r2-suite.mjs','utf8').replace('"m5-3f-r2-fixes.test.mjs"','"m5-3f-r2-fixes.test.mjs","m5-3f-r3-fixes.test.mjs"');
fs.writeFileSync(root+'/m5-3f-r3-suite.mjs',suite);
console.log('R3 scene copies prepared; R2 and review unchanged');

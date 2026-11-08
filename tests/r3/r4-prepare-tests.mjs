import fs from 'node:fs';
for(const n of ['r2-fixes.test.mjs','r3-fixes.test.mjs','r3-card-window-ui.mjs']){
 if(!fs.existsSync(n+'.r3.bak'))throw Error('Missing backup '+n);
 let s=fs.readFileSync(n,'utf8').replaceAll('正在停止……','已暂停：有新消息就转过去继续送，否则取消').replaceAll('neutral 正在停止','neutral 已暂停');fs.writeFileSync(n,s);
}
let s=fs.readFileSync('r3-run-ui.ps1','utf8').replaceAll('r3-code-hash','r4-code-hash').replaceAll('logs/r3-','logs/r4-');
s=s.replace("'r3-card-window-ui.mjs'","'r3-card-window-ui.mjs','r4-card-window-ui.mjs'");
fs.writeFileSync('r4-run-ui.ps1',s);

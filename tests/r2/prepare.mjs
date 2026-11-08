import fs from 'node:fs';
import path from 'node:path';
const root=import.meta.dirname,m3=path.resolve(root,'../m3');
for(const name of ['cli.mjs','web-server.mjs','start.ps1','cleanup.ps1']){
 let s=fs.readFileSync(path.join(m3,name),'utf8').replaceAll('6956','6960').replaceAll('18456','18460').replaceAll('../../../terminal-chat/bridge.mjs','../../stage/terminal-chat/bridge.mjs').replaceAll('/m3/','/m4/');
 if(name==='cleanup.ps1')s=s.replace("[IO.File]::WriteAllText((Join-Path $probeRoot 'fixture/offer.json'),'{\"redacted\":true}',[Text.UTF8Encoding]::new($false))",'');
 fs.writeFileSync(path.join(root,name),s);
}
let cdp=fs.readFileSync(path.join(m3,'r1-cdp.mjs'),'utf8').replaceAll('18456','18460').replaceAll('6956','6960').replaceAll('browser-profile-r1','browser-profile-m5-2-r2').replaceAll('process.env.M3_SHOT_DIR','process.env.M4_SHOT_DIR').replace("path.join(root,'shots/r1')","path.join(root,'shots')");
fs.writeFileSync(root+'/cdp.mjs',cdp);
fs.mkdirSync(root+'/fixture/cwd',{recursive:true});
fs.writeFileSync(root+'/read-sources.cjs',`const fs=require('fs');const r=${JSON.stringify(root)};const a='C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/server/dist/server/';for(const [name,p]of [['envelope','server/agent/agent-messages/envelope.js'],['session','server/session.js']])fs.writeFileSync(r+'/logs/source-'+name+'.js',fs.readFileSync(a+p));`);
console.log('Prepared isolated 6960 / 18460 harness; SDK and source are local, no install.');

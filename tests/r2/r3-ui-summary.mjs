import fs from 'node:fs';import path from 'node:path';
const root=import.meta.dirname,logs=path.join(root,'logs');
const names=['r1-native-ui','r1-stream-ui','r1-sources-ui','r1-source-replay-check','r1-crash-ui','r1-extra-ui','r1-final-ui','r1-fast-five-ui','r2-reload-no-esc','r3-card-window-ui','http-failure-ui','combined-upgrade','daemon-ui'];
const ui=names.map(name=>{const file=path.join(logs,'r3-'+name+'.log'),text=fs.readFileSync(file,'utf8'),exit=Number((text.match(/^exit=(\d+)$/m)??[])[1]);return {name,log:path.relative(root,file).replaceAll('\\','/'),exit};});
const setup=JSON.parse(fs.readFileSync(path.join(logs,'r3-ui-results.json'),'utf8')).filter(x=>x.name!=='suite-error');
fs.writeFileSync(path.join(logs,'r3-ui-results-final.json'),JSON.stringify({treeHash:JSON.parse(fs.readFileSync(path.join(logs,'r3-final-code-sha256.json'),'utf8')).treeHash,setup,ui,note:'daemon-ui, if rerun standalone, uses the same stage tree hash.'},null,1));
console.log(JSON.stringify({setup:setup.length,ui:ui.length,failed:ui.filter(x=>x.exit!==0).map(x=>x.name)}));

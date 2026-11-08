import fs from 'node:fs';import path from 'node:path';
const root=import.meta.dirname,logs=path.join(root,'logs');
const names=['r1-native-ui','r1-stream-ui','r1-sources-ui','r1-source-replay-check','r1-crash-ui','r1-extra-ui','r1-final-ui','r1-fast-five-ui','r2-reload-no-esc','http-failure-ui','combined-upgrade','daemon-ui'];
const ui=names.map(name=>{const file=path.join(logs,'r2-'+name+'.log'),text=fs.readFileSync(file,'utf8'),exit=Number((text.match(/^exit=(\d+)$/m)??[])[1]);return {name,log:path.relative(root,file).replaceAll('\\','/'),exit};});
const setup=JSON.parse(fs.readFileSync(path.join(logs,'r2-ui-results.json'),'utf8')).filter(x=>['pre-stop-web','start-daemon','setup-alpha-beta','setup-native','setup-r1','setup-r1-more','setup-r1-resource','start-hooks-1','mcp-config','mcp-enable','reload-bound','start-hooks-2','stop-test-web'].includes(x.name));
fs.writeFileSync(path.join(logs,'r2-ui-results-final.json'),JSON.stringify({treeHash:JSON.parse(fs.readFileSync(path.join(logs,'r2-final-code-sha256.json'),'utf8')).treeHash,setup,ui,note:'daemon-ui rerun standalone after the full suite; same stage tree hash.'},null,1));
console.log(JSON.stringify({setup:setup.length,ui:ui.length,failed:ui.filter(x=>x.exit!==0).map(x=>x.name)}));

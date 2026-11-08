import fs from 'node:fs';
import {mRoot} from './snapshot.mjs';
const p='C:/Program Files/Paseo/resources/app-dist/_expo/static/js/web',results=[];
for(const n of fs.readdirSync(p).filter(n=>n.startsWith('index-'))){const s=fs.readFileSync(p+'/'+n,'utf8');for(const needle of ['sendShortcut','keyCode','isComposing']){let off=0;for(let j=0;j<30;j++){const i=s.indexOf(needle,off);if(i<0)break;results.push({file:p+'/'+n,offset:i,needle,context:s.slice(Math.max(0,i-250),i+400)});off=i+needle.length;}}}
fs.writeFileSync(mRoot+'/logs/s1t-ui-input-audit.json',JSON.stringify({operation:'read-only installed static UI inspection; no daemon connection',results},null,2));console.log(JSON.stringify(results,null,2));

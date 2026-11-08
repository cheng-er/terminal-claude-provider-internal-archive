import fs from 'node:fs';
const f=new URL('./r1-fixes.test.mjs',import.meta.url),s=fs.readFileSync(f,'utf8');
fs.writeFileSync(f,s.replace("timestamp:new Date(at).toISOString(),message:{content:[{type:'text',text:'A B'}]}","timestamp:new Date(at).toISOString(),message:{id:'m',content:[{type:'text',text:'A B'}]}"));

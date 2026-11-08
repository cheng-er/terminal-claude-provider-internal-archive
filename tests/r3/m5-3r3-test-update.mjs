import fs from 'node:fs';import {pathToFileURL} from 'node:url';
const root=import.meta.dirname;
let f=root+'/m5-3r2-fixes.test.mjs',s=fs.readFileSync(f,'utf8');s=s.replace("test('N2 reused PID creation identity is rejected, missing heartbeat file is not death',()=>", "test('N2 reused PID creation identity is rejected, missing heartbeat file is not death',async()=>");s=s.replace("const directory=tmp(),h=new HookInteractions({directory});try{pending(directory,h.owner);fs.unlinkSync", "const directory=tmp(),h=new HookInteractions({directory});await h.ready;try{pending(directory,h.owner);fs.unlinkSync");fs.writeFileSync(f,s);
f=root+'/upgrade.test.mjs';s=fs.readFileSync(f,'utf8').replace('["process-created.mjs"','["provisional-title.mjs","process-created.mjs"');fs.writeFileSync(f,s);

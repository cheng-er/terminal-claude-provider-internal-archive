import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
const [role,directory]=process.argv.slice(2);
const hold=setInterval(()=>{if(fs.existsSync(path.join(directory,'stop')))clearInterval(hold);},15);

function start(script,childRole){
  return spawn(process.execPath,[script,childRole,directory],{stdio:'ignore',windowsHide:true,detached:childRole!=='owned'});
}
if(role==='family'){
  start(import.meta.filename,'owned');
}else if(role==='owned'){
  start(path.join(directory,'coordinator.mjs'),'coordinator');
  start(import.meta.filename,'grandchild');
}
fs.writeFileSync(path.join(directory,role),String(process.pid));
if(role==='family'||role==='alone'){
  process.stdin.resume();
  process.stdin.once('end',()=>fs.writeFileSync(path.join(directory,'eof'),''));
}

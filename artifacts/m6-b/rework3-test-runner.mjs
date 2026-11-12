import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
const history=['rework2-bidirectional-evidence.json','rework2-phases-process-evidence.json'].map(name=>({file:path.resolve('artifacts/m6-b',name),copy:path.resolve('artifacts/m6-b',name.replace('rework2-','rework3-inherited-')),bytes:fs.readFileSync(path.resolve('artifacts/m6-b',name))}));
const log=path.resolve('artifacts/m6-b/rework3-final.log'),fd=fs.openSync(log,'w');let child,timer,timedOut=false,code=1,signal;
try{child=spawn(process.execPath,['--test',...process.argv.slice(2)],{stdio:['ignore',fd,fd],windowsHide:true});timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},90000);[code,signal]=await once(child,'close');}
finally{clearTimeout(timer);fs.closeSync(fd);for(const entry of history){if(fs.existsSync(entry.file))fs.copyFileSync(entry.file,entry.copy);fs.writeFileSync(entry.file,entry.bytes);}}
fs.writeFileSync(path.resolve('artifacts/m6-b/rework3-test-runner-result.json'),JSON.stringify({exitCode:code??1,signal,timedOut,files:process.argv.slice(2),historyRestored:true},null,2));
console.log('EXIT_CODE='+(code??1)+' TIMED_OUT='+timedOut);process.exitCode=code??1;

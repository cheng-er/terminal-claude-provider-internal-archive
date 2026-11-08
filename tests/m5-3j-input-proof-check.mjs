import fs from 'node:fs';
import path from 'node:path';
import {inputUnitProof} from './m5-3j-input-proof.mjs';
const parent=path.resolve(import.meta.dirname,'../logs'),root=path.join(parent,'m5-3j-input-proof-negative-tmp');
if(fs.existsSync(root))throw Error('unique temporary root required');
fs.mkdirSync(root);fs.writeFileSync(path.join(root,'.m5-3j-owned'),'input proof negative');
const paste='\x1b[200~hello\x1b[201~',at=Date.now();
const m={manifestFile:path.join(root,'manifest.json'),transportAnalysis:{terminals:[{key:'scene:1',caseId:'scene',terminalId:'owned',fakeTrace:'fake.ndjson'}]},runs:[{caseId:'scene',file:'scene.mjs'}]};
const specs=[
 ['ordered',true,[paste,'\r'],paste+'\r'],
 ['missing-raw-Enter',false,[paste,'\r'],paste],
 ['extra-SDK-Enter',false,[paste,'\r','\r'],paste+'\r\r'],
 ['Enter-before-paste',false,['\r',paste],'\r'+paste],
 ['extra-raw-Enter',false,[paste,'\r'],paste+'\r\r'],
 ['extra-raw-paste',false,[paste,'\r'],paste+'\r'+paste+'\r'],
 ['batched-extra-SDK-Enter',false,[paste,'\r','\r\r'],paste+'\r\r\r'],
 ['independent-draft-recovery',true,[paste,'\r','\r'],null,'proven'],
 ['extra-raw-after-recovery',false,[paste,'\r','\r'],null,'proven-extra'],
 ['unproven-draft-recovery',false,[paste,'\r','\r'],null,'unproven'],
 ['second-draft-recovery',false,[paste,'\r','\r','\r'],null,'proven-second']
];
const checks=[];
try{
 for(const [name,expected,seq,raw,recovery]of specs){
  const calls=seq.map((data,i)=>({at:new Date(at+(recovery&&i>=2?2000+(i-2)*10:i)).toISOString(),type:'transport',method:'sendTerminalInput',args:['owned',{type:'input',data}]}));
  const events=recovery?[{at,event:'input',data:paste},{at:at+2,event:'input',data:'\r'},{at:at+2001,event:'input',data:'\r'},...(['proven-extra','proven-second'].includes(recovery)?[{at:at+2011,event:'input',data:'\r'}]:[])]:[{at:at+10,event:'input',data:raw}];
  fs.writeFileSync(path.join(root,'boundary-1.ndjson'),calls.map(JSON.stringify).join('\n')+'\n');
  fs.writeFileSync(path.join(root,'fake.ndjson'),events.map(JSON.stringify).join('\n')+'\n');
  const scene=recovery?{caseId:'scene',file:'m5-3g-r2-exitdraft.mjs',exitCode:0,proof:{checked:recovery==='unproven'?[]:['draft recovery sends Enter only','exit submitted once']}}:m.runs[0];
  const result=inputUnitProof({...m,runs:[scene]});checks.push({name,expected,actual:result.passed,failures:result.failures});
 }
}finally{
 if(path.dirname(root)!==parent||fs.readFileSync(path.join(root,'.m5-3j-owned'),'utf8')!=='input proof negative')throw Error('ownership');
 fs.rmSync(root,{recursive:true});
}
const out={passed:checks.every(c=>c.expected===c.actual),checks};
fs.writeFileSync(path.join(parent,'m5-3j-s1-input-proof-negative.json'),JSON.stringify(out,null,2));
console.log(JSON.stringify(out));if(!out.passed)process.exitCode=1;

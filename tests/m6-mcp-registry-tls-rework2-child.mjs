import fs from 'node:fs';
import path from 'node:path';
import child from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';

const opensslPath='C:/Program Files/Git/usr/bin/openssl.exe',realExec=child.execFileSync,keyouts=[];
let fixture,f,granted=false,junction=false,oldRoot;
process.env.M6_TLS_SHORT_ROOT='1';
child.execFileSync=function(file,args,options){
 const isOpenSSL=file===opensslPath,keyout=isOpenSSL?args.indexOf('-keyout'):-1,genpkey=isOpenSSL&&args[0]==='genpkey'?args.indexOf('-out'):-1,index=keyout>=0?keyout:genpkey;
 let keyPath;
 if(index>=0){
  keyPath=args[index+1];const root=path.dirname(keyPath);let secure=false;
  try{const stat=fs.lstatSync(root),proof=fixture.aclProof(root);secure=stat.isDirectory()&&!stat.isSymbolicLink()&&proof.protected===true&&proof.rules.length===1&&proof.rules[0].sid===proof.owner&&proof.rules[0].inherited===false&&proof.rules[0].type==='Allow';}catch{}
  keyouts.push({keyPath,secure,executed:secure});
  if(!secure)throw Object.assign(Error('REVIEW_STOP_UNPROTECTED_KEYOUT'),{code:'REVIEW_STOP_UNPROTECTED_KEYOUT'});
 }
 return realExec.call(child,file,args,options);
};
syncBuiltinESMExports();
const result={cases:[],normal:null,reparse:null,cleanup:null};
try{
 fixture=await import('./m6-mcp-registry-tls-fixtures.mjs');
 f=await fixture.makeStore({name:'r2a'});
 const ca=fixture.makeCa(f.base,{name:'setup'});
 fixture.makeLeaf(ca,f.base,{name:'setup-leaf'});
 fixture.makeKey(f.base,'setup-key',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048']);
 const runCase=(name,fn)=>{const before=keyouts.length;let code;try{fn();}catch(error){code=error?.code;}return {name,code,keyoutCalls:keyouts.length-before};};
 child.execFileSync('icacls.exe',[f.keyRoot,'/grant','*S-1-1-0:(RX)'],{stdio:'pipe',windowsHide:true});granted=true;
 result.cases.push(runCase('makeCa',()=>fixture.makeCa(f.base,{name:'blocked-ca'})));
 result.cases.push(runCase('makeLeaf',()=>fixture.makeLeaf(ca,f.base,{name:'blocked-leaf'})));
 result.cases.push(runCase('makeKey',()=>fixture.makeKey(f.base,'blocked-key',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048'])));
 child.execFileSync('icacls.exe',[f.keyRoot,'/remove:g','*S-1-1-0'],{stdio:'pipe',windowsHide:true});granted=false;fixture.assertAcl(f.keyRoot);
 const normalBefore=keyouts.length;let normalOk=true,normalError;
 try{const nextCa=fixture.makeCa(f.base,{name:'ok-ca'});fixture.makeLeaf(nextCa,f.base,{name:'ok-leaf'});fixture.makeKey(f.base,'ok-key',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048']);}catch(error){normalOk=false;normalError=error?.code;}
 result.normal={ok:normalOk,error:normalError,keyoutCalls:keyouts.length-normalBefore};
 const decoy=path.join(f.base,'decoy-root');fs.cpSync(f.keyRoot,decoy,{recursive:true});oldRoot=f.keyRoot+'-old';fs.renameSync(f.keyRoot,oldRoot);fs.symlinkSync(decoy,f.keyRoot,'junction');junction=true;
 result.reparse=runCase('makeCa-reparse',()=>fixture.makeCa(f.base,{name:'reparse-ca'}));
 fs.rmdirSync(f.keyRoot);fs.renameSync(oldRoot,f.keyRoot);junction=false;fixture.assertAcl(f.keyRoot);
}catch(error){result.fatal={code:error?.code,message:String(error?.message??'').slice(0,160)};}
finally{
 child.execFileSync=realExec;syncBuiltinESMExports();
 if(junction&&f){try{fs.rmdirSync(f.keyRoot);}catch{}try{fs.renameSync(oldRoot,f.keyRoot);}catch{}}
 if(granted&&f){try{realExec.call(child,'icacls.exe',[f.keyRoot,'/remove:g','*S-1-1-0'],{stdio:'pipe',windowsHide:true});}catch{}}
 if(fixture){fixture.cleanupRunRoot();result.cleanup=!fs.existsSync(fixture.runRoot);}
 result.keyouts=keyouts.map(row=>({keyPath:row.keyPath,secure:row.secure,executed:row.executed}));
 process.stdout.write(JSON.stringify(result));
}

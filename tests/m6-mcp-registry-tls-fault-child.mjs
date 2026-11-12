import fs from 'node:fs';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';

const cfg=JSON.parse(process.env.M6_FAULT),mode=cfg.mode;
const realExec=childProcess.execFileSync,realRead=fs.readFileSync;
if(mode==='openssl-hash'){
 fs.readFileSync=function(file,...args){
  const value=realRead.call(fs,file,...args);
  return file===cfg.opensslPath?Buffer.concat([Buffer.isBuffer(value)?value:Buffer.from(value),Buffer.from('x')]):value;
 };
}
if(mode==='openssl-timeout'||mode==='openssl-nonzero'||mode==='read-openssl-nonzero'){
 childProcess.execFileSync=function(file,args,options){
  if(file===cfg.opensslPath)throw mode==='openssl-timeout'?Object.assign(Error('injected timeout'),{code:'ETIMEDOUT'}):Object.assign(Error('injected exit'),{status:1,code:'EPIPE',stderr:''});
  return realExec.call(childProcess,file,args,options);
 };
}
if(mode==='partial-create'||mode==='create-eio'||mode==='read-eio'){
 childProcess.execFileSync=function(file,args,options){
  const input=options?.input?JSON.parse(options.input):null;
  if(input?.operation==='create'){
   if(mode==='partial-create'){
    input.files=input.files.filter(f=>f.name!=='ca.pem');
    return realExec.call(childProcess,file,args,{...options,input:JSON.stringify(input)});
   }
   const result=realExec.call(childProcess,file,args,options);
   if(mode==='create-eio')throw Object.assign(Error('injected EIO'),{code:'EIO'});
   return result;
  }
  if(mode==='read-eio'&&input?.operation==='read')throw Object.assign(Error('injected EIO'),{code:'EIO'});
  return realExec.call(childProcess,file,args,options);
 };
}
syncBuiltinESMExports();
const {createNativeMcpPrivateStore}=await import('../stage/terminal-chat/native-mcp-private-config.mjs');
const out={mode};
try{
 const store=await createNativeMcpPrivateStore({directory:cfg.registry,privateRoot:cfg.privateRoot,tlsVerification:cfg.tlsVerification});
 const materials={keyPem:realRead(cfg.keyPemPath,'utf8'),certPem:realRead(cfg.certPemPath,'utf8'),caPem:realRead(cfg.caPemPath,'utf8')};
 if(mode==='read-eio'||mode==='read-openssl-nonzero'){
  const value=await store.registryTls.readServer(cfg.ref,{assertRegistryOwner:()=>true});
  out.ok=true;out.hasKey=typeof value.keyPem==='string'&&value.keyPem.length>0;
 }else{
  const ref=await store.registryTls.provision({materials,assertRegistryOwner:()=>true});
  out.ok=true;out.ref=ref;
 }
}catch(error){
 out.ok=false;out.code=error?.code;out.hasCause=error?.cause!==undefined;out.message=String(error?.message??'').slice(0,120);
}
process.stdout.write(JSON.stringify(out));

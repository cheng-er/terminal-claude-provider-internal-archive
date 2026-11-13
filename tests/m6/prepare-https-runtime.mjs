// The only test entry that generates this run's TLS materials and writes the
// default terminal-chat-runtime.json. It holds the registry coordinator lease
// only for the synchronous provision window and removes that lock afterwards.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createNativeMcpPrivateStore} from '../../stage/terminal-chat/native-mcp-private-config.mjs';
import {repoRoot,opensslPath,opensslSha256,tlsVerification,sha256,readJson,readRequiredJson,writeJson,ensureProtectedRoot,assertProtectedRoot,generateRuntimeMaterials,generateUnrelatedCa,writeRuntimeFile} from './https-e2e-common.mjs';

const value=name=>{const index=process.argv.indexOf('--'+name);return index<0?undefined:process.argv[index+1];};
const has=name=>process.argv.includes('--'+name);
const required=name=>{const result=value(name);if(!result)throw Error('Missing --'+name);return result;};
const root=path.resolve(required('root'));
const daemonPort=Number(required('daemonPort'));
const hookPort=Number(required('hookPort'));
const httpsPort=Number(required('httpsPort'));
for(const [label,port] of [['daemonPort',daemonPort],['hookPort',hookPort],['httpsPort',httpsPort]])if(!Number.isSafeInteger(port)||port<1||port>65535)throw Error('Invalid '+label);
const registry=path.join(root,'registry'),privateRoot=path.join(root,'private'),pkiDir=path.join(root,'pki'),fakeRoot=path.join(root,'fake'),logs=path.join(root,'logs'),evidence=path.join(root,'evidence');
for(const dir of [root,registry,pkiDir,fakeRoot,logs,evidence])fs.mkdirSync(dir,{recursive:true});
ensureProtectedRoot(pkiDir);
const lockFile=path.join(registry,'coordinator.lock'),lockToken=randomUUID(),startedAt=new Date().toISOString();
const lock=await fs.promises.open(lockFile,'wx');
await lock.writeFile(JSON.stringify({pid:process.pid,token:lockToken,startedAt}));
await lock.close();
const assertRegistryOwner=async()=>{
 try{const current=JSON.parse(await fs.promises.readFile(lockFile,'utf8'));return current?.pid===process.pid&&current?.token===lockToken;}catch{return false;}
};
const claudePath=fs.existsSync('C:/Program Files/nodejs/node.exe')?'C:/Program Files/nodejs/node.exe':process.execPath;
const claudeSha256=sha256(fs.readFileSync(claudePath));
const fakeClaude=path.join(import.meta.dirname,'fake-claude.mjs');
const paseoCliFile=value('paseoCli')??path.join(repoRoot,'artifacts','m6','reviewed-cli.json');
const paseoCli=readRequiredJson(paseoCliFile);
let materialsResult,wrongCa=null,ref=null,lockReleased=false,runtimeFile=null;
try{
 assertProtectedRoot(pkiDir);
 materialsResult=generateRuntimeMaterials(pkiDir);
 const store=await createNativeMcpPrivateStore({directory:registry,privateRoot,tlsVerification});
 ref=await store.registryTls.provision({materials:materialsResult.materials,assertRegistryOwner});
 if(has('wrongCa')){
  const wrong=generateUnrelatedCa(pkiDir);
  const wrongFile=path.join(evidence,'wrong-ca.pem');
  fs.writeFileSync(wrongFile,wrong.caPem,'utf8');
  wrongCa={path:wrongFile,sha256:wrong.caSha256};
 }
 const runtime={
  managedEnabled:true,hiddenTerminal:true,registry,url:'ws://127.0.0.1:'+daemonPort+'/ws',hookPort,
  claudePath,claudeArgs:[fakeClaude],launcherEnv:{M6_FAKE_ROOT:fakeRoot,NODE_OPTIONS:'',TERMINAL_CHAT_REGISTRY:registry,TERMINAL_CHAT_RUNTIME:path.join(registry,'terminal-chat-runtime.json')},paseoCli,
  nativeMcpPrivateRoot:privateRoot,nativeMcpHttpsPort:httpsPort,nativeMcpTlsRef:ref,nativeMcpTlsVerification:{...tlsVerification},
  nativeMcpExistingServerNames:[],claudeSha256
 };
 runtimeFile=writeRuntimeFile(registry,runtime);
}finally{
 if(lock){try{if(JSON.parse(await fs.promises.readFile(lockFile,'utf8')).token===lockToken){await fs.promises.unlink(lockFile);lockReleased=true;}}catch(error){if(error.code!=='ENOENT')throw error;}}
 for(const file of [path.join(pkiDir,'ca.key'),path.join(pkiDir,'leaf.key')])try{fs.unlinkSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}
}
try{fs.rmdirSync(pkiDir);}catch(error){if(error.code!=='ENOENT'&&error.code!=='ENOTEMPTY')throw error;}
const report={
 version:1,runId:path.basename(root),root,registry,privateRoot,fakeRoot,logs,evidence,
 ports:{daemon:daemonPort,hook:hookPort,https:httpsPort},
 runtimeFile,tlsRef:ref,
 materials:{caSha256:materialsResult.caSha256,leafSha256:materialsResult.leafSha256,leafSpkiSha256:materialsResult.leafSpkiSha256,caWindow:materialsResult.caWindow,leafWindow:materialsResult.leafWindow,sourceKeysDeleted:true},
 openssl:{path:opensslPath,sha256:opensslSha256,version:String((await import('node:child_process')).execFileSync(opensslPath,['version'],{encoding:'utf8',windowsHide:true})).trim()},
 claude:{path:claudePath,sha256:claudeSha256},
 paseoCli:{path:paseoCliFile,sha256:sha256(fs.readFileSync(paseoCliFile))},
 acl:{privateRoot:assertProtectedRoot(privateRoot),pkiProtected:true},
 wrongCa,lock:{acquired:true,released:lockReleased,pid:process.pid}
};
writeJson(path.join(evidence,'prepare.json'),report);
writeJson(path.join(root,'run.json'),{version:1,runId:report.runId,root,home:path.join(root,'home'),registry,privateRoot,fakeRoot,logs,evidence,ports:report.ports,daemonUrl:'ws://127.0.0.1:'+daemonPort+'/ws',hookPort,httpsPort,runtimeFile,tlsRef:ref,claudePath,claudeSha256,wrongCa});
console.log(JSON.stringify({ok:true,root,registry,privateRoot,httpsPort,tlsRef:ref,caSha256:report.materials.caSha256,leafSha256:report.materials.leafSha256,leafSpkiSha256:report.materials.leafSpkiSha256,claudeSha256,wrongCa,lockReleased},null,2));

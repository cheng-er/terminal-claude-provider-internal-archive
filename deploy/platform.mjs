// Windows boundaries: read-only process/socket inventory, ACLs, no process kill.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,X509Certificate,randomUUID} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {pathToFileURL} from 'node:url';
export const OPENSSL='C:/Program Files/Git/usr/bin/openssl.exe';
export const OPENSSL_HASH='063e62dcc027fc5dbb1343de631f02a9291f8b1df0b4e37012e49a03d525aad4';
export const sha=b=>createHash('sha256').update(b).digest('hex');
export const fail=code=>{throw Object.assign(Error(code),{code});};
export function ps(script,input={}) {
  const prefix="$ErrorActionPreference='Stop';[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$v=[Console]::In.ReadToEnd()|ConvertFrom-Json;";
  try {return JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(prefix+script,'utf16le').toString('base64')],{input:JSON.stringify(input),encoding:'utf8',windowsHide:true,timeout:30000,stdio:['pipe','pipe','pipe'],maxBuffer:4*1024*1024}));}
  catch {fail('WINDOWS_BOUNDARY_FAILED');}
}
export function protect(root){
  ps(`$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$a=[Security.AccessControl.DirectorySecurity]::new();$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false)
$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
if([IO.Directory]::Exists($v.root)){throw 'FRESH_ROOT_REQUIRED'}
[void][IO.Directory]::CreateDirectory($v.root,$a)
$b=[IO.Directory]::GetAccessControl($v.root);$rules=@($b.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]));if(!$b.AreAccessRulesProtected -or $b.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].IsInherited -or $rules[0].AccessControlType -ne 'Allow' -or [int]$rules[0].FileSystemRights -ne 2032127){throw 'ACL'}
@{ok=$true}|ConvertTo-Json`,{root});
}
export const canonicalPath=value=>path.win32.resolve(value).replace(/[\\/]+$/,'').toLowerCase();
const commandArgs=command=>[...(command??'').matchAll(/"([^"]*)"|(\S+)/g)].map(m=>m[1]??m[2]);
const writerScripts=new Set(['coordinator.mjs','bridge.mjs','managed-bridge.mjs',
  'managed-launcher.mjs','register.mjs','notify.mjs','paseo-runner.mjs']);
const isNode=value=>/^node(?:\.exe)?$/i.test(path.win32.basename(value??''));
function unresolvedNodeWriter(args,exe,install,registry,paths){
  if(!isNode(exe)&&!isNode(args[0]))return false;
  return args.slice(1).some(arg=>{
    if(!writerScripts.has(path.win32.basename(arg).toLowerCase()))return false;
    // CIM does not supply the process working directory. Drive-relative and
    // bare script invocations cannot prove that they belong to another install.
    if(!/^[A-Za-z]:[\\/]/.test(arg)||paths.some(p=>p===registry||p.startsWith(registry+'\\')))return true;
    try{
      const script=canonicalPath(fs.realpathSync.native(arg));
      return script.startsWith(install+'\\')||script.startsWith(registry+'\\');
    }catch{return true;}
  });
}
export function classifyProcesses(rows,s,{includePaseoCommand=false,unresolvedProductWriters=false}={}){
  return rows.flatMap(r=>{
    if(r.pid===process.pid||s.excludePids?.includes(r.pid))return [];
    const args=commandArgs(r.command),paths=args.filter(x=>path.win32.isAbsolute(x)).map(canonicalPath),exe=r.exe?canonicalPath(r.exe):'',install=canonicalPath(s.install);let kind;
    if(paths.includes(canonicalPath(path.join(s.install,'coordinator.mjs')))){
      const at=args.indexOf('--registry'),same=(a,b)=>a&&canonicalPath(a)===canonicalPath(b);
      kind=same(r.exe,s.nodePath)&&same(args[1],path.join(s.install,'coordinator.mjs'))&&at>=0&&same(args[at+1],s.registry)?'coordinator':'unexpected-owned-process';
    }
    else if(paths.some(p=>p.startsWith(install+'\\'))||exe===canonicalPath(s.claudePath))kind='bridge-launcher-claude';
    else if(unresolvedProductWriters&&unresolvedNodeWriter(args,exe,install,canonicalPath(s.registry),paths))kind='unexpected-owned-process';
    else{
      const paseo=canonicalPath(s.paseoInstallRoot)+'\\';
      if(exe.startsWith(paseo)||includePaseoCommand&&paths.some(p=>p.startsWith(paseo)))kind='daemon-app-plugin';
    }
    return kind?[{...r,kind}]:[];
  });
}
export function inventory(s,options){
  const rows=ps(`@{rows=@(Get-CimInstance Win32_Process | ForEach-Object {@{pid=[int]$_.ProcessId;createdAt=$_.CreationDate.ToUniversalTime().ToString('o');command=$_.CommandLine;exe=$_.ExecutablePath}})}|ConvertTo-Json -Depth 4`).rows;
  return classifyProcesses(rows,s,options);
}
export function processIdentity(pid){
  const r=ps(`$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$v.pid);if(!$p){@{found=$false}|ConvertTo-Json;exit};@{found=$true;pid=[int]$p.ProcessId;createdAt=$p.CreationDate.ToUniversalTime().ToString('o');command=$p.CommandLine}|ConvertTo-Json`,{pid});
  if(!r.found)return null;
  if(!r.createdAt||!r.command)fail('PROCESS_IDENTITY_INCOMPLETE');return {pid:r.pid,createdAt:r.createdAt,commandSha256:sha(r.command)};
}
export function ports(){
  const listening=ps('@{ports=@(Get-NetTCPConnection -State Listen -ErrorAction Stop | Select-Object -ExpandProperty LocalPort -Unique)}|ConvertTo-Json').ports;
  let raw;try{raw=execFileSync('netsh.exe',['interface','ipv4','show','excludedportrange','protocol=tcp'],{encoding:'utf8',windowsHide:true,timeout:15000});}catch{fail('PORT_INVENTORY_FAILED');}
  const reserved=[...raw.matchAll(/^\s+(\d+)\s+(\d+)\s*\*?\s*$/gm)].map(m=>[+m[1],+m[2]]);
  if(!/---/.test(raw))fail('PORT_INVENTORY_FAILED');
  return {listening,reserved};
}
export function assertOpenSsl(expected=OPENSSL_HASH,read=fs.readFileSync){if(expected!==OPENSSL_HASH||sha(read(OPENSSL))!==OPENSSL_HASH)fail('OPENSSL_UNTRUSTED');}
function openssl(args){assertOpenSsl();try{return execFileSync(OPENSSL,args,{encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','pipe']});}catch{fail('TLS_SIGN_FAILED');}}
export function checkCertificateWindows(ca,leaf,now){
  for(const cert of [ca,leaf]){const from=Date.parse(cert.validFrom),to=Date.parse(cert.validTo);
    if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||now<from||now>=to||to-now<60000||to-from>365*86400000)fail('TLS_WINDOW_INVALID');
  }
}
export function signMaterials(privateRoot,{now=Date.now}={}){
  const issuedAt=now(),from=Math.floor(issuedAt/1000)*1000,to=from+365*86400000;
  const time=t=>new Date(t).toISOString().replace(/[-:T]/g,'').slice(0,14)+'Z';
  const window=['-not_before',time(from),'-not_after',time(to)];
  const dir=path.join(privateRoot,'signing-'+randomUUID());protect(dir);
  const f=n=>path.join(dir,n);
  try{
    openssl(['req','-new','-x509','-newkey','rsa:2048','-nodes',...window,'-subj','/CN=M6-Registry-CA','-keyout',f('ca.key'),'-out',f('ca.pem'),'-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign','-addext','subjectKeyIdentifier=hash']);
    openssl(['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=127.0.0.1','-keyout',f('leaf.key'),'-out',f('leaf.csr')]);
    fs.writeFileSync(f('leaf.ext'),'[server]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n');
    openssl(['x509','-req','-in',f('leaf.csr'),'-CA',f('ca.pem'),'-CAkey',f('ca.key'),'-set_serial','0x'+randomUUID().replaceAll('-',''),...window,'-extfile',f('leaf.ext'),'-extensions','server','-out',f('leaf.pem')]);
    fs.unlinkSync(f('ca.key'));
    const materials={keyPem:fs.readFileSync(f('leaf.key'),'utf8'),certPem:fs.readFileSync(f('leaf.pem'),'utf8'),caPem:fs.readFileSync(f('ca.pem'),'utf8')};
    checkCertificateWindows(new X509Certificate(materials.caPem),new X509Certificate(materials.certPem),Date.now());return materials;
  }finally{
    for(const name of ['ca.key','ca.pem','leaf.key','leaf.csr','leaf.ext','leaf.pem'])if(fs.existsSync(f(name)))fs.unlinkSync(f(name));fs.rmdirSync(dir);
  }
}
export async function provision(s,assertRegistryOwner,signOptions){
  const tlsVerification={opensslPath:OPENSSL,opensslSha256:OPENSSL_HASH,minRemainingMs:60000,maxValidityMs:365*86400000};
  const {createNativeMcpPrivateStore}=await import(pathToFileURL(path.join(s.source,'native-mcp-private-config.mjs')));
  const store=await createNativeMcpPrivateStore({directory:s.registry,privateRoot:s.privateRoot,tlsVerification});
  const materials=signMaterials(s.privateRoot,signOptions);let nativeMcpTlsRef;
  try{nativeMcpTlsRef=await store.registryTls.provision({materials,assertRegistryOwner});}
    catch(error){
      // Public validity evidence only; never persist material or child stderr.
      const ca=new X509Certificate(materials.caPem),leaf=new X509Certificate(materials.certPem);
      error.publicWindow={now:new Date().toISOString(),caFrom:ca.validFrom,caTo:ca.validTo,leafFrom:leaf.validFrom,leafTo:leaf.validTo,maxValidityMs:tlsVerification.maxValidityMs};
      throw error;
    }
  return {nativeMcpTlsRef,nativeMcpTlsVerification:tlsVerification,certificateNotAfter:new Date(new X509Certificate(materials.certPem).validTo).toISOString()};
}
const signalContexts=new Set(),activeLeases=new Set();let listening=false;
const signals={SIGINT:130,SIGTERM:143,SIGHUP:129,SIGBREAK:131};
function signalExit(signal){
  try{for(const {t,save}of signalContexts){t.status='interrupted';t.errorCode='SIGNAL_'+signal;save();}for(const release of activeLeases)release();}
  finally{process.exit(signals[signal]);}
}
const handlers=Object.fromEntries(Object.keys(signals).map(s=>[s,()=>signalExit(s)]));
function updateSignals(){
  const needed=signalContexts.size>0||activeLeases.size>0;if(needed===listening)return;
  for(const [s,h]of Object.entries(handlers))if(needed)process.on(s,h);else process.removeListener(s,h);listening=needed;
}
export function installTransactionSignals(t,save){const ctx={t,save};signalContexts.add(ctx);updateSignals();return()=>{signalContexts.delete(ctx);updateSignals();};}
// Worker keeps the lease fresh even when main-thread OpenSSL/ACL calls block.
export async function withRegistryLock(s,run,{transactionId=randomUUID(),onAcquire=()=>{},onRelease=()=>{}}={}){
  const file=path.join(s.registry,'coordinator.lock'),token=randomUUID(),startedAt=new Date().toISOString(),identity=processIdentity(process.pid);
  if(!identity)fail('PROCESS_IDENTITY_INCOMPLETE');
  const descriptor={tool:'m6-d1',transactionId,...identity,tokenSha256:sha(token)};
  onAcquire(descriptor);fs.writeFileSync(file,JSON.stringify({...descriptor,token,startedAt}),{flag:'wx'});
  const release=()=>{if(fs.existsSync(file)){const row=JSON.parse(fs.readFileSync(file));if(row.token===token&&row.transactionId===transactionId&&row.createdAt===identity.createdAt){fs.unlinkSync(file);onRelease(descriptor);}}};
  activeLeases.add(release);updateSignals();
  const health=new SharedArrayBuffer(4),flag=new Int32Array(health);
  const worker=new Worker(`const {workerData,parentPort}=require('node:worker_threads');const fs=require('node:fs');const flag=new Int32Array(workerData.health);setInterval(()=>{try{if(JSON.parse(fs.readFileSync(workerData.file)).token!==workerData.token)throw Error();const now=new Date();fs.utimesSync(workerData.file,now,now);}catch{Atomics.store(flag,0,1);}},2000);parentPort.postMessage('ready');`,{eval:true,workerData:{file,token,health}});
  worker.on('error',()=>Atomics.store(flag,0,1));
  const assertOwner=async()=>{try{return Atomics.load(flag,0)===0&&JSON.parse(fs.readFileSync(file)).token===token;}catch{return false;}};
  try{await new Promise((resolve,reject)=>{worker.once('message',resolve);worker.once('error',reject);});return await run(assertOwner);}
  finally{await worker.terminate();release();activeLeases.delete(release);updateSignals();}
}

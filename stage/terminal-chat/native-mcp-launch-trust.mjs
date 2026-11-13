// Local-only launch trust helpers. They validate already-issued opaque values;
// they never read registry owners, mint references, or touch user trust stores.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash,X509Certificate} from 'node:crypto';

const fail=(code,cause)=>{const error=Error(code);error.code=code;if(cause!==undefined)error.cause=cause;return error;};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const digest=v=>createHash('sha256').update(v).digest('hex');
const hash=/^[a-f0-9]{64}$/,uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,sidPattern=/^S-1-\d+(?:-\d+)*$/;
const originPattern=/^https:\/\/127\.0\.0\.1:(\d{1,5})$/;
const routePattern=/^\/native-mcp\/[a-zA-Z0-9_-]{8,128}$/;
const tlsRefKeys=['version','kind','id','sha256'];
const policyKeys=['opensslPath','opensslSha256','minRemainingMs','maxValidityMs'];
const identityKeys=['version','registryPath','registryDevice','registryInode','ownerSid','caSha256','leafSha256','leafSpkiSha256','caNotBefore','caNotAfter','leafNotBefore','leafNotAfter'];

export function parseHttpsOrigin(value){
 if(typeof value!=='string')throw fail('MCP_PRIVATE_TARGET_INVALID');
 const match=originPattern.exec(value);
 if(!match)throw fail('MCP_PRIVATE_TARGET_INVALID');
 const port=Number(match[1]);
 if(!Number.isSafeInteger(port)||port<1||port>65535||port===443||String(port)!==match[1])throw fail('MCP_PRIVATE_TARGET_INVALID');
 return value;
}
export function parseLocalHttpsUrl(value,origin){
 if(typeof value!=='string')throw fail('MCP_PRIVATE_TARGET_INVALID');
 let url;try{url=new URL(value);}catch{throw fail('MCP_PRIVATE_TARGET_INVALID');}
 if(url.protocol!=='https:'||url.hostname!=='127.0.0.1'||!url.port||Number(url.port)===443||url.username||url.password||url.search||url.hash||url.origin!==origin||url.href!==value||!routePattern.test(url.pathname))throw fail('MCP_PRIVATE_TARGET_INVALID');
 return url.pathname;
}
export function parseRegistryTlsRef(value){
 if(!object(value)||Object.keys(value).length!==tlsRefKeys.length||Object.keys(value).some(k=>!tlsRefKeys.includes(k))||value.version!==1||value.kind!=='registry-tls'||typeof value.id!=='string'||!uuid.test(value.id)||typeof value.sha256!=='string'||!hash.test(value.sha256))throw fail('MCP_PRIVATE_TLS_REF_INVALID');
 return Object.freeze({version:1,kind:'registry-tls',id:value.id,sha256:value.sha256});
}
export function sameTlsRef(a,b){return a.version===b.version&&a.kind===b.kind&&a.id===b.id&&a.sha256===b.sha256;}
export function parseTlsVerification(value){
 if(value===undefined)return null;
 if(!object(value)||Object.keys(value).length!==policyKeys.length||Object.keys(value).some(k=>!policyKeys.includes(k)))throw fail('MCP_TLS_POLICY_INVALID');
 const {opensslPath,opensslSha256,minRemainingMs,maxValidityMs}=value;
 if(typeof opensslPath!=='string'||!path.isAbsolute(opensslPath)||opensslPath.includes('\0')||typeof opensslSha256!=='string'||!hash.test(opensslSha256)||!Number.isSafeInteger(minRemainingMs)||minRemainingMs<=0||!Number.isSafeInteger(maxValidityMs)||maxValidityMs<=0)throw fail('MCP_TLS_POLICY_INVALID');
 return Object.freeze({opensslPath,opensslSha256,minRemainingMs,maxValidityMs});
}
function canonicalTime(value,code){
 if(typeof value!=='string')throw fail(code);
 const ms=Date.parse(value),iso=new Date(ms).toISOString();
 if(!Number.isFinite(ms)||iso!==value)throw fail(code);
 return ms;
}
export function parseTlsIdentity(value){
 if(!object(value)||Object.keys(value).length!==identityKeys.length||Object.keys(value).some(k=>!identityKeys.includes(k)))throw fail('MCP_PRIVATE_TLS_INVALID');
 if(value.version!==1||typeof value.registryPath!=='string'||!path.isAbsolute(value.registryPath)||typeof value.registryDevice!=='string'||!/^\d+$/.test(value.registryDevice)||typeof value.registryInode!=='string'||!/^\d+$/.test(value.registryInode)||typeof value.ownerSid!=='string'||!sidPattern.test(value.ownerSid))throw fail('MCP_PRIVATE_TLS_INVALID');
 if(![value.caSha256,value.leafSha256,value.leafSpkiSha256].every(v=>typeof v==='string'&&hash.test(v)))throw fail('MCP_PRIVATE_TLS_INVALID');
 canonicalTime(value.caNotBefore,'MCP_PRIVATE_TLS_INVALID');canonicalTime(value.caNotAfter,'MCP_PRIVATE_TLS_INVALID');canonicalTime(value.leafNotBefore,'MCP_PRIVATE_TLS_INVALID');canonicalTime(value.leafNotAfter,'MCP_PRIVATE_TLS_INVALID');
 return Object.freeze({...value});
}
export function physicalRegistry(directory){
 try{
  const registryPath=fs.realpathSync.native?fs.realpathSync.native(directory):fs.realpathSync(directory),stat=fs.statSync(registryPath,{bigint:true});
  if(!stat.isDirectory()||stat.dev===0n||stat.ino===0n)throw fail('MCP_PRIVATE_TLS_REGISTRY_MISMATCH');
  return {registryPath,registryDevice:stat.dev.toString(),registryInode:stat.ino.toString()};
 }catch(error){if(error?.code==='MCP_PRIVATE_TLS_REGISTRY_MISMATCH')throw error;throw fail('MCP_PRIVATE_TLS_REGISTRY_MISMATCH',{code:error?.code});}
}
function caCertificate(caPem){
 let ca;try{ca=new X509Certificate(caPem);}catch{throw fail('MCP_PRIVATE_CA_INVALID');}
 if(ca.ca!==true)throw fail('MCP_PRIVATE_CA_INVALID');
 let self;try{self=ca.checkIssued(ca)&&ca.verify(ca.publicKey);}catch{throw fail('MCP_PRIVATE_CA_INVALID');}
 if(!self)throw fail('MCP_PRIVATE_CA_INVALID');
 const from=Date.parse(ca.validFrom),to=Date.parse(ca.validTo);
 if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from)throw fail('MCP_PRIVATE_CA_INVALID');
 return {ca,from,to};
}
export function assertTlsIdentityCurrent(identity,caPem,directory,ownerSid,policy,now=Date.now()){
 identity=parseTlsIdentity(identity);
 if(typeof caPem!=='string'||digest(caPem)!==identity.caSha256)throw fail('MCP_PRIVATE_CA_MISMATCH');
 const current=physicalRegistry(directory);
 if(current.registryPath!==identity.registryPath||current.registryDevice!==identity.registryDevice||current.registryInode!==identity.registryInode)throw fail('MCP_PRIVATE_TLS_REGISTRY_MISMATCH');
 if(ownerSid!==undefined&&ownerSid!==identity.ownerSid)throw fail('MCP_PRIVATE_TLS_REGISTRY_MISMATCH');
 const {from,to}=caCertificate(caPem);
 if(new Date(from).toISOString()!==identity.caNotBefore||new Date(to).toISOString()!==identity.caNotAfter)throw fail('MCP_PRIVATE_CA_MISMATCH');
 const leafFrom=Date.parse(identity.leafNotBefore),leafTo=Date.parse(identity.leafNotAfter);
 if(now<from||now>=to||now<leafFrom||now>=leafTo)throw fail('MCP_PRIVATE_TLS_INVALID');
 if(policy){
  if(to-now<policy.minRemainingMs||to-from>policy.maxValidityMs||leafTo-now<policy.minRemainingMs||leafTo-leafFrom>policy.maxValidityMs)throw fail('MCP_PRIVATE_TLS_INVALID');
 }
 return identity;
}
function nativeExe(value,code){
 if(typeof value!=='string'||!path.isAbsolute(value)||!/\.exe$/i.test(value))throw fail(code);
 return value;
}
const versionPattern=/^\d+(?:\.\d+){1,3}$/;
const signerSubject='CN="Anthropic, PBC"',signerCommonName='Anthropic, PBC';
const defaultSignatureCache=new Map();
export const launchRetryPolicy=Object.freeze({attempts:5,totalMs:3000,delayMs:200});
export const LAUNCH_STARTUP_BUDGET_MS=10000;
export const LAUNCH_TERMINATION_WAIT_MS=1500;
const syncSleep=ms=>{if(ms>0)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);};
function realpath(file){return fs.realpathSync.native?fs.realpathSync.native(file):fs.realpathSync(file);}
function fsFailure(error,code='MCP_LAUNCH_PROGRAM_INVALID'){return fail(code,{code:error?.code??'UNKNOWN'});}
function dnParts(subject){
 const parts=[];let current='',quoted=false,escaped=false;
 for(const ch of String(subject)){
  if(escaped){current+=ch;escaped=false;continue;}
  if(ch==='\\'){current+=ch;escaped=true;continue;}
  if(ch==='"'){quoted=!quoted;current+=ch;continue;}
  if(ch===','&&!quoted){parts.push(current.trim());current='';continue;}
  current+=ch;
 }
 if(current.trim())parts.push(current.trim());
 return parts;
}
function dnValue(raw){
 let value=raw.trim();
 if(value.startsWith('"')&&value.endsWith('"'))value=value.slice(1,-1);
 return value.replace(/\\([0-9a-fA-F]{2})/g,(_,hex)=>String.fromCharCode(parseInt(hex,16))).replace(/\\(["\\+,;=< >])/g,'$1');
}
function signatureCommonName(subject){return dnParts(subject).map(part=>/^CN=(.*)$/is.exec(part)).filter(Boolean).map(match=>dnValue(match[1]));}
function normalizeSignature(value){
 if(!object(value))throw fail('MCP_LAUNCH_SIGNATURE_CHECK_FAILED',{reason:'NO_RESULT'});
 if(value.status!=='Valid')throw fail('MCP_LAUNCH_SIGNATURE_INVALID',{status:value.status??null});
 const names=signatureCommonName(value.subject??'');
 if(names.length!==1||names[0]!==signerCommonName)throw fail('MCP_LAUNCH_SIGNER_MISMATCH',{subject:value.subject??null});
 return Object.freeze({subject:signerSubject,commonName:names[0],...(typeof value.thumbprint==='string'?{thumbprint:value.thumbprint}:{})});
}
function powershell(script,timeoutMs){
 const exe=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return spawnSync(exe,['-NoProfile','-NonInteractive','-Command',script],{timeout:timeoutMs,windowsHide:true,encoding:'utf8',maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});
}
function powershellFailure(result,timeoutMs){
 if(result?.error?.code==='ETIMEDOUT'||result?.signal)throw fail('MCP_LAUNCH_SIGNATURE_TIMEOUT',{timeoutMs});
 if(result?.error)throw fail('MCP_LAUNCH_SIGNATURE_CHECK_FAILED',{code:result.error.code});
 if(result?.status!==0)throw fail('MCP_LAUNCH_SIGNATURE_CHECK_FAILED',{status:result?.status??null});
 return String(result.stdout??'').trim();
}
export function readAuthenticodeSignature(file,{timeoutMs=8000}={}){
 const escaped=String(file).replace(/'/g,"''");
 const script=`$ErrorActionPreference='Stop';$s=Get-AuthenticodeSignature -LiteralPath '${escaped}';$c=$s.SignerCertificate;[pscustomobject]@{status=[string]$s.Status;subject=if($null -ne $c){[string]$c.Subject}else{$null};thumbprint=if($null -ne $c){[string]$c.Thumbprint}else{$null}} | ConvertTo-Json -Compress`;
 let value;try{value=JSON.parse(powershellFailure(powershell(script,timeoutMs),timeoutMs));}catch(error){if(error?.code)throw error;throw fail('MCP_LAUNCH_SIGNATURE_CHECK_FAILED',{reason:'INVALID_JSON'});}
 return {status:value.status??null,subject:value.subject??null,thumbprint:value.thumbprint??null};
}
function parseVersion(value,{maxComponent=65535}={}){
 if(typeof value!=='string')return null;
 const text=value;
 if(!versionPattern.test(text))return null;
 const parts=text.split('.').map(Number);
 if(parts.some(part=>!Number.isSafeInteger(part)||part<0||part>maxComponent))return null;
 return {text:parts.join('.'),parts};
}
export function readClaudeFileVersion(file,{fileVersionReader,timeoutMs=5000}={}){
 if(fileVersionReader)return parseVersion(fileVersionReader(file))?.text??null;
 const escaped=String(file).replace(/'/g,"''"),script=`$ErrorActionPreference='Stop';$v=(Get-Item -LiteralPath '${escaped}').VersionInfo;[pscustomobject]@{fileVersion=[string]$v.FileVersion;major=[int]$v.FileMajorPart;minor=[int]$v.FileMinorPart;build=[int]$v.FileBuildPart;revision=[int]$v.FilePrivatePart} | ConvertTo-Json -Compress`;
 try{
  const value=JSON.parse(powershellFailure(powershell(script,timeoutMs),timeoutMs));
  if(typeof value.fileVersion!=='string'||!value.fileVersion.trim())return null;
  const parts=[value.major,value.minor,value.build,value.revision];
  if(parts.some(part=>!Number.isSafeInteger(part)||part<0||part>65535)||parts.every(part=>part===0))return null;
  return parseVersion(parts.join('.'))?.text??null;
 }catch{return null;}
}
export function readClaudePackageVersion(file,{packageVersionReader}={}){
 if(packageVersionReader)return parseVersion(packageVersionReader(file))?.text??null;
 let dir=path.dirname(file);
 for(let depth=0;depth<5;depth++){
  const manifest=path.join(dir,'package.json');
  try{const data=JSON.parse(fs.readFileSync(manifest,'utf8'));if(data?.name==='@anthropic-ai/claude-code')return parseVersion(data.version)?.text??null;}catch(error){if(error?.code!=='ENOENT')return null;}
  const parent=path.dirname(dir);if(parent===dir)break;dir=parent;
 }
 return null;
}
function versionParts(value){return parseVersion(value)?.parts??[];}
function compareVersions(left,right){
 const a=versionParts(left),b=versionParts(right),count=Math.max(a.length,b.length);
 for(let i=0;i<count;i++){const x=a[i]??0,y=b[i]??0;if(x!==y)return x<y?-1:1;}
 return 0;
}
function hashFile(file,deadline){
 const fd=fs.openSync(file,'r');
 try{
  const size=fs.fstatSync(fd).size,buffer=Buffer.allocUnsafe(8*1024*1024),hash=createHash('sha256');
  let position=0,read;
  while(position<size){
   read=fs.readSync(fd,buffer,0,Math.min(buffer.length,size-position),position);
   if(read<=0)break;
   hash.update(buffer.subarray(0,read));position+=read;
   if(deadline!==undefined&&Date.now()>=deadline)throw fail('MCP_LAUNCH_PROGRAM_UNAVAILABLE',{reason:'DEADLINE',phase:'hash'});
  }
  return hash.digest('hex');
 }finally{fs.closeSync(fd);}
}
export function launchFileIdentity(file){
 const stat=fs.statSync(file,{bigint:true});
 return Object.freeze({path:file,dev:String(stat.dev),ino:String(stat.ino),size:String(stat.size),mtimeNs:String(stat.mtimeNs),ctimeNs:String(stat.ctimeNs)});
}
export function sameLaunchFileIdentity(left,right){return !!left&&!!right&&['dev','ino','size','mtimeNs','ctimeNs'].every(key=>left[key]===right[key]);}
function launchPolicy(policy){
 if(typeof policy==='string')policy={claudeSha256:policy};
 if(!object(policy))throw fail('MCP_LAUNCH_PROGRAM_INVALID');
 const {claudeSha256,claudeMinVersion}=policy;
 if(claudeSha256!==undefined&&(typeof claudeSha256!=='string'||!hash.test(claudeSha256)))throw fail('MCP_LAUNCH_PROGRAM_INVALID');
 const minimum=claudeMinVersion===undefined?null:parseVersion(claudeMinVersion);
 if(claudeMinVersion!==undefined&&!minimum)throw fail('MCP_LAUNCH_PROGRAM_INVALID');
 if(claudeSha256===undefined&&claudeMinVersion===undefined)throw fail('MCP_LAUNCH_PROGRAM_INVALID');
 return {claudeSha256,claudeMinVersion:minimum?.text};
}
function verifyLaunchProgramOnce(program,claudePath,policy,deps){
 const deadline=deps.deadline??Date.now()+LAUNCH_STARTUP_BUDGET_MS;
 const checkDeadline=()=>{if(Date.now()>=deadline)throw fail('MCP_LAUNCH_PROGRAM_UNAVAILABLE',{reason:'DEADLINE'});};
 checkDeadline();
 nativeExe(program,'MCP_LAUNCH_PROGRAM_INVALID');nativeExe(claudePath,'MCP_LAUNCH_PROGRAM_INVALID');
 let programReal,claudeReal;try{programReal=realpath(program);claudeReal=realpath(claudePath);}catch(error){throw fsFailure(error);}
 if(programReal!==claudeReal||!/\.exe$/i.test(programReal))throw fail('MCP_LAUNCH_PROGRAM_MISMATCH');
 checkDeadline();
 let fileIdentity,sha256;try{fileIdentity=launchFileIdentity(claudeReal);sha256=hashFile(claudeReal,deadline);}catch(error){if(error?.code==='ENOENT'||error?.code==='EBUSY')throw fsFailure(error);if(error?.code)throw error;throw fsFailure(error);}
 checkDeadline();
 if(policy.claudeSha256!==undefined&&sha256!==policy.claudeSha256)throw fail('MCP_LAUNCH_PROGRAM_MISMATCH');
 let version=null;
 if(policy.claudeMinVersion!==undefined){
  const remaining=deadline-Date.now();if(remaining<=0)checkDeadline();
  version=readClaudeFileVersion(claudeReal,{fileVersionReader:deps.fileVersionReader,timeoutMs:Math.max(1,Math.min(deps.fileVersionTimeoutMs??5000,remaining))});
  checkDeadline();
  if(!version)throw fail('MCP_LAUNCH_VERSION_READ_FAILED');
  if(compareVersions(version,policy.claudeMinVersion)<0)throw fail('MCP_LAUNCH_VERSION_TOO_OLD',{version,minimum:policy.claudeMinVersion});
 }
 let signature=null;
 if(policy.claudeSha256===undefined){
  const cache=deps.cache??defaultSignatureCache,key=[fileIdentity.path,fileIdentity.dev,fileIdentity.ino,fileIdentity.size,fileIdentity.mtimeNs,fileIdentity.ctimeNs,sha256].join('|');
  signature=cache.get(key);
  if(!signature){
   const remaining=deadline-Date.now();if(remaining<=0)checkDeadline();
   signature=normalizeSignature((deps.signatureVerifier??readAuthenticodeSignature)(claudeReal,{timeoutMs:Math.max(1,Math.min(deps.signatureTimeoutMs??8000,remaining))}));
   checkDeadline();
   cache.set(key,signature);if(cache.size>64)cache.delete(cache.keys().next().value);
  }
 }
 return Object.freeze({path:claudeReal,sha256,signer:signature?.subject??null,version,versionSource:version===null?null:'file',policy:policy.claudeSha256!==undefined?'sha256':'signature',identity:fileIdentity});
}
export function verifyLaunchProgram(program,claudePath,policy,deps={}){
 const normalized=launchPolicy(policy),retry={...launchRetryPolicy,...(deps.retry??{})},started=Date.now(),wait=deps.sleep??syncSleep;
 const deadline=Number.isFinite(deps.deadline)?deps.deadline:started+LAUNCH_STARTUP_BUDGET_MS,verifyDeadline=Math.min(deadline,started+retry.totalMs);
 for(let attempt=1;;attempt++){
  if(Date.now()>=deadline)throw fail('MCP_LAUNCH_PROGRAM_UNAVAILABLE',{reason:'DEADLINE',attempts:attempt-1});
  try{return verifyLaunchProgramOnce(program,claudePath,normalized,{...deps,deadline});}
  catch(error){
   const code=error?.cause?.code;
   if(code!=='ENOENT'&&code!=='EBUSY')throw error;
   const now=Date.now(),elapsed=now-started;
   if(attempt>=retry.attempts||now>=verifyDeadline||now>=deadline)throw fail('MCP_LAUNCH_PROGRAM_UNAVAILABLE',{attempts:attempt,last:code,elapsedMs:elapsed});
   wait(Math.min(retry.delayMs,verifyDeadline-now));
  }
 }
}
export function applyNodeExtraCa(env,caPath,caSha256){
 const keys=Object.keys(env).filter(key=>key.toUpperCase()==='NODE_EXTRA_CA_CERTS');
 if(keys.length>1)throw fail('MCP_LAUNCH_CA_CONFLICT');
 const copy={...env};
 if(keys.length===0){copy.NODE_EXTRA_CA_CERTS=caPath;return copy;}
 const key=keys[0],value=copy[key];
 if(typeof value!=='string')throw fail('MCP_LAUNCH_CA_CONFLICT');
 if(value.trim()===''){copy[key]=caPath;return copy;}
 let valueReal,caReal;try{valueReal=fs.realpathSync.native?fs.realpathSync.native(value):fs.realpathSync(value);}catch{throw fail('MCP_LAUNCH_CA_CONFLICT');}
 try{caReal=fs.realpathSync.native?fs.realpathSync.native(caPath):fs.realpathSync(caPath);}catch{throw fail('MCP_LAUNCH_CA_CONFLICT');}
 if(valueReal!==caReal)throw fail('MCP_LAUNCH_CA_CONFLICT');
 let bytes;try{bytes=fs.readFileSync(valueReal);}catch{throw fail('MCP_LAUNCH_CA_CONFLICT');}
 if(digest(bytes)!==caSha256)throw fail('MCP_LAUNCH_CA_CONFLICT');
 copy[key]=caPath;return copy;
}
export function assertLaunchCaCurrent(caPath,caSha256,identity,policy,directory,now=Date.now()){
 let caPem;try{caPem=fs.readFileSync(caPath,'utf8');}catch{throw fail('MCP_LAUNCH_CA_CONFLICT');}
 if(digest(caPem)!==caSha256)throw fail('MCP_LAUNCH_CA_CONFLICT');
 return assertTlsIdentityCurrent(identity,caPem,directory,undefined,policy,now);
}

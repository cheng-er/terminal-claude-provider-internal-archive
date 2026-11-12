// Local-only launch trust helpers. They validate already-issued opaque values;
// they never read registry owners, mint references, or touch user trust stores.
import fs from 'node:fs';
import path from 'node:path';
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
export function verifyLaunchProgram(program,claudePath,claudeSha256){
 nativeExe(program,'MCP_LAUNCH_PROGRAM_INVALID');nativeExe(claudePath,'MCP_LAUNCH_PROGRAM_INVALID');
 if(typeof claudeSha256!=='string'||!hash.test(claudeSha256))throw fail('MCP_LAUNCH_PROGRAM_INVALID');
 let programReal,claudeReal;try{programReal=fs.realpathSync.native?fs.realpathSync.native(program):fs.realpathSync(program);}catch{throw fail('MCP_LAUNCH_PROGRAM_INVALID');}
 try{claudeReal=fs.realpathSync.native?fs.realpathSync.native(claudePath):fs.realpathSync(claudePath);}catch{throw fail('MCP_LAUNCH_PROGRAM_INVALID');}
 if(programReal!==claudeReal||!/\.exe$/i.test(programReal))throw fail('MCP_LAUNCH_PROGRAM_MISMATCH');
 let bytes;try{bytes=fs.readFileSync(claudeReal);}catch{throw fail('MCP_LAUNCH_PROGRAM_INVALID');}
 if(digest(bytes)!==claudeSha256)throw fail('MCP_LAUNCH_PROGRAM_MISMATCH');
 return Object.freeze({path:claudeReal,sha256:claudeSha256});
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

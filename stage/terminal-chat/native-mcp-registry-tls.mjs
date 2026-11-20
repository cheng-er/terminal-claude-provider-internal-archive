// Immutable registry TLS materials in the existing Windows owner/protected ACL
// store. Trusted local runtime only; this module never signs, rotates, lists,
// deletes, or serves materials. Old private references keep their own schema.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID,createHash,createPrivateKey,createPublicKey,X509Certificate} from 'node:crypto';

const fail=(code,cause)=>{const error=Error(code);error.code=code;if(cause!==undefined)error.cause=cause;return error;};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const digest=v=>createHash('sha256').update(v).digest('hex');
const hash=/^[a-f0-9]{64}$/,uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,sidPattern=/^S-1-\d+(?:-\d+)*$/;
const maxFile=1048576,maxTotal=3*1048576,maxJsonOutput=3670016,opensslTimeout=10000;
const refKeys=['version','kind','id','sha256'],materialKeys=['keyPem','certPem','caPem'],policyKeys=['opensslPath','opensslSha256','minRemainingMs','maxValidityMs'];
const identityKeys=['version','registryPath','registryDevice','registryInode','ownerSid','caSha256','leafSha256','leafSpkiSha256','caNotBefore','caNotAfter','leafNotBefore','leafNotAfter'];
const recordKeys=['version','kind','id','identity','materials'],fileNames=['record.json','key.pem','cert.pem','ca.pem'],serverAuth='1.3.6.1.5.5.7.3.1';

function parseTlsVerification(value){
 if(value===undefined)return null;
 if(!object(value)||Object.keys(value).length!==policyKeys.length||Object.keys(value).some(k=>!policyKeys.includes(k)))throw fail('MCP_TLS_POLICY_INVALID');
 const {opensslPath,opensslSha256,minRemainingMs,maxValidityMs}=value;
 if(typeof opensslPath!=='string'||!path.isAbsolute(opensslPath)||opensslPath.includes('\0')||typeof opensslSha256!=='string'||!hash.test(opensslSha256)||!Number.isSafeInteger(minRemainingMs)||minRemainingMs<=0||!Number.isSafeInteger(maxValidityMs)||maxValidityMs<=0)throw fail('MCP_TLS_POLICY_INVALID');
 return Object.freeze({opensslPath,opensslSha256,minRemainingMs,maxValidityMs});
}
function provisionArguments(value){
 if(!object(value)||Object.keys(value).length!==2||Object.keys(value).some(k=>!['materials','assertRegistryOwner'].includes(k)))throw fail('MCP_TLS_REQUEST_INVALID');
 const materials=value.materials;
 if(!object(materials)||Object.keys(materials).length!==materialKeys.length||Object.keys(materials).some(k=>!materialKeys.includes(k)))throw fail('MCP_TLS_REQUEST_INVALID');
 let total=0,jsonOutput=65536;for(const key of materialKeys){const content=materials[key];if(typeof content!=='string'||!content)throw fail('MCP_TLS_REQUEST_INVALID');const bytes=Buffer.byteLength(content,'utf8');if(bytes>maxFile)throw fail('MCP_TLS_REQUEST_INVALID');total+=bytes;jsonOutput+=Buffer.byteLength(JSON.stringify(content),'utf8');}
 if(total>maxTotal||jsonOutput>maxJsonOutput)throw fail('MCP_TLS_REQUEST_INVALID');
 if(typeof value.assertRegistryOwner!=='function')throw fail('MCP_TLS_OWNER_REJECTED');
 return {materials:Object.freeze({keyPem:materials.keyPem,certPem:materials.certPem,caPem:materials.caPem}),assertRegistryOwner:value.assertRegistryOwner};
}
function readOwner(value){
 if(value===undefined)throw fail('MCP_TLS_OWNER_REJECTED');
 if(!object(value)||Object.keys(value).some(k=>k!=='assertRegistryOwner'))throw fail('MCP_TLS_REQUEST_INVALID');
 if(typeof value.assertRegistryOwner!=='function')throw fail('MCP_TLS_OWNER_REJECTED');
 return value.assertRegistryOwner;
}
function reference(value){
 if(!object(value)||Object.keys(value).length!==refKeys.length||Object.keys(value).some(k=>!refKeys.includes(k))||value.version!==1||value.kind!=='registry-tls'||typeof value.id!=='string'||!uuid.test(value.id)||typeof value.sha256!=='string'||!hash.test(value.sha256))throw fail('MCP_TLS_REF_INVALID');
 return Object.freeze({version:1,kind:'registry-tls',id:value.id,sha256:value.sha256});
}
async function requireOwner(assertRegistryOwner){
 let result;try{result=await assertRegistryOwner();}catch(error){throw fail('MCP_TLS_OWNER_REJECTED',error);}
 if(result!==true)throw fail('MCP_TLS_OWNER_REJECTED');
}
function singlePem(value,kinds,code){
 const begins=[...value.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----/g)],ends=[...value.matchAll(/-----END ([A-Z0-9 ]+)-----/g)];
 if(begins.length!==1||ends.length!==1||begins[0][1]!==ends[0][1]||!kinds.includes(begins[0][1]))throw fail(code);
 const trimmed=value.trim();if(!trimmed.startsWith('-----BEGIN '+begins[0][1]+'-----')||!trimmed.endsWith('-----END '+ends[0][1]+'-----'))throw fail(code);
 if(kinds[0]!=='CERTIFICATE'&&/(?:Proc-Type:\s*4,\s*ENCRYPTED|DEK-Info:)/i.test(value))throw fail('MCP_TLS_KEY_INVALID');
 return begins[0][1];
}
function time(value,code){
 const ms=Date.parse(value);if(!Number.isFinite(ms))throw fail(code);return ms;
}
function checkWindow(label,from,to,now,policy){
 if(to<=from||now<from||now>=to||to-now<policy.minRemainingMs||to-from>policy.maxValidityMs)throw fail('MCP_TLS_POLICY_REJECTED',{label});
}
function validateMaterials(materials,policy){
 singlePem(materials.keyPem,['PRIVATE KEY','RSA PRIVATE KEY','EC PRIVATE KEY'],'MCP_TLS_KEY_INVALID');
 singlePem(materials.certPem,['CERTIFICATE'],'MCP_TLS_REQUEST_INVALID');
 singlePem(materials.caPem,['CERTIFICATE'],'MCP_TLS_REQUEST_INVALID');
 let key;try{key=createPrivateKey({key:materials.keyPem,format:'pem'});}catch{throw fail('MCP_TLS_KEY_INVALID');}
 const type=key.asymmetricKeyType;
 if(type==='rsa'){if(!(Number.isSafeInteger(key.asymmetricKeyDetails?.modulusLength)&&key.asymmetricKeyDetails.modulusLength>=2048))throw fail('MCP_TLS_KEY_INVALID');}
 else if(type==='ec'){if(!['prime256v1','secp384r1'].includes(key.asymmetricKeyDetails?.namedCurve))throw fail('MCP_TLS_KEY_INVALID');}
 else throw fail('MCP_TLS_KEY_INVALID');
 let leaf,ca;try{leaf=new X509Certificate(materials.certPem);ca=new X509Certificate(materials.caPem);}catch{throw fail('MCP_TLS_CERT_INVALID');}
 if(leaf.ca!==false||ca.ca!==true)throw fail('MCP_TLS_CERT_INVALID');
 let caSelf,leafIssued,leafVerified;
 try{caSelf=ca.checkIssued(ca)&&ca.verify(ca.publicKey);leafIssued=leaf.checkIssued(ca);leafVerified=leaf.verify(ca.publicKey);}catch{throw fail('MCP_TLS_CERT_INVALID');}
 if(!caSelf||!leafIssued||!leafVerified||!Array.isArray(leaf.keyUsage)||!leaf.keyUsage.includes(serverAuth))throw fail('MCP_TLS_CERT_INVALID');
 let ip;try{ip=leaf.checkIP('127.0.0.1');}catch{throw fail('MCP_TLS_CERT_INVALID');}
 if(ip!=='127.0.0.1')throw fail('MCP_TLS_CERT_INVALID');
 let keyDer,leafDer;try{keyDer=createPublicKey(key).export({type:'spki',format:'der'});leafDer=leaf.publicKey.export({type:'spki',format:'der'});}catch{throw fail('MCP_TLS_KEY_INVALID');}
 if(!keyDer.equals(leafDer))throw fail('MCP_TLS_KEY_INVALID');
 const now=Date.now(),caFrom=time(ca.validFrom,'MCP_TLS_CERT_INVALID'),caTo=time(ca.validTo,'MCP_TLS_CERT_INVALID'),leafFrom=time(leaf.validFrom,'MCP_TLS_CERT_INVALID'),leafTo=time(leaf.validTo,'MCP_TLS_CERT_INVALID');
 checkWindow('ca',caFrom,caTo,now,policy);checkWindow('leaf',leafFrom,leafTo,now,policy);
 return {keySha256:digest(materials.keyPem),certSha256:digest(materials.certPem),caSha256:digest(materials.caPem),leafSpkiSha256:digest(keyDer),caNotBefore:new Date(caFrom).toISOString(),caNotAfter:new Date(caTo).toISOString(),leafNotBefore:new Date(leafFrom).toISOString(),leafNotAfter:new Date(leafTo).toISOString()};
}
function identityOf(registry,sid,parsed){
 return Object.freeze({version:1,registryPath:registry.registryPath,registryDevice:registry.registryDevice,registryInode:registry.registryInode,ownerSid:sid,caSha256:parsed.caSha256,leafSha256:parsed.certSha256,leafSpkiSha256:parsed.leafSpkiSha256,caNotBefore:parsed.caNotBefore,caNotAfter:parsed.caNotAfter,leafNotBefore:parsed.leafNotBefore,leafNotAfter:parsed.leafNotAfter});
}
function samePhysical(a,b){return a.registryPath===b.registryPath&&a.registryDevice===b.registryDevice&&a.registryInode===b.registryInode;}
function sameStored(a,b){return a.keyPem===b.keyPem&&a.certPem===b.certPem&&a.caPem===b.caPem&&identityKeys.every(key=>a.identity[key]===b.identity[key]);}
function storedFiles(result){
 if(!object(result)||!Array.isArray(result.files)||typeof result.sid!=='string'||!sidPattern.test(result.sid))throw fail('MCP_TLS_CORRUPT');
 const files=new Map;for(const file of result.files){if(!object(file)||typeof file.name!=='string'||typeof file.content!=='string'||typeof file.sddl!=='string'||files.has(file.name))throw fail('MCP_TLS_CORRUPT');files.set(file.name,file.content);}
 if(files.size!==fileNames.length||fileNames.some(name=>!files.has(name)))throw fail('MCP_TLS_CORRUPT');
 return files;
}
function verifyStored(ref,result,policy,baseline,expectedSid){
 const files=storedFiles(result),recordRaw=files.get('record.json');
 if(digest(recordRaw)!==ref.sha256)throw fail('MCP_TLS_CORRUPT');
 let row;try{row=JSON.parse(recordRaw);}catch{throw fail('MCP_TLS_CORRUPT');}
 if(!object(row)||Object.keys(row).length!==recordKeys.length||Object.keys(row).some(k=>!recordKeys.includes(k))||row.version!==1||row.kind!=='registry-tls'||row.id!==ref.id)throw fail('MCP_TLS_CORRUPT');
 const identity=row.identity,materialsRow=row.materials;
 if(!object(identity)||Object.keys(identity).length!==identityKeys.length||Object.keys(identity).some(k=>!identityKeys.includes(k)))throw fail('MCP_TLS_CORRUPT');
 if(identity.version!==1||typeof identity.registryPath!=='string'||!identity.registryPath||typeof identity.registryDevice!=='string'||!/^\d+$/.test(identity.registryDevice)||typeof identity.registryInode!=='string'||!/^\d+$/.test(identity.registryInode)||typeof identity.ownerSid!=='string'||!sidPattern.test(identity.ownerSid))throw fail('MCP_TLS_CORRUPT');
 if(![identity.caSha256,identity.leafSha256,identity.leafSpkiSha256].every(v=>typeof v==='string'&&hash.test(v)))throw fail('MCP_TLS_CORRUPT');
 if(![identity.caNotBefore,identity.caNotAfter,identity.leafNotBefore,identity.leafNotAfter].every(v=>typeof v==='string'&&Number.isFinite(Date.parse(v))))throw fail('MCP_TLS_CORRUPT');
 if(!object(materialsRow)||Object.keys(materialsRow).length!==3||!['keySha256','certSha256','caSha256'].every(k=>typeof materialsRow[k]==='string'&&hash.test(materialsRow[k])))throw fail('MCP_TLS_CORRUPT');
 const keyPem=files.get('key.pem'),certPem=files.get('cert.pem'),caPem=files.get('ca.pem');
 if(digest(keyPem)!==materialsRow.keySha256||digest(certPem)!==materialsRow.certSha256||digest(caPem)!==materialsRow.caSha256||digest(certPem)!==identity.leafSha256||digest(caPem)!==identity.caSha256)throw fail('MCP_TLS_CORRUPT');
 if(identity.registryPath!==baseline.registryPath||identity.registryDevice!==baseline.registryDevice||identity.registryInode!==baseline.registryInode||identity.ownerSid!==result.sid||expectedSid!==undefined&&identity.ownerSid!==expectedSid)throw fail('MCP_TLS_REGISTRY_MISMATCH');
 const parsed=validateMaterials({keyPem,certPem,caPem},policy);
 if(identity.leafSpkiSha256!==parsed.leafSpkiSha256||identity.caNotBefore!==parsed.caNotBefore||identity.caNotAfter!==parsed.caNotAfter||identity.leafNotBefore!==parsed.leafNotBefore||identity.leafNotAfter!==parsed.leafNotAfter)throw fail('MCP_TLS_CORRUPT');
 return {identity:Object.freeze({version:1,registryPath:identity.registryPath,registryDevice:identity.registryDevice,registryInode:identity.registryInode,ownerSid:identity.ownerSid,caSha256:identity.caSha256,leafSha256:identity.leafSha256,leafSpkiSha256:identity.leafSpkiSha256,caNotBefore:identity.caNotBefore,caNotAfter:identity.caNotAfter,leafNotBefore:identity.leafNotBefore,leafNotAfter:identity.leafNotAfter}),keyPem,certPem,caPem};
}
export function resolveTlsPaths(privateRoot,id){
 const directory=path.join(privateRoot,id);
 return {privateRoot,directory,caPath:path.join(directory,'ca.pem'),certPath:path.join(directory,'cert.pem')};
}

export function createRegistryTlsNamespace({directory,privateRoot,windowsAcl,tlsVerification}){
 const policy=parseTlsVerification(tlsVerification);
 if(policy&&process.platform!=='win32')throw fail('MCP_TLS_PLATFORM_UNSUPPORTED');
 function configured(){
  if(!policy)throw fail('MCP_TLS_POLICY_REQUIRED');
  if(process.platform!=='win32')throw fail('MCP_TLS_PLATFORM_UNSUPPORTED');
  return policy;
 }
 function physicalRegistry(){
  try{
   const registryPath=fs.realpathSync.native?fs.realpathSync.native(directory):fs.realpathSync(directory),stat=fs.statSync(registryPath,{bigint:true});
   if(!stat.isDirectory()||stat.dev===0n||stat.ino===0n)throw fail('MCP_TLS_REGISTRY_MISMATCH');
   return {registryPath,registryDevice:stat.dev.toString(),registryInode:stat.ino.toString()};
  }catch(error){if(error?.code==='MCP_TLS_REGISTRY_MISMATCH')throw error;throw fail('MCP_TLS_REGISTRY_MISMATCH',{code:error?.code});}
 }
 function aclIdentity(){
  const result=windowsAcl({operation:'identity',root:privateRoot});
  if(!object(result)||typeof result.sid!=='string'||!sidPattern.test(result.sid))throw fail('MCP_TLS_REGISTRY_MISMATCH');
  return result.sid;
 }
 function opensslVerify(caPath,certPath){
  let bytes;try{bytes=fs.readFileSync(policy.opensslPath);}catch(error){throw fail('MCP_TLS_OPENSSL_UNTRUSTED',{code:error?.code});}
  if(digest(bytes)!==policy.opensslSha256)throw fail('MCP_TLS_OPENSSL_UNTRUSTED');
  let output;try{output=execFileSync(policy.opensslPath,['verify','-no-CAfile','-no-CApath','-no-CAstore','-trusted',caPath,'-purpose','sslserver','-verify_ip','127.0.0.1','-verify_depth','1','-x509_strict','-check_ss_sig',certPath],{encoding:'utf8',timeout:opensslTimeout,windowsHide:true,maxBuffer:65536,stdio:['ignore','pipe','pipe']});}
  catch(error){throw fail('MCP_TLS_VERIFY_FAILED',{code:error?.code,status:error?.status,signal:error?.signal});}
  if(typeof output!=='string'||!/(^|\n)[^\n]*: OK\s*$/.test(output))throw fail('MCP_TLS_VERIFY_FAILED');
 }
 async function provision(args){
  const activePolicy=configured(),{materials,assertRegistryOwner}=provisionArguments(args),baseline=physicalRegistry();
  await requireOwner(assertRegistryOwner);
  if(!samePhysical(baseline,physicalRegistry()))throw fail('MCP_TLS_REGISTRY_MISMATCH');
  const parsed=validateMaterials(materials,activePolicy),sid=aclIdentity(),id=randomUUID(),identity=identityOf(baseline,sid,parsed),record=JSON.stringify({version:1,kind:'registry-tls',id,identity,materials:{keySha256:parsed.keySha256,certSha256:parsed.certSha256,caSha256:parsed.caSha256}}),ref=Object.freeze({version:1,kind:'registry-tls',id,sha256:digest(record)});
  windowsAcl({operation:'create',root:privateRoot,id,files:[{name:'record.json',content:record},{name:'key.pem',content:materials.keyPem},{name:'cert.pem',content:materials.certPem},{name:'ca.pem',content:materials.caPem}]});
  const initial=windowsAcl({operation:'read',root:privateRoot,id,names:fileNames,exact:true}),initialStored=verifyStored(ref,initial,activePolicy,baseline,sid);
  if(initialStored.keyPem!==materials.keyPem||initialStored.certPem!==materials.certPem||initialStored.caPem!==materials.caPem)throw fail('MCP_TLS_CORRUPT');
  if(!samePhysical(baseline,physicalRegistry()))throw fail('MCP_TLS_REGISTRY_MISMATCH');
  await requireOwner(assertRegistryOwner);
  if(!samePhysical(baseline,physicalRegistry()))throw fail('MCP_TLS_REGISTRY_MISMATCH');
  const before=windowsAcl({operation:'read',root:privateRoot,id,names:fileNames,exact:true}),beforeStored=verifyStored(ref,before,activePolicy,baseline,sid);
  if(!sameStored(initialStored,beforeStored))throw fail('MCP_TLS_CORRUPT');
  const {caPath,certPath}=resolveTlsPaths(privateRoot,id);
  opensslVerify(caPath,certPath);
  const after=windowsAcl({operation:'read',root:privateRoot,id,names:fileNames,exact:true}),afterStored=verifyStored(ref,after,activePolicy,baseline,sid);
  if(!sameStored(beforeStored,afterStored)||afterStored.keyPem!==materials.keyPem||afterStored.certPem!==materials.certPem||afterStored.caPem!==materials.caPem)throw fail('MCP_TLS_CORRUPT');
  if(!samePhysical(baseline,physicalRegistry()))throw fail('MCP_TLS_REGISTRY_MISMATCH');
  return ref;
 }
 async function read(ref,options,trust){
  const activePolicy=configured(),currentRef=reference(ref),assertRegistryOwner=readOwner(options),baseline=physicalRegistry();
  await requireOwner(assertRegistryOwner);
  if(!samePhysical(baseline,physicalRegistry()))throw fail('MCP_TLS_REGISTRY_MISMATCH');
  const initial=windowsAcl({operation:'read',root:privateRoot,id:currentRef.id,names:fileNames,exact:true}),initialStored=verifyStored(currentRef,initial,activePolicy,baseline);
  if(!samePhysical(baseline,physicalRegistry()))throw fail('MCP_TLS_REGISTRY_MISMATCH');
  await requireOwner(assertRegistryOwner);
  if(!samePhysical(baseline,physicalRegistry()))throw fail('MCP_TLS_REGISTRY_MISMATCH');
  const before=windowsAcl({operation:'read',root:privateRoot,id:currentRef.id,names:fileNames,exact:true}),beforeStored=verifyStored(currentRef,before,activePolicy,baseline);
  if(!sameStored(initialStored,beforeStored))throw fail('MCP_TLS_CORRUPT');
  const {caPath,certPath}=resolveTlsPaths(privateRoot,currentRef.id);
  opensslVerify(caPath,certPath);
  const after=windowsAcl({operation:'read',root:privateRoot,id:currentRef.id,names:fileNames,exact:true}),afterStored=verifyStored(currentRef,after,activePolicy,baseline);
  if(!sameStored(beforeStored,afterStored))throw fail('MCP_TLS_CORRUPT');
  if(!samePhysical(baseline,physicalRegistry()))throw fail('MCP_TLS_REGISTRY_MISMATCH');
  return trust?Object.freeze({caPath,caSha256:afterStored.identity.caSha256,leafSpkiSha256:afterStored.identity.leafSpkiSha256,identity:afterStored.identity}):Object.freeze({keyPem:afterStored.keyPem,certPem:afterStored.certPem,caPem:afterStored.caPem,identity:afterStored.identity});
 }
 return Object.freeze({
  provision,
  readServer(ref,options){return read(ref,options,false);},
  readTrust(ref,options){return read(ref,options,true);},
 });
}

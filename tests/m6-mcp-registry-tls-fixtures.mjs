import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {createNativeMcpPrivateStore} from '../stage/terminal-chat/native-mcp-private-config.mjs';

export const opensslPath='C:/Program Files/Git/usr/bin/openssl.exe';
export const opensslSha256='063e62dcc027fc5dbb1343de631f02a9291f8b1df0b4e37012e49a03d525aad4';
export const tlsVerification=Object.freeze({opensslPath,opensslSha256,minRemainingMs:60000,maxValidityMs:172800000});
export const artifacts=path.resolve('artifacts/m6-ds-tls-store');
const shortRoot=path.join(process.cwd(),'.m6tls');
export const runRoot=process.env.M6_TLS_SHORT_ROOT==='1'?path.join(shortRoot,randomUUID().slice(0,8)):path.join(artifacts,'run-'+process.pid+'-'+Date.now());
export const sha256=v=>createHash('sha256').update(v).digest('hex');
export function ensureRunRoot(){fs.mkdirSync(runRoot,{recursive:true});return runRoot;}
export function cleanupRunRoot(){
 const target=path.resolve(runRoot),name=path.basename(target),bases=[path.resolve(artifacts),path.resolve(shortRoot)];
 const allowed=bases.some(base=>{const rel=path.relative(base,target);return rel&&!rel.startsWith('..')&&!path.isAbsolute(rel);});
 if(!allowed||!(name.startsWith('run-')||/^[0-9a-f]{8}$/.test(name)))throw Error('Unsafe fixture cleanup target');
 fs.rmSync(target,{recursive:true,force:true});
}
export function writeEvidence(name,value){
 fs.mkdirSync(artifacts,{recursive:true});const file=path.join(artifacts,name);
 fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n','utf8');return file;
}
function openssl(args){return execFileSync(opensslPath,args,{encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:1048576});}
function fmtDate(ms){return new Date(ms).toISOString().slice(0,19).replace(/[-:T]/g,'')+'Z';}
function checked(proof){return proof&&proof.protected===true&&proof.rules.length===1&&proof.rules[0].sid===proof.owner&&proof.rules[0].inherited===false&&proof.rules[0].type==='Allow';}
const keyRoots=new Map;
function keyRootError(cause){return Object.assign(Error('M6_TLS_KEY_ROOT_UNPROTECTED'),{code:'M6_TLS_KEY_ROOT_UNPROTECTED',...(cause?{cause}:{})});}
function requireProtectedKeyRoot(root){
 const resolved=path.resolve(root);
 let stat;try{stat=fs.lstatSync(resolved);}catch(error){throw keyRootError({code:error?.code});}
 if(!stat.isDirectory()||stat.isSymbolicLink())throw keyRootError();
 let proof;try{proof=aclProof(resolved);}catch(error){throw keyRootError({code:error?.code});}
 if(!checked(proof))throw keyRootError();
 return resolved;
}
export function keyRootFor(base){
 const key=path.resolve(base);
 if(keyRoots.has(key))return keyRoots.get(key);
 let root=key,proof;try{proof=aclProof(root);}catch{}
 if(!checked(proof))root=path.join(key,'pki');
 requireProtectedKeyRoot(root);keyRoots.set(key,root);return root;
}
function caConfig(dir,keyPath,certPath){
 const f=p=>p.replaceAll('\\','/');
 return `[ ca ]
default_ca = CA_default
[ CA_default ]
dir = ${f(dir)}
database = $dir/index.txt
new_certs_dir = $dir/newcerts
certificate = ${f(certPath)}
private_key = ${f(keyPath)}
serial = $dir/serial
default_md = sha256
default_days = 2
policy = policy_loose
x509_extensions = ca_ext
copy_extensions = copy
unique_subject = no
[ policy_loose ]
commonName = optional
[ ca_ext ]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always
[ nonca_ext ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
`;
}
export function makeCa(base,{name='ca',start=Date.now()-60000,end=Date.now()+86400000,ca=true}={}){
 const keyRoot=keyRootFor(base);requireProtectedKeyRoot(keyRoot);
 const id=name+'-'+randomUUID(),work=path.join(keyRoot,'work-ca-'+id);
 fs.mkdirSync(path.join(work,'newcerts'),{recursive:true});fs.writeFileSync(path.join(work,'index.txt'),'');fs.writeFileSync(path.join(work,'serial'),'1000\n');
 const keyPath=path.join(keyRoot,'ca-key-'+id+'.pem'),certPath=path.join(keyRoot,'ca-'+id+'.pem'),csrPath=path.join(work,'ca.csr'),config=path.join(work,'ca.cnf');
 fs.writeFileSync(config,caConfig(work,keyPath,certPath),'utf8');
 requireProtectedKeyRoot(keyRoot);
 openssl(['req','-new','-newkey','rsa:2048','-nodes','-keyout',keyPath,'-out',csrPath,'-subj','/CN=M6 Test CA']);
 openssl(['ca','-batch','-selfsign','-config',config,'-keyfile',keyPath,'-in',csrPath,'-out',certPath,'-startdate',fmtDate(start),'-enddate',fmtDate(end),'-extfile',config,'-extensions',ca?'ca_ext':'nonca_ext','-notext']);
 return Object.freeze({dir:work,config,keyPath,certPath,keyRoot,keyPem:fs.readFileSync(keyPath,'utf8'),certPem:fs.readFileSync(certPath,'utf8'),start,end});
}
export function makeLeaf(ca,base,{name='leaf',start=Date.now()-60000,end=Date.now()+86400000,san='IP:127.0.0.1',eku='serverAuth',cn='127.0.0.1',keyType='rsa',curve='P-256',keyPath:providedKey}={}){
 const keyRoot=keyRootFor(base);if(ca.keyRoot!==keyRoot)throw Object.assign(Error('M6_TLS_KEY_ROOT_MISMATCH'),{code:'M6_TLS_KEY_ROOT_MISMATCH'});requireProtectedKeyRoot(keyRoot);
 const id=name+'-'+randomUUID(),work=path.join(keyRoot,'work-leaf-'+id);fs.mkdirSync(work,{recursive:true});
 const keyPath=providedKey??path.join(keyRoot,'leaf-key-'+id+'.pem'),certPath=path.join(keyRoot,'leaf-'+id+'.pem'),csrPath=path.join(work,'leaf.csr');
 if(providedKey&&!path.resolve(providedKey).startsWith(path.resolve(keyRoot)+path.sep))throw Object.assign(Error('M6_TLS_KEY_ROOT_UNPROTECTED'),{code:'M6_TLS_KEY_ROOT_UNPROTECTED'});
 requireProtectedKeyRoot(keyRoot);
 if(providedKey)openssl(['req','-new','-key',keyPath,'-out',csrPath,'-subj','/CN='+cn]);
 else if(keyType==='ec')openssl(['req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:'+curve,'-nodes','-keyout',keyPath,'-out',csrPath,'-subj','/CN='+cn]);
 else openssl(['req','-new','-newkey','rsa:2048','-nodes','-keyout',keyPath,'-out',csrPath,'-subj','/CN='+cn]);
 const lines=['[ leaf_ext ]','basicConstraints = critical,CA:FALSE','keyUsage = critical,digitalSignature,keyEncipherment'];
 if(eku)lines.push('extendedKeyUsage = '+eku);if(san)lines.push('subjectAltName = '+san);
 const ext=path.join(work,'leaf-ext.cnf');fs.writeFileSync(ext,lines.join('\n')+'\n','utf8');
 openssl(['ca','-batch','-config',ca.config,'-in',csrPath,'-out',certPath,'-startdate',fmtDate(start),'-enddate',fmtDate(end),'-extfile',ext,'-extensions','leaf_ext','-notext']);
 return Object.freeze({dir:work,keyPath,certPath,keyRoot,keyPem:fs.readFileSync(keyPath,'utf8'),certPem:fs.readFileSync(certPath,'utf8'),start,end});
}
export function makeKey(base,name,args){
 const keyRoot=keyRootFor(base);requireProtectedKeyRoot(keyRoot);
 const file=path.join(keyRoot,name+'-'+randomUUID()+'.pem');openssl([...args,'-out',file]);return file;
}
export function makeMaterials(ca,leaf){return {keyPem:leaf.keyPem,certPem:leaf.certPem,caPem:ca.certPem};}
export async function makeStore({name='tls',tls=true}={}){
 const base=path.join(ensureRunRoot(),name+'-'+randomUUID());fs.mkdirSync(base,{recursive:true});
 const registry=path.join(base,'registry'),privateRoot=path.join(base,'private'),keyRoot=path.join(base,'pki');fs.mkdirSync(registry);
 const store=await createNativeMcpPrivateStore({directory:registry,privateRoot,...tls?{tlsVerification}:{}});
 await createNativeMcpPrivateStore({directory:registry,privateRoot:keyRoot});assertAcl(keyRoot);
 keyRoots.set(path.resolve(base),path.resolve(keyRoot));
 return {base,registry,privateRoot,keyRoot,store};
}
const aclScript="$a=Get-Acl -LiteralPath $env:M6_ACL_FILE; @{owner=$a.GetOwner([System.Security.Principal.SecurityIdentifier]).Value;protected=$a.AreAccessRulesProtected;rules=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | ForEach-Object { @{sid=$_.IdentityReference.Value;inherited=$_.IsInherited;rights=[int]$_.FileSystemRights;type=$_.AccessControlType.ToString()} })} | ConvertTo-Json -Depth 5 -Compress";
export function aclProof(target){
 return JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',aclScript],{env:{...process.env,M6_ACL_FILE:target},encoding:'utf8',timeout:15000,windowsHide:true,stdio:['ignore','pipe','pipe']}));
}
export function assertAcl(target){
 const proof=aclProof(target);assert.equal(proof.protected,true);assert.equal(proof.rules.length,1);assert.equal(proof.rules[0].sid,proof.owner);assert.equal(proof.rules[0].inherited,false);assert.equal(proof.rules[0].type,'Allow');return proof;
}

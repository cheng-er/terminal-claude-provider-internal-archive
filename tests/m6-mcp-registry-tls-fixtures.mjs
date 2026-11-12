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
export const runRoot=path.join(artifacts,'run-'+process.pid+'-'+Date.now());
export const sha256=v=>createHash('sha256').update(v).digest('hex');
export function ensureRunRoot(){fs.mkdirSync(runRoot,{recursive:true});return runRoot;}
export function cleanupRunRoot(){
 const rel=path.relative(artifacts,runRoot);
 if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||!path.basename(runRoot).startsWith('run-'))throw Error('Unsafe fixture cleanup target');
 fs.rmSync(runRoot,{recursive:true,force:true});
}
export function writeEvidence(name,value){
 fs.mkdirSync(artifacts,{recursive:true});const file=path.join(artifacts,name);
 fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n','utf8');return file;
}
function openssl(args){return execFileSync(opensslPath,args,{encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:1048576});}
function fmtDate(ms){return new Date(ms).toISOString().slice(0,19).replace(/[-:T]/g,'')+'Z';}
function caConfig(dir){
 const d=dir.replaceAll('\\','/');
 return `[ ca ]
default_ca = CA_default
[ CA_default ]
dir = ${d}
database = $dir/index.txt
new_certs_dir = $dir/newcerts
certificate = $dir/ca.pem
private_key = $dir/ca-key.pem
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
 const dir=path.join(base,'pki',name+'-'+randomUUID());fs.mkdirSync(path.join(dir,'newcerts'),{recursive:true});
 fs.writeFileSync(path.join(dir,'index.txt'),'');fs.writeFileSync(path.join(dir,'serial'),'1000\n');
 const config=path.join(dir,'ca.cnf');fs.writeFileSync(config,caConfig(dir),'utf8');
 const keyPath=path.join(dir,'ca-key.pem'),csrPath=path.join(dir,'ca.csr'),certPath=path.join(dir,'ca.pem');
 openssl(['req','-new','-newkey','rsa:2048','-nodes','-keyout',keyPath,'-out',csrPath,'-subj','/CN=M6 Test CA']);
 openssl(['ca','-batch','-selfsign','-config',config,'-keyfile',keyPath,'-in',csrPath,'-out',certPath,'-startdate',fmtDate(start),'-enddate',fmtDate(end),'-extfile',config,'-extensions',ca?'ca_ext':'nonca_ext','-notext']);
 return Object.freeze({dir,config,keyPath,certPath,keyPem:fs.readFileSync(keyPath,'utf8'),certPem:fs.readFileSync(certPath,'utf8'),start,end});
}
export function makeLeaf(ca,base,{name='leaf',start=Date.now()-60000,end=Date.now()+86400000,san='IP:127.0.0.1',eku='serverAuth',cn='127.0.0.1',keyType='rsa',curve='P-256',keyPath:providedKey}={}){
 const dir=path.join(base,'pki',name+'-'+randomUUID());fs.mkdirSync(dir,{recursive:true});
 const keyPath=providedKey??path.join(dir,'leaf-key.pem'),csrPath=path.join(dir,'leaf.csr'),certPath=path.join(dir,'leaf.pem');
 if(providedKey)openssl(['req','-new','-key',keyPath,'-out',csrPath,'-subj','/CN='+cn]);
 else if(keyType==='ec')openssl(['req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:'+curve,'-nodes','-keyout',keyPath,'-out',csrPath,'-subj','/CN='+cn]);
 else openssl(['req','-new','-newkey','rsa:2048','-nodes','-keyout',keyPath,'-out',csrPath,'-subj','/CN='+cn]);
 const lines=['[ leaf_ext ]','basicConstraints = critical,CA:FALSE','keyUsage = critical,digitalSignature,keyEncipherment'];
 if(eku)lines.push('extendedKeyUsage = '+eku);if(san)lines.push('subjectAltName = '+san);
 const ext=path.join(dir,'leaf-ext.cnf');fs.writeFileSync(ext,lines.join('\n')+'\n','utf8');
 openssl(['ca','-batch','-config',ca.config,'-in',csrPath,'-out',certPath,'-startdate',fmtDate(start),'-enddate',fmtDate(end),'-extfile',ext,'-extensions','leaf_ext','-notext']);
 return Object.freeze({dir,keyPath,certPath,keyPem:fs.readFileSync(keyPath,'utf8'),certPem:fs.readFileSync(certPath,'utf8'),start,end});
}
export function makeKey(dir,name,args){
 fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,name);openssl([...args,'-out',file]);return file;
}
export function makeMaterials(ca,leaf){return {keyPem:leaf.keyPem,certPem:leaf.certPem,caPem:ca.certPem};}
export async function makeStore({name='tls',tls=true}={}){
 const base=path.join(ensureRunRoot(),name+'-'+randomUUID());fs.mkdirSync(base,{recursive:true});
 const registry=path.join(base,'registry'),privateRoot=path.join(base,'private');fs.mkdirSync(registry);
 const store=await createNativeMcpPrivateStore({directory:registry,privateRoot,...tls?{tlsVerification}:{}});
 return {base,registry,privateRoot,store};
}
const aclScript="$a=Get-Acl -LiteralPath $env:M6_ACL_FILE; @{owner=$a.GetOwner([System.Security.Principal.SecurityIdentifier]).Value;protected=$a.AreAccessRulesProtected;rules=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | ForEach-Object { @{sid=$_.IdentityReference.Value;inherited=$_.IsInherited;rights=[int]$_.FileSystemRights;type=$_.AccessControlType.ToString()} })} | ConvertTo-Json -Depth 5 -Compress";
export function aclProof(target){
 return JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',aclScript],{env:{...process.env,M6_ACL_FILE:target},encoding:'utf8',timeout:15000,windowsHide:true,stdio:['ignore','pipe','pipe']}));
}
export function assertAcl(target){
 const proof=aclProof(target);assert.equal(proof.protected,true);assert.equal(proof.rules.length,1);assert.equal(proof.rules[0].sid,proof.owner);assert.equal(proof.rules[0].inherited,false);assert.equal(proof.rules[0].type,'Allow');return proof;
}

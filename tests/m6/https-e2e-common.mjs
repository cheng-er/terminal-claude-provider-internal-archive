// Test-only helpers for the isolated M6 HTTPS runtime. Never imported by stage/.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID,X509Certificate} from 'node:crypto';

export const repoRoot=path.resolve(import.meta.dirname,'../..');
export const opensslPath='C:/Program Files/Git/usr/bin/openssl.exe';
export const opensslSha256='063e62dcc027fc5dbb1343de631f02a9291f8b1df0b4e37012e49a03d525aad4';
export const tlsVerification=Object.freeze({opensslPath,opensslSha256,minRemainingMs:60000,maxValidityMs:172800000});
export const bannedPorts=Object.freeze([16868,18468,19660,19468,19662]);
export const sha256=value=>createHash('sha256').update(value).digest('hex');

export function readJson(file){
 try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}
}
export function readRequiredJson(file){const value=readJson(file);if(!value)throw Error('Missing '+file);return value;}
export function writeJson(file,value){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const temp=file+'.'+randomUUID()+'.tmp';
 fs.writeFileSync(temp,JSON.stringify(value,null,2)+'\n','utf8');
 fs.renameSync(temp,file);
}
export function readRun(root){
 if(typeof root!=='string'||!path.isAbsolute(root))throw Error('M6_HTTPS_ROOT must be absolute');
 const run=readRequiredJson(path.join(root,'run.json'));
 if(run.root!==root)throw Error('run.json root mismatch');
 return run;
}
export function runtimeFor(root){
 const run=readRun(root),registry=path.join(root,'registry');
 const runtime=readRequiredJson(path.join(registry,'terminal-chat-runtime.json'));
 if(runtime.registry!==registry)throw Error('runtime registry mismatch');
 return {run,registry,fake:path.join(root,'fake'),runtime};
}
export function fileSha256(file){return sha256(fs.readFileSync(file));}

const powershell=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
function powershellJson(script,input){
 const encoded=Buffer.from(script,'utf16le').toString('base64');
 const output=execFileSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{input:JSON.stringify(input),encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:1048576,stdio:['pipe','pipe','pipe']});
 return JSON.parse(output);
}
const aclSetup=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$v=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$s=[Security.AccessControl.DirectorySecurity]::new()
$s.SetOwner($sid)
$s.SetAccessRuleProtection($true,$false)
$s.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
[IO.Directory]::SetAccessControl($v.path,$s)
@{ok=$true}|ConvertTo-Json -Compress
`;
const aclCheck=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$v=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$p=[IO.Path]::GetFullPath($v.path)
if(![IO.Directory]::Exists($p)){throw 'M6_HTTPS_ACL_MISSING'}
if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'M6_HTTPS_ACL_REPARSE'}
$a=[IO.Directory]::GetAccessControl($p)
$rules=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
$owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value
$rights=0;$inherited=$false;$allow=$false
if($rules.Count -eq 1){$rights=[int]$rules[0].FileSystemRights;$inherited=[bool]$rules[0].IsInherited;$allow=$rules[0].AccessControlType -eq 'Allow'}
$ok=$a.AreAccessRulesProtected -and $rules.Count -eq 1 -and $owner -eq $sid.Value -and -not $inherited -and $allow -and $rights -eq [int][Security.AccessControl.FileSystemRights]::FullControl -and $rules[0].IdentityReference.Value -eq $sid.Value
@{ok=[bool]$ok;owner=$owner;sid=$sid.Value;protected=[bool]$a.AreAccessRulesProtected;ruleCount=$rules.Count;inherited=$inherited;allow=$allow;rights=$rights}|ConvertTo-Json -Compress
`;
function rejectReparseAncestors(target){
 let at=path.resolve(target);
 while(at){
  try{if(fs.lstatSync(at).isSymbolicLink())throw Error('M6_HTTPS_ACL_REPARSE: '+at);}catch(error){if(error.code!=='ENOENT')throw error;}
  const next=path.dirname(at);if(next===at)break;at=next;
 }
}
export function ensureProtectedRoot(dir){
 const target=path.resolve(dir);rejectReparseAncestors(target);fs.mkdirSync(target,{recursive:true});
 powershellJson(aclSetup,{path:target});
 return assertProtectedRoot(target);
}
const fullControlRights=2032127;
export function assertProtectedRoot(dir){
 const target=path.resolve(dir);rejectReparseAncestors(target);
 const proof=powershellJson(aclCheck,{path:target});
 if(proof.ok!==true||proof.owner!==proof.sid||proof.protected!==true||proof.ruleCount!==1||proof.inherited!==false||proof.allow!==true||proof.rights!==fullControlRights)throw Error('M6_HTTPS_ACL_UNPROTECTED');
 return proof;
}
export function openssl(args){
 const digest=fileSha256(opensslPath);
 if(digest!==opensslSha256)throw Error('M6_HTTPS_OPENSSL_UNTRUSTED');
 return execFileSync(opensslPath,args,{encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','pipe'],maxBuffer:1048576});
}
function rm(file){try{fs.unlinkSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}}
function spkiSha256(certPem){return sha256(new X509Certificate(certPem).publicKey.export({type:'spki',format:'der'}));}
function certificateWindow(certPem){const cert=new X509Certificate(certPem);return {notBefore:new Date(cert.validFrom).toISOString(),notAfter:new Date(cert.validTo).toISOString()};}

// Generates the one-day CA/leaf pair inside an already protected root and removes
// every private-key source file before returning. The CA key is unlinked as soon
// as the leaf certificate is signed.
export function generateRuntimeMaterials(pkiDir){
 const dir=path.resolve(pkiDir);ensureProtectedRoot(dir);
 const id=randomUUID(),caKey=path.join(dir,'ca-'+id+'.key'),caPemFile=path.join(dir,'ca-'+id+'.pem'),leafKey=path.join(dir,'leaf-'+id+'.key'),leafCsr=path.join(dir,'leaf-'+id+'.csr'),leafPemFile=path.join(dir,'leaf-'+id+'.pem'),leafExt=path.join(dir,'leaf-'+id+'.ext');
 try{
  assertProtectedRoot(dir);
  openssl(['req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=M6-DS3B2-CA-'+id,'-keyout',caKey,'-out',caPemFile,'-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign','-addext','subjectKeyIdentifier=hash']);
  assertProtectedRoot(dir);
  openssl(['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=127.0.0.1','-keyout',leafKey,'-out',leafCsr]);
  fs.writeFileSync(leafExt,['[server]','basicConstraints=critical,CA:FALSE','keyUsage=critical,digitalSignature,keyEncipherment','extendedKeyUsage=serverAuth','subjectAltName=IP:127.0.0.1','subjectKeyIdentifier=hash','authorityKeyIdentifier=keyid,issuer'].join('\n')+'\n','utf8');
  assertProtectedRoot(dir);
  openssl(['x509','-req','-in',leafCsr,'-CA',caPemFile,'-CAkey',caKey,'-set_serial','0x'+id.replaceAll('-',''),'-days','1','-extfile',leafExt,'-extensions','server','-out',leafPemFile]);
  const caPem=fs.readFileSync(caPemFile,'utf8'),keyPem=fs.readFileSync(leafKey,'utf8'),certPem=fs.readFileSync(leafPemFile,'utf8');
  rm(caKey);
  return {materials:{keyPem,certPem,caPem},caSha256:sha256(caPem),leafSha256:sha256(certPem),leafSpkiSha256:spkiSha256(certPem),caWindow:certificateWindow(caPem),leafWindow:certificateWindow(certPem)};
 }finally{
  for(const file of [caKey,caPemFile,leafKey,leafCsr,leafPemFile,leafExt])rm(file);
 }
}
// Used only for the negative TLS case. Returns the public CA certificate and
// destroys its private key immediately.
export function generateUnrelatedCa(pkiDir){
 const dir=path.resolve(pkiDir);ensureProtectedRoot(dir);
 const id=randomUUID(),key=path.join(dir,'wrong-ca-'+id+'.key'),cert=path.join(dir,'wrong-ca-'+id+'.pem');
 try{
  assertProtectedRoot(dir);
  openssl(['req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=M6-DS3B2-WRONG-CA-'+id,'-keyout',key,'-out',cert,'-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign','-addext','subjectKeyIdentifier=hash']);
  const caPem=fs.readFileSync(cert,'utf8');
  rm(key);
  return {caPem,caSha256:sha256(caPem)};
 }finally{
  rm(key);rm(cert);
 }
}
export function writeRuntimeFile(registry,runtime){
 const file=path.join(registry,'terminal-chat-runtime.json');
 writeJson(file,runtime);
 return file;
}
export function caPathFor(runtime,ref){return path.join(runtime.nativeMcpPrivateRoot,ref.id,'ca.pem');}
export function assertWithin(root,target,label){
 const base=path.resolve(root),value=path.resolve(target),rel=path.relative(base,value);
 if(!rel||rel.startsWith('..')||path.isAbsolute(rel))throw Error('Unsafe '+label+' path: '+value);
 return value;
}

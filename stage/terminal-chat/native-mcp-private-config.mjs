// One Windows owner/ACL store for formal-open snapshots and independent local
// run configurations. Only trusted bridge/coordinator code may call this API.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {withNativeRunLease,assertNativeRunLease,assertNativeRunChangeAllowed,validGeneration,nativeMcpUpstream} from './native-run-guard.mjs';
import {runChangeLease} from './recovery-access.mjs';
import {createRegistryTlsNamespace} from './native-mcp-registry-tls.mjs';
import {parseHttpsOrigin,parseLocalHttpsUrl,parseRegistryTlsRef,sameTlsRef,parseTlsIdentity,parseTlsVerification,assertTlsIdentityCurrent,physicalRegistry,verifyLaunchProgram} from './native-mcp-launch-trust.mjs';

const fail=code=>Object.assign(Error(code),{code});
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const digest=v=>createHash('sha256').update(v).digest('hex');
const identityKeys=['agentId','sessionId','runId','epoch','generation'];
function ownerCopy(value,run){
 const keys=run?identityKeys:['agentId','sessionId','generation'];
 if(!object(value)||Object.keys(value).some(k=>!keys.includes(k))||!['agentId','sessionId'].every(k=>typeof value[k]==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value[k]))||!/^terminal-[a-zA-Z0-9-]+$/.test(value.sessionId)||!validGeneration(value.generation)||run&&(!/^[a-zA-Z0-9_-]{1,128}$/.test(value.runId??'')||!Number.isSafeInteger(value.epoch)||value.epoch<0))throw fail('MCP_PRIVATE_OWNER_MISMATCH');
 return Object.freeze(Object.fromEntries(keys.map(k=>[k,value[k]])));
}
function sameOwner(a,b){return object(a)&&Object.keys(b).length===Object.keys(a).length&&Object.keys(b).every(k=>a[k]===b[k]);}
function reference(value,kind){
 if(!object(value)||Object.keys(value).length!==4||Object.keys(value).some(k=>!['version','kind','id','generation'].includes(k))||value.version!==1||value.kind!==kind||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.id??'')||!validGeneration(value.generation))throw fail('MCP_PRIVATE_REF_INVALID');
 return Object.freeze({...value});
}

// No paths or secrets are interpolated into PowerShell code/argv. Structured
// input travels on stdin; stdout is consumed privately, never copied to logs.
const aclScript=String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$v=[Console]::In.ReadToEnd() | ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
function CheckPath([string]$p){
 $at=$p
 while($at){
  if([IO.File]::Exists($at) -or [IO.Directory]::Exists($at)){
   if(([IO.File]::GetAttributes($at) -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'MCP_PRIVATE_PATH_INVALID'}
  }
  $next=[IO.Path]::GetDirectoryName($at);if($next -eq $at){break};$at=$next
 }
}
function Security([bool]$directory){
 if($directory){$s=[Security.AccessControl.DirectorySecurity]::new();$inherit=[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'}
 else{$s=[Security.AccessControl.FileSecurity]::new();$inherit=[Security.AccessControl.InheritanceFlags]::None}
 $s.SetOwner($sid);$s.SetAccessRuleProtection($true,$false)
 $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,$inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
 $s.AddAccessRule($rule);return $s
}
function Verify([string]$p,[bool]$directory){
 CheckPath $p
 if($directory){$s=[IO.Directory]::GetAccessControl($p)}else{$s=[IO.File]::GetAccessControl($p)}
 $rules=@($s.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 if($s.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$s.AreAccessRulesProtected -or $rules.Count -ne 1){throw 'MCP_PRIVATE_ACL_FAILED'}
 $r=$rules[0]
 if($r.IdentityReference.Value -ne $sid.Value -or $r.IsInherited -or $r.AccessControlType -ne 'Allow' -or [int]$r.FileSystemRights -ne [int][Security.AccessControl.FileSystemRights]::FullControl){throw 'MCP_PRIVATE_ACL_FAILED'}
 $sddl=$s.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::All)
 return $sddl
}
CheckPath $v.root
if($v.operation -eq 'init'){
 if(![IO.Directory]::Exists($v.root)){[void][IO.Directory]::CreateDirectory($v.root,(Security $true))}
 $proof=Verify $v.root $true
 @{sid=$sid.Value;sddl=$proof} | ConvertTo-Json -Compress;exit
}
$rootProof=Verify $v.root $true
if($v.operation -eq 'identity'){@{sid=$sid.Value;rootSddl=$rootProof} | ConvertTo-Json -Compress;exit}
$folder=[IO.Path]::Combine($v.root,$v.id)
if($v.operation -like 'direct-*'){
 CheckPath $folder
 if($v.operation -eq 'direct-write' -and ![IO.Directory]::Exists($folder)){[void][IO.Directory]::CreateDirectory($folder,(Security $true))}
 [void](Verify $folder $true)
 if($v.operation -eq 'direct-list'){
  @{names=@([IO.Directory]::GetFiles($folder) | ForEach-Object {[IO.Path]::GetFileName($_)})} | ConvertTo-Json -Compress;exit
 }
 if($v.operation -eq 'direct-sweep'){
  $failed=0
  foreach($name in $v.names){
   try{
    $obsolete=[IO.Path]::Combine($folder,$name);CheckPath $obsolete
    if([IO.File]::Exists($obsolete)){[void](Verify $obsolete $false);[IO.File]::Delete($obsolete)}
   }catch{$failed++}
  }
  @{failed=$failed} | ConvertTo-Json -Compress;exit
 }
 $file=[IO.Path]::Combine($folder,$v.name)
 CheckPath $file
 if($v.operation -eq 'direct-write'){
  $temp=[IO.Path]::Combine($folder,$v.temp)
  CheckPath $temp
  $stream=[IO.FileStream]::new($temp,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::Read,4096,[IO.FileOptions]::WriteThrough,(Security $false))
  try{
   try{
    [void](Verify $temp $false)
    $bytes=[Text.Encoding]::UTF8.GetBytes([string]$v.content)
    $stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)
   }finally{$stream.Dispose()}
   [void](Verify $folder $true)
   [IO.File]::Move($temp,$file)
  }finally{if([IO.File]::Exists($temp)){[void](Verify $temp $false);[IO.File]::Delete($temp)}}
 }
 if($v.operation -eq 'direct-remove' -and ![IO.File]::Exists($file)){@{ok=$true} | ConvertTo-Json -Compress;exit}
 [void](Verify $file $false)
 if($v.operation -eq 'direct-remove'){[IO.File]::Delete($file);@{ok=$true} | ConvertTo-Json -Compress;exit}
 $stream=[IO.FileStream]::new($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{
  $hasher=[Security.Cryptography.SHA256]::Create()
  try{$hash=[BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-','').ToLowerInvariant()}finally{$hasher.Dispose()}
 }finally{$stream.Dispose()}
 @{sha256=$hash} | ConvertTo-Json -Compress;exit
}
if($v.operation -eq 'create'){
 if([IO.Directory]::Exists($folder)){throw 'MCP_PRIVATE_CORRUPT'}
 [void][IO.Directory]::CreateDirectory($folder,(Security $true))
 $folderProof=Verify $folder $true
 foreach($f in $v.files){
  $file=[IO.Path]::Combine($folder,$f.name);CheckPath $file
  $stream=[IO.FileStream]::new($file,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,(Security $false))
  try{$bytes=[Text.Encoding]::UTF8.GetBytes([string]$f.content);$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
  [void](Verify $file $false)
 }
 @{ok=$true} | ConvertTo-Json -Compress;exit
}
$folderProof=Verify $folder $true
if($v.exact){
 $actual=@([IO.Directory]::GetFiles($folder) | ForEach-Object {[IO.Path]::GetFileName($_)})
 if(@([IO.Directory]::GetDirectories($folder)).Count -ne 0 -or $actual.Count -ne @($v.names).Count){throw 'MCP_PRIVATE_CORRUPT'}
 foreach($name in $actual){if($v.names -notcontains $name){throw 'MCP_PRIVATE_CORRUPT'}}
}
$result=@()
foreach($name in $v.names){
 $file=[IO.Path]::Combine($folder,$name);CheckPath $file
 $stream=[IO.FileStream]::new($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{
  $proof=Verify $file $false
  if($stream.Length -gt 1048576){throw 'MCP_PRIVATE_CORRUPT'}
  $reader=[IO.StreamReader]::new($stream,[Text.UTF8Encoding]::new($false,$true),$false)
  $content=$reader.ReadToEnd()
  $result+=@{name=$name;content=$content;sddl=$proof}
 }finally{$stream.Dispose()}
}
if($v.operation -eq 'remove'){
 $actual=@([IO.Directory]::GetFiles($folder) | ForEach-Object {[IO.Path]::GetFileName($_)})
 if(@([IO.Directory]::GetDirectories($folder)).Count -ne 0 -or $actual.Count -ne @($v.names).Count){throw 'MCP_PRIVATE_CORRUPT'}
 foreach($name in $actual){if($v.names -notcontains $name){throw 'MCP_PRIVATE_CORRUPT'}}
 foreach($name in $v.names){[IO.File]::Delete([IO.Path]::Combine($folder,$name))}
 [IO.Directory]::Delete($folder,$false)
 @{ok=$true} | ConvertTo-Json -Compress;exit
}
@{sid=$sid.Value;rootSddl=$rootProof;folderSddl=$folderProof;files=$result} | ConvertTo-Json -Depth 8 -Compress
`;
export function windowsAcl(input,{deadline}={}){
 if(process.platform!=='win32')throw fail('MCP_PRIVATE_PLATFORM_UNSUPPORTED');
 const remaining=deadline===undefined?15000:deadline-Date.now();
 if(remaining<=0)throw fail('MCP_LAUNCH_LEASE_TIMEOUT',{reason:'STORE_DEADLINE'});
 const timeout=Math.max(1,Math.min(15000,remaining)),executable=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 try{
  return JSON.parse(execFileSync(executable,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(aclScript,'utf16le').toString('base64')],{input:JSON.stringify(input),encoding:'utf8',windowsHide:true,maxBuffer:4194304,timeout,stdio:['pipe','pipe','pipe']}));
 }catch(e){
  if(deadline!==undefined&&(e.code==='ETIMEDOUT'||e.signal))throw fail('MCP_LAUNCH_LEASE_TIMEOUT',{reason:'STORE_TIMEOUT',cause:{code:e.code,status:e.status,signal:e.signal}});
  const code=String(e.stderr??'').match(/MCP_PRIVATE_(?:PATH_INVALID|CORRUPT|ACL_FAILED)/)?.[0]??'MCP_PRIVATE_ACL_FAILED',error=fail(code);error.cause={code:e.code,status:e.status,signal:e.signal};throw error;
 }
}

export async function createNativeMcpPrivateStore({directory,privateRoot,tlsVerification,deadline}){
 if(!path.isAbsolute(directory??'')||!path.isAbsolute(privateRoot??'')||path.resolve(privateRoot)!==privateRoot||!fs.existsSync(path.dirname(privateRoot)))throw fail('MCP_PRIVATE_PATH_INVALID');
 const acl=deadline===undefined?windowsAcl:input=>windowsAcl(input,{deadline});
 const policy=parseTlsVerification(tlsVerification);
 const registryTls=createRegistryTlsNamespace({directory,privateRoot,windowsAcl:acl,tlsVerification});
 acl({operation:'init',root:privateRoot});
 const aclCache=new Map(),aclCacheLimit=128;
 const normalized=file=>{try{return fs.realpathSync.native?fs.realpathSync.native(file):fs.realpathSync(file);}catch{throw Error('identity unavailable');}};
 const identityOf=file=>{
  const link=fs.lstatSync(file);if(link.isSymbolicLink())throw Error('identity unavailable');
  const stat=fs.statSync(file,{bigint:true});if(!stat.isFile()&&!stat.isDirectory())throw Error('identity unavailable');
  return [normalized(file),stat.dev.toString(),stat.ino.toString(),stat.size.toString(),stat.mtimeMs.toString(),stat.ctimeMs.toString()].join('|');
 };
 const lockFingerprint=()=>{try{const row=JSON.parse(fs.readFileSync(path.join(directory,'coordinator.lock'),'utf8'));if(!Number.isSafeInteger(row?.pid)||typeof row.token!=='string'||!row.token)return null;return row.pid+':'+row.token;}catch{return null;}};
 function snapshot(input){
  const folder=path.join(privateRoot,input.id);
  if(input.exact){const entries=fs.readdirSync(folder,{withFileTypes:true}),names=entries.filter(entry=>entry.isFile()).map(entry=>entry.name);if(entries.some(entry=>entry.isDirectory())||names.length!==input.names.length||input.names.some(name=>!names.includes(name)))throw fail('MCP_PRIVATE_CORRUPT');}
  return {folder,ids:[identityOf(privateRoot),identityOf(folder),...input.names.map(name=>identityOf(path.join(folder,name)))]};
 }
 const sameIds=(a,b)=>a.length===b.length&&a.every((value,index)=>value===b[index]);
 function fullRead(input,generation,lock){
  let before;try{before=snapshot(input);}catch{return acl(input);}
  const result=acl(input);
  let after;try{after=snapshot(input);}catch{throw fail('MCP_PRIVATE_ACL_FAILED');}
  if(!sameIds(before.ids,after.ids)||lockFingerprint()!==lock)throw fail('MCP_PRIVATE_ACL_FAILED');
  const cacheKey=JSON.stringify([input.id,input.names,input.exact??false,generation,lock,after.ids]),files=Object.fromEntries(result.files.map(file=>[file.name,file.sddl]));
  aclCache.set(cacheKey,{sid:result.sid,rootSddl:result.rootSddl,folderSddl:result.folderSddl,files,ids:after.ids});
  if(aclCache.size>aclCacheLimit)aclCache.delete(aclCache.keys().next().value);
  return result;
 }
 function cachedRead(input,generation){
  if(typeof generation!=='string')return acl(input);
  const lock=lockFingerprint();if(!lock)return acl(input);
  let current;try{current=snapshot(input);}catch{return acl(input);}
  const cacheKey=JSON.stringify([input.id,input.names,input.exact??false,generation,lock,current.ids]),cached=aclCache.get(cacheKey);
  if(cached&&sameIds(current.ids,cached.ids)){
   const files=[];try{for(const [index,name] of input.names.entries()){const file=path.join(current.folder,name),before=identityOf(file);if(before!==current.ids[index+2])return fullRead(input,generation,lock);const content=fs.readFileSync(file,'utf8'),after=identityOf(file);if(after!==before)return fullRead(input,generation,lock);files.push({name,content,sddl:cached.files[name]});}if(identityOf(privateRoot)!==current.ids[0]||identityOf(current.folder)!==current.ids[1]||lockFingerprint()!==lock)return fullRead(input,generation,lock);}catch{return fullRead(input,generation,lock);}
   return {sid:cached.sid,rootSddl:cached.rootSddl,folderSddl:cached.folderSddl,files};
  }
  return fullRead(input,generation,lock);
 }
 const context=owner=>({directory,sessionId:owner.sessionId});
 const names=(kind,transport='http')=>kind==='run-config'?(transport==='https'?['record.json','config.json','ca.pem']:['record.json','config.json']):['record.json'];
 function ownerOfRow(row,expected,kind){
  const owner=ownerCopy(expected,kind==='run-config');
  if(!object(row)||row.version!==1||typeof row.id!=='string'||row.kind!==kind||!sameOwner(row.owner,owner))throw fail('MCP_PRIVATE_OWNER_MISMATCH');
  return owner;
 }
 function readRecord(ref,expected,kind){
  ref=reference(ref,kind);const owner=ownerCopy(expected,kind==='run-config');
  if(ref.generation!==owner.generation)throw fail('MCP_PRIVATE_OWNER_MISMATCH');
  const result=cachedRead({operation:'read',root:privateRoot,id:ref.id,names:['record.json']},owner.generation);
  let row;try{row=JSON.parse(result.files.find(f=>f.name==='record.json').content);}catch{throw fail('MCP_PRIVATE_CORRUPT');}
  ownerOfRow(row,expected,kind);
  if(row.id!==ref.id)throw fail('MCP_PRIVATE_OWNER_MISMATCH');
  return {row,owner,ref,result};
 }
 function read(ref,expected,kind,transport){
  const record=readRecord(ref,expected,kind);
  const result=cachedRead({operation:'read',root:privateRoot,id:record.ref.id,names:names(kind,transport),exact:true},record.owner.generation);
  return {...record,result};
 }
 function create(owner,kind,fields,config,extraFiles=[],verify){
  assertNativeRunChangeAllowed(context(owner));const id=randomUUID(),row={version:1,id,kind,owner,...fields};
  const files=[{name:'record.json',content:JSON.stringify(row)}];if(config!==undefined)files.push({name:'config.json',content:config});
  files.push(...extraFiles);acl({operation:'create',root:privateRoot,id,files});
  if(verify)verify({id,row,files});
  return Object.freeze({version:1,kind,id,generation:owner.generation});
 }
 function transportOf(row){
  if(row.transport===undefined)return 'http';
  if(row.transport==='https')return 'https';
  throw fail('MCP_PRIVATE_CORRUPT');
 }
 function httpsExpectation(value){
  if(!object(value)||Object.keys(value).length!==2||Object.keys(value).some(k=>!['origin','tlsRef'].includes(k)))throw fail('MCP_PRIVATE_TLS_EXPECTATION_INVALID');
  const origin=parseHttpsOrigin(value.origin),tlsRef=parseRegistryTlsRef(value.tlsRef);
  return Object.freeze({origin,tlsRef});
 }
 function assertHttpsRecord(row,expected){
  let recordRef,tlsIdentity;try{recordRef=parseRegistryTlsRef(row.tlsRef);tlsIdentity=parseTlsIdentity(row.tlsIdentity);}catch{throw fail('MCP_PRIVATE_CORRUPT');}
  if(!sameTlsRef(recordRef,expected.tlsRef)||row.origin!==expected.origin||typeof row.caSha256!=='string'||!/^[a-f0-9]{64}$/.test(row.caSha256)||row.caSha256!==tlsIdentity.caSha256)throw fail('MCP_PRIVATE_TLS_EXPECTATION_MISMATCH');
  return {tlsRef:recordRef,tlsIdentity};
 }
 function aclEvidence(result){return digest(JSON.stringify({sid:result.sid,root:result.rootSddl,folder:result.folderSddl,files:result.files.map(f=>({name:f.name,sddl:f.sddl}))}));}
 const operations={
  createUpstreamSnapshot({owner,upstream}){owner=ownerCopy(owner,false);return create(owner,'upstream-open',{upstream:nativeMcpUpstream(upstream,owner.agentId)});},
  readUpstreamSnapshot(ref,{expectedOpen}){const {row,owner}=read(ref,expectedOpen,'upstream-open');return Object.freeze({owner,upstream:nativeMcpUpstream(row.upstream,owner.agentId)});},
  async createRunConfig({owner,serverName,localUrl,existingServerNames,https},guard){
   if(!guard||!guard.lease)throw fail('NATIVE_RUN_LOCK_REQUIRED');
   owner=ownerCopy(owner,true);
   const servers=Array.isArray(existingServerNames)?[...existingServerNames]:null;
   if(typeof serverName!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(serverName)||!servers||!servers.every(v=>typeof v==='string')||servers.some(v=>v.toLowerCase()===serverName.toLowerCase()))throw fail('MCP_PRIVATE_SERVER_COLLISION');
   if(https===undefined){
    let url;try{url=new URL(localUrl);}catch{throw fail('MCP_PRIVATE_TARGET_INVALID');}
    if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||!/^\/native-mcp\/[a-zA-Z0-9_-]{8,128}$/.test(url.pathname))throw fail('MCP_PRIVATE_TARGET_INVALID');
    const secret=randomBytes(32).toString('base64url'),config=JSON.stringify({mcpServers:{[serverName]:{type:'http',url:url.href,headers:{Authorization:'Bearer '+secret}}}});
    return create(owner,'run-config',{serverName,sha256:digest(config)},config);
   }
   if(!object(https)||Object.keys(https).length!==3||Object.keys(https).some(k=>!['origin','tlsRef','assertRegistryOwner'].includes(k))||typeof https.assertRegistryOwner!=='function')throw fail('MCP_PRIVATE_HTTPS_INVALID');
   const origin=parseHttpsOrigin(https.origin),tlsRef=parseRegistryTlsRef(https.tlsRef),routePath=parseLocalHttpsUrl(localUrl,origin);
   const trust=await registryTls.readTrust(tlsRef,{assertRegistryOwner:https.assertRegistryOwner});
   const caPem=fs.readFileSync(trust.caPath,'utf8');
   if(digest(caPem)!==trust.caSha256)throw fail('MCP_PRIVATE_CA_MISMATCH');
   const tlsIdentity=assertTlsIdentityCurrent(trust.identity,caPem,directory,acl({operation:'identity',root:privateRoot}).sid,policy);
   assertNativeRunLease(context(owner),guard.lease);
   const secret=randomBytes(32).toString('base64url'),url=origin+routePath,config=JSON.stringify({mcpServers:{[serverName]:{type:'http',url,headers:{Authorization:'Bearer '+secret}}}});
   const fields={serverName,sha256:digest(config),transport:'https',origin,tlsRef:Object.freeze({...tlsRef}),caSha256:trust.caSha256,tlsIdentity};
   const ref=create(owner,'run-config',fields,config,[{name:'ca.pem',content:caPem}],({id,row})=>{
    const result=acl({operation:'read',root:privateRoot,id,names:['record.json','config.json','ca.pem'],exact:true});
    const recordFile=result.files.find(f=>f.name==='record.json'),configFile=result.files.find(f=>f.name==='config.json'),caFile=result.files.find(f=>f.name==='ca.pem');
    if(recordFile.content!==JSON.stringify(row)||digest(configFile.content)!==row.sha256||digest(caFile.content)!==row.caSha256)throw fail('MCP_PRIVATE_CORRUPT');
    assertTlsIdentityCurrent(row.tlsIdentity,caFile.content,directory,result.sid,policy);
   });
   return ref;
  },
  verifyRunConfig(ref,{expectedOwner,https}){
   const record=readRecord(ref,expectedOwner,'run-config');
   if(https!==undefined){
    const expected=httpsExpectation(https);
    if(transportOf(record.row)!=='https')throw fail('MCP_PRIVATE_LEGACY_HTTP');
    assertHttpsRecord(record.row,expected);
    const {row,owner,result}=read(record.ref,expectedOwner,'run-config','https'),file=result.files.find(f=>f.name==='config.json'),caFile=result.files.find(f=>f.name==='ca.pem'),{tlsRef,tlsIdentity}=assertHttpsRecord(row,expected);
    if(digest(file.content)!==row.sha256)throw fail('MCP_PRIVATE_CORRUPT');
    configAuth(file.content,row.serverName,expected.origin);
    if(digest(caFile.content)!==row.caSha256)throw fail('MCP_PRIVATE_CA_MISMATCH');
    assertTlsIdentityCurrent(tlsIdentity,caFile.content,directory,result.sid,policy);
    return Object.freeze({path:path.join(privateRoot,ref.id,'config.json'),sha256:row.sha256,owner,aclEvidenceId:aclEvidence(result),transport:'https',origin:row.origin,tlsRef,caPath:path.join(privateRoot,ref.id,'ca.pem'),caSha256:row.caSha256,tlsIdentity});
   }
   if(transportOf(record.row)!=='http')throw fail('MCP_PRIVATE_HTTPS_EXPECTED');
   const {row,owner,result}=read(record.ref,expectedOwner,'run-config','http'),file=result.files.find(f=>f.name==='config.json');
   if(digest(file.content)!==row.sha256)throw fail('MCP_PRIVATE_CORRUPT');
   configAuth(file.content,row.serverName);
   return Object.freeze({path:path.join(privateRoot,ref.id,'config.json'),sha256:row.sha256,owner,aclEvidenceId:aclEvidence(result)});
  },
  readRunAuth(ref,{expectedOwner,https}){
   const record=readRecord(ref,expectedOwner,'run-config');
   if(https!==undefined){
    const expected=httpsExpectation(https);
    if(transportOf(record.row)!=='https')throw fail('MCP_PRIVATE_LEGACY_HTTP');
    assertHttpsRecord(record.row,expected);
    const {row,result}=read(record.ref,expectedOwner,'run-config','https'),file=result.files.find(f=>f.name==='config.json'),caFile=result.files.find(f=>f.name==='ca.pem'),{tlsRef,tlsIdentity}=assertHttpsRecord(row,expected);
    if(digest(file.content)!==row.sha256)throw fail('MCP_PRIVATE_CORRUPT');
    const auth=configAuth(file.content,row.serverName,expected.origin);
    if(digest(caFile.content)!==row.caSha256)throw fail('MCP_PRIVATE_CA_MISMATCH');
    assertTlsIdentityCurrent(tlsIdentity,caFile.content,directory,result.sid,policy);
    return Object.freeze({...auth,transport:'https',origin:row.origin,tlsRef});
   }
   if(transportOf(record.row)!=='http')throw fail('MCP_PRIVATE_HTTPS_EXPECTED');
   const {row,result}=read(record.ref,expectedOwner,'run-config','http'),file=result.files.find(f=>f.name==='config.json');if(digest(file.content)!==row.sha256)throw fail('MCP_PRIVATE_CORRUPT');return configAuth(file.content,row.serverName);
  },
  revoke(ref,{expectedOwner}){
   if(!['upstream-open','run-config'].includes(ref?.kind))throw fail('MCP_PRIVATE_REF_INVALID');
   const record=readRecord(ref,expectedOwner,ref.kind),transport=ref.kind==='run-config'?transportOf(record.row):'http';
   const {owner}=read(record.ref,expectedOwner,ref.kind,transport);assertNativeRunChangeAllowed(context(owner));acl({operation:'remove',root:privateRoot,id:ref.id,names:names(ref.kind,transport)});
  },
 };
 const locked={},store={},arity={createUpstreamSnapshot:1,readUpstreamSnapshot:2,createRunConfig:1,verifyRunConfig:2,readRunAuth:2,revoke:2};
 for(const [name,operation]of Object.entries(operations)){
  const creating=name.startsWith('create'),declared=args=>args.slice(0,arity[name]);
  const ownerOf=args=>ownerCopy(creating?args[0]?.owner:name==='readUpstreamSnapshot'?args[1]?.expectedOpen:args[1]?.expectedOwner,name==='createRunConfig'||name==='verifyRunConfig'||name==='readRunAuth'||name==='revoke'&&args[0]?.kind==='run-config');
  locked[name]=async(...args)=>{const owner=ownerOf(args),lease=(creating?args[0]:args[1])?.lease;assertNativeRunLease(context(owner),lease);return operation(...declared(args),{lease});};
  store[name]=async(...args)=>{
   const owner=ownerOf(args),mutate=creating||name==='revoke',work=lease=>operation(...declared(args),{lease});
   return mutate?runChangeLease(directory,owner.sessionId,work):withNativeRunLease(context(owner),work);
  };
 }
 return Object.freeze({...store,locked:Object.freeze(locked),registryTls});
}
function configAuth(content,serverName,origin){
 let config;try{config=JSON.parse(content);}catch{throw fail('MCP_PRIVATE_CORRUPT');}
 if(!object(config)||Object.keys(config).length!==1||!object(config.mcpServers)||Object.keys(config.mcpServers).length!==1||!Object.hasOwn(config.mcpServers,serverName))throw fail('MCP_PRIVATE_CORRUPT');
 const server=config.mcpServers[serverName];let url;try{url=new URL(server.url);}catch{throw fail('MCP_PRIVATE_CORRUPT');}
 const common=Object.keys(server).length===3&&server.type==='http'&&!url.username&&!url.password&&!url.search&&!url.hash&&/^\/native-mcp\/[a-zA-Z0-9_-]{8,128}$/.test(url.pathname)&&object(server.headers)&&Object.keys(server.headers).length===1&&/^Bearer [a-zA-Z0-9_-]{43}$/.test(server.headers.Authorization??'');
 if(origin===undefined){
  if(!common||url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw fail('MCP_PRIVATE_CORRUPT');
 }else if(!common||url.protocol!=='https:'||url.hostname!=='127.0.0.1'||!url.port||Number(url.port)===443||url.origin!==origin)throw fail('MCP_PRIVATE_CORRUPT');
 return Object.freeze({routePath:url.pathname,secret:server.headers.Authorization.slice(7)});
}

// The ordinary launch job is a request, not the authority for current formal
// open/config generations. A maintains this independent launch context only
// after a fresh verified formal open. Live Claude retains its local route on
// upstream-only refresh; local config and formal-open generations are distinct.
function launchAuthority(job,mode){
 const binding=JSON.parse(fs.readFileSync(path.join(job.registry,'managed',job.acpSessionId+'.json'),'utf8'));
 const authority=mode==='pending-target'?JSON.parse(fs.readFileSync(path.join(job.registry,'takeover',job.acpSessionId+'.json'),'utf8')).launch?.nativeMcpLaunchContext:binding.nativeMcpLaunchContext;
 return {binding,authority};
}
function assertLaunchAuthority(job,mode,binding,authority,ref){
 if(!object(authority)||authority.version!==1||!validGeneration(authority.openGeneration)||authority.openGeneration!==job.nativeMcpOpenGeneration)throw fail('MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH');
 const currentRef=reference(authority.runConfig,'run-config');if(!['version','kind','id','generation'].every(k=>currentRef[k]===ref[k]))throw fail('MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH');
 if(mode==='pending-target'&&authority.openGeneration!==binding.nativeMcpLaunchContext?.openGeneration)throw fail('MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH');
}
export function assertNativeMcpLaunchContext(job,mode){
 if(!job.nativeMcpRunConfig)throw fail('MCP_PRIVATE_REF_REQUIRED');
 const ref=reference(job.nativeMcpRunConfig,'run-config'),{binding,authority}=launchAuthority(job,mode);
 assertLaunchAuthority(job,mode,binding,authority,ref);
 return ref;
}
export async function verifiedNativeMcpLaunchConfig(job,assertLaunch,launchDeps={}){
 const deadline=Number.isFinite(launchDeps.deadline)?launchDeps.deadline:null,remaining=()=>deadline===null?undefined:deadline-Date.now(),check=()=>{if(deadline!==null&&Date.now()>=deadline)throw fail('MCP_LAUNCH_LEASE_TIMEOUT');};
 try{
  return await withNativeRunLease({directory:job.registry,sessionId:job.acpSessionId},async lease=>{
   check();
   const mode=assertLaunch(),{binding,authority}=launchAuthority(job,mode);
   if(!job.nativeMcpRunConfig&&!authority&&!binding.nativeMcpLaunchContext)return null;
   if(!job.nativeMcpRunConfig)throw fail('MCP_PRIVATE_REF_REQUIRED');
   const ref=reference(job.nativeMcpRunConfig,'run-config');
   assertLaunchAuthority(job,mode,binding,authority,ref);
   if(!path.isAbsolute(job.runtimeFile??''))throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');
   let runtime;try{runtime=JSON.parse(fs.readFileSync(job.runtimeFile,'utf8'));}catch{throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');}
   if(!path.isAbsolute(runtime.nativeMcpPrivateRoot??''))throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');
   const port=runtime.nativeMcpHttpsPort,tlsRefValue=runtime.nativeMcpTlsRef;
   if((port===undefined)!==(tlsRefValue===undefined))throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');
   if(port!==undefined){
    if(!Number.isSafeInteger(port)||port<1||port>65535||port===443)throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');
    const origin='https://127.0.0.1:'+port,tlsRef=parseRegistryTlsRef(tlsRefValue),policy=parseTlsVerification(runtime.nativeMcpTlsVerification);
    if(!policy||typeof runtime.claudePath!=='string'||!path.isAbsolute(runtime.claudePath))throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');
    const claudeSha256=runtime.claudeSha256,claudeMinVersion=runtime.claudeMinVersion;
    if(claudeSha256===undefined&&claudeMinVersion===undefined)throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');
    if(claudeSha256!==undefined&&(typeof claudeSha256!=='string'||!/^[a-f0-9]{64}$/.test(claudeSha256)))throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');
    if(claudeMinVersion!==undefined&&(typeof claudeMinVersion!=='string'||!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(claudeMinVersion)))throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');
    const defaultFile=path.join(job.registry,'terminal-chat-runtime.json');
    let jobReal,defaultReal;try{jobReal=fs.realpathSync.native?fs.realpathSync.native(job.runtimeFile):fs.realpathSync(job.runtimeFile);defaultReal=fs.realpathSync.native?fs.realpathSync.native(defaultFile):fs.realpathSync(defaultFile);}catch{throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');}
    if(jobReal!==defaultReal)throw fail('MCP_PRIVATE_RUNTIME_UNSUPPORTED');
    check();
    const store=await createNativeMcpPrivateStore({directory:job.registry,privateRoot:runtime.nativeMcpPrivateRoot,deadline:deadline??undefined});
    check();
    const verified=await store.locked.verifyRunConfig(ref,{expectedOwner:{agentId:job.agentId,sessionId:job.acpSessionId,runId:job.runId,epoch:job.epoch,generation:ref.generation},https:{origin,tlsRef},lease});
    check();
    const mode2=assertLaunch();if(mode2!==mode)throw fail('MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH');
    const current=launchAuthority(job,mode2);assertLaunchAuthority(job,mode2,current.binding,current.authority,ref);
    if(!isDeepStrictEqual(current.authority,authority))throw fail('MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH');
    const program=verifyLaunchProgram(job.program,runtime.claudePath,{claudeSha256,claudeMinVersion},launchDeps);
    if(verified.origin!==origin||!sameTlsRef(verified.tlsRef,tlsRef))throw fail('MCP_PRIVATE_TLS_EXPECTATION_MISMATCH');
    return Object.freeze({...verified,claudePath:runtime.claudePath,claudeSha256,claudeMinVersion,program,tlsVerification:policy});
   }
   check();
   const store=await createNativeMcpPrivateStore({directory:job.registry,privateRoot:runtime.nativeMcpPrivateRoot,deadline:deadline??undefined});
   check();
   return store.locked.verifyRunConfig(ref,{expectedOwner:{agentId:job.agentId,sessionId:job.acpSessionId,runId:job.runId,epoch:job.epoch,generation:ref.generation},lease});
  },remaining()===undefined?{}:{waitMs:Math.max(1,remaining())});
 }catch(error){
  if(deadline!==null&&Date.now()>=deadline)throw fail('MCP_LAUNCH_LEASE_TIMEOUT',{cause:error?.code??error?.message??String(error)});
  throw error;
 }
}

// One Windows owner/ACL store for formal-open snapshots and independent local
// run configurations. Only trusted bridge/coordinator code may call this API.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {withNativeRunLease,assertNativeRunLease,assertNativeRunChangeAllowed,validGeneration,nativeMcpUpstream} from './native-run-guard.mjs';
import {createRegistryTlsNamespace} from './native-mcp-registry-tls.mjs';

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
function windowsAcl(input){
 if(process.platform!=='win32')throw fail('MCP_PRIVATE_PLATFORM_UNSUPPORTED');
 const executable=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 try{
  return JSON.parse(execFileSync(executable,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(aclScript,'utf16le').toString('base64')],{input:JSON.stringify(input),encoding:'utf8',windowsHide:true,maxBuffer:4194304,timeout:15000,stdio:['pipe','pipe','pipe']}));
 }catch(e){
  const code=String(e.stderr??'').match(/MCP_PRIVATE_(?:PATH_INVALID|CORRUPT|ACL_FAILED)/)?.[0]??'MCP_PRIVATE_ACL_FAILED',error=fail(code);error.cause={code:e.code,status:e.status,signal:e.signal};throw error;
 }
}

export async function createNativeMcpPrivateStore({directory,privateRoot,tlsVerification}){
 if(!path.isAbsolute(directory??'')||!path.isAbsolute(privateRoot??'')||path.resolve(privateRoot)!==privateRoot||!fs.existsSync(path.dirname(privateRoot)))throw fail('MCP_PRIVATE_PATH_INVALID');
 const registryTls=createRegistryTlsNamespace({directory,privateRoot,windowsAcl,tlsVerification});
 windowsAcl({operation:'init',root:privateRoot});
 const context=owner=>({directory,sessionId:owner.sessionId});
 const names=kind=>kind==='run-config'?['record.json','config.json']:['record.json'];
 function read(ref,expected,kind){
  ref=reference(ref,kind);const owner=ownerCopy(expected,kind==='run-config');
  if(ref.generation!==owner.generation)throw fail('MCP_PRIVATE_OWNER_MISMATCH');
  const result=windowsAcl({operation:'read',root:privateRoot,id:ref.id,names:names(kind)});
  let row;try{row=JSON.parse(result.files.find(f=>f.name==='record.json').content);}catch{throw fail('MCP_PRIVATE_CORRUPT');}
  if(!object(row)||row.version!==1||row.id!==ref.id||row.kind!==kind||!sameOwner(row.owner,owner))throw fail('MCP_PRIVATE_OWNER_MISMATCH');
  return {row,owner,result};
 }
 function create(owner,kind,fields,config){
  assertNativeRunChangeAllowed(context(owner));const id=randomUUID(),row={version:1,id,kind,owner,...fields};
  const files=[{name:'record.json',content:JSON.stringify(row)}];if(config!==undefined)files.push({name:'config.json',content:config});
  windowsAcl({operation:'create',root:privateRoot,id,files});return Object.freeze({version:1,kind,id,generation:owner.generation});
 }
 const operations={
  createUpstreamSnapshot({owner,upstream}){owner=ownerCopy(owner,false);return create(owner,'upstream-open',{upstream:nativeMcpUpstream(upstream,owner.agentId)});},
  readUpstreamSnapshot(ref,{expectedOpen}){const {row,owner}=read(ref,expectedOpen,'upstream-open');return Object.freeze({owner,upstream:nativeMcpUpstream(row.upstream,owner.agentId)});},
  createRunConfig({owner,serverName,localUrl,existingServerNames}){
   owner=ownerCopy(owner,true);
   if(typeof serverName!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(serverName)||!Array.isArray(existingServerNames)||!existingServerNames.every(v=>typeof v==='string')||existingServerNames.some(v=>v.toLowerCase()===serverName.toLowerCase()))throw fail('MCP_PRIVATE_SERVER_COLLISION');
   let url;try{url=new URL(localUrl);}catch{throw fail('MCP_PRIVATE_TARGET_INVALID');}
   if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||!/^\/native-mcp\/[a-zA-Z0-9_-]{8,128}$/.test(url.pathname))throw fail('MCP_PRIVATE_TARGET_INVALID');
   const secret=randomBytes(32).toString('base64url'),config=JSON.stringify({mcpServers:{[serverName]:{type:'http',url:url.href,headers:{Authorization:'Bearer '+secret}}}});
   return create(owner,'run-config',{serverName,sha256:digest(config)},config);
  },
  verifyRunConfig(ref,{expectedOwner}){
   const {row,owner,result}=read(ref,expectedOwner,'run-config'),file=result.files.find(f=>f.name==='config.json');
   if(digest(file.content)!==row.sha256)throw fail('MCP_PRIVATE_CORRUPT');
   configAuth(file.content,row.serverName);
   return Object.freeze({path:path.join(privateRoot,ref.id,'config.json'),sha256:row.sha256,owner,aclEvidenceId:digest(JSON.stringify({sid:result.sid,root:result.rootSddl,folder:result.folderSddl,files:result.files.map(f=>({name:f.name,sddl:f.sddl}))}))});
  },
  readRunAuth(ref,{expectedOwner}){
   const {row,result}=read(ref,expectedOwner,'run-config'),file=result.files.find(f=>f.name==='config.json');if(digest(file.content)!==row.sha256)throw fail('MCP_PRIVATE_CORRUPT');return configAuth(file.content,row.serverName);
  },
  revoke(ref,{expectedOwner}){
   if(!['upstream-open','run-config'].includes(ref?.kind))throw fail('MCP_PRIVATE_REF_INVALID');
   const {owner}=read(ref,expectedOwner,ref.kind);assertNativeRunChangeAllowed(context(owner));windowsAcl({operation:'remove',root:privateRoot,id:ref.id,names:names(ref.kind)});
  },
 };
 const locked={},store={};
 for(const [name,operation]of Object.entries(operations)){
  const creating=name.startsWith('create');
  const ownerOf=args=>ownerCopy(creating?args[0]?.owner:name==='readUpstreamSnapshot'?args[1]?.expectedOpen:args[1]?.expectedOwner,name==='createRunConfig'||name==='verifyRunConfig'||name==='readRunAuth'||name==='revoke'&&args[0]?.kind==='run-config');
  locked[name]=async(...args)=>{const owner=ownerOf(args),lease=(creating?args[0]:args[1])?.lease;assertNativeRunLease(context(owner),lease);return operation(...args);};
  store[name]=async(...args)=>{const owner=ownerOf(args);return withNativeRunLease(context(owner),()=>operation(...args));};
 }
 return Object.freeze({...store,locked:Object.freeze(locked),registryTls});
}
function configAuth(content,serverName){
 let config;try{config=JSON.parse(content);}catch{throw fail('MCP_PRIVATE_CORRUPT');}
 if(!object(config)||Object.keys(config).length!==1||!object(config.mcpServers)||Object.keys(config.mcpServers).length!==1||!Object.hasOwn(config.mcpServers,serverName))throw fail('MCP_PRIVATE_CORRUPT');
 const server=config.mcpServers[serverName];let url;try{url=new URL(server.url);}catch{throw fail('MCP_PRIVATE_CORRUPT');}
 if(Object.keys(server).length!==3||server.type!=='http'||url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||!/^\/native-mcp\/[a-zA-Z0-9_-]{8,128}$/.test(url.pathname)||!object(server.headers)||Object.keys(server.headers).length!==1||!/^Bearer [a-zA-Z0-9_-]{43}$/.test(server.headers.Authorization??''))throw fail('MCP_PRIVATE_CORRUPT');
 return Object.freeze({routePath:url.pathname,secret:server.headers.Authorization.slice(7)});
}

// The ordinary launch job is a request, not the authority for current formal
// open/config generations. A maintains this independent launch context only
// after a fresh verified formal open. Live Claude retains its local route on
// upstream-only refresh; local config and formal-open generations are distinct.
export async function verifiedNativeMcpLaunchConfig(job,assertLaunch){
 return withNativeRunLease({directory:job.registry,sessionId:job.acpSessionId},async lease=>{
  const mode=assertLaunch(),binding=JSON.parse(fs.readFileSync(path.join(job.registry,'managed',job.acpSessionId+'.json'),'utf8'));
  const authority=mode==='pending-target'?JSON.parse(fs.readFileSync(path.join(job.registry,'takeover',job.acpSessionId+'.json'),'utf8')).launch?.nativeMcpLaunchContext:binding.nativeMcpLaunchContext;
  if(!job.nativeMcpRunConfig&&!authority&&!binding.nativeMcpLaunchContext)return null;
  if(!job.nativeMcpRunConfig)throw fail('MCP_PRIVATE_REF_REQUIRED');
  const ref=reference(job.nativeMcpRunConfig,'run-config');
  if(!object(authority)||authority.version!==1||!validGeneration(authority.openGeneration)||authority.openGeneration!==job.nativeMcpOpenGeneration)throw fail('MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH');
  const currentRef=reference(authority.runConfig,'run-config');if(!['version','kind','id','generation'].every(k=>currentRef[k]===ref[k]))throw fail('MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH');
  if(mode==='pending-target'&&authority.openGeneration!==binding.nativeMcpLaunchContext?.openGeneration)throw fail('MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH');
  if(!path.isAbsolute(job.runtimeFile??''))throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');
  let runtime;try{runtime=JSON.parse(fs.readFileSync(job.runtimeFile,'utf8'));}catch{throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');}
  if(!path.isAbsolute(runtime.nativeMcpPrivateRoot??''))throw fail('MCP_PRIVATE_RUNTIME_REQUIRED');
  const store=await createNativeMcpPrivateStore({directory:job.registry,privateRoot:runtime.nativeMcpPrivateRoot});
  return store.locked.verifyRunConfig(ref,{expectedOwner:{agentId:job.agentId,sessionId:job.acpSessionId,runId:job.runId,epoch:job.epoch,generation:ref.generation},lease});
 });
}

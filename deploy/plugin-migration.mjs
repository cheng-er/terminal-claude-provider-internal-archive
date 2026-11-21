import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {constants} from 'node:os';
import {checkBridgeNode, cliCheck, desiredProvider, noLinks, registryGate, sourceCheck, tree, validate} from './engine.mjs';
import {sha} from './platform.mjs';

const migrate='migrate-plugin', update='update-plugin';
const beforeSwitch=['export-settings','disable-old-plugin','stop-daemon','verify-writers-exited','snapshot-and-mark-maintenance'];
const afterSwitch=['verify-revision','import-settings','publish-projections','stop-management-daemon','commit-activation'];
const stepsByOperation={
  [migrate]:[...beforeSwitch,'clear-provider-override','start-management-daemon','remove-directory-plugin','install-git-plugin',...afterSwitch],
  [update]:[...beforeSwitch,'start-management-daemon','update-git-plugin',...afterSwitch]
};
const paths=['home','source','state','registry','install','backup','evidence','privateRoot','paseoInstallRoot','oldRuntime','settings','config','legacyManifest','reviewedCli','nodePath','claudePath','stateRoot'];
const absolute=value=>typeof value==='string'&&path.isAbsolute(value)&&!value.includes('\0');
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function invalid(detail){throw Object.assign(Error('MIGRATION_SPEC_INVALID'),{code:'MIGRATION_SPEC_INVALID',detail});}
function inside(root,file){
  const rel=path.relative(root,file);
  return !rel||rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);
}
function prepare(spec){
  if(!object(spec)||![migrate,update].includes(spec.operation))invalid('operation');
  const s={...spec};
  for(const field of paths){
    if(!absolute(s[field]))invalid(field);
    s[field]=path.normalize(s[field]);
  }
  if(typeof s.commit!=='string'||!/^[a-f0-9]{40}$/.test(s.commit))invalid('commit');
  if(typeof s.remote!=='string'||!(/^(https:\/\/|file:\/\/\/)/.test(s.remote)&&URL.canParse(s.remote)))invalid('remote');
  if(typeof s.pluginPath!=='string'||!s.pluginPath||s.pluginPath.includes('\\')||/^[A-Za-z]:/.test(s.pluginPath)||s.pluginPath.startsWith('/')||s.pluginPath.split('/').includes('..')||s.pluginPath.includes('\0'))invalid('pluginPath');
  if(!object(s.rollbackArtifact)||!absolute(s.rollbackArtifact.path)||typeof s.rollbackArtifact.sha256!=='string'||!/^[0-9a-f]{64}$/.test(s.rollbackArtifact.sha256))invalid('rollbackArtifact');
  s.rollbackArtifact={...s.rollbackArtifact,path:path.normalize(s.rollbackArtifact.path)};
  if(!Array.isArray(s.protectedPaths)||!s.protectedPaths.every(absolute))invalid('protectedPaths');
  s.protectedPaths=s.protectedPaths.map(p=>path.normalize(p));
  if(s.operation===migrate){
    if(!absolute(s.liveDirectoryPlugin))invalid('liveDirectoryPlugin');
    s.liveDirectoryPlugin=path.normalize(s.liveDirectoryPlugin);
  }else if(Object.hasOwn(s,'liveDirectoryPlugin'))invalid('liveDirectoryPlugin');
  const readOnly=[...paths.filter(k=>k!=='evidence').map(k=>s[k]),...s.protectedPaths,s.rollbackArtifact.path];
  if(s.liveDirectoryPlugin)readOnly.push(s.liveDirectoryPlugin);
  const reports=['migration-preflight.json','migration-preview.json'].map(name=>path.join(s.evidence,name));
  if(readOnly.some(p=>reports.some(file=>inside(p,file)||inside(file,p))))invalid('evidence');
  try{
    validate(s);
  }catch(error){
    const fields={CLAUDE_MIN_VERSION_REQUIRED:'claudeMinVersion',GLOBAL_HOOK_OPTION_INVALID:'globalHooks',STOP_TIMEOUT_INVALID:'stopTimeoutMs',EXCLUDED_PIDS_INVALID:'excludePids',FAKE_CLAUDE_REQUIRES_REHEARSAL:'rehearsalFakeClaude',RUNTIME_LAYOUT:'oldRuntime',TARGET_COLLISION:'config'};
    if(Object.hasOwn(fields,error.code))invalid(fields[error.code]);
    return {s,issue:failure(error)};
  }
  return {s};
}
export function validateMigrationSpec(spec){return prepare(spec).s;}

function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(object(value))return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
export function migrationReviewHash(inputs){return sha(canonical(JSON.parse(JSON.stringify(inputs))));}

function record(s,result){
  const file=path.join(s.evidence,result.phase+'.json');
  noLinks(file);
  fs.mkdirSync(s.evidence,{recursive:true});
  fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n');
  return result;
}
function failure(error){
  const code=error?.code;
  if(typeof code==='string'&&/^[A-Z][A-Z0-9_]*$/.test(code)){
    if(!Object.hasOwn(constants.errno,code)&&!code.startsWith('ERR_'))return {code,detail:null};
    return {code:'PREFLIGHT_IO_ERROR',detail:code};
  }
  return {code:'PREFLIGHT_IO_ERROR',detail:'UNKNOWN'};
}
export async function migrationPreflight(spec,deps){
  const {s,issue}=prepare(spec),blockers=issue?[issue]:[],observed={};
  function block(code,detail=null){
    if(!blockers.some(b=>b.code===code&&isDeepStrictEqual(b.detail,detail)))blockers.push({code,detail});
  }
  async function check(run){try{await run();}catch(error){const {code,detail}=failure(error);block(code,detail);}}
  await check(()=>{observed.spec=migrationReviewHash(s);});
  await check(()=>{noLinks(s.nodePath);if(!checkBridgeNode(s))block('NODE_VERSION_UNSUPPORTED');});
  await check(()=>{
    const legacy=path.join(s.source,'provider/index.server.ts');
    noLinks(legacy);
    if(fs.statSync(legacy,{throwIfNoEntry:false})?.isFile())block('MIGRATION_CANDIDATE_NOT_PLUGIN');
  });
  await check(()=>{observed.source=migrationReviewHash(sourceCheck(s));});
  await check(()=>{observed.cli=migrationReviewHash(cliCheck(s,{}));});
  await check(()=>{observed.registry=migrationReviewHash(tree(s.registry));});
  await check(async()=>{
    const {active,gate}=await registryGate(s,path.resolve(import.meta.dirname,'../stage/terminal-chat'));
    if(active.length||!gate.safe)block('REGISTRY_ACTIVE_OR_UNSAFE');
  });
  await check(async()=>{
    const result=await deps.classify({registry:s.registry,agentsRoot:path.join(s.home,'agents')});
    observed.classify=migrationReviewHash(result);
    if(result.blocking)block('MAINTENANCE_DATA_BLOCKING',result.counts);
  });
  await check(async()=>{
    const list=await deps.pluginCli.list();
    const matches=list.filter(p=>p.id==='terminal-claude-provider');
    const row=matches.length===1?matches[0]:null, install=row?.installation, identity=install?.identity;
    observed.plugin=migrationReviewHash(row);
    observed.revision={found:!!row,enabled:row?.enabled??null,status:row?.status??null,kind:identity?.kind??null,currentRevision:install?.currentRevision??null};
    if(s.operation===migrate){
      if(identity?.kind!=='directory'||!absolute(identity.path)||path.relative(s.liveDirectoryPlugin,identity.path)!==''||!absolute(row.path)||path.relative(s.liveDirectoryPlugin,row.path)!==''||row.enabled!==true)block('PLUGIN_STATE_UNEXPECTED');
    }else{
      if(identity?.kind!=='git'||identity.remote!==s.remote)block('PLUGIN_STATE_UNEXPECTED');
      if(install?.currentRevision===s.commit)block('PLUGIN_ALREADY_AT_COMMIT','no-op');
    }
  });
  let providerNames;
  await check(()=>{
    const file=path.join(s.home,'config.json');
    noLinks(file);
    const bytes=fs.readFileSync(file);
    observed.configSha256=sha(bytes);
    const config=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
    const providers=config.agents?.providers===undefined?{}:config.agents.providers;
    if(!object(providers)){block('PROVIDER_OVERRIDE_DRIFT');return;}
    providerNames=Object.keys(providers).sort();
    observed.providers=migrationReviewHash(providers);
    if(s.operation===update){
      if(Object.hasOwn(providers,'terminal-claude'))block('PROVIDER_OVERRIDE_DRIFT');
    }else{
      const runtimeFile=path.join(s.registry,'terminal-chat-runtime.json');
      noLinks(runtimeFile);
      const runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));
      if(!isDeepStrictEqual(providers['terminal-claude'],desiredProvider(s,runtime)))block('PROVIDER_OVERRIDE_DRIFT');
    }
  });
  await check(async()=>{
    const reply=await deps.pluginCli.configGet('agents.providers');
    const value=reply?.set===false&&reply.value===undefined?{}:reply?.value;
    if(reply?.path!=='agents.providers'||typeof reply.set!=='boolean'||!object(value)||
       (providerNames&&!isDeepStrictEqual(providerNames,Object.keys(value).sort())))block('PROVIDER_OVERRIDE_DRIFT');
  });
  await check(()=>{
    const artifact=s.rollbackArtifact;
    noLinks(artifact.path);
    if(fs.statSync(artifact.path,{throwIfNoEntry:false})?.isFile())observed.rollbackArtifact=sha(fs.readFileSync(artifact.path));
    if(observed.rollbackArtifact!==artifact.sha256)block('ROLLBACK_ARTIFACT_INVALID');
  });
  await check(()=>{
    const tx=path.join(s.evidence,'migration-transaction.json');
    noLinks(tx);
    if(fs.statSync(tx,{throwIfNoEntry:false})&&JSON.parse(fs.readFileSync(tx,'utf8')).operation===s.operation)block('EVIDENCE_NOT_FRESH');
  });
  const sort=()=>blockers.sort((a,b)=>a.code<b.code?-1:a.code>b.code?1:0);
  const result={version:1,phase:'migration-preflight',operation:s.operation,ok:!blockers.length,blockers:sort(),observed};
  await check(()=>record(s,result));
  result.ok=!blockers.length;
  sort();
  return result;
}
export async function migrationPreview(spec,deps){
  const result=await migrationPreflight(spec,deps);
  if(!result.ok)throw Object.assign(Error('MIGRATION_PREFLIGHT_REQUIRED'),{code:'MIGRATION_PREFLIGHT_REQUIRED'});
  const steps=[...stepsByOperation[result.operation]], inputs={...result.observed,steps};
  return record(spec,{version:1,phase:'migration-preview',dryRun:true,operation:result.operation,steps,inputs,reviewHash:migrationReviewHash(inputs)});
}
export async function dispatchMigration(phase,spec,deps){
  if(phase!=='preflight'&&phase!=='preview')throw Error('MIGRATION_PHASE_NOT_IMPLEMENTED');
  if(!deps)throw Error('MIGRATION_NOT_WIRED');
  return phase==='preflight'?migrationPreflight(spec,deps):migrationPreview(spec,deps);
}

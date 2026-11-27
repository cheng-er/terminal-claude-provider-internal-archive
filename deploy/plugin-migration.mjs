import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {directProcessIdentity} from '../stage/terminal-chat/direct-mcp.mjs';
import {atomicJson} from '../stage/terminal-chat/registration.mjs';
import {cliStepFactory} from './plugin-migration-cli-steps.mjs';
import {activationPermitFile, maintenanceInProgress, pluginInstallPath, pluginProvider} from './plugin-migration-activation-contract.mjs';
import {maintenanceMarkerFile, readOrdinary} from './plugin-migration-data.mjs';
import {createLegacyFreezeStep} from './plugin-migration-steps.mjs';
import {checkBridgeNode, cliCheck, desiredProvider, globalHookPlan, noLinks, registryGate, sourceCheck, tree, validate} from './engine.mjs';
import {canonicalPath, fail, sha} from './platform.mjs';
import {rollbackJournalFile} from './plugin-migration-rollback-contract.mjs';
import {resolveReviewedHost,readInstallIdentity} from './reviewed-paseo.mjs';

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
  if(s.config.toLowerCase()!==path.join(s.home,'config.json').toLowerCase())invalid('config');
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
    if(!object(s.legacyHistory))invalid('legacyHistory');
    const historyKeys=Object.keys(s.legacyHistory);
    if(historyKeys.length!==3||!['sourceRoot','archiveParent','sourceDigest'].every(k=>Object.hasOwn(s.legacyHistory,k))||
      !absolute(s.legacyHistory.sourceRoot)||!absolute(s.legacyHistory.archiveParent)||
      typeof s.legacyHistory.sourceDigest!=='string'||!/^[0-9a-f]{64}$/.test(s.legacyHistory.sourceDigest))invalid('legacyHistory');
    s.legacyHistory={
      sourceRoot:path.normalize(s.legacyHistory.sourceRoot),
      archiveParent:path.normalize(s.legacyHistory.archiveParent),
      sourceDigest:s.legacyHistory.sourceDigest
    };
  }else{
    if(Object.hasOwn(s,'liveDirectoryPlugin'))invalid('liveDirectoryPlugin');
    if(Object.hasOwn(s,'legacyHistory'))invalid('legacyHistory');
  }
  const readOnly=[...paths.filter(k=>k!=='evidence').map(k=>s[k]),...s.protectedPaths,s.rollbackArtifact.path];
  if(s.liveDirectoryPlugin)readOnly.push(s.liveDirectoryPlugin);
  if(s.legacyHistory)readOnly.push(s.legacyHistory.sourceRoot,s.legacyHistory.archiveParent);
  const reports=['migration-preflight.json','migration-preview.json','migration-transaction.json','migration.lock','migration-rollback-preview.json','migration-rollback.json'].map(name=>path.join(s.evidence,name));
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
export function validateMigrationSpec(spec){
  const {s,issue}=prepare(spec);
  if(issue)invalid(issue.code);
  return s;
}

function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(object(value))return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
export function migrationReviewHash(inputs){return sha(canonical(JSON.parse(JSON.stringify(inputs))));}

export function record(s,result){
  const file=path.join(s.evidence,result.phase+'.json');
  noLinks(file);
  fs.mkdirSync(s.evidence,{recursive:true});
  fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n');
  return result;
}
export function projectError(error){
  return typeof error?.code==='string'&&typeof error.errno!=='number'&&typeof error.syscall!=='string';
}
function failure(error){
  if(projectError(error))return {code:error.code,detail:null};
  return {code:'PREFLIGHT_IO_ERROR',detail:typeof error?.code==='string'?error.code:'UNKNOWN'};
}
export async function migrationPreflight(spec,deps){
  return preflight(spec,deps,true);
}
async function preflight(spec,deps,persist){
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
  const reviewedHostOptions=deps.reviewedHostOptions??{};
  await check(()=>{observed.source=migrationReviewHash(sourceCheck(s,reviewedHostOptions));});
  await check(()=>{observed.cli=migrationReviewHash(cliCheck(s,reviewedHostOptions));});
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
  let pluginRow=null;
  await check(async()=>{
    const list=await deps.pluginCli.list();
    const matches=list.filter(p=>p.id==='terminal-claude-provider');
    const row=matches.length===1?matches[0]:null, install=row?.installation, identity=install?.identity;
    pluginRow=row;
    observed.plugin=migrationReviewHash(row);
    observed.revision={found:!!row,enabled:row?.enabled??null,status:row?.status??null,kind:identity?.kind??null,currentRevision:install?.currentRevision??null};
    if(s.operation===migrate){
      if(identity?.kind!=='directory'||!absolute(identity.path)||path.relative(s.liveDirectoryPlugin,identity.path)!==''||!absolute(row.path)||path.relative(s.liveDirectoryPlugin,row.path)!==''||row.enabled!==true)block('PLUGIN_STATE_UNEXPECTED');
    }else{
      if(identity?.kind!=='git'||identity.remote!==s.remote)block('PLUGIN_STATE_UNEXPECTED');
      if(install?.currentRevision===s.commit)block('PLUGIN_ALREADY_AT_COMMIT','no-op');
    }
  });
  await check(()=>{
    const readOptJson=file=>{
      noLinks(file);
      if(!fs.statSync(file,{throwIfNoEntry:false}))return {};
      return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    };
    const settings=readOptJson(s.settings);
    const runtimeFile=path.join(s.registry,'terminal-chat-runtime.json');
    noLinks(runtimeFile);
    const runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));
    const manifest=readOptJson(s.legacyManifest);
    const plan=globalHookPlan(s,settings,runtime,manifest);
    observed.globalHooks=migrationReviewHash(plan);
    if(plan.state==='present')block('GLOBAL_HOOKS_PRESENT');
  });
  await check(()=>{
    const runtimeFile=path.join(s.registry,'terminal-chat-runtime.json');
    noLinks(runtimeFile);
    const runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));
    let endpoint;
    try{endpoint=new URL(runtime?.url);}catch{endpoint=null;}
    if(typeof runtime?.registry!=='string'||canonicalPath(runtime.registry)!==canonicalPath(s.registry)||
      !endpoint||endpoint.protocol!=='ws:'||!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname)||
      endpoint.username||endpoint.password||endpoint.search||endpoint.hash){
      block('HOME_BINDING_MISMATCH');
    }
  });
  await check(()=>{
    const dir=path.join(s.home,'plugin-settings','terminal-claude-provider');
    noLinks(dir);
    observed.pluginSettings=fs.statSync(dir,{throwIfNoEntry:false})?migrationReviewHash(tree(dir)):null;
  });
  await check(async()=>{
    if(s.operation===migrate){
      const plan=await createLegacyFreezeStep(s.legacyHistory).plan();
      if(!plan.ok){block(plan.code);return;}
      observed.legacyHistory=migrationReviewHash(plan.summary);
    }else{
      observed.legacyHistory=null;
    }
  });
  await check(()=>{
    if(maintenanceInProgress(s))block('MAINTENANCE_IN_PROGRESS');
    const marker=readOrdinary(maintenanceMarkerFile(s));
    const permit=readOrdinary(activationPermitFile(s));
    observed.maintenance={marker:marker===null?null:sha(marker),permit:permit===null?null:sha(permit)};
  });
  let providerNames;
  await check(()=>{
    const file=path.join(s.home,'config.json');
    noLinks(file);
    const bytes=fs.readFileSync(file);
    observed.configSha256=sha(bytes);
    const config=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
    observed.pluginsEnabled=config.pluginsEnabled??null;
    if(config.pluginsEnabled!==true)block('PLUGINS_NOT_ENABLED');
    const providers=config.agents?.providers===undefined?{}:config.agents.providers;
    if(!object(providers)){block('PROVIDER_OVERRIDE_DRIFT');return;}
    providerNames=Object.keys(providers).sort();
    observed.providers=migrationReviewHash(providers);
    const runtimeFile=path.join(s.registry,'terminal-chat-runtime.json');
    noLinks(runtimeFile);
    const runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));
    if(s.operation===update){
      const installPath=pluginInstallPath(s,pluginRow);
      if(!isDeepStrictEqual(providers['terminal-claude'],pluginProvider(s,runtime,installPath)))block('PROVIDER_OVERRIDE_DRIFT');
    }else{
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
  if(persist)await check(()=>record(s,result));
  result.ok=!blockers.length;
  sort();
  return result;
}
export async function migrationPreview(input,deps){
  const spec=validateMigrationSpec(input),initial=checkHostAndVersionGate(spec,null,deps);
  const lock=path.join(spec.evidence,'migration.lock');
  fs.mkdirSync(spec.evidence,{recursive:true});
  const stale=claim(lock,owner());
  try{
    checkHostAndVersionGate(spec,{reviewedHost:initial},deps);
    const result=await preflight(spec,deps,false);
    checkHostAndVersionGate(spec,{reviewedHost:initial},deps);
    if(!result.ok)fail('MIGRATION_PREFLIGHT_REQUIRED');
    const options=deps.reviewedHostOptions??{};
    if(migrationReviewHash(sourceCheck(spec,options))!==result.observed.source)fail('REVIEWED_SOURCE_CHANGED');
    if(migrationReviewHash(cliCheck(spec,options))!==result.observed.cli)fail('REVIEWED_CLI_CHANGED');
    const steps=[...stepsByOperation[result.operation]],inputs={...result.observed,reviewedHost:initial,steps};
    const report={version:1,phase:'migration-preview',dryRun:true,operation:result.operation,steps,inputs,reviewHash:migrationReviewHash(inputs)};
    record(spec,result);
    return record(spec,report);
  }finally{
    if(stale)await atomicJson(lock,stale);
    else fs.unlinkSync(lock);
  }
}
async function preview(spec,deps,persist){
  const initial=checkHostAndVersionGate(spec,null,deps);
  const result=await preflight(spec,deps,persist);
  checkHostAndVersionGate(spec,{reviewedHost:initial},deps);
  if(!result.ok)throw Object.assign(Error('MIGRATION_PREFLIGHT_REQUIRED'),{code:'MIGRATION_PREFLIGHT_REQUIRED'});
  const steps=[...stepsByOperation[result.operation]], inputs={...result.observed,reviewedHost:initial,steps};
  const report={version:1,phase:'migration-preview',dryRun:true,operation:result.operation,steps,inputs,reviewHash:migrationReviewHash(inputs)};
  return persist?record(spec,report):report;
}

const transactionFile='migration-transaction.json';
export function readRecord(file,invalidCode='MIGRATION_JOURNAL_INCOMPLETE'){
  noLinks(file);
  try{
    const record=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!object(record))fail(invalidCode);
    return record;
  }catch(error){
    if(error.code==='ENOENT')return null;
    if(error instanceof SyntaxError)fail(invalidCode);
    throw error;
  }
}
let selfIdentity;
export function owner(){
  selfIdentity??=directProcessIdentity(process.pid);
  if(!selfIdentity)fail('PROCESS_IDENTITY_INCOMPLETE');
  return {pid:selfIdentity.pid,createdAt:selfIdentity.createdAt};
}
export function readLock(file){
  const current=readRecord(file,'MIGRATION_LOCKED');
  if(!current)return null;
  if(!Number.isSafeInteger(current.pid)||current.pid<=0||typeof current.createdAt!=='string')fail('MIGRATION_LOCKED');
  const live=current.pid===process.pid?owner():directProcessIdentity(current.pid);
  if(live?.createdAt===current.createdAt)fail('MIGRATION_LOCKED');
  return current;
}
function createLock(file,identity){
  noLinks(file);
  let fd;
  try{fd=fs.openSync(file,'wx');}
  catch(error){if(error.code==='EEXIST')return false;throw error;}
  try{
    try{fs.writeFileSync(fd,JSON.stringify(identity));}
    finally{fs.closeSync(fd);}
  }catch(error){fs.unlinkSync(file);throw error;}
  return true;
}
export function claim(file,identity){
  if(createLock(file,identity))return null;
  const dead=readLock(file);
  if(!dead)return claim(file,identity);
  const guard=file+'.recover';
  claim(guard,identity);
  try{
    const prior=readLock(file);
    if(prior)fs.unlinkSync(file);
    if(!createLock(file,identity))fail('MIGRATION_LOCKED');
    return prior;
  }finally{fs.unlinkSync(guard);}
}
function checkSteps(tx,spec){
  const names=stepsByOperation[spec.operation];
  if(tx.version!==1||tx.operation!==spec.operation||!Array.isArray(tx.steps)||tx.steps.length!==names.length||
    !tx.steps.every((row,i)=>row?.name===names[i]&&['pending','applying','applied','verified','failed'].includes(row.state)))fail('MIGRATION_JOURNAL_INCOMPLETE');
}
const hex64=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
function reviewedHostFrom(resolved){
  return {
    version:resolved.version,
    paseoExe:{sha256:resolved.entry.installIdentity.paseoExe.sha256},
    appAsar:{sha256:resolved.entry.installIdentity.appAsar.sha256}
  };
}
function checkRecordedReviewedHost(recorded,current){
  if(!object(recorded)||typeof recorded.version!=='string'||!recorded.version||
    !object(recorded.paseoExe)||!object(recorded.appAsar)||
    !hex64(recorded.paseoExe.sha256)||!hex64(recorded.appAsar.sha256)){
    fail('MIGRATION_JOURNAL_INCOMPLETE');
  }
  if(recorded.paseoExe.sha256!==current.paseoExe.sha256||recorded.appAsar.sha256!==current.appAsar.sha256){
    fail('REVIEWED_HOST_CHANGED');
  }
}
export function checkHostAndVersionGate(spec,tx,deps={}){
  const options=deps.reviewedHostOptions??{};
  let resolved;
  try{resolved=resolveReviewedHost({paseoInstallRoot:spec.paseoInstallRoot,rehearsalRoot:spec.rehearsalRoot},options);}
  catch(error){
    if(tx?.reviewedHost&&['REVIEWED_HOST_UNKNOWN','REVIEWED_HOST_BUILD_MISMATCH'].includes(error?.code)){
      const identity=(options.readIdentity??readInstallIdentity)(spec.paseoInstallRoot);
      checkRecordedReviewedHost(tx.reviewedHost,{paseoExe:identity.paseoExe,appAsar:identity.appAsar});
    }
    throw error;
  }
  const current=reviewedHostFrom(resolved);
  if(tx&&Object.hasOwn(tx,'reviewedHost'))checkRecordedReviewedHost(tx.reviewedHost,current);
  const source=sourceCheck(spec,options),cli=cliCheck(spec,options);
  if(tx&&Object.hasOwn(tx,'reviewHash')){
    const reviewed=readRecord(path.join(spec.evidence,'migration-preview.json'));
    if(!reviewed?.inputs||reviewed.reviewHash!==tx.reviewHash||migrationReviewHash(reviewed.inputs)!==tx.reviewHash)fail('MIGRATION_REVIEW_MISMATCH');
    checkRecordedReviewedHost(reviewed.inputs.reviewedHost,current);
    if(migrationReviewHash(source)!==reviewed.inputs.source)fail('REVIEWED_SOURCE_CHANGED');
    if(migrationReviewHash(cli)!==reviewed.inputs.cli)fail('REVIEWED_CLI_CHANGED');
  }
  return current;
}
function resumable(tx,spec,reviewHash){
  if(tx.operation!==spec.operation||tx.reviewHash!==reviewHash)fail('MIGRATION_REVIEW_MISMATCH');
  if(tx.status==='failed')fail('MIGRATION_FAILED_NEEDS_ROLLBACK');
  checkSteps(tx,spec);
  if(tx.status==='applied'){
    if(!tx.steps.every(s=>s.state==='verified'))fail('MIGRATION_JOURNAL_INCOMPLETE');
    return false;
  }
  if(!['interrupted','running'].includes(tx.status))fail('MIGRATION_JOURNAL_INCOMPLETE');
  return true;
}
function resolveStep(name,context,stepFactory){
  const step=stepFactory(name,context)??(stepFactory!==cliStepFactory&&cliStepFactory(name,context));
  if(!step||step.name!==name)fail('MIGRATION_NOT_WIRED');
  return step;
}
export function checked(result){
  if(result?.ok===false||result?.code&&result.ok!==true)fail(result.code??'MIGRATION_STEP_FAILED');
  return result;
}
export function requireOk(result){
  if(result?.ok!==true)fail(result?.code??'MIGRATION_STEP_FAILED');
}
export function serializablePlan(result){
  let decoded;
  try{decoded=JSON.parse(JSON.stringify(result));}
  catch{fail('MIGRATION_PLAN_NOT_SERIALIZABLE');}
  if(!object(decoded)||!isDeepStrictEqual(result,decoded))fail('MIGRATION_PLAN_NOT_SERIALIZABLE');
  return decoded;
}
async function runStep(row,step,save,readPlan,beforeApply){
  if(row.state==='pending'){
    row.plan=serializablePlan(checked(await step.plan()));
    row.code=null;
  }else{
    if(!['applying','applied'].includes(row.state)||!row.plan)fail('MIGRATION_JOURNAL_INCOMPLETE');
    if((await step.verify(readPlan())).ok){
      row.state='verified';
      await save();
      return;
    }
  }
  row.state='applying';
  await save();
  const plan=readPlan();
  try{beforeApply();}
  catch(error){return {error};}
  const result=checked(await step.apply(plan));
  row.journal=result.journal;
  row.state='applied';
  await save();
  requireOk(await step.verify(readPlan()));
  row.state='verified';
  await save();
}
export async function migrationApply(input,deps,{reviewHash,stepFactory=cliStepFactory}={}){
  const spec=validateMigrationSpec(input);
  if(readRecord(rollbackJournalFile(spec))!==null)fail('MIGRATION_ROLLBACK_STARTED');
  const context={spec,deps};
  const file=path.join(spec.evidence,transactionFile),lock=path.join(spec.evidence,'migration.lock');
  let tx=readRecord(file);
  let reviewed,previewError,accepted;
  if(tx)resumable(tx,spec,reviewHash);
  readLock(lock);
  if(!tx){
    accepted=readRecord(path.join(spec.evidence,'migration-preview.json'));
    if(!accepted?.inputs||accepted.reviewHash!==reviewHash||migrationReviewHash(accepted.inputs)!==reviewHash)fail('STALE_MIGRATION_PREVIEW');
    checkHostAndVersionGate(spec,{reviewedHost:accepted.inputs.reviewedHost,reviewHash},deps);
    try{reviewed=await preview(spec,deps,false);}
    catch(error){previewError=error;}
    readLock(lock);
    tx=readRecord(file);
    if(!tx){
      if(previewError)throw previewError;
      if(reviewed.reviewHash!==reviewHash)fail('STALE_MIGRATION_PREVIEW');
    }
  }
  if(tx)checkHostAndVersionGate(spec,tx,deps);
  fs.mkdirSync(spec.evidence,{recursive:true});
  const stale=claim(lock,owner());
  try{
    if(readRecord(rollbackJournalFile(spec))!==null)fail('MIGRATION_ROLLBACK_STARTED');
    tx=readRecord(file);
    let currentHost;
    if(tx){
      const pending=resumable(tx,spec,reviewHash);
      currentHost=checkHostAndVersionGate(spec,tx,deps);
      if(!pending)return tx;
    }else{
      if(previewError)throw previewError;
      if(!reviewed||reviewed.reviewHash!==reviewHash)fail('STALE_MIGRATION_PREVIEW');
      currentHost=checkHostAndVersionGate(spec,{reviewedHost:accepted.inputs.reviewedHost,reviewHash},deps);
    }
    const backfillReviewedHost=Boolean(tx)&&!Object.hasOwn(tx,'reviewedHost');
    tx??={version:1,operation:spec.operation,reviewHash,status:'running',reviewedHost:currentHost,steps:stepsByOperation[spec.operation].map(name=>({name,state:'pending',plan:null,journal:null,code:null}))};
    if(backfillReviewedHost)tx.reviewedHost=currentHost;
    if(stale)(tx.recoveredLocks??=[]).push({pid:stale.pid,createdAt:stale.createdAt});
    tx.status='running';
    const save=()=>atomicJson(file,tx);
    if(backfillReviewedHost)await save();
    for(const [index,row] of tx.steps.entries()){
      if(row.state==='verified')continue;
      const guard=()=>checkHostAndVersionGate(spec,tx,deps);
      guard();
      const readPlan=()=>readRecord(file).steps[index].plan;
      const previousState=row.state;
      let rejected;
      try{rejected=await runStep(row,resolveStep(row.name,context,stepFactory),save,readPlan,guard);}
      catch(error){
        if(error?.code==='MIGRATION_PLAN_NOT_SERIALIZABLE')throw error;
        if(projectError(error)){
          if(row.state==='pending'){row.plan=null;row.code=error.code;tx.status='interrupted';}
          else{row.state='failed';row.code=error.code;tx.status='failed';}
        }else tx.status='interrupted';
        await save();
        throw error;
      }
      if(rejected){
        const {error}=rejected;
        row.state=previousState;
        if(previousState==='pending')row.plan=null;
        row.code=projectError(error)?error.code:null;
        tx.status='interrupted';
        await save();
        throw error;
      }
    }
    tx.status='applied';
    await save();
    return tx;
  }finally{fs.unlinkSync(lock);}
}
export async function migrationVerify(input,deps,{stepFactory=cliStepFactory}={}){
  const spec=validateMigrationSpec(input),lock=path.join(spec.evidence,'migration.lock');
  const context={spec,deps},stale=claim(lock,owner());
  try{
    if(readRecord(rollbackJournalFile(spec))!==null)fail('MIGRATION_ROLLBACK_STARTED');
    const tx=readRecord(path.join(spec.evidence,transactionFile));
    if(tx?.status!=='applied')fail('MIGRATION_NOT_APPLIED');
    checkSteps(tx,spec);
    if(!tx.steps.every(row=>row.state==='verified'))fail('MIGRATION_JOURNAL_INCOMPLETE');
    if(!Object.hasOwn(tx,'reviewedHost'))fail('MIGRATION_JOURNAL_INCOMPLETE');
    checkHostAndVersionGate(spec,tx,deps);
    const reviewed=readRecord(path.join(spec.evidence,'migration-preview.json'));
    if(!reviewed?.inputs||reviewed.reviewHash!==tx.reviewHash||migrationReviewHash(reviewed.inputs)!==tx.reviewHash)fail('MIGRATION_REVIEW_MISMATCH');
    for(const row of tx.steps){
      checkHostAndVersionGate(spec,tx,deps);
      const step=resolveStep(row.name,context,stepFactory);
      if(step.final)requireOk(await step.final(row.plan));
    }
    checkHostAndVersionGate(spec,tx,deps);
    const revision=deps.pluginRevision(await deps.pluginCli.list());
    if(revision.currentRevision!==spec.commit)fail('MIGRATION_REVISION_MISMATCH');
    return {ok:true};
  }finally{
    if(stale)await atomicJson(lock,stale);
    else fs.unlinkSync(lock);
  }
}

export async function dispatchMigration(phase,spec,deps,options){
  const handler={preflight:migrationPreflight,preview:migrationPreview,apply:migrationApply,verify:migrationVerify};
  if(!Object.hasOwn(handler,phase))fail('MIGRATION_PHASE_NOT_IMPLEMENTED');
  if(!deps)fail('MIGRATION_NOT_WIRED');
  return handler[phase](spec,deps,options);
}

// Component-only field review. No daemon, value-bearing report, or production API.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {planHandlePatch} from '../../stage/terminal-chat/native-migration-export.mjs';

const object=v=>v!==null&&typeof v==='object';
const stable=v=>JSON.stringify(v,(_,x)=>x&&!Array.isArray(x)&&typeof x==='object'?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b))):x);
const hash=v=>createHash('sha256').update(v).digest('hex');
const hashValue=v=>v===undefined?null:hash(stable(v));
const escaped=k=>k.replace(/~/g,'~0').replace(/\//g,'~1');
function leaves(value,prefix='',out=new Map()){
 if(object(value)&&Object.keys(value).length)for(const [k,v]of Object.entries(value))leaves(v,prefix+'/'+escaped(k),out);
 else out.set(prefix,value);return out;
}
function expectedTransition(before,chain,controlsFromFeatures){
 const e=structuredClone(before);
 if(chain==='cold-load'){
  if(e.config&&Object.hasOwn(e.config,'featureValues')){const {featureValues,...rest}=e.config;e.config=featureValues&&Object.keys(featureValues).length?{...rest,providerOptions:{...featureValues,...rest.providerOptions}}:rest;}
  if(Object.hasOwn(e,'features')){if(e.controls===undefined&&controlsFromFeatures)e.controls=controlsFromFeatures(e.features);delete e.features;}
 }
 if(chain==='title-write')e.title='SYNTHETIC-FIELD-REVIEW';
 if(chain==='apply-snapshot'){
  if(Number.isFinite(Date.parse(e.updatedAt)))e.updatedAt=new Date(e.updatedAt).toISOString();e.lastActivityAt=e.updatedAt;e.lastUserMessageAt=e.lastUserMessageAt&&Number.isFinite(Date.parse(e.lastUserMessageAt))?new Date(e.lastUserMessageAt).toISOString():e.lastUserMessageAt??null;e.lastModeId=e.lastModeId??e.config?.modeId??null;
  if(e.config){for(const k of ['modeId','model','thinkingOptionId','systemPrompt','mcpServers'])if(!e.config[k])delete e.config[k];if(e.config.providerOptions===null)delete e.config.providerOptions;if(!Object.keys(e.config).length)e.config=null;}
  e.controls??=[];if(e.lastError===null)delete e.lastError;e.requiresAttention??=false;
  if(!e.requiresAttention){e.attentionReason=null;e.attentionTimestamp=null;}
  if(e.background===false)delete e.background;
  if(e.persistence?.metadata&&stable(e.persistence.metadata)==='{}')delete e.persistence.metadata;
  if(e.resumeOnStartup===true&&['idle','error'].includes(e.lastStatus))e.resumeOnStartup=false;
 }
 return e;
}
export function classifyTransition(before,after,chain,controlsFromFeatures,parseFeature){
 const a=leaves(before),b=leaves(after),expected=leaves(expectedTransition(before,chain,controlsFromFeatures));
 const featureFields=before.features&&parseFeature?leaves(before.features.map(parseFeature),'/features'):new Map();
 return [...new Set([...a.keys(),...b.keys()])].sort().map(p=>{
  const beforeHash=hashValue(a.get(p)),afterHash=hashValue(b.get(p)),expectedHash=hashValue(expected.get(p));
  let classification='retained';
  if(beforeHash!==afterHash){
   if(beforeHash!==expectedHash&&afterHash===expectedHash&&(!p.startsWith('/features/')||featureFields.has(p)))classification=chain==='title-write'?'expected-operation':'contract-normalization';
   else classification=!b.has(p)?(chain==='cold-load'?'unrecognized-field-loss':'unexplained-loss'):!a.has(p)?'unexplained-addition':'unexplained-change';
  }
  return {path:p,classification,beforeHash,afterHash};
 });
}
const blocking=r=>['unrecognized-field-loss','unexplained-loss','unexplained-addition','unexplained-change'].includes(r.classification);
function runtimeInput(r){
 return {id:r.id,provider:r.provider,cwd:r.cwd,workspaceId:r.workspaceId,createdAt:new Date(r.createdAt),updatedAt:new Date(r.updatedAt),lastUserMessageAt:r.lastUserMessageAt?new Date(r.lastUserMessageAt):null,
  config:{...r.config,provider:r.provider,cwd:r.cwd,title:r.title},labels:r.labels,metadata:r.metadata,lifecycle:r.lastStatus,currentModeId:r.lastModeId,launchEnv:r.launchEnv,runtimeInfo:r.runtimeInfo,controls:r.controls,persistence:r.persistence,lastError:r.lastError,
  attention:{requiresAttention:r.requiresAttention??false,attentionReason:r.attentionReason,attentionTimestamp:r.attentionTimestamp?new Date(r.attentionTimestamp):undefined},internal:r.internal,background:r.background,owner:r.owner};
}
export async function auditFieldPair({root,ownershipFile,ownerToken,file,AgentStorage,controlsFromFeatures,parseFeature,componentHashes,logger}){
 const parent=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../artifacts/m6-c/rehearsal-fixtures'),relative=path.relative(parent,root);
 if(!relative||relative.startsWith('..')||path.isAbsolute(relative)||!path.basename(root).startsWith('case-'))throw Error('OWNERSHIP_REQUIRED');
 const marker=JSON.parse(fs.readFileSync(ownershipFile));if(marker.kind!=='m6-c-synthetic-fixture'||marker.root!==root||marker.ownerToken!==ownerToken)throw Error('OWNERSHIP_REQUIRED');
 const rel=path.relative(root,file);if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||fs.realpathSync(file)!==file)throw Error('OUTSIDE_OWNED_ROOT');
 const bytes=fs.readFileSync(file),raw=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
 const patch=planHandlePatch(raw,{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId'},raw.persistence.sessionId),converted=structuredClone(raw);
 for(const op of patch.operations){const keys=op.path.split('/').slice(1);let at=converted;for(const k of keys.slice(0,-1))at=at[k]??={};at[keys.at(-1)]=op.value;}
 const work=path.join(root,'field-audit-'+randomUUID()),arms=[],snapshots=[];
 for(const [name,input]of [['legacy',raw],['converted',converted]]){
  const agents=path.join(work,name,'agents'),seed=new AgentStorage(agents,logger);await seed.initialize();await seed.upsert(input);
  const recordFile=seed.buildRecordPath(input),cold=new AgentStorage(agents,logger);await cold.initialize();const loaded=await cold.get(input.id);
  await cold.setTitle(input.id,'SYNTHETIC-FIELD-REVIEW');const titled=JSON.parse(fs.readFileSync(recordFile,'utf8'));
  const reloaded=new AgentStorage(agents,logger);await reloaded.initialize();const runtime=runtimeInput(await reloaded.get(input.id));await reloaded.applySnapshot(runtime);
  const snapshot=JSON.parse(fs.readFileSync(recordFile,'utf8')),stages=[input,loaded,titled,snapshot];snapshots.push(stages);
  arms.push({arm:name,transitions:['cold-load','title-write','apply-snapshot'].map((chain,i)=>({chain,rows:classifyTransition(stages[i],stages[i+1],chain,controlsFromFeatures,parseFeature)}))});
 }
 const crossArm=[];
 for(let i=0;i<4;i++){
  const a=leaves(snapshots[0][i]),b=leaves(snapshots[1][i]);
  for(const p of [...new Set([...a.keys(),...b.keys()])].sort())if(hashValue(a.get(p))!==hashValue(b.get(p))){
   const emptyMetadataExpansion=p==='/persistence/metadata'&&stable(a.get(p))==='{}'&&[...b.keys()].some(k=>k.startsWith('/persistence/metadata/pluginProviderPersistence/'));
   crossArm.push({stage:['source','cold-load','title-write','apply-snapshot'][i],path:p,classification:p==='/persistence/sessionId'||p==='/persistence/metadata/pluginProviderPersistence'||p.startsWith('/persistence/metadata/pluginProviderPersistence/')||emptyMetadataExpansion?'migration-target':!b.has(p)?'migration-additional-loss':'migration-additional-change',beforeHash:hashValue(a.get(p)),afterHash:hashValue(b.get(p))});
  }
 }
 const all=arms.flatMap(a=>a.transitions.flatMap(t=>t.rows)),paths=items=>[...new Set(items.map(r=>r.path))].sort();
 return {schemaVersion:1,kind:'official-field-review',engine:'m6-c-field-boundary-v1',scope:'component-only',productVersion:'0.16.0-beta.1',componentHashes,sourceSHA256:hash(bytes),
  arms,crossArm,baselineLossPaths:paths(arms[0].transitions.flatMap(t=>t.rows).filter(r=>blocking(r)&&r.afterHash===null)),normalizationPaths:paths(all.filter(r=>r.classification==='contract-normalization')),
  migrationAdditionalLossPaths:paths(crossArm.filter(r=>r.classification==='migration-additional-loss')),migrationAdditionalChangePaths:paths(crossArm.filter(r=>r.classification==='migration-additional-change')),
  blockingPaths:paths([...all.filter(blocking),...crossArm.filter(r=>r.classification!=='migration-target')]),daemonRestoreVerified:false};
}

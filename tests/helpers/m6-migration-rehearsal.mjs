// TEST ONLY. No CLI, daemon, public apply, or arbitrary storage-root support.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {planHandlePatch,MIGRATION_COMPONENT_PINS} from '../../stage/terminal-chat/native-migration-export.mjs';

export const fixtureParent=path.join(fs.realpathSync(os.tmpdir()),'m6-c-rehearsal-fixtures');
const createdFixtures=[];
export function cleanupFixtures(){
 while(createdFixtures.length)fs.rmSync(createdFixtures.pop(),{recursive:true,force:true});
 try{if(fs.existsSync(fixtureParent)&&fs.readdirSync(fixtureParent).length===0)fs.rmdirSync(fixtureParent);}catch{}
}
const electron='C:/Program Files/Paseo/Paseo.exe';
const server='C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/server';
const digest=b=>createHash('sha256').update(b).digest('hex');
const parse=b=>JSON.parse(b.toString('utf8').replace(/^\uFEFF/,''));
const json=b=>Buffer.from(JSON.stringify(b,null,2));
const fail=code=>{throw Error(code);};
const descendant=(root,p)=>{const r=path.relative(root,p);return r!==''&&r!=='..'&&!r.startsWith('..'+path.sep)&&!path.isAbsolute(r);};
const ref=(root,p)=>path.relative(root,p).split(path.sep).join('/');
const resolved=(root,r)=>{const p=path.resolve(root,r);if(!descendant(root,p))fail('OUTSIDE_OWNED_ROOT');return p;};
function guard(o){
 if(!o||!path.isAbsolute(o.root)||!descendant(fixtureParent,path.resolve(o.root))||!path.basename(o.root).startsWith('case-'))fail('OWNERSHIP_REQUIRED');
 const root=path.resolve(o.root);
 if(fs.realpathSync(root).toLowerCase()!==root.toLowerCase())fail('OWNERSHIP_REQUIRED');
 for(const key of ['ownershipFile','sourceRoot','agentsRoot','transactionRoot','versionFile','configFile','candidateFile','unmodifiedFile'])if(!path.isAbsolute(o[key]??'')||!descendant(root,o[key]))fail('OUTSIDE_OWNED_ROOT');
 if(o.ownershipFile!==path.join(root,'.m6-c-owner.json')||o.sourceRoot!==path.join(root,'source')||o.transactionRoot!==path.join(root,'transaction'))fail('OWNERSHIP_REQUIRED');
 if(!fs.existsSync(o.ownershipFile))fail('OWNERSHIP_REQUIRED');
 const marker=parse(fs.readFileSync(o.ownershipFile));
 if(marker.kind!=='m6-c-synthetic-fixture'||marker.root!==root||marker.ownerToken!==o.ownerToken)fail('OWNERSHIP_REQUIRED');
 if(!Array.isArray(o.records)||!o.records.length||o.records.some(f=>!path.isAbsolute(f)||!descendant(o.agentsRoot,f)))fail('OUTSIDE_OWNED_ROOT');
 if(new Set(o.records).size!==o.records.length)fail('DUPLICATE_TARGET');
 for(const p of [o.agentsRoot,o.versionFile,o.configFile,o.candidateFile,o.unmodifiedFile,...o.records])if(!descendant(o.sourceRoot,p))fail('OUTSIDE_OWNED_ROOT');
 // Check every existing ancestor, including transaction/backup components.
 const scan=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=path.join(d,e.name);if(e.isSymbolicLink())fail('SYMLINK_FORBIDDEN');if(e.isDirectory())scan(f);else if(!e.isFile())fail('SPECIAL_FILE_FORBIDDEN');}};scan(root);
}
function component(o,request){
 guard(o);
 const code=`(async()=>{
 const fs=require('fs'),crypto=require('crypto'),path=require('path');const base=${JSON.stringify(server)},input=${JSON.stringify(request)},root=${JSON.stringify(o.root)},agents=${JSON.stringify(o.agentsRoot)};
 const version=JSON.parse(fs.readFileSync(base+'/package.json')).version,pins=${JSON.stringify(MIGRATION_COMPONENT_PINS)};
 if(!Object.hasOwn(pins,version)||${JSON.stringify(request.mode==='seed'?null:parse(fs.readFileSync(o.versionFile)).version)}!==null&&version!==${JSON.stringify(request.mode==='seed'?null:parse(fs.readFileSync(o.versionFile)).version)})throw Error('OFFICIAL_VERSION_MISMATCH');
 const pinned=pins[version];for(const [f,h]of Object.entries(pinned))if(crypto.createHash('sha256').update(fs.readFileSync(base+'/'+f)).digest('hex')!==h)throw Error('OFFICIAL_HASH_MISMATCH');
 const inside=p=>{const r=path.relative(root,p);if(!r||r==='..'||r.startsWith('..'+path.sep)||path.isAbsolute(r))throw Error('OUTSIDE_OWNED_ROOT');};
 if(input.injectWriteFailure){const rename=fs.promises.rename;fs.promises.rename=async(a,b)=>{if(b===input.file)throw Object.assign(Error('INJECTED_WRITE_FAILURE'),{code:'EIO'});return rename(a,b);};}
 const {AgentStorage}=await import('file:///C:/Program%20Files/Paseo/resources/app.asar/node_modules/@getpaseo/server/dist/server/server/agent/agent-storage.js');
 const logger={child(){return this},error(){throw Error('OFFICIAL_PARSE_FAILURE')},warn(){throw Error('OFFICIAL_WARNING')}};const s=new AgentStorage(agents,logger);await s.initialize();
 if(input.mode==='seed'){const files=[];for(const record of input.records){const file=s.buildRecordPath(record);inside(file);await s.upsert(record);files.push(file);}process.stdout.write(JSON.stringify({files,version}));}
 else if(input.mode==='upsert'){inside(input.file);if(s.buildRecordPath(input.record)!==input.file)throw Error('RELOCATION_FORBIDDEN');await s.upsert(input.record);process.stdout.write(JSON.stringify({written:true}));}
 else if(input.mode==='reload-rewrite'){inside(input.file);const loaded=await s.get(input.agentId);const loadedUnknownField=Object.hasOwn(loaded,'unknownFutureField');await s.setTitle(input.agentId,'SYNTHETIC-RELOADED');const raw=JSON.parse(fs.readFileSync(input.file,'utf8'));process.stdout.write(JSON.stringify({loadedUnknownField,persistedUnknownField:Object.hasOwn(raw,'unknownFutureField'),sameAgentId:raw.id===input.agentId}));}
 else if(input.mode==='field-audit'){inside(input.file);const {auditFieldPair}=await import(${JSON.stringify(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)),'m6-field-boundaries.mjs')).href)});const {controlsFromFeatures}=await import('file:///C:/Program%20Files/Paseo/resources/app.asar/node_modules/@getpaseo/protocol/dist/option-controls.js');const {AgentFeatureSchema}=await import('file:///C:/Program%20Files/Paseo/resources/app.asar/node_modules/@getpaseo/server/dist/server/server/messages.js');const result=await auditFieldPair({root,ownershipFile:${JSON.stringify(o.ownershipFile)},ownerToken:${JSON.stringify(o.ownerToken)},file:input.file,AgentStorage,controlsFromFeatures,parseFeature:f=>AgentFeatureSchema.parse(f),productVersion:version,componentHashes:pinned,logger});process.stdout.write(JSON.stringify(result));}
 else throw Error('UNKNOWN_TEST_COMPONENT_MODE');
 })().catch(e=>{process.stdout.write(JSON.stringify({error:/^[A-Z0-9_]+$/.test(e.message)?e.message:'OFFICIAL_WRITE_FAILED'}));process.exitCode=1;});`;
 const p=spawnSync(electron,['-'],{input:code,encoding:'utf8',env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});
 let result;try{result=JSON.parse(p.stdout);}catch{fail('OFFICIAL_COMPONENT_PROTOCOL_FAILURE');}
 if(p.status!==0||p.stderr||result.error)fail(result.error??'OFFICIAL_WRITE_FAILED');return result;
}
export function createFixture(count=2){
 fs.mkdirSync(fixtureParent,{recursive:true});const root=fs.mkdtempSync(path.join(fixtureParent,'case-')),sourceRoot=path.join(root,'source'),agentsRoot=path.join(sourceRoot,'agents');createdFixtures.push(root);fs.mkdirSync(agentsRoot,{recursive:true});fs.mkdirSync(path.join(sourceRoot,'workspace'));
 const o={root,ownerToken:randomUUID(),ownershipFile:path.join(root,'.m6-c-owner.json'),sourceRoot,agentsRoot,transactionRoot:path.join(root,'transaction'),versionFile:path.join(sourceRoot,'version.json'),configFile:path.join(sourceRoot,'config.json'),candidateFile:path.join(sourceRoot,'candidate.json'),unmodifiedFile:path.join(sourceRoot,'delivery.json'),records:[path.join(agentsRoot,'seed-pending.json')]};
 fs.writeFileSync(o.ownershipFile,json({kind:'m6-c-synthetic-fixture',root,ownerToken:o.ownerToken}));fs.writeFileSync(o.versionFile,json({version:'seed-pending'}));fs.writeFileSync(o.configFile,json({providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId'}));fs.writeFileSync(o.candidateFile,json({synthetic:true}));fs.writeFileSync(o.unmodifiedFile,json({v:1,entries:[{id:'message-1',state:'delivered',body:'BODY-SENTINEL'}],recordMap:{'record-1':'message-1'}}));fs.writeFileSync(path.join(sourceRoot,'transcript.jsonl'),JSON.stringify({type:'user',uuid:'record-1',message:{content:'BODY-SENTINEL'}})+'\n');
 const records=Array.from({length:count},(_,i)=>({id:'agent-'+(i+1),provider:'terminal-claude',cwd:path.join(sourceRoot,'workspace'),createdAt:'2026-11-11T00:00:00Z',updatedAt:'2026-11-11T00:00:00Z',workspaceId:'ws-1',title:'BODY-SENTINEL',labels:{keep:'yes'},metadata:{nested:{keep:true}},lastStatus:'idle',config:{model:'readonly'},launchEnv:{TOKEN:'SYNTHETIC-ENV-SENTINEL'},persistence:{provider:'terminal-claude',sessionId:'terminal-acp-'+(i+1),nativeHandle:{keep:true},metadata:{custom:'kept'}},unknownFutureField:{keep:i+1}}));
 const seeded=component(o,{mode:'seed',records});o.records=seeded.files;fs.writeFileSync(o.versionFile,json({version:seeded.version}));
 // Noncanonical whitespace/CRLF intentionally proves byte-exact rollback.
 fs.writeFileSync(o.records[0],Buffer.from(JSON.stringify(records[0],null,1).replace(/\n/g,'\r\n')+'\r\n'));
 return o;
}
export function sourceHashes(o){
 guard(o);const found={};const walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const f=path.join(d,e.name);if(e.isDirectory())walk(f);else found[ref(o.sourceRoot,f)]=digest(fs.readFileSync(f));}};walk(o.sourceRoot);return found;
}
export function acquireFixtureLock(o,allowStaleRecovery=false){
 guard(o);const file=path.join(o.root,'.fixture-lock'),lease={ownerToken:o.ownerToken,pid:process.pid,lease:randomUUID()};
 try{fs.writeFileSync(file,json(lease),{flag:'wx'});}catch(e){
  if(e.code!=='EEXIST')throw e;if(!allowStaleRecovery)fail('LOCK_BUSY');
  const before=fs.readFileSync(file),old=parse(before);if(old.ownerToken!==o.ownerToken)fail('LOCK_BUSY');
  let dead=false;try{process.kill(old.pid,0);}catch(error){if(error.code==='ESRCH')dead=true;else throw error;}if(!dead)fail('LOCK_BUSY');
  if(!fs.readFileSync(file).equals(before))fail('LOCK_BUSY');fs.unlinkSync(file);fs.writeFileSync(file,json(lease),{flag:'wx'});
 }
 return ()=>{if(!fs.existsSync(file)||parse(fs.readFileSync(file)).lease!==lease.lease)fail('LOCK_OWNERSHIP_LOST');fs.unlinkSync(file);};
}
function locked(o,work,recoverStale=false){
 const release=acquireFixtureLock(o,recoverStale);let result,error;
 try{result=work();}catch(e){error=e;}
 try{release();}catch(e){if(error)throw new AggregateError([error,e],'WORK_AND_LOCK_RELEASE_FAILED');throw e;}
 if(error)throw error;return result;
}
function journalWrite(o,j){const f=path.join(o.transactionRoot,'journal.json'),tmp=f+'.'+randomUUID();fs.writeFileSync(tmp,json(j),{flag:'wx'});fs.renameSync(tmp,f);}
function loadTransaction(o){
 const manifestBytes=fs.readFileSync(path.join(o.transactionRoot,'manifest.json')),manifest=parse(manifestBytes),journal=parse(fs.readFileSync(path.join(o.transactionRoot,'journal.json')));
 if(manifest.ownerToken!==o.ownerToken||journal.manifestHash!==digest(manifestBytes))fail('MANIFEST_HASH_CONFLICT');
 for(const r of manifest.records){resolved(o.sourceRoot,r.ref);resolved(o.transactionRoot,r.backupRef);}return {manifest,journal};
}
function compare(o,manifest,mode){
 const current=sourceHashes(o),expected={...manifest.sourceFiles},targets=new Map(manifest.records.map(r=>[r.ref,r]));
 if(Object.keys(current).join('|')!==Object.keys(expected).join('|'))fail('SOURCE_HASH_CONFLICT');
 for(const [r,h]of Object.entries(current)){const target=targets.get(r);if(target&&mode==='rollback'){if(h!==target.beforeHash&&h!==target.afterHash)fail('ROLLBACK_TARGET_CONFLICT');}else if(h!==expected[r])fail('SOURCE_HASH_CONFLICT');}
}
const canonicalPath=(agents,raw)=>{const {root}=path.win32.parse(raw.cwd),tail=raw.cwd.slice(root.length).replace(/[\\/]+$/,''),drive=root.replace(/[:\\/]+/g,'-').replace(/^-+|-+$/g,'');return path.join(agents,tail?(drive?drive+'-':'')+tail.replace(/[\\/]+/g,'-'):(drive||'root'),raw.id+'.json');};
export function rehearse(o,hooks={}){return locked(o,()=>{
 const version=parse(fs.readFileSync(o.versionFile)).version;if(!Object.hasOwn(MIGRATION_COMPONENT_PINS,version))fail('VERSION_MISMATCH');const pinned=MIGRATION_COMPONENT_PINS[version];
 if(fs.existsSync(o.transactionRoot)){
  const {manifest,journal}=loadTransaction(o);
  if(['rolled-back','aborted-before-write'].includes(journal.phase)){compare(o,manifest,'original');return journal;}
  if(journal.phase==='applied'){compare(o,{...manifest,sourceFiles:Object.fromEntries(Object.entries(manifest.sourceFiles).map(([r,h])=>[r,manifest.records.find(t=>t.ref===r)?.afterHash??h]))},'applied');return journal;}
  fail('RECOVERY_REQUIRED');
 }
 const sourceFiles=sourceHashes(o),config=parse(fs.readFileSync(o.configFile)),raws=o.records.map(file=>({file,bytes:fs.readFileSync(file),raw:parse(fs.readFileSync(file))}));
 const nextRecords=raws.map(({file,raw})=>{
  if(canonicalPath(o.agentsRoot,raw)!==file)fail('RELOCATION_FORBIDDEN');if(!descendant(o.root,raw.cwd))fail('OUTSIDE_OWNED_ROOT');
  const patch=planHandlePatch(raw,config,raw.persistence.sessionId),next=structuredClone(raw);
  for(const op of patch.operations){const keys=op.path.split('/').slice(1);let node=next;for(const k of keys.slice(0,-1))node=node[k]??={};node[keys.at(-1)]=op.value;}
  return {raw,next,patch};
 });
 const manifest={schemaVersion:1,kind:'synthetic-migration-backup',ownerToken:o.ownerToken,version,pinnedComponents:pinned,sourceFiles,records:raws.map(({file,bytes},i)=>({agentId:nextRecords[i].raw.id,ref:ref(o.sourceRoot,file),backupRef:'backup/'+i+'.bin',beforeHash:digest(bytes),afterHash:digest(json(nextRecords[i].next)),patch:nextRecords[i].patch}))};
 fs.mkdirSync(o.transactionRoot);fs.mkdirSync(path.join(o.transactionRoot,'backup'));const mb=json(manifest);fs.writeFileSync(path.join(o.transactionRoot,'manifest.json'),mb,{flag:'wx'});
 const journal={phase:'backing-up',manifestHash:digest(mb),applied:[],restored:[]};journalWrite(o,journal);
 try{
  raws.forEach(({bytes},i)=>{if(hooks.failBackupAt===i)fail('INJECTED_BACKUP_FAILURE');fs.writeFileSync(path.join(o.transactionRoot,manifest.records[i].backupRef),bytes,{flag:'wx'});});
  for(const r of manifest.records)if(digest(fs.readFileSync(path.join(o.transactionRoot,r.backupRef)))!==r.beforeHash)fail('BACKUP_HASH_CONFLICT');
  fs.writeFileSync(path.join(o.transactionRoot,'backups-complete.json'),json({manifestHash:journal.manifestHash}),{flag:'wx'});journal.phase='prepared';journalWrite(o,journal);
  hooks.beforeWrites?.(manifest);const expected={...sourceFiles};
  for(let i=0;i<raws.length;i++){
   compare(o,{...manifest,sourceFiles:expected},'forward');
   const r=manifest.records[i];journal.phase='writing';journal.nextRecord=i;journalWrite(o,journal);
   component(o,{mode:'upsert',file:raws[i].file,record:nextRecords[i].next,injectWriteFailure:hooks.failWriteAt===i});
   if(digest(fs.readFileSync(raws[i].file))!==r.afterHash)fail('POST_WRITE_HASH_CONFLICT');
   hooks.afterWriteBeforeReceipt?.(i);expected[r.ref]=r.afterHash;compare(o,{...manifest,sourceFiles:expected},'forward');
   journal.applied.push(r.ref);journalWrite(o,journal);
  }
  journal.phase='applied';journal.verified=true;journalWrite(o,journal);return journal;
 }catch(e){journal.lastError=e.message;try{journalWrite(o,journal);}catch(persistError){throw new AggregateError([e,persistError],'WORK_AND_JOURNAL_FAILED');}throw e;}
});}
function rollbackLocked(o,hooks={}){
 const {manifest,journal}=loadTransaction(o);
 if(journal.phase==='rolled-back'||journal.phase==='aborted-before-write'){compare(o,manifest,'original');return journal;}
 const complete=path.join(o.transactionRoot,'backups-complete.json');
 if(!fs.existsSync(complete)){
  compare(o,manifest,'original');journal.phase='aborted-before-write';journalWrite(o,journal);return journal;
 }
 if(parse(fs.readFileSync(complete)).manifestHash!==journal.manifestHash)fail('MANIFEST_HASH_CONFLICT');
 // Validate EVERY backup and EVERY destination before restoring the first byte.
 for(const r of manifest.records)if(digest(fs.readFileSync(resolved(o.transactionRoot,r.backupRef)))!==r.beforeHash)fail('BACKUP_HASH_CONFLICT');
 compare(o,manifest,'rollback');
 journal.phase='rolling-back';journalWrite(o,journal);
 for(let i=0;i<manifest.records.length;i++){
  const r=manifest.records[i],file=resolved(o.sourceRoot,r.ref);compare(o,manifest,'rollback');
  if(digest(fs.readFileSync(file))!==r.beforeHash){if(hooks.failRestoreAt===i)fail('INJECTED_RESTORE_FAILURE');const temp=file+'.restore-'+randomUUID();fs.writeFileSync(temp,fs.readFileSync(resolved(o.transactionRoot,r.backupRef)),{flag:'wx'});fs.renameSync(temp,file);}
  if(!journal.restored.includes(r.ref))journal.restored.push(r.ref);journalWrite(o,journal);
 }
 compare(o,manifest,'original');journal.phase='rolled-back';journalWrite(o,journal);return journal;
}
export const rollback=(o,hooks={})=>locked(o,()=>rollbackLocked(o,hooks));
export const recover=o=>locked(o,()=>rollbackLocked(o),true);
export function officialReloadRewrite(o,file){return locked(o,()=>{if(!o.records.includes(file))fail('OUTSIDE_OWNED_ROOT');return component(o,{mode:'reload-rewrite',file,agentId:parse(fs.readFileSync(file)).id});});}
export function reviewFieldBoundary(o,file){return locked(o,()=>{if(!o.records.includes(file))fail('OUTSIDE_OWNED_ROOT');return component(o,{mode:'field-audit',file});});}

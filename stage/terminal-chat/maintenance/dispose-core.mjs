import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {noLinks,sha} from './no-links.mjs';
import {isAttachmentAgentId} from '../attachments.mjs';
import {directExitMatches,directProcessIdentity} from '../direct-mcp.mjs';
import {atomicJson,freezeRegistration,resetRebuildTraceCache,withRegistrationLock,writeRegistration} from '../registration.mjs';
import {recoveryLease} from '../recovery-access.mjs';
import {classifyMaintenance} from './index.mjs';

const digestPattern=/^[a-f0-9]{64}$/;
const identifierPattern=/^[a-zA-Z0-9_-]{1,128}$/;
const clearReceiptName=/^([a-zA-Z0-9_-]{1,128})\.([a-zA-Z0-9_-]{1,128})\.clear-([a-f0-9]{16})\.json$/;
const maintenanceEndReason='maintenance-exit';
const invalidLedgerReasons=new Set(['INVALID_BINDINGS_LEDGER','INVALID_BINDING_ROW','LINK_FORBIDDEN',
  'FILE_READ_ERROR','NON_REGULAR_FILE','UTF8_BOM','INVALID_UTF8','INVALID_JSON','DUPLICATE_JSON_KEY']);
const refused=[];
const actionOrder=['RUN_NOT_ENDED','STALE_INTENT_CONFLICT','ORPHAN_DELIVERY_LEDGER','ATTACHMENT_RETIRED_UNVERIFIED',
  'MCP_CONTROL_UNAVAILABLE_NOTICE','CLEAR_RECEIPT_RESIDUE','UNPROVEN_BINDINGS','CORRUPT_BINDINGS_EVIDENCE'];
const actionPaths={
  'end-run':/^runs\/[a-zA-Z0-9_-]{1,128}\.json$/,
  'end-run-current':/^[a-zA-Z0-9_-]{1,128}\.json$/,
  'remove-stale-intent':/^intents\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,250}\.json$/,
  'remove-orphan-ledger':/^delivery(?:-replay)?\/[a-zA-Z0-9_-]{1,128}\.json$/,
  'mark-attachment-verified':/^attachment-retention\.json$/,
  'clear-mcp-notice':/^managed\/terminal-[a-zA-Z0-9-]+\.json$/,
  'remove-clear-receipt':/^launch\/[a-zA-Z0-9_-]{1,128}\.[a-zA-Z0-9_-]{1,128}\.clear-[a-f0-9]{16}\.json$/,
  'clear-unproven-bindings':/^bindings\.json$/,
  'remove-corrupt-bindings-evidence':/^bindings\.json\.corrupt-[a-f0-9-]+$/
};

const identifier=value=>typeof value==='string'&&identifierPattern.test(value);
const bridge=value=>identifier(value)&&value.startsWith('terminal-')&&value.length>9;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const settledBase=state=>['delivered','expired','cancelled'].includes(state);
const absolute=value=>typeof value==='string'&&value.length>0&&path.isAbsolute(value);
const reviewable=item=>item?.disposition==='verify-then-clear'&&item?.root==='registry';

function fail(code,detail={}){
  throw Object.assign(Error(code),{code,detail});
}

function compareText(left,right){
  return left<right?-1:left>right?1:0;
}

function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(object(value))return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
  return JSON.stringify(value);
}

function itemKey(item){
  return sha(canonical({class:item.class,root:item.root,path:item.path,id:item.id}));
}

function hashOf(bytes){
  return bytes===null?null:sha(bytes);
}

function serialize(value){
  return Buffer.from(JSON.stringify(value)+'\n');
}

function inside(parent,child){
  const relative=path.relative(path.resolve(parent),path.resolve(child));
  return relative===''||!relative.startsWith('..')&&!path.isAbsolute(relative);
}

function registryPath(registry,rel){
  return path.join(registry,...rel.split('/'));
}

function readRegistryBytes(file){
  try{
    noLinks(file);
    if(!fs.lstatSync(file).isFile())fail('DISPOSE_NON_REGULAR_FILE');
    return fs.readFileSync(file);
  }catch(error){
    if(error?.code==='ENOENT')return null;
    throw error;
  }
}

function parseJson(bytes){
  if(bytes===null||bytes.length>=3&&bytes[0]===0xef&&bytes[1]===0xbb&&bytes[2]===0xbf)return null;
  try{return JSON.parse(bytes.toString('utf8'));}catch{return null;}
}

function withoutKeys(value,keys){
  return Object.fromEntries(Object.entries(value).filter(([key])=>!keys.includes(key)));
}

function createView(registry){
  const planned=new Map();
  const writers=new Map();
  let current=null,dependencies=null,reads=null;
  return {
    begin:(key,deps,seen)=>{current=key;dependencies=deps;reads=seen;},
    bytes:rel=>{
      const writer=writers.get(rel);
      if(writer&&writer!==current)dependencies.add(writer);
      const bytes=planned.has(rel)?planned.get(rel):readRegistryBytes(registryPath(registry,rel));
      reads.set(rel,hashOf(bytes));
      return bytes;
    },
    set:(rel,bytes)=>{planned.set(rel,bytes);writers.set(rel,current);}
  };
}

function listClearReceipts(registry){
  const dir=path.join(registry,'launch');
  let names;
  try{
    noLinks(dir);
    names=fs.readdirSync(dir);
  }catch(error){
    if(error?.code==='ENOENT')return [];
    throw error;
  }
  return names.filter(name=>clearReceiptName.test(name)).sort(compareText).map(name=>{
    const [,runId,terminalId,key]=clearReceiptName.exec(name);
    return {class:'CLEAR_RECEIPT_RESIDUE',root:'registry',path:'launch/'+name,id:runId,disposition:'verify-then-clear',receipt:{runId,terminalId,key}};
  });
}

function clearReceiptState(item,view){
  const {runId,terminalId,key}=item.receipt;
  let receipt;
  try{receipt=parseJson(view.bytes(item.path));}catch{return {done:false,reason:'RECEIPT_UNREADABLE'};}
  if(!object(receipt)||receipt.v!==1||receipt.reason!=='clear'||receipt.runId!==runId||receipt.terminalId!==terminalId||
     !bridge(receipt.managedSessionId)||!identifier(receipt.managedAgentId)||typeof receipt.workspaceId!=='string'||!receipt.workspaceId||
     !Number.isSafeInteger(receipt.epoch)||receipt.epoch<0||typeof receipt.sessionId!=='string'||!receipt.sessionId||
     typeof receipt.transcriptPath!=='string'||!identifier(receipt.startId)||!Number.isSafeInteger(receipt.generation)||receipt.generation<1||
     !digestPattern.test(receipt.snapshotSha256??'')||!Number.isSafeInteger(receipt.issuedAt)){
    return {done:false,reason:'RECEIPT_INVALID'};
  }
  const identity={managedSessionId:receipt.managedSessionId,managedAgentId:receipt.managedAgentId,runId:receipt.runId,
    terminalId:receipt.terminalId,workspaceId:receipt.workspaceId,epoch:receipt.epoch,sessionId:receipt.sessionId,
    transcriptPath:receipt.transcriptPath,startId:receipt.startId,generation:receipt.generation};
  if(sha(JSON.stringify(identity)).slice(0,16)!==key)return {done:false,reason:'RECEIPT_KEY_MISMATCH'};
  let run;
  try{run=parseJson(view.bytes('runs/'+runId+'.json'));}catch{return {done:false,reason:'RUN_REGISTRATION_UNREADABLE'};}
  if(!object(run))return {done:false,reason:'RUN_REGISTRATION_MISSING'};
  if(run.v!==1||run.runId!==runId||run.terminalId!==terminalId||run.managedSessionId!==receipt.managedSessionId||
     run.managedAgentId!==receipt.managedAgentId)return {done:false,reason:'RUN_IDENTITY_MISMATCH'};
  if(run.ended===true){
    const recorded=run.endReason==='clear'&&run.sessionId===receipt.sessionId&&run.generation===receipt.generation;
    return {done:true,reason:recorded?'CLEAR_END_RECORDED':'SESSION_ENDED'};
  }
  if(Number.isSafeInteger(run.generation)&&run.generation>receipt.generation)return {done:true,reason:'CLEAR_COMPLETED'};
  return {done:false,reason:'CLEAR_PENDING'};
}

async function planEndRun(item,{view}){
  if(!reviewable(item))return null;
  const evidence=object(item.evidence)?item.evidence:{};
  const verification=object(evidence.verification)?evidence.verification:{};
  const runId=item.id,terminalId=evidence.terminalId,agentId=evidence.agentId;
  if(!identifier(runId)||!identifier(terminalId)||!identifier(agentId)||item.path!=='runs/'+runId+'.json'||
     verification.confirmedGone!==true||!['directExitMatches','directProcessIdentity'].includes(verification.method))return refused;
  const currentPath=terminalId+'.json';
  const runBytes=view.bytes(item.path),currentBytes=view.bytes(currentPath);
  const run=parseJson(runBytes),current=parseJson(currentBytes);
  if(!object(run)||run.v!==1||run.runId!==runId||run.terminalId!==terminalId||run.ended===true||
     run.managedAgentId!==undefined&&run.managedAgentId!==agentId||!isDeepStrictEqual(current,run))return refused;
  const exitedAt=Date.parse(verification.exitedAt);
  const updatedAt=verification.method==='directExitMatches'&&Number.isFinite(exitedAt)?new Date(exitedAt).toISOString():run.updatedAt;
  const record=await freezeRegistration({...run,event:'SessionEnd',ended:true,endReason:maintenanceEndReason,updatedAt});
  const after=serialize(record);
  const pointer={path:currentPath,beforeSha256:hashOf(currentBytes),afterSha256:hashOf(after)};
  const summary={set:{event:'SessionEnd',ended:true,endReason:maintenanceEndReason},
    verification:{method:verification.method,reason:verification.reason??null},sessions:Array.isArray(record.sessions)?record.sessions.length:0,pointer};
  return [
    {action:'end-run',path:item.path,before:runBytes,after,summary,
      operation:{kind:'end-run',terminalId,record,recheck:{runId,agentId,method:verification.method},
        lockCheck:[{path:item.path,sha256:hashOf(runBytes)},{path:currentPath,sha256:pointer.beforeSha256}]}},
    {action:'end-run-current',path:currentPath,before:currentBytes,after,summary:{sameAs:item.path},
      operation:{kind:'end-run-current',terminalId,record,
        lockCheck:[{path:item.path,sha256:hashOf(after)},{path:currentPath,sha256:pointer.beforeSha256}]}}
  ];
}

function planRemove(item,{view},action,summary={}){
  if(item.root!=='registry'||!actionPaths[action].test(item.path))return refused;
  const before=view.bytes(item.path);
  if(before===null)return refused;
  return [{action,path:item.path,before,after:null,summary:{delete:true,...summary},operation:{kind:'delete'}}];
}

function ledgerLeftRebuild(view){
  const state=parseJson(view.bytes('bindings.json'));
  return object(state)&&!Object.hasOwn(state,'unprovenBindings')&&!Object.hasOwn(state,'preRebuildFiles');
}

function planCorruptEvidence(item,context){
  if(!reviewable(item))return null;
  if(context.invalidLedger)return refused;
  if(!ledgerLeftRebuild(context.view))return refused;
  const before=context.view.bytes(item.path);
  if(before===null||sha(before)!==item.evidence?.sha256)return refused;
  return planRemove(item,context,'remove-corrupt-bindings-evidence');
}

function settledLedger(bytes){
  let ledger;
  try{ledger=parseJson(bytes);}catch{return null;}
  if(!object(ledger)||!Array.isArray(ledger.entries)||!ledger.entries.every(entry=>settledBase(entry?.state)))return null;
  return ledger;
}

function planStaleIntent(item,context){
  if(!reviewable(item))return null;
  return planRemove(item,context,'remove-stale-intent');
}

function planOrphanLedger(item,context){
  if(!reviewable(item))return null;
  if(item.root!=='registry'||item.evidence?.orphanReason!=='MANAGED_RECORD_MISSING'||
     !actionPaths['remove-orphan-ledger'].test(item.path))return refused;
  const ledger=settledLedger(context.view.bytes(item.path));
  if(!ledger)return refused;
  const sibling=item.path.startsWith("delivery/")?"delivery-replay/"+item.path.slice(9):"delivery/"+item.path.slice(16);
  const siblingBytes=context.view.bytes(sibling);
  if(siblingBytes!==null&&!settledLedger(siblingBytes))return refused;
  return planRemove(item,context,'remove-orphan-ledger',{entryCount:ledger.entries.length});
}

function planClearReceipt(item,context){
  if(!reviewable(item))return null;
  const state=clearReceiptState(item,context.view);
  if(!state.done)return refused;
  return planRemove(item,context,'remove-clear-receipt',{reason:state.reason});
}

function attachmentOwnerPresent(registry,view,agentId){
  const wanted=agentId.toLowerCase();
  const sameAgent=value=>typeof value==='string'&&value.toLowerCase()===wanted;
  const managedDir=path.join(registry,'managed');
  let names=[];
  try{
    noLinks(managedDir);
    names=fs.readdirSync(managedDir,{withFileTypes:true}).filter(entry=>!entry.isDirectory()&&entry.name.endsWith('.json')).map(entry=>entry.name);
  }catch(error){
    if(error?.code!=='ENOENT')return true;
  }
  for(const name of names){
    let record;
    try{record=parseJson(view.bytes('managed/'+name));}catch{return true;}
    if(!object(record)||sameAgent(record.agentId))return true;
  }
  let state;
  try{state=parseJson(view.bytes('bindings.json'));}catch{return true;}
  if(state===null)return false;
  if(!object(state)||!object(state.bindings)||state.history!==undefined&&!Array.isArray(state.history))return true;
  return [...Object.values(state.bindings),...(state.history??[])].some(row=>!object(row)||row.managed!==true&&sameAgent(row.agentId));
}

function archivedHostHashes(agentsRoot,agentId){
  try{
    noLinks(agentsRoot);
    const top=fs.readdirSync(agentsRoot,{withFileTypes:true});
    let match=null;
    for(const folder of ['',...top.filter(entry=>entry.isDirectory()).map(entry=>entry.name)]){
      const dir=folder?path.join(agentsRoot,folder):agentsRoot;
      noLinks(dir);
      const entries=folder?fs.readdirSync(dir,{withFileTypes:true}):top;
      for(const entry of entries){
        if(entry.isDirectory()||!entry.name.toLowerCase().endsWith('.json'))continue;
        const bytes=readRegistryBytes(path.join(dir,entry.name));
        const record=parseJson(bytes);
        if(!object(record))return null;
        if(!identifier(record.id)&&entry.name.toLowerCase()===agentId+'.json')return null;
        if(typeof record.id!=='string'||record.id.toLowerCase()!==agentId)continue;
        if(match||typeof record.archivedAt!=='string'||!Number.isFinite(Date.parse(record.archivedAt)))return null;
        match={path:folder?folder+'/'+entry.name:entry.name,sha256:sha(bytes)};
      }
    }
    return match&&{recordSha256:match.sha256,recordsSha256:sha(canonical([match]))};
  }catch{return null;}
}

function planAttachment(item,{registry,agentsRoot,view,ambiguousHostIds}){
  if(!reviewable(item))return null;
  const agentId=item.id;
  if(item.path!=='attachment-retention.json'||!isAttachmentAgentId(agentId)||agentId!==agentId.toLowerCase())return refused;
  const before=view.bytes(item.path);
  const index=parseJson(before);
  if(!object(index)||index.v!==1||!object(index.agents)||!Object.hasOwn(index.agents,agentId))return refused;
  const row=index.agents[agentId];
  if(!object(row)||row.managed!==true||row.retired!==true||row.verified===true||
     Object.keys(row).some(key=>!['managed','retired','verified'].includes(key)))return refused;
  if(attachmentOwnerPresent(registry,view,agentId))return refused;
  if(ambiguousHostIds.has(agentId))return refused;
  const host=archivedHostHashes(agentsRoot,agentId);
  if(!host)return refused;
  const agents={};
  for(const [key,value] of Object.entries(index.agents)){
    Object.defineProperty(agents,key,{value:key===agentId?{managed:true,verified:true,retired:true}:value,enumerable:true,writable:true,configurable:true});
  }
  const next={...index,agents};
  return [{action:'mark-attachment-verified',path:item.path,before,after:serialize(next),
    summary:{agentId,set:{verified:true},host},operation:{kind:'write',value:next}}];
}

function planMcpNotice(item,{view}){
  if(!reviewable(item))return null;
  if(item.path!=='managed/'+item.id+'.json'||!actionPaths['clear-mcp-notice'].test(item.path))return refused;
  const before=view.bytes(item.path);
  const record=parseJson(before);
  if(!object(record)||record.v!==1||record.acpSessionId!==item.id)return refused;
  const hasNotice=object(record.notice)&&record.notice.kind==='mcp-control-unavailable';
  const hasAvailability=object(record.mcpAvailability)&&record.mcpAvailability.source==='native-mcp-control';
  if(!hasNotice&&!hasAvailability)return refused;
  const removed=[...(hasAvailability?['mcpAvailability']:[]),...(hasNotice?['notice']:[])];
  const next=withoutKeys(record,removed);
  return [{action:'clear-mcp-notice',path:item.path,before,after:serialize(next),
    summary:{removedFields:removed},operation:{kind:'write',value:next}}];
}

function planClearUnproven(item,{view}){
  if(!reviewable(item))return null;
  if(item.path!=='bindings.json')return refused;
  const before=view.bytes(item.path);
  const state=parseJson(before);
  if(!object(state)||state.v!==1||!object(state.bindings)||state.unprovenBindings!==true)return refused;
  const removed=['unprovenBindings',...(Object.hasOwn(state,'preRebuildFiles')?['preRebuildFiles']:[])];
  const next=withoutKeys(state,removed);
  return [{action:'clear-unproven-bindings',path:item.path,before,after:serialize(next),
    summary:{removedFields:removed},operation:{kind:'write',value:next}}];
}

async function planItem(item,context){
  switch(item.class){
    case 'RUN_NOT_ENDED':return planEndRun(item,context);
    case 'STALE_INTENT_CONFLICT':return planStaleIntent(item,context);
    case 'ORPHAN_DELIVERY_LEDGER':return planOrphanLedger(item,context);
    case 'ATTACHMENT_RETIRED_UNVERIFIED':return planAttachment(item,context);
    case 'MCP_CONTROL_UNAVAILABLE_NOTICE':return planMcpNotice(item,context);
    case 'CLEAR_RECEIPT_RESIDUE':return planClearReceipt(item,context);
    case 'UNPROVEN_BINDINGS':return planClearUnproven(item,context);
    case 'CORRUPT_BINDINGS_EVIDENCE':return planCorruptEvidence(item,context);
    default:return null;
  }
}

function compareUntouched(left,right){
  return compareText(left.class,right.class)||compareText(left.path,right.path)||
    compareText(left.id,right.id)||compareText(left.disposition,right.disposition);
}

async function buildPreview({registry,agentsRoot},classification){
  if(classification?.version!==1||!Array.isArray(classification.items))fail('DISPOSE_CLASSIFY_FAILED');
  const invalidLedger=classification.items.some(item=>item.class==='PROJECTION_OTHER'&&item.root==='registry'&&
    item.path==='bindings.json'&&item.id==='bindings'&&invalidLedgerReasons.has(item.evidence?.reason));
  const ambiguousHostIds=new Set(classification.items.filter(item=>item.root==='agentsRoot'&&
    item.evidence?.reason==='STORED_AGENT_ID_COUNT').map(item=>item.id.toLowerCase()));
  const items=[...classification.items,...listClearReceipts(registry)];
  const rank=item=>{const at=actionOrder.indexOf(item.class);return at<0?actionOrder.length:at;};
  const ordered=items.map((item,index)=>({item,index})).sort((a,b)=>rank(a.item)-rank(b.item)||
    compareText(a.item.path,b.item.path)||compareText(a.item.id,b.item.id)||a.index-b.index).map(entry=>entry.item);
  const view=createView(registry);
  const context={registry,agentsRoot,view,invalidLedger,ambiguousHostIds};
  const actions=[],operations=[],untouched=[],entries=[],counts={};
  for(const item of ordered){
    const key=itemKey(item),dependencies=new Set(),reads=new Map();
    view.begin(key,dependencies,reads);
    counts[item.class]=(counts[item.class]??0)+1;
    let steps;
    try{steps=await planItem(item,context);}catch{steps=refused;}
    if(!steps||!steps.length){
      untouched.push({class:item.class,root:item.root,path:item.path,id:item.id,disposition:steps||item.disposition==='verify-then-clear'?'user':item.disposition});
      entries.push({key,item,actions:[],operations:[],dependencies:[...dependencies],reads});
      continue;
    }
    const plannedActions=[],plannedOperations=[];
    for(const step of steps){
      if(!actionPaths[step.action].test(step.path))fail('DISPOSE_ACTION_INVALID');
      const action={class:item.class,root:'registry',path:step.path,id:item.id,action:step.action,
        beforeSha256:hashOf(step.before),afterSha256:hashOf(step.after),summary:step.summary};
      actions.push(action);
      plannedActions.push(action);
      operations.push(step.operation);
      plannedOperations.push(step.operation);
      view.set(step.path,step.after);
    }
    entries.push({key,item,actions:plannedActions,operations:plannedOperations,dependencies:[...dependencies],reads});
  }
  untouched.sort(compareUntouched);
  const sortedCounts=Object.fromEntries(Object.keys(counts).sort(compareText).map(key=>[key,counts[key]]));
  const reviewHash=sha(canonical({version:1,actions,untouched}));
  return {preview:{version:1,reviewHash,actions,untouched,counts:sortedCounts},operations,entries};
}

async function computePlan(scope,classify=classifyMaintenance){
  return buildPreview(scope,await classify(scope));
}

export async function disposePreview({registry,agentsRoot,classify=classifyMaintenance}={}){
  if(!absolute(registry)||!absolute(agentsRoot))fail('DISPOSE_INPUT_INVALID');
  return (await computePlan({registry,agentsRoot},classify)).preview;
}

export async function disposePreviewDetailed({registry,agentsRoot,classify=classifyMaintenance}={}){
  if(!absolute(registry)||!absolute(agentsRoot))fail('DISPOSE_INPUT_INVALID');
  return computePlan({registry,agentsRoot},classify);
}

export async function disposePlanFor({registry,agentsRoot,classification}={}){
  if(!absolute(registry)||!absolute(agentsRoot))fail('DISPOSE_INPUT_INVALID');
  return (await buildPreview({registry,agentsRoot},classification)).preview;
}

function checkApplyInput({registry,agentsRoot,reviewHash,backupDir,journalFile}){
  if(![registry,agentsRoot,backupDir,journalFile].every(absolute)||!digestPattern.test(reviewHash??''))fail('DISPOSE_INPUT_INVALID');
  for(const target of [backupDir,journalFile]){
    if(inside(registry,target)||inside(agentsRoot,target))fail('DISPOSE_INPUT_INVALID');
  }
}

function readJournal(file){
  let bytes;
  try{bytes=fs.readFileSync(file);}catch(error){if(error?.code==='ENOENT')return null;throw error;}
  const journal=parseJson(bytes);
  if(!object(journal)||journal.version!==1||!digestPattern.test(journal.reviewHash??'')||
     Object.keys(journal).some(key=>!['version','reviewHash','status','entries'].includes(key))||
     !['applying','done'].includes(journal.status)||!Array.isArray(journal.entries)||
     journal.entries.some(entry=>!object(entry)||!['pending','prepared','applied'].includes(entry.state)))fail('DISPOSE_JOURNAL_INVALID');
  return journal;
}

function journalEntry(action){
  const pointer=action.action==='end-run'&&object(action.summary?.pointer)?{pointer:action.summary.pointer}:{};
  const host=action.action==='mark-attachment-verified'&&object(action.summary?.host)?{host:action.summary.host}:{};
  return {path:action.path,action:action.action,beforeSha256:action.beforeSha256,afterSha256:action.afterSha256,...pointer,...host,state:'pending'};
}

async function saveReviewed(backupDir,preview){
  const file=path.join(backupDir,'preview.json');
  await fsp.mkdir(path.join(backupDir,'objects'),{recursive:true});
  let existing;
  try{existing=parseJson(await fsp.readFile(file));}catch(error){if(error?.code!=='ENOENT')throw error;}
  if(existing!==undefined){
    if(canonical(existing)!==canonical(preview))fail('DISPOSE_BACKUP_CONFLICT');
    return;
  }
  await atomicJson(file,preview);
}

function loadReviewed(backupDir,reviewHash){
  let preview;
  try{preview=parseJson(fs.readFileSync(path.join(backupDir,'preview.json')));}catch{fail('DISPOSE_BACKUP_INVALID');}
  if(!object(preview)||preview.version!==1||preview.reviewHash!==reviewHash||!Array.isArray(preview.actions)||!Array.isArray(preview.untouched)||
     sha(canonical({version:1,actions:preview.actions,untouched:preview.untouched}))!==reviewHash)fail('DISPOSE_BACKUP_INVALID');
  return preview;
}

function checkJournalMatches(journal,reviewed){
  if(journal.entries.length!==reviewed.actions.length)fail('DISPOSE_JOURNAL_INVALID');
  for(const [index,entry] of journal.entries.entries()){
    const expected=journalEntry(reviewed.actions[index]);
    if(!isDeepStrictEqual(entry,{...expected,state:entry.state}))fail('DISPOSE_JOURNAL_INVALID',{index});
  }
}

function completedEntries(registry,entries,{tolerateDrift=false}={}){
  const done=entries.map(entry=>tolerateDrift&&entry.state==='applied');
  const pairedPaths=tolerateDrift?new Set(entries.filter(entry=>entry.state!=='pending'&&entry.action==='end-run')
    .map(entry=>entry.pointer?.path)):null;
  const byPath=new Map();
  for(const [index,entry] of entries.entries()){
    if(!byPath.has(entry.path))byPath.set(entry.path,[]);
    byPath.get(entry.path).push(index);
  }
  for(const [rel,indexes] of byPath){
    try{
      const current=hashOf(readRegistryBytes(registryPath(registry,rel)));
      const chain=[entries[indexes[0]].beforeSha256,...indexes.map(index=>entries[index].afterSha256)];
      const position=chain.lastIndexOf(current);
      if(position<0)fail('DISPOSE_STATE_DRIFT',{path:rel});
      for(const [step,index] of indexes.entries()){
        if(tolerateDrift){
          const entry=entries[index];
          const prepared=entry.state==='prepared'||entry.action==='end-run-current'&&pairedPaths.has(rel);
          done[index]||=prepared&&step<position;
        }else{
          done[index]=step<position;
          if(entries[index].state==='applied'&&!done[index])fail('DISPOSE_STATE_DRIFT',{path:rel});
        }
      }
    }catch(error){
      if(!tolerateDrift)throw error;
    }
  }
  return done;
}

async function storeObject(backupDir,bytes){
  const hash=sha(bytes),file=path.join(backupDir,'objects',hash+'.bin');
  await fsp.mkdir(path.dirname(file),{recursive:true});
  let existing=null;
  try{existing=await fsp.readFile(file);}catch(error){if(error?.code!=='ENOENT')throw error;}
  if(existing!==null){
    if(sha(existing)!==hash)fail('DISPOSE_BACKUP_CORRUPT');
    return;
  }
  const temp=file+'.'+randomUUID()+'.tmp';
  try{
    await fsp.writeFile(temp,bytes,{flag:'wx'});
    await fsp.rename(temp,file);
  }finally{
    await fsp.unlink(temp).catch(()=>{});
  }
}

function runProcessGone(registry,{runId,agentId,method}){
  const launch=name=>parseJson(readRegistryBytes(path.join(registry,'launch',name)));
  if(method==='directExitMatches'){
    const exit=launch(runId+'.exit.json');
    return object(exit)&&directExitMatches({runId,agentId},exit);
  }
  const started=launch(runId+'.started.json');
  if(!object(started)||started.runId!==runId||started.agentId!==agentId||!Number.isSafeInteger(started.pid)||started.pid<=0||
     typeof started.createdAt!=='string')return false;
  let observed;
  try{observed=directProcessIdentity(started.pid);}catch{return false;}
  if(observed)return observed.createdAt!==started.createdAt;
  try{process.kill(started.pid,0);}catch(error){return error?.code==='ESRCH';}
  return false;
}

function mismatch(reviewHash){
  return {ok:false,code:'DISPOSE_REVIEW_HASH_MISMATCH',detail:{reviewHash}};
}

async function executeAction(context,index,action,operation){
  const {registry,agentsRoot,backupDir,journalFile,journal,hooks,assertOwner}=context;
  const entry=journal.entries[index];
  const file=registryPath(registry,action.path);
  const step={index,path:action.path,action:action.action};
  if(!actionPaths[action.action]?.test(action.path))fail('DISPOSE_ACTION_INVALID',{index});
  await hooks?.beforeWrite?.(step);
  const run=async()=>{
    if(!(await assertOwner()))fail('DISPOSE_LEASE_LOST',{index});
    const before=readRegistryBytes(file);
    const current=hashOf(before);
    if(current!==action.afterSha256||action.afterSha256===action.beforeSha256){
      if(current!==action.beforeSha256)fail('DISPOSE_STATE_DRIFT',{index,path:action.path});
      if(operation.kind==='end-run'&&!runProcessGone(registry,operation.recheck))fail('DISPOSE_RUN_PROCESS_ALIVE',{index,path:action.path});
      if(before!==null)await storeObject(backupDir,before);
      for(const check of operation.lockCheck??[]){
        const bytes=readRegistryBytes(registryPath(registry,check.path));
        if(bytes!==null&&hashOf(bytes)===check.sha256)await storeObject(backupDir,bytes);
      }
      entry.state='prepared';
      await atomicJson(journalFile,journal);
      if(!(await assertOwner()))fail('DISPOSE_LEASE_LOST',{index});
      if(operation.kind==='end-run'||operation.kind==='end-run-current'){
        await withRegistrationLock(registry,operation.terminalId,async()=>{
          if(!(await assertOwner()))fail('DISPOSE_LEASE_LOST',{index});
          for(const check of operation.lockCheck){
            if(hashOf(readRegistryBytes(registryPath(registry,check.path)))!==check.sha256)fail('DISPOSE_STATE_DRIFT',{index,path:check.path});
          }
          await writeRegistration(registry,operation.record);
        });
      }else if(operation.kind==='write'){
        if(action.action==='mark-attachment-verified'&&
           !isDeepStrictEqual(archivedHostHashes(agentsRoot,action.summary.agentId),action.summary.host)){
          fail('DISPOSE_STATE_DRIFT',{index,path:action.path});
        }
        await atomicJson(file,operation.value);
      }else{
        await fsp.unlink(file);
      }
      if(hashOf(readRegistryBytes(file))!==action.afterSha256)fail('DISPOSE_READBACK_FAILED',{index,path:action.path});
    }
  };
  if(hooks?.withActionLock)await hooks.withActionLock(action,run);
  else await run();
  await hooks?.afterWrite?.(step);
  entry.state='applied';
  await atomicJson(journalFile,journal);
}

async function runReviewedActions(context,reviewed,operations,done){
  const {journal,journalFile}=context;
  let next=0;
  for(const [index,action] of reviewed.actions.entries()){
    if(done[index]){
      if(journal.entries[index].state!=='applied'){
        journal.entries[index].state='applied';
        await atomicJson(journalFile,journal);
      }
      continue;
    }
    await executeAction(context,index,action,operations[next++]);
  }
  journal.status='done';
  await atomicJson(journalFile,journal);
  return {ok:true,code:null,applied:reviewed.actions};
}

async function applyLocked(scope,{reviewHash,backupDir,journalFile,hooks,classify},assertOwner){
  const registry=scope.registry;
  const existing=readJournal(journalFile);
  if(existing&&existing.reviewHash!==reviewHash)fail('DISPOSE_JOURNAL_CONFLICT');
  const {preview,operations}=await computePlan(scope,classify);
  let reviewed,journal,done;
  if(!existing){
    if(preview.reviewHash!==reviewHash)return mismatch(preview.reviewHash);
    reviewed=preview;
    await saveReviewed(backupDir,reviewed);
    journal={version:1,reviewHash,status:'applying',entries:reviewed.actions.map(journalEntry)};
    await atomicJson(journalFile,journal);
    done=reviewed.actions.map(()=>false);
  }else{
    journal=existing;
    reviewed=loadReviewed(backupDir,reviewHash);
    checkJournalMatches(journal,reviewed);
    done=completedEntries(registry,journal.entries);
    const finished=reviewed.actions.filter((_,index)=>done[index]);
    const remaining=reviewed.actions.filter((_,index)=>!done[index]);
    if(canonical(preview.actions)!==canonical(remaining)||canonical(preview.untouched)!==canonical(reviewed.untouched)){
      return mismatch(sha(canonical({version:1,actions:[...finished,...preview.actions],untouched:preview.untouched})));
    }
  }
  const context={...scope,backupDir,journalFile,journal,hooks,assertOwner};
  return runReviewedActions(context,reviewed,operations,done);
}

function completedApply(registry,backupDir,journal,reviewHash){
  const reviewed=loadReviewed(backupDir,reviewHash);
  checkJournalMatches(journal,reviewed);
  if(completedEntries(registry,journal.entries).some(done=>!done))fail('DISPOSE_STATE_DRIFT');
  return {ok:true,code:null,applied:reviewed.actions};
}

export async function disposeApply({registry,agentsRoot,reviewHash,backupDir,journalFile,hooks,classify=classifyMaintenance,withLock=withCleanupRegistryLock}={}){
  try{
    checkApplyInput({registry,agentsRoot,reviewHash,backupDir,journalFile});
    const scope={registry,agentsRoot};
    const journal=readJournal(journalFile);
    if(journal&&journal.reviewHash!==reviewHash)fail('DISPOSE_JOURNAL_CONFLICT');
    if(journal?.status==='done')return completedApply(registry,backupDir,journal,reviewHash);
    if(!journal){
      const {preview}=await computePlan(scope,classify);
      if(preview.reviewHash!==reviewHash)return mismatch(preview.reviewHash);
    }
    return await withLock(registry,assertOwner=>applyLocked(scope,{reviewHash,backupDir,journalFile,hooks,classify},assertOwner));
  }catch(error){
    return {ok:false,code:typeof error?.code==='string'?error.code:'DISPOSE_FAILED',detail:object(error?.detail)?error.detail:{}};
  }finally{
    resetRebuildTraceCache();
  }
}

const globalLedgerClasses=new Set(['UNPROVEN_BINDINGS','CORRUPT_BINDINGS_EVIDENCE','ATTACHMENT_RETIRED_UNVERIFIED']);
const groupDefinitions=[
  ['RUN_NOT_ENDED','run-not-ended'],
  ['ORPHAN_DELIVERY_LEDGER','orphan-delivery-ledger'],
  ['STALE_INTENT_CONFLICT','stale-intent-conflict'],
  ['MCP_CONTROL_UNAVAILABLE_NOTICE','mcp-notice-residue'],
  ['CLEAR_RECEIPT_RESIDUE','clear-receipt-residue'],
  ['UNPROVEN_BINDINGS','bindings-rebuild-residue'],
  ['CORRUPT_BINDINGS_EVIDENCE','bindings-rebuild-residue'],
  ['ATTACHMENT_RETIRED_UNVERIFIED','attachment-retention-unverified']
];
const removedFieldWhitelist=new Set(['notice','mcpAvailability','unprovenBindings','preRebuildFiles']);

function lockOwnerAlive(pid){
  if(!Number.isSafeInteger(pid)||pid<=0)return false;
  try{process.kill(pid,0);return true;}catch(error){return error?.code!=='ESRCH';}
}

export function readServiceState(registry){
  const file=path.join(registry,'coordinator.lock');
  try{
    const stat=fs.lstatSync(file);
    if(stat.isSymbolicLink()||!stat.isFile())return {running:null};
    const value=JSON.parse(fs.readFileSync(file,'utf8'));
    if(value?.tool==='plugin-cleanup')return {running:false};
    const since=Date.parse(value?.startedAt);
    if(!Number.isSafeInteger(value?.pid)||value.pid<=0||typeof value.token!=='string'||!value.token||
       !Number.isFinite(since)||since<0||since>Date.now()||stat.mtimeMs<=Date.now()-15000)return {running:null};
    process.kill(value.pid,0);
    return {running:true};
  }catch(error){
    if(error?.code==='ENOENT')return {running:false};
    return {running:null};
  }
}

function safeRelative(rel){
  return typeof rel==='string'&&/^[a-zA-Z0-9_./-]+$/.test(rel)&&!rel.includes('..')&&!path.isAbsolute(rel);
}

function cleanupRootFor(stateRoot){
  if(!absolute(stateRoot))fail('DISPOSE_INPUT_INVALID');
  const root=path.join(stateRoot,'cleanup');
  noLinks(stateRoot);
  noLinks(root);
  fs.mkdirSync(root,{recursive:true});
  noLinks(root);
  const stat=fs.lstatSync(root);
  if(stat.isSymbolicLink()||!stat.isDirectory())fail('DISPOSE_INPUT_INVALID');
  if(fs.realpathSync.native(root).toLowerCase()!==path.resolve(root).toLowerCase())fail('DISPOSE_INPUT_INVALID');
  return root;
}

function lockStat(file){
  const stat=fs.lstatSync(file,{bigint:true});
  if(!stat.isFile()||stat.nlink!==1n)throw new TypeError();
  return stat;
}

function sameLockIdentity(left,right){
  return left.dev===right.dev&&left.ino===right.ino;
}

function sameLockSnapshot(left,right){
  return sameLockIdentity(left,right)&&left.mtimeNs===right.mtimeNs&&left.size===right.size;
}

function lockText(file,before){
  const fd=fs.openSync(file,'r');
  try{
    const opened=fs.fstatSync(fd,{bigint:true});
    if(!opened.isFile()||opened.nlink!==1n||!sameLockSnapshot(before,opened))throw new TypeError();
    const text=fs.readFileSync(fd,'utf8');
    if(!sameLockSnapshot(before,lockStat(file)))throw new TypeError();
    return text;
  }finally{
    fs.closeSync(fd);
  }
}

function unlinkLock(file,before){
  if(sameLockSnapshot(before,lockStat(file)))fs.unlinkSync(file);
}

function reclaimLock(file){
  try{
    const stat=lockStat(file);
    const text=lockText(file,stat);
    const old=stat.mtimeMs<=BigInt(Date.now()-15000);
    let stale=false;
    try{
      const row=JSON.parse(text);
      stale=row?.tool==='plugin-cleanup'&&Number.isSafeInteger(row.pid)&&row.pid>0&&
        typeof row.token==='string'&&row.token.length>0&&(!lockOwnerAlive(row.pid)||old);
    }catch(error){
      stale=error instanceof SyntaxError&&path.basename(file)==='cleanup.lock'&&old;
    }
    if(!stale)return false;
    unlinkLock(file,stat);
    return true;
  }catch(error){
    return error?.code==='ENOENT';
  }
}

async function withFileLock(file,busyCode,work){
  const token=randomUUID(),startedAt=new Date().toISOString();
  let handle;
  for(let attempt=0;;attempt++){
    try{
      handle=fs.openSync(file,'wx');
      break;
    }catch(error){
      if(error?.code!=='EEXIST')throw error;
      if(attempt===0&&reclaimLock(file))continue;
      fail(busyCode);
    }
  }
  let created;
  try{
    created=fs.fstatSync(handle,{bigint:true});
    fs.writeFileSync(handle,JSON.stringify({tool:'plugin-cleanup',pid:process.pid,token,startedAt}));
  }catch(error){
    let residue;
    try{residue=fs.fstatSync(handle,{bigint:true});}catch{}
    try{fs.closeSync(handle);}catch{}
    try{if(residue)unlinkLock(file,residue);}catch{}
    throw error;
  }
  const ownedSnapshot=()=>{
    const stat=lockStat(file);
    if(!sameLockIdentity(created,stat))return null;
    const row=JSON.parse(lockText(file,stat));
    return row?.tool==='plugin-cleanup'&&row.pid===process.pid&&row.token===token?stat:null;
  };
  const timer=setInterval(()=>{
    try{if(ownedSnapshot()){const now=new Date();fs.futimesSync(handle,now,now);}}catch{}
  },2000);
  timer.unref?.();
  const assertOwner=async()=>{
    try{return Boolean(ownedSnapshot());}catch{return false;}
  };
  try{
    return await work(assertOwner);
  }finally{
    clearInterval(timer);
    try{fs.closeSync(handle);}catch{}
    try{
      const stat=ownedSnapshot();
      if(stat)unlinkLock(file,stat);
    }catch{}
  }
}

function withCleanupSerialLock(stateRoot,work){
  const file=path.join(cleanupRootFor(stateRoot),'cleanup.lock');
  return withFileLock(file,'CLEANUP_LOCK_BUSY',work);
}

function withCleanupRegistryLock(registry,work){
  return withFileLock(path.join(registry,'coordinator.lock'),'CLEANUP_SERVICE_STATE_CHANGED',work);
}

function observedTime(registry,item){
  const rel=item.path;
  try{
    if(item.class==='RUN_NOT_ENDED'){
      const at=Date.parse(item.evidence?.verification?.exitedAt);
      if(Number.isFinite(at)&&at>=0)return Math.trunc(at);
    }
    if(item.class==='MCP_CONTROL_UNAVAILABLE_NOTICE'&&bridge(item.id)){
      const record=parseJson(readRegistryBytes(path.join(registry,'managed',item.id+'.json')));
      const at=Date.parse(record?.terminalAt??record?.updatedAt??'');
      if(Number.isFinite(at)&&at>=0)return Math.trunc(at);
    }
    if(!safeRelative(rel))return null;
    const file=registryPath(registry,rel);
    noLinks(file);
    const stat=fs.lstatSync(file);
    return stat.isFile()?Math.trunc(stat.mtimeMs):null;
  }catch{
    return null;
  }
}

function cleanSessionTitle(value){
  if(typeof value!=='string')return null;
  const title=value.replace(/[\u0000-\u001f\u007f-\u009f]/g,'');
  return title?title.slice(0,80):null;
}

function readManagedTitle(registry,sid){
  if(!bridge(sid))return null;
  try{
    const record=parseJson(readRegistryBytes(path.join(registry,'managed',sid+'.json')));
    return cleanSessionTitle(record?.title??record?.name);
  }catch{
    return null;
  }
}

function readAgentTitle(agentsRoot,agentId){
  if(!identifier(agentId))return null;
  try{
    const top=fs.readdirSync(agentsRoot,{withFileTypes:true});
    const candidates=[{dir:agentsRoot,entries:top},...top.filter(entry=>entry.isDirectory()).map(entry=>({
      dir:path.join(agentsRoot,entry.name),entries:fs.readdirSync(path.join(agentsRoot,entry.name),{withFileTypes:true})
    }))];
    for(const {dir,entries} of candidates){
      for(const entry of entries){
        if(entry.isDirectory()||entry.name.toLowerCase()!==agentId.toLowerCase()+'.json')continue;
        const record=parseJson(readRegistryBytes(path.join(dir,entry.name)));
        const title=cleanSessionTitle(record?.title??record?.name);
        if(title)return title;
      }
    }
  }catch{}
  return null;
}

function sessionReference(registry,agentsRoot,item){
  let sid=null,agentId=null;
  if(item.class==='RUN_NOT_ENDED'){
    sid=item.evidence?.sid??null;
    agentId=item.evidence?.agentId??null;
  }else if(item.class==='MANAGED_RUNNING'||item.class==='MANAGED_START_FAILED'||item.class==='MANAGED_RECOVERY_MISSING'||
    item.class==='MANAGED_OTHER_STATE'){
    sid=item.id;
    agentId=item.evidence?.agentId??null;
  }else if(item.class==='MCP_CONTROL_UNAVAILABLE_NOTICE'){
    sid=item.id;
    agentId=item.evidence?.agentId??null;
  }else if(item.class==='STALE_INTENT_CONFLICT'){
    sid=item.evidence?.sid??null;
    agentId=item.evidence?.intentAgentId??item.evidence?.managedAgentId??null;
  }else if(item.class==='ORPHAN_DELIVERY_LEDGER'){
    sid=item.evidence?.managedSessionId??null;
    agentId=item.evidence?.managedAgentId??null;
  }else if(item.class==='ATTACHMENT_RETIRED_UNVERIFIED'){
    agentId=item.id;
  }
  const title=readManagedTitle(registry,sid)??readAgentTitle(agentsRoot,agentId);
  return {sid:bridge(sid)?sid:null,agentId:identifier(agentId)?agentId:null,title};
}

function blockedReason(item,{serviceRunning}){
  if(serviceRunning!==false&&item.disposition==='verify-then-clear'&&globalLedgerClasses.has(item.class)){
    return 'SERVICE_RUNNING_GLOBAL_LEDGER';
  }
  switch(item.class){
    case 'MANAGED_RUNNING':return 'SESSION_RUNNING';
    case 'RUN_NOT_ENDED':return 'PROCESS_ALIVE_OR_UNCONFIRMED';
    case 'MANAGED_START_FAILED':return 'SESSION_START_FAILED';
    case 'DELIVERY_UNSETTLED':
    case 'REPLAY_UNVERIFIED':return 'DELIVERY_UNCONFIRMED';
    case 'LEGACY_TAKEOVER_PENDING':return 'LEGACY_TAKEOVER_PENDING';
    default:return 'NEEDS_MANUAL_REVIEW';
  }
}

function cleanableEntries(detailed,{serviceRunning}){
  const running=serviceRunning!==false;
  return detailed.entries.filter(entry=>entry.actions.length>0&&!(running&&globalLedgerClasses.has(entry.item.class)));
}

function previewActions(entry){
  return entry.actions.map(action=>({
    action:action.action,
    operation:action.afterSha256===null?'delete':'update',
    relativePath:action.path,
    ...(Number.isSafeInteger(action.summary?.entryCount)&&action.summary.entryCount>=0?{entryCount:action.summary.entryCount}:{}),
    ...(Array.isArray(action.summary?.removedFields)?
      {removedFields:action.summary.removedFields.filter(field=>removedFieldWhitelist.has(field))}:{})
  }));
}

export function buildOnlinePreview(detailed,{serviceRunning,registry,agentsRoot}){
  const cleanable=cleanableEntries(detailed,{serviceRunning});
  const grouped=new Map();
  for(const [cls,kind] of groupDefinitions){
    if(!grouped.has(kind))grouped.set(kind,{kind,classes:new Set(),items:[]});
    grouped.get(kind).classes.add(cls);
  }
  for(const entry of cleanable){
    const kind=groupDefinitions.find(([cls])=>cls===entry.item.class)?.[1];
    if(!kind)continue;
    grouped.get(kind).items.push({
      key:entry.key,
      observedAt:observedTime(registry,entry.item),
      actions:previewActions(entry)
    });
  }
  const groups=[];
  for(const group of grouped.values()){
    if(!group.items.length)continue;
    const dates=[...new Set(group.items.map(item=>item.observedAt).filter(value=>Number.isSafeInteger(value)))].sort((a,b)=>a-b);
    groups.push({kind:group.kind,count:group.items.length,dates,items:group.items});
  }
  const blocked=[];
  for(const entry of detailed.entries){
    if(entry.actions.length>0&&cleanable.includes(entry))continue;
    if(entry.item.class==='OLD_EPOCH_NOT_ENDED')continue;
    const reason=blockedReason(entry.item,{serviceRunning});
    const reference=sessionReference(registry,agentsRoot,entry.item);
    blocked.push({
      key:entry.key,
      reason,
      sessionTitle:reference.title,
      canOpenSessions:reason==='SESSION_START_FAILED'||(reason==='SESSION_RUNNING'&&serviceRunning!==false),
      count:1
    });
  }
  return {
    reviewHash:detailed.preview.reviewHash,
    cleanableCount:cleanable.length,
    serviceRunning,
    groups,
    blocked,
    checkedAt:Date.now()
  };
}

function onlineErrorCode(error){
  const code=typeof error?.code==='string'?error.code:'';
  if(code==='DISPOSE_STATE_DRIFT'||code==='DISPOSE_READBACK_FAILED')return 'STATE_DRIFT';
  if(code==='DISPOSE_RUN_PROCESS_ALIVE')return 'RUN_PROCESS_ALIVE';
  if(code==='CLEANUP_LOCK_BUSY'||code==='REGISTER_LOCK_BUSY'||code==='NATIVE_RUN_SEND_UNRESOLVED'||
     /lease busy/i.test(error?.message??''))return 'LOCK_BUSY';
  if(code==='DISPOSE_REVIEW_HASH_MISMATCH')return 'STALE_PREVIEW';
  if(code.startsWith('DISPOSE_BACKUP'))return 'BACKUP_FAILED';
  if(code==='DISPOSE_SELECTION_INVALID')return 'SELECTION_INVALID';
  if(code==='CLEANUP_SERVICE_STATE_CHANGED'||code==='DISPOSE_LEASE_LOST')return 'SERVICE_STATE_CHANGED';
  return 'APPLY_FAILED';
}

function actionLock(item){
  if(item.class==='RUN_NOT_ENDED'&&bridge(item.evidence?.sid)){
    return {kind:'lease',sid:item.evidence.sid};
  }
  if(item.class==='STALE_INTENT_CONFLICT'&&bridge(item.id))return {kind:'lease',sid:item.id};
  if(item.class==='MCP_CONTROL_UNAVAILABLE_NOTICE'&&bridge(item.id))return {kind:'lease',sid:item.id};
  if(item.class==='CLEAR_RECEIPT_RESIDUE'&&identifier(item.receipt?.terminalId)){
    return {kind:'registration',terminalId:item.receipt.terminalId};
  }
  return null;
}

async function withOnlineActionLock(registry,plan,run){
  if(!plan)return run();
  if(plan.kind==='lease')return recoveryLease(registry,plan.sid,run,{waitMs:800,settleMs:0});
  return withRegistrationLock(registry,plan.terminalId,run);
}

export async function disposePreviewOnline({registry,agentsRoot}={}){
  if(!absolute(registry)||!absolute(agentsRoot))fail('DISPOSE_INPUT_INVALID');
  const serviceRunning=readServiceState(registry).running;
  const detailed=await disposePreviewDetailed({registry,agentsRoot});
  return buildOnlinePreview(detailed,{serviceRunning,registry,agentsRoot});
}

export async function disposeApplyOnline({registry,agentsRoot,stateRoot,reviewHash,selectedKeys,serviceRunning,hooks}={}){
  try{
    if(!absolute(registry)||!absolute(agentsRoot)||!absolute(stateRoot))fail('DISPOSE_INPUT_INVALID');
    if(!digestPattern.test(reviewHash??''))fail('DISPOSE_REVIEW_HASH_MISMATCH');
    if(!Array.isArray(selectedKeys)||selectedKeys.length<1||selectedKeys.length>500||
       selectedKeys.some(key=>typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key)))fail('DISPOSE_SELECTION_INVALID');
    const uniqueKeys=[...new Set(selectedKeys)];
    const cleanupRoot=path.join(stateRoot,'cleanup');
    if(inside(registry,cleanupRoot)||inside(agentsRoot,cleanupRoot)||
       inside(cleanupRoot,registry)||inside(cleanupRoot,agentsRoot))fail('DISPOSE_INPUT_INVALID');
    const current=readServiceState(registry);
    if(current.running!==serviceRunning)return {ok:false,code:'SERVICE_STATE_CHANGED'};
    const detailed=await disposePreviewDetailed({registry,agentsRoot});
    const cleanable=cleanableEntries(detailed,{serviceRunning:current.running});
    const byKey=new Map(cleanable.map(entry=>[entry.key,entry]));
    if(detailed.preview.reviewHash!==reviewHash){
      const blocked=buildOnlinePreview(detailed,{serviceRunning:current.running,registry,agentsRoot}).blocked;
      const alive=blocked.some(item=>uniqueKeys.includes(item.key)&&item.reason==='PROCESS_ALIVE_OR_UNCONFIRMED'&&
        detailed.entries.some(entry=>entry.key===item.key&&entry.item.class==='RUN_NOT_ENDED'&&
          entry.item.evidence?.verification?.reason==='PROCESS_STILL_ALIVE'));
      return {ok:false,code:alive?'RUN_PROCESS_ALIVE':'STALE_PREVIEW'};
    }
    if(uniqueKeys.some(key=>!byKey.has(key)))return {ok:false,code:'SELECTION_INVALID'};
    const selected=cleanable.filter(entry=>uniqueKeys.includes(entry.key));
    const missingKeys=[...new Set(selected.flatMap(entry=>entry.dependencies.filter(key=>!uniqueKeys.includes(key))))];
    if(missingKeys.length)return {ok:false,code:'SELECTION_INVALID',missingKeys};
    const actions=selected.flatMap(entry=>entry.actions);
    const operations=selected.flatMap(entry=>entry.operations);
    const filteredHash=sha(canonical({version:1,actions,untouched:[]}));
    const reviewed={version:1,reviewHash:filteredHash,actions,untouched:[]};
    const runId=new Date().toISOString().replace(/[-:TZ.]/g,'').slice(0,14)+'-'+randomUUID().replace(/-/g,'').slice(0,8);
    const runDir=path.join(cleanupRoot,'runs',runId);
    const backupDir=path.join(runDir,'backup');
    const journalFile=path.join(runDir,'journal.json');
    const lockPlan=new Map(),dependencyChecks=new Map();
    for(const entry of selected){
      const plan=actionLock(entry.item);
      if(plan)for(const action of entry.actions)lockPlan.set(action,plan);
      if(entry.item.class==='CLEAR_RECEIPT_RESIDUE'){
        const rel='runs/'+entry.item.receipt.runId+'.json';
        const expected=entry.reads.get(rel);
        for(const action of entry.actions)dependencyChecks.set(action,{path:rel,sha256:expected});
      }
    }
    const lockedRun=(action,run)=>withOnlineActionLock(registry,lockPlan.get(action),async()=>{
      const check=dependencyChecks.get(action);
      if(check&&hashOf(readRegistryBytes(registryPath(registry,check.path)))!==check.sha256)fail('DISPOSE_STATE_DRIFT');
      return run();
    });
    const onlineHooks={
      ...hooks,
      withActionLock:async(action,run)=>hooks?.withActionLock
        ? hooks.withActionLock(action,()=>lockedRun(action,run))
        : lockedRun(action,run)
    };
    const apply=async assertOwner=>{
      const root=cleanupRootFor(stateRoot);
      if(root!==path.resolve(cleanupRoot))fail('DISPOSE_INPUT_INVALID');
      fs.mkdirSync(path.join(backupDir,'objects'),{recursive:true});
      noLinks(runDir);
      if(fs.realpathSync.native(runDir).toLowerCase()!==path.resolve(runDir).toLowerCase())fail('DISPOSE_INPUT_INVALID');
      await saveReviewed(backupDir,reviewed);
      const journal={version:1,reviewHash:filteredHash,status:'applying',entries:actions.map(journalEntry)};
      await atomicJson(journalFile,journal);
      const context={registry,agentsRoot,backupDir,journalFile,journal,hooks:onlineHooks,assertOwner};
      try{
        return await runReviewedActions(context,reviewed,operations,actions.map(()=>false));
      }catch(error){
        let done;
        try{done=completedEntries(registry,journal.entries);}catch{
          done=completedEntries(registry,journal.entries,{tolerateDrift:true});
        }
        if(!done.some(Boolean))throw error;
        let offset=0;
        const cleanedKeys=[],remainingKeys=[];
        for(const entry of selected){
          const complete=done.slice(offset,offset+entry.actions.length).every(Boolean);
          (complete?cleanedKeys:remainingKeys).push(entry.key);
          offset+=entry.actions.length;
        }
        const completedAt=Date.now();
        const partial={v:1,id:runId,completedAt,cleanedKeys,remainingKeys,backupPath:backupDir};
        await atomicJson(path.join(runDir,'partial.json'),partial).catch(()=>{});
        return {ok:false,code:onlineErrorCode(error),runId,backupPath:backupDir,cleanedKeys,remainingKeys};
      }
    };
    const result=await withCleanupSerialLock(stateRoot,assertSerialOwner=>current.running===false
      ? withCleanupRegistryLock(registry,assertRegistryOwner=>apply(async()=>await assertSerialOwner()&&await assertRegistryOwner()))
      : apply(assertSerialOwner));
    if(!result.ok)return result;
    const completedAt=Date.now();
    try{
      await atomicJson(path.join(runDir,'meta.json'),{
        v:1,
        id:runId,
        completedAt,
        cleanedCount:selected.length,
        actionCount:actions.length,
        reviewHash:filteredHash,
        backupDir,
        mode:current.running===false?'online-stopped':'online-running'
      });
    }catch{}
    const blocked=buildOnlinePreview(detailed,{serviceRunning:current.running,registry,agentsRoot}).blocked;
    return {ok:true,runId,cleanedCount:selected.length,backupPath:backupDir,completedAt,skipped:blocked};
  }catch(error){
    return {ok:false,code:onlineErrorCode(error)};
  }finally{
    resetRebuildTraceCache();
  }
}

import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {noLinks} from '../engine.mjs';
import {sha} from '../platform.mjs';
import {directExitMatches,directProcessIdentity} from '../../stage/terminal-chat/direct-mcp.mjs';
import {legacyOperationBlocks} from '../../stage/terminal-chat/managed-run.mjs';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';

const provider='terminal-claude';
const identifier=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value);
const bridge=value=>identifier(value)&&value.startsWith('terminal-')&&value.length>9;
const takeoverSessionKey=value=>typeof value==='string'&&/^terminal-[A-Za-z0-9-]+$/.test(value);
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const terminalStates=new Set(['archived','closed','stopped']);
const settledBase=state=>['delivered','expired','cancelled'].includes(state);
const knownDeliveryStates=new Set(['queued','writing','verifying','delivered','expired','cancelled','unverified']);

function compareText(left,right){
  return left<right?-1:left>right?1:0;
}

function parseStrictJson(raw){
  if(raw.length>=3&&raw[0]===0xef&&raw[1]===0xbb&&raw[2]===0xbf)return {ok:false,reason:'UTF8_BOM'};
  let source,value;
  try{source=decoder.decode(raw);}catch{return {ok:false,reason:'INVALID_UTF8'};}
  if(source.startsWith('\uFEFF'))return {ok:false,reason:'UTF8_BOM'};
  try{value=JSON.parse(source);}catch{return {ok:false,reason:'INVALID_JSON'};}
  const tokens=source.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s{}\[\],:"]+/g);
  let token=tokens.next().value;
  const take=()=>{const current=token;token=tokens.next().value;return current;};
  function checkNode(){
    const first=take();
    if(!first)return false;
    if(first[0]==='{'){
      const seen=new Set();
      while(token&&token[0]!=='}'){
        const key=JSON.parse(take()[0]);
        take();
        if(seen.has(key))return false;
        seen.add(key);
        if(!checkNode())return false;
        if(token?.[0]===',')take();
      }
      take();
    }else if(first[0]==='['){
      while(token&&token[0]!==']'){
        if(!checkNode())return false;
        if(token?.[0]===',')take();
      }
      take();
    }
    return true;
  }
  try{if(!checkNode())return {ok:false,reason:'DUPLICATE_JSON_KEY'};}
  catch{return {ok:false,reason:'INVALID_JSON'};}
  return {ok:true,value};
}

function safeScan(dir){
  try{
    noLinks(dir);
    const entries=fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>compareText(a.name,b.name));
    return {ok:true,entries};
  }catch(error){
    if(error?.code==='ENOENT')return {ok:true,entries:[]};
    return {ok:false,reason:error?.code==='LINK_FORBIDDEN'?'LINK_FORBIDDEN':'DIR_READ_ERROR'};
  }
}

function safeReadJson(file){
  try{
    noLinks(file);
    const stat=fs.lstatSync(file);
    if(!stat.isFile())return {ok:false,missing:false,reason:'NON_REGULAR_FILE'};
    const raw=fs.readFileSync(file);
    const parsed=parseStrictJson(raw);
    if(!parsed.ok)return {ok:false,missing:false,reason:parsed.reason,sha256:sha(raw)};
    return {ok:true,missing:false,raw,value:parsed.value,sha256:sha(raw)};
  }catch(error){
    if(error?.code==='ENOENT')return {ok:true,missing:true,raw:null,value:null};
    return {ok:false,missing:false,reason:error?.code==='LINK_FORBIDDEN'?'LINK_FORBIDDEN':'FILE_READ_ERROR'};
  }
}

function checkAgentIdentity(record,agentId){
  const persistence=record?.persistence;
  if(!object(record)||record.id!==agentId||record.provider!==provider||persistence?.provider!==provider||
     [record.cwd,record.createdAt,record.updatedAt].some(value=>typeof value!=='string')||
     typeof persistence.sessionId!=='string'||(persistence.metadata!==undefined&&!object(persistence.metadata))){
    return {ok:false,reason:'AGENT_IDENTITY_INVALID'};
  }
  let sid,encoded;
  try{
    sid=terminalSessionId(persistence);
    if(persistence.sessionId.startsWith('plugin:'))encoded=JSON.parse(persistence.sessionId.slice(7));
  }catch{return {ok:false,reason:'AGENT_PERSISTENCE_INVALID'};}
  const metadata=persistence.metadata?.pluginProviderPersistence;
  const expected={version:1,data:{sessionId:sid}};
  if(!bridge(sid)||metadata!==undefined&&!equal(metadata,expected)||
     encoded!==undefined&&!equal(encoded,expected)||
     persistence.nativeHandle!==undefined&&persistence.nativeHandle!==sid){
    return {ok:false,reason:'AGENT_PERSISTENCE_MISMATCH'};
  }
  return {ok:true,sid};
}

function isValidOldEpochRow(entry,m,agentId,sid){
  const {row,terminalId,history}=entry;
  return !history&&terminalId!==m.terminalId&&row.runId!==m.runId&&row.managed===true&&row.archived===true&&
    row.agentId===agentId&&(row.acpSessionId===undefined||row.acpSessionId===sid)&&
    (row.terminalId===undefined||row.terminalId===terminalId)&&
    (row.workspaceId===undefined||row.workspaceId===m.workspaceId)&&
    identifier(terminalId)&&identifier(row.runId);
}

function isArchivedWhileStarting(m,agentRecord,related,currentMatches,agentId,sid){
  if(!m||related.length===0||currentMatches.length!==0)return false;
  if(!related.every(entry=>isValidOldEpochRow(entry,m,agentId,sid)))return false;
  if(m.state==='archived')return true;
  return m.state==='starting'&&Boolean(agentRecord?.archivedAt);
}

function verifyRunProcessGone(registry,runId,agentId){
  const exitRel='launch/'+runId+'.exit.json';
  const startedRel='launch/'+runId+'.started.json';
  const exitRes=safeReadJson(path.join(registry,exitRel));
  const startedRes=safeReadJson(path.join(registry,startedRel));
  if(!exitRes.ok)return {confirmedGone:false,method:'directExitMatches',reason:exitRes.reason,receipt:exitRel};
  if(!startedRes.ok)return {confirmedGone:false,method:'directProcessIdentity',reason:startedRes.reason,receipt:startedRel};
  const expectedRun={runId,agentId};
  const started=startedRes.missing?null:startedRes.value;
  if(!exitRes.missing){
    const exit=exitRes.value;
    const codeValid=object(exit)&&Object.hasOwn(exit,'code')&&(exit.code===null||Number.isInteger(exit.code));
    const matches=object(exit)&&directExitMatches(expectedRun,exit)&&codeValid;
    let startedConsistent=true;
    if(matches&&started!==null){
      if(!object(started)||started.runId!==runId||started.agentId!==agentId||
         started.pid!==exit.pid||exit.neverStarted===true)startedConsistent=false;
      else if(typeof started.createdAt==='string'&&/^\d{17,18}$/.test(started.createdAt)){
        if(BigInt(started.createdAt)/10000n>BigInt(Date.parse(exit.exitedAt))+11644473600000n)startedConsistent=false;
      }
    }
    if(matches&&startedConsistent){
      return {
        confirmedGone:true,
        method:'directExitMatches',
        reason:'EXIT_RECEIPT_CONFIRMED',
        receipt:exitRel,
        pid:exit.pid??null,
        code:exit.code,
        exitedAt:exit.exitedAt,
        neverStarted:exit.neverStarted===true
      };
    }
    return {confirmedGone:false,method:'directExitMatches',reason:'EXIT_RECEIPT_INVALID',receipt:exitRel};
  }
  if(started!==null){
    if(!object(started)||started.runId!==runId||started.agentId!==agentId){
      return {confirmedGone:false,method:'directProcessIdentity',reason:'STARTED_RECEIPT_INVALID',receipt:startedRel};
    }
    if(started.identityPending===true){
      return {confirmedGone:false,method:'directProcessIdentity',reason:'PROCESS_IDENTITY_PENDING',receipt:startedRel,pid:started.pid??null};
    }
    if(!Number.isSafeInteger(started.pid)||started.pid<=0||typeof started.createdAt!=='string'||!/^\d{17,18}$/.test(started.createdAt)){
      return {confirmedGone:false,method:'directProcessIdentity',reason:'DIRECT_MCP_PROCESS_IDENTITY_INVALID',receipt:startedRel};
    }
    let observed;
    try{observed=directProcessIdentity(started.pid);}catch(error){
      return {
        confirmedGone:false,
        method:'directProcessIdentity',
        reason:error?.code==='DIRECT_MCP_PROCESS_IDENTITY_INVALID'?error.code:'DIRECT_MCP_PROCESS_PROBE_FAILED',
        receipt:startedRel,
        pid:started.pid
      };
    }
    if(observed){
      if(observed.createdAt===started.createdAt){
        return {confirmedGone:false,method:'directProcessIdentity',reason:'PROCESS_STILL_ALIVE',receipt:startedRel,pid:started.pid,createdAt:started.createdAt};
      }
      return {confirmedGone:true,method:'directProcessIdentity',reason:'PID_REUSED',receipt:startedRel,pid:started.pid,expectedCreatedAt:started.createdAt,observedCreatedAt:observed.createdAt};
    }
    try{process.kill(started.pid,0);}catch(error){
      if(error?.code==='ESRCH'){
        return {confirmedGone:true,method:'directProcessIdentity',reason:'PROCESS_NOT_FOUND',receipt:startedRel,pid:started.pid,createdAt:started.createdAt};
      }
    }
    return {confirmedGone:false,method:'directProcessIdentity',reason:'DIRECT_MCP_PROCESS_PROBE_FAILED',receipt:startedRel,pid:started.pid};
  }
  return {confirmedGone:false,method:'none',reason:'NO_PROCESS_RECEIPT'};
}

function emitManagedRunning(items,rel,sid,m){
  items.push({
    class:'MANAGED_RUNNING',
    path:rel,
    root:'registry',
    id:sid,
    disposition:'block',
    evidence:{
      reason:'MANAGED_RUNNING',
      sid,
      agentId:m.agentId,
      state:m.state,
      epoch:Number.isSafeInteger(m.epoch)?m.epoch:null,
      terminalId:identifier(m.terminalId)?m.terminalId:null,
      runId:identifier(m.runId)?m.runId:null
    }
  });
}

function emitManagedStartFailed(items,rel,sid,m){
  items.push({
    class:'MANAGED_START_FAILED',
    path:rel,
    root:'registry',
    id:sid,
    disposition:'archive-then-retry',
    evidence:{
      reason:'MANAGED_START_FAILED',
      sid,
      agentId:m.agentId,
      state:m.state,
      epoch:Number.isSafeInteger(m.epoch)?m.epoch:null,
      terminalId:identifier(m.terminalId)?m.terminalId:null,
      runId:identifier(m.runId)?m.runId:null
    }
  });
}

function emitManagedRecoveryMissing(items,rel,sid,m){
  items.push({
    class:'MANAGED_RECOVERY_MISSING',
    path:rel,
    root:'registry',
    id:sid,
    disposition:'user',
    evidence:{
      reason:'MANAGED_RECOVERY_MISSING',
      sid,
      agentId:m.agentId,
      state:typeof m.state==='string'?m.state:null,
      epoch:Number.isSafeInteger(m.epoch)?m.epoch:null,
      hasTerminalId:m.terminalId!=null,
      hasRunId:m.runId!=null
    }
  });
}

function emitManagedOtherState(items,rel,sid,m){
  items.push({
    class:'MANAGED_OTHER_STATE',
    path:rel,
    root:'registry',
    id:sid,
    disposition:'user',
    evidence:{
      reason:'MANAGED_OTHER_STATE',
      sid,
      agentId:m.agentId,
      state:m.state,
      epoch:Number.isSafeInteger(m.epoch)?m.epoch:null,
      terminalId:identifier(m.terminalId)?m.terminalId:null,
      runId:identifier(m.runId)?m.runId:null
    }
  });
}

function emitRunNotEnded(items,registry,runRel,runId,terminalId,agentId,sid,run){
  const verification=verifyRunProcessGone(registry,runId,agentId);
  items.push({
    class:'RUN_NOT_ENDED',
    path:runRel,
    root:'registry',
    id:runId,
    disposition:verification.confirmedGone?'verify-then-clear':'block',
    evidence:{
      reason:'RUN_NOT_ENDED',
      runId,
      terminalId,
      agentId,
      sid,
      ended:run.ended??null,
      verification
    }
  });
}

function emitRunRegistrationMissing(items,runRel,runId,terminalId,agentId,sid,hasBinding){
  items.push({
    class:'RUN_REGISTRATION_MISSING',
    path:runRel,
    root:'registry',
    id:runId,
    disposition:'user',
    evidence:{
      reason:'RUN_REGISTRATION_MISSING',
      runId,
      terminalId,
      agentId,
      sid,
      source:hasBinding?'binding':'managed'
    }
  });
}

function emitOldEpochNotEnded(items,oldRunId,oldTerminalId,agentId,sid,m){
  items.push({
    class:'OLD_EPOCH_NOT_ENDED',
    path:'runs/'+oldRunId+'.json',
    root:'registry',
    id:oldRunId,
    disposition:'record-only',
    evidence:{
      reason:'OLD_EPOCH_NOT_ENDED',
      runId:oldRunId,
      terminalId:oldTerminalId,
      agentId,
      sid,
      currentRunId:identifier(m.runId)?m.runId:null,
      currentTerminalId:identifier(m.terminalId)?m.terminalId:null,
      ended:false
    }
  });
}

function emitOrphanAgent(items,rel,agentId,sid,record){
  items.push({
    class:'ORPHAN_AGENT',
    path:rel,
    root:'agentsRoot',
    id:agentId,
    disposition:'user',
    evidence:{
      reason:'ORPHAN_AGENT',
      agentId,
      sid,
      provider:record.provider,
      archivedAt:typeof record.archivedAt==='string'?record.archivedAt:null
    }
  });
}

function emitArchivedWhileStarting(items,rel,sid,m,related){
  items.push({
    class:'ARCHIVED_WHILE_STARTING',
    path:rel,
    root:'registry',
    id:sid,
    disposition:'user',
    evidence:{
      reason:'ARCHIVED_WHILE_STARTING',
      sid,
      agentId:m.agentId,
      state:m.state,
      epoch:Number.isSafeInteger(m.epoch)?m.epoch:null,
      terminalId:identifier(m.terminalId)?m.terminalId:null,
      runId:identifier(m.runId)?m.runId:null,
      oldBindingCount:related.length,
      oldTerminalIds:related.map(entry=>entry.terminalId).sort(compareText)
    }
  });
}

function emitReplayUnverified(items,rel,runId,terminalId,confirmed,ownerTerminal,badEntries,unsettledCount){
  items.push({
    class:'REPLAY_UNVERIFIED',
    path:rel,
    root:'registry',
    id:runId,
    disposition:'block',
    evidence:{
      reason:'REPLAY_UNVERIFIED',
      runId,
      terminalId,
      archiveConfirmed:confirmed,
      ownerTerminal,
      states:badEntries,
      unsettledCount
    }
  });
}

function emitLegacyTakeoverPending(items,rel,sid,row){
  items.push({
    class:'LEGACY_TAKEOVER_PENDING',
    path:rel,
    root:'registry',
    id:sid,
    disposition:'block',
    evidence:{
      reason:'LEGACY_TAKEOVER_PENDING',
      sid,
      state:row.state,
      agentId:identifier(row.source?.agentId)?row.source.agentId:null
    }
  });
}

function emitProjectionOther(items,root,rel,id,evidence){
  items.push({
    class:'PROJECTION_OTHER',
    path:rel,
    root,
    id,
    disposition:'user',
    evidence
  });
}

function classifyReplayUnverified(registry,bindingsState,managedRows,items){
  const replayDir=path.join(registry,'delivery-replay');
  const scanRes=safeScan(replayDir);
  if(!scanRes.ok){
    emitProjectionOther(items,'registry','delivery-replay','delivery-replay',{reason:scanRes.reason});
    return;
  }
  const runCache=new Map();
  const rootCache=new Map();
  const readRun=id=>{
    if(!identifier(id))return null;
    if(!runCache.has(id)){
      const res=safeReadJson(path.join(registry,'runs',id+'.json'));
      runCache.set(id,res.ok&&!res.missing?res.value:null);
    }
    return runCache.get(id);
  };
  const readRoot=terminalId=>{
    if(!identifier(terminalId))return null;
    if(!rootCache.has(terminalId)){
      const res=safeReadJson(path.join(registry,terminalId+'.json'));
      rootCache.set(terminalId,res.ok&&!res.missing?res.value:null);
    }
    return rootCache.get(terminalId);
  };
  const archiveConfirmedOwner=runId=>{
    if(!identifier(runId)||!bindingsState||bindingsState.v!==1||!object(bindingsState.bindings)||
       (bindingsState.history!==undefined&&!Array.isArray(bindingsState.history)))return null;
    let ownerId=runId,reg=readRun(runId);
    if(reg===null&&runId.endsWith('-exit')){
      ownerId=runId.slice(0,-5);
      reg=readRun(ownerId);
    }
    if(!reg||reg.v!==1||reg.runId!==ownerId||!identifier(reg.terminalId)||reg.ended!==true||
       typeof reg.endReason!=='string'||!reg.endReason||['clear','resume'].includes(reg.endReason))return null;
    let confirmed=false;
    for(const [terminalId,b] of Object.entries(bindingsState.bindings)){
      if(b?.runId===ownerId){
        if(terminalId!==reg.terminalId||b.archived!==true)return null;
        confirmed=true;
      }
    }
    for(const b of bindingsState.history??[]){
      if(b?.runId===ownerId){
        if(b.terminalId!==reg.terminalId||b.archived!==true)return null;
        confirmed=true;
      }
    }
    const current=readRoot(reg.terminalId);
    if(current&&(current.v!==1||current.terminalId!==reg.terminalId||!current.runId||
       (current.runId===ownerId&&(current.ended!==true||!current.endReason||['clear','resume'].includes(current.endReason)))))return null;
    for(const b of managedRows){
      if(b.runId===ownerId){
        if(b.terminalId!==reg.terminalId||b.state!=='archived'||b.nativeArchived!==true)return null;
        confirmed=true;
      }
    }
    return confirmed?reg.terminalId:null;
  };
  const now=Date.now();
  const entrySettled=(item,confirmed)=>settledBase(item?.state)||
    (confirmed&&(item?.state==='unverified'||(item?.state==='verifying'&&Number.isFinite(item?.verifyDeadline)&&item.verifyDeadline<now)));
  for(const entry of scanRes.entries){
    if(entry.isDirectory()||!entry.name.endsWith('.json'))continue;
    const rel='delivery-replay/'+entry.name;
    const stem=entry.name.slice(0,-5);
    const res=safeReadJson(path.join(replayDir,entry.name));
    if(!res.ok){
      emitProjectionOther(items,'registry',rel,stem||entry.name,{reason:res.reason,sha256:res.sha256??null});
      continue;
    }
    if(!identifier(stem)){
      emitProjectionOther(items,'registry',rel,entry.name,{reason:'INVALID_REPLAY_ID'});
      continue;
    }
    const row=res.value;
    const ownerTerminal=archiveConfirmedOwner(stem);
    const confirmed=ownerTerminal!==null&&object(row)&&row.v===1&&
      (row.runId===undefined||row.runId===stem)&&
      (row.terminalId===undefined||row.terminalId===ownerTerminal);
    if(!object(row)||!Array.isArray(row.entries)){
      emitReplayUnverified(items,rel,stem,identifier(row?.terminalId)?row.terminalId:null,confirmed,ownerTerminal,['invalid-entries'],1);
      continue;
    }
    const unsettled=row.entries.filter(item=>{
      const itemConfirmed=confirmed&&(item?.runId===undefined||item.runId===stem||archiveConfirmedOwner(item.runId)!==null);
      return !entrySettled(item,itemConfirmed);
    });
    if(unsettled.length){
      const states=[...new Set(unsettled.map(item=>knownDeliveryStates.has(item?.state)?item.state:'invalid'))].sort(compareText);
      emitReplayUnverified(items,rel,stem,identifier(row.terminalId)?row.terminalId:null,confirmed,ownerTerminal,states,unsettled.length);
    }
  }
}

function classifyLegacyTakeover(registry,items){
  const takeoverDir=path.join(registry,'takeover');
  const scanRes=safeScan(takeoverDir);
  if(!scanRes.ok){
    emitProjectionOther(items,'registry','takeover','takeover',{reason:scanRes.reason});
    return;
  }
  for(const entry of scanRes.entries){
    if(entry.isDirectory()||!entry.name.endsWith('.json'))continue;
    const rel='takeover/'+entry.name;
    const stem=entry.name.slice(0,-5);
    const res=safeReadJson(path.join(takeoverDir,entry.name));
    if(!res.ok){
      emitProjectionOther(items,'registry',rel,stem||entry.name,{reason:res.reason,sha256:res.sha256??null});
      continue;
    }
    if(!takeoverSessionKey(stem)){
      emitProjectionOther(items,'registry',rel,entry.name,{reason:'INVALID_TAKEOVER_ID'});
      continue;
    }
    const row=res.value;
    if(!object(row)||row.v!==1||row.key!==stem||typeof row.state!=='string'||!object(row.source)){
      emitProjectionOther(items,'registry',rel,stem,{reason:'INVALID_TAKEOVER_RECORD'});
      continue;
    }
    if(legacyOperationBlocks(registry,stem)){
      emitLegacyTakeoverPending(items,rel,stem,row);
    }
  }
}

export async function classifyRegistry({registry,agentsRoot}){
  const items=[];
  const managed=new Map(),managedAgents=new Set(),managedRows=[],agents=new Map(),storedIds=new Map();
  const duplicateAgentIds=new Set(),corruptAgentIds=new Set();

  const regScan=safeScan(registry);
  if(!regScan.ok){
    emitProjectionOther(items,'registry','.','registry',{reason:regScan.reason});
    return items;
  }

  const managedDir=path.join(registry,'managed');
  const managedScan=safeScan(managedDir);
  if(!managedScan.ok){
    emitProjectionOther(items,'registry','managed','managed',{reason:managedScan.reason});
  }else{
    for(const entry of managedScan.entries){
      if(entry.isDirectory()||!entry.name.endsWith('.json'))continue;
      const rel='managed/'+entry.name;
      const stem=entry.name.slice(0,-5);
      const res=safeReadJson(path.join(managedDir,entry.name));
      if(!res.ok){
        emitProjectionOther(items,'registry',rel,stem||entry.name,{reason:res.reason,sha256:res.sha256??null});
        continue;
      }
      const m=res.value;
      if(!object(m)||m.v!==1||!bridge(m.acpSessionId)||entry.name!==m.acpSessionId+'.json'||!identifier(m.agentId)){
        emitProjectionOther(items,'registry',rel,stem||entry.name,{reason:'INVALID_MANAGED_RECORD'});
        continue;
      }
      managed.set(m.acpSessionId,{m,rel});
      managedAgents.add(m.agentId);
      managedRows.push(m);
    }
  }

  const agentsScan=safeScan(agentsRoot);
  if(!agentsScan.ok){
    emitProjectionOther(items,'agentsRoot','.','agentsRoot',{reason:agentsScan.reason});
  }else{
    const projects=agentsScan.entries.filter(entry=>entry.isDirectory()).map(entry=>entry.name);
    for(const folder of ['', ...projects]){
      const dir=folder?path.join(agentsRoot,folder):agentsRoot;
      const folderScan=folder?safeScan(dir):agentsScan;
      if(!folderScan.ok){
        emitProjectionOther(items,'agentsRoot',folder,folder,{reason:folderScan.reason});
        continue;
      }
      for(const file of folderScan.entries){
        if(file.isDirectory()||!file.name.endsWith('.json'))continue;
        const rel=folder?folder+'/'+file.name:file.name;
        const agentId=path.basename(file.name,'.json');
        const res=safeReadJson(path.join(dir,file.name));
        if(!res.ok){
          emitProjectionOther(items,'agentsRoot',rel,agentId||file.name,{reason:res.reason,sha256:res.sha256??null});
          if(identifier(agentId))corruptAgentIds.add(agentId);
          continue;
        }
        const record=res.value;
        if(identifier(record?.id))storedIds.set(record.id,(storedIds.get(record.id)??0)+1);
        if(record?.provider!==provider&&!managedAgents.has(agentId))continue;
        if(!identifier(agentId)){
          emitProjectionOther(items,'agentsRoot',rel,file.name,{reason:'INVALID_AGENT_ID'});
          continue;
        }
        if(agents.has(agentId)){
          duplicateAgentIds.add(agentId);
          emitProjectionOther(items,'agentsRoot',rel,agentId,{reason:'DUPLICATE_AGENT_ID'});
          continue;
        }
        agents.set(agentId,{rel,record,sha256:res.sha256});
      }
    }
  }

  for(const [agentId,agent] of agents){
    if(duplicateAgentIds.has(agentId))continue;
    if(storedIds.get(agentId)!==1){
      emitProjectionOther(items,'agentsRoot',agent.rel,agentId,{reason:'STORED_AGENT_ID_COUNT',count:storedIds.get(agentId)??0});
    }
  }

  let ledgerValid=true;
  let state={v:1,bindings:{}};
  let rows=[];
  const ledgerRes=safeReadJson(path.join(registry,'bindings.json'));
  if(!ledgerRes.ok){
    emitProjectionOther(items,'registry','bindings.json','bindings',{reason:ledgerRes.reason,sha256:ledgerRes.sha256??null});
    ledgerValid=false;
  }else if(!ledgerRes.missing){
    state=ledgerRes.value;
    if(!object(state)||state.v!==1||!object(state.bindings)||(state.history!==undefined&&!Array.isArray(state.history))){
      emitProjectionOther(items,'registry','bindings.json','bindings',{reason:'INVALID_BINDINGS_LEDGER'});
      ledgerValid=false;
    }else{
      rows=[
        ...Object.entries(state.bindings).map(([terminalId,row])=>({terminalId,row,history:false})),
        ...(state.history??[]).map(row=>({terminalId:row?.terminalId,row,history:true}))
      ];
      if(rows.some(({row})=>!object(row))){
        emitProjectionOther(items,'registry','bindings.json','bindings',{reason:'INVALID_BINDING_ROW'});
        ledgerValid=false;
      }
    }
  }

  const used=new Set();
  const additions=new Set();

  if(ledgerValid){
    for(const [agentId,agent] of agents){
      if(duplicateAgentIds.has(agentId)||storedIds.get(agentId)!==1)continue;
      const idRes=checkAgentIdentity(agent.record,agentId);
      if(!idRes.ok){
        emitProjectionOther(items,'agentsRoot',agent.rel,agentId,{reason:idRes.reason});
        continue;
      }
      const {sid}=idRes;
      const mEntry=managed.get(sid);
      const m=mEntry?.m;
      const related=rows.filter(({row,terminalId,history})=>row.agentId===agentId||row.acpSessionId===sid||
        (m&&(row.runId===m.runId||(!history&&terminalId===m.terminalId))));

      if(!m&&related.length===0){
        if(!managedAgents.has(agentId))emitOrphanAgent(items,agent.rel,agentId,sid,agent.record);
        else emitProjectionOther(items,'agentsRoot',agent.rel,agentId,{reason:'AGENT_MANAGED_SID_MISMATCH',sid});
        continue;
      }

      if(used.has(sid)){
        emitProjectionOther(items,'agentsRoot',agent.rel,agentId,{reason:'DUPLICATE_SESSION_ID',sid});
        continue;
      }
      used.add(sid);

      if(m){
        if(m.agentId!==agentId){
          emitProjectionOther(items,'registry',mEntry.rel,sid,{reason:'MANAGED_AGENT_MISMATCH',sid,agentId,managedAgentId:m.agentId});
          continue;
        }
        const currentMatches=related.filter(({row,terminalId,history})=>!history&&terminalId===m.terminalId&&row.runId===m.runId);
        if(isArchivedWhileStarting(m,agent.record,related,currentMatches,agentId,sid)){
          emitArchivedWhileStarting(items,mEntry.rel,sid,m,related);
          continue;
        }
        if(m.state==='start-failed'){
          emitManagedStartFailed(items,mEntry.rel,sid,m);
          continue;
        }
        if(m.state==='running'||m.state==='starting'){
          emitManagedRunning(items,mEntry.rel,sid,m);
          continue;
        }
        if(m.state==='recovery-missing'||(m.terminalId==null&&m.runId==null&&related.length===0)){
          emitManagedRecoveryMissing(items,mEntry.rel,sid,m);
          continue;
        }
        if(typeof m.state!=='string'){
          emitProjectionOther(items,'registry',mEntry.rel,sid,{reason:'INVALID_MANAGED_STATE_TYPE',sid});
          continue;
        }
        if(!terminalStates.has(m.state)){
          emitManagedOtherState(items,mEntry.rel,sid,m);
          continue;
        }
      }

      let found;
      if(related.length>1){
        if(!m){
          emitProjectionOther(items,'registry','bindings.json',agentId,{reason:'MULTIPLE_NON_MANAGED_BINDINGS',agentId,count:related.length});
          continue;
        }
        const currentMatches=related.filter(({row,terminalId,history})=>!history&&terminalId===m.terminalId&&row.runId===m.runId);
        if(currentMatches.length!==1){
          emitProjectionOther(items,'registry','bindings.json',agentId,{reason:'AMBIGUOUS_CURRENT_BINDING',agentId,sid,relatedCount:related.length,currentMatches:currentMatches.length});
          continue;
        }
        found=currentMatches[0];
        let oldInvalid=false;
        for(const entry of related){
          if(entry===found)continue;
          if(!isValidOldEpochRow(entry,m,agentId,sid)){
            oldInvalid=true;
            emitProjectionOther(items,'registry','bindings.json',identifier(entry.terminalId)?entry.terminalId:agentId,{
              reason:'OLD_EPOCH_BINDING_INVALID',
              agentId,
              sid,
              oldTerminalId:typeof entry.terminalId==='string'?entry.terminalId:null,
              oldRunId:typeof entry.row?.runId==='string'?entry.row.runId:null,
              archived:typeof entry.row?.archived==='boolean'?entry.row.archived:null,
              history:Boolean(entry.history)
            });
            continue;
          }
          const oldRunRes=safeReadJson(path.join(registry,'runs',entry.row.runId+'.json'));
          if(!oldRunRes.ok){
            emitProjectionOther(items,'registry','runs/'+entry.row.runId+'.json',entry.row.runId,{reason:oldRunRes.reason,sha256:oldRunRes.sha256??null});
          }else if(!oldRunRes.missing&&oldRunRes.value?.v===1&&oldRunRes.value.runId===entry.row.runId&&oldRunRes.value.ended===false){
            emitOldEpochNotEnded(items,entry.row.runId,entry.terminalId,agentId,sid,m);
          }
        }
        if(oldInvalid)continue;
      }else{
        found=related[0];
      }

      const old=found?.row;
      const terminalId=m?.terminalId??found?.terminalId;
      const runId=m?.runId??old?.runId;
      const archived=m?terminalStates.has(m.state):old?.archived;
      if(!identifier(terminalId)||!identifier(runId)||typeof archived!=='boolean'){
        emitProjectionOther(items,'registry',m?mEntry.rel:'bindings.json',m?sid:agentId,{
          reason:'INVALID_TERMINAL_OR_RUN_ID',
          agentId,
          sid,
          terminalId:typeof terminalId==='string'?terminalId:null,
          runId:typeof runId==='string'?runId:null
        });
        continue;
      }
      if(old&&(found.terminalId!==terminalId||old.terminalId!==undefined&&old.terminalId!==terminalId||
        old.agentId!==agentId||old.runId!==runId||old.archived!==archived||
        old.acpSessionId!==undefined&&old.acpSessionId!==sid||
        (m?old.managed!==true||old.workspaceId!==undefined&&old.workspaceId!==m.workspaceId:
          old.managed!==undefined&&old.managed!==false))){
        emitProjectionOther(items,'registry','bindings.json',terminalId,{reason:'BINDING_MISMATCH',agentId,sid,terminalId,runId});
        continue;
      }

      const runRel='runs/'+runId+'.json';
      const termRel=terminalId+'.json';
      const runRes=safeReadJson(path.join(registry,runRel));
      if(!runRes.ok){
        emitProjectionOther(items,'registry',runRel,runId,{reason:runRes.reason,sha256:runRes.sha256??null});
        continue;
      }
      if(runRes.missing){
        emitRunRegistrationMissing(items,runRel,runId,terminalId,agentId,sid,Boolean(found));
        continue;
      }
      const run=runRes.value;
      if(!object(run)||run.v!==1||run.runId!==runId||run.terminalId!==terminalId){
        emitProjectionOther(items,'registry',runRel,runId,{reason:'RUN_IDENTITY_INVALID',runId,terminalId,agentId,sid});
        continue;
      }
      if(run.ended!==true){
        emitRunNotEnded(items,registry,runRel,runId,terminalId,agentId,sid,run);
        continue;
      }
      if(run.pendingSessionStart||!uuid(run.sessionId)||typeof run.startId!=='string'||!run.startId||
         typeof run.workspaceId!=='string'||!run.workspaceId||!path.isAbsolute(run.transcriptPath??'')||
         (m?(m.claudeSessionId!==run.sessionId||run.managedAgentId!==agentId||run.managedSessionId!==sid||
           (m.terminalWorkspaceId??m.workspaceId)!==run.workspaceId):
           (run.managedAgentId!==undefined||run.managedSessionId!==undefined))){
        emitProjectionOther(items,'registry',runRel,runId,{
          reason:run.pendingSessionStart?'PENDING_SESSION_START':'RUN_REGISTRATION_MISMATCH',
          runId,
          terminalId,
          agentId,
          sid
        });
        continue;
      }

      const termRes=safeReadJson(path.join(registry,termRel));
      if(!termRes.ok){
        emitProjectionOther(items,'registry',termRel,terminalId,{reason:termRes.reason,sha256:termRes.sha256??null});
        continue;
      }
      const terminal=termRes.missing?null:termRes.value;
      if(found?.history){
        if(!archived||!object(terminal)||terminal.v!==1||terminal.terminalId!==terminalId){
          emitProjectionOther(items,'registry',termRel,terminalId,{reason:'HISTORY_TERMINAL_INVALID',terminalId,runId,agentId});
          continue;
        }
        if(terminal.runId===runId&&!equal(terminal,run)){
          emitProjectionOther(items,'registry',termRel,terminalId,{reason:'RUN_TERMINAL_MISMATCH',terminalId,runId,agentId});
          continue;
        }
        if(terminal.runId!==runId){
          if(!Object.hasOwn(state.bindings,terminalId)||state.bindings[terminalId].runId!==terminal.runId||!identifier(terminal.runId)){
            emitProjectionOther(items,'registry',termRel,terminalId,{reason:'HISTORY_TERMINAL_OWNER_MISMATCH',terminalId,runId,activeRunId:typeof terminal.runId==='string'?terminal.runId:null});
            continue;
          }
          const activeRunRel='runs/'+terminal.runId+'.json';
          const activeRunRes=safeReadJson(path.join(registry,activeRunRel));
          if(!activeRunRes.ok){
            emitProjectionOther(items,'registry',activeRunRel,terminal.runId,{reason:activeRunRes.reason,sha256:activeRunRes.sha256??null});
            continue;
          }
          if(activeRunRes.missing){
            emitRunRegistrationMissing(items,activeRunRel,terminal.runId,terminalId,agentId,sid,true);
            continue;
          }
          if(!equal(activeRunRes.value,terminal)){
            emitProjectionOther(items,'registry',termRel,terminalId,{reason:'RUN_TERMINAL_MISMATCH',terminalId,runId:terminal.runId});
            continue;
          }
        }
      }else if(!equal(run,terminal)){
        emitProjectionOther(items,'registry',termRel,terminalId,{reason:'RUN_TERMINAL_MISMATCH',terminalId,runId,agentId});
        continue;
      }

      if(m&&!found){
        if(Object.hasOwn(state.bindings,terminalId)||additions.has(terminalId)||!Number.isFinite(Date.parse(m.startedAt))||
           typeof m.workspaceId!=='string'||!m.workspaceId){
          emitProjectionOther(items,'registry',mEntry.rel,sid,{reason:'SYNTHESIS_BINDING_CONFLICT',sid,terminalId,agentId});
          continue;
        }
        additions.add(terminalId);
      }

      if(found?.history&&(state.history??[]).filter(b=>b?.agentId===agentId).length!==1){
        emitProjectionOther(items,'registry','bindings.json',agentId,{reason:'DUPLICATE_HISTORY_AGENT',agentId});
      }
    }

    for(const [sid,{m,rel}] of managed){
      if(used.has(sid)||corruptAgentIds.has(m.agentId))continue;
      if(m.state==='start-failed')emitManagedStartFailed(items,rel,sid,m);
      else if(m.state==='running'||m.state==='starting')emitManagedRunning(items,rel,sid,m);
      else if(m.state==='recovery-missing'||(m.terminalId==null&&m.runId==null))emitManagedRecoveryMissing(items,rel,sid,m);
      else if(typeof m.state!=='string')emitProjectionOther(items,'registry',rel,sid,{reason:'INVALID_MANAGED_STATE_TYPE',sid});
      else if(!terminalStates.has(m.state))emitManagedOtherState(items,rel,sid,m);
      else emitProjectionOther(items,'registry',rel,sid,{reason:'MANAGED_AGENT_MISSING',sid,agentId:m.agentId,state:m.state});
    }
  }

  classifyReplayUnverified(registry,ledgerValid?state:null,managedRows,items);
  classifyLegacyTakeover(registry,items);
  return items;
}

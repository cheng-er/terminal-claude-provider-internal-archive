import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {noLinks} from '../engine.mjs';
import {sha} from '../platform.mjs';
import {hasRebuildTrace,identifiesManagedSession} from '../../stage/terminal-chat/registration.mjs';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';

const provider='terminal-claude';
const identifier=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value);
const bridge=value=>identifier(value)&&value.startsWith('terminal-')&&value.length>9;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const terminalStates=new Set(['archived','closed','stopped']);
const settledBase=state=>['delivered','expired','cancelled'].includes(state);
const knownDeliveryStates=new Set(['queued','writing','verifying','delivered','expired','cancelled','unverified']);
const corruptEvidencePattern=/^bindings\.json\.corrupt-[a-f0-9-]+$/;

function compareText(left,right){
  return left<right?-1:left>right?1:0;
}

function sortedCounts(counts){
  const out={};
  for(const key of Object.keys(counts).sort(compareText))out[key]=counts[key];
  return out;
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

function safeReadBytes(file){
  try{
    noLinks(file);
    const stat=fs.lstatSync(file);
    if(!stat.isFile())return {ok:false,missing:false,reason:'NON_REGULAR_FILE'};
    const raw=fs.readFileSync(file);
    return {ok:true,missing:false,raw,size:stat.size,sha256:sha(raw)};
  }catch(error){
    if(error?.code==='ENOENT')return {ok:true,missing:true,raw:null,size:0,sha256:null};
    return {ok:false,missing:false,reason:error?.code==='LINK_FORBIDDEN'?'LINK_FORBIDDEN':'FILE_READ_ERROR'};
  }
}

function safeReadJson(file){
  const bytesRes=safeReadBytes(file);
  if(!bytesRes.ok||bytesRes.missing)return {...bytesRes,value:null};
  const parsed=parseStrictJson(bytesRes.raw);
  if(!parsed.ok)return {ok:false,missing:false,reason:parsed.reason,sha256:bytesRes.sha256,value:null};
  return {ok:true,missing:false,raw:bytesRes.raw,value:parsed.value,sha256:bytesRes.sha256};
}

function checkAgentSid(record,agentId){
  const persistence=record?.persistence;
  if(!object(record)||record.id!==agentId||record.provider!==provider||persistence?.provider!==provider||
     [record.cwd,record.createdAt,record.updatedAt].some(value=>typeof value!=='string')||
     typeof persistence.sessionId!=='string'||(persistence.metadata!==undefined&&!object(persistence.metadata))){
    return {ok:false,sid:null};
  }
  let sid,encoded;
  try{
    sid=terminalSessionId(persistence);
    if(persistence.sessionId.startsWith('plugin:'))encoded=JSON.parse(persistence.sessionId.slice(7));
  }catch{return {ok:false,sid:null};}
  const metadata=persistence.metadata?.pluginProviderPersistence;
  const expected={version:1,data:{sessionId:sid}};
  if(!bridge(sid)||(metadata!==undefined&&!equal(metadata,expected))||
     (encoded!==undefined&&!equal(encoded,expected))||
     (persistence.nativeHandle!==undefined&&persistence.nativeHandle!==sid)){
    return {ok:false,sid:null};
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

function isDeliveryArchiveConfirmedSettled(item,confirmed,now){
  return confirmed&&(item?.state==='unverified'||
    (item?.state==='verifying'&&Number.isFinite(item?.verifyDeadline)&&item.verifyDeadline<now));
}

function isReplayArchiveConfirmedSettled(item,confirmed,now){
  return confirmed&&(item?.state==='unverified'||
    (item?.state==='verifying'&&Number.isFinite(item?.verifyDeadline)&&item.verifyDeadline<now));
}

function emitUnprovenBindings(items,state){
  items.push({
    class:'UNPROVEN_BINDINGS',
    path:'bindings.json',
    root:'registry',
    id:'bindings',
    disposition:'verify-then-clear',
    evidence:{
      reason:'UNPROVEN_BINDINGS',
      unprovenBindings:true,
      hasPreRebuildFiles:Array.isArray(state.preRebuildFiles),
      preRebuildFileCount:Array.isArray(state.preRebuildFiles)?state.preRebuildFiles.length:null
    }
  });
}

function emitCorruptBindingsEvidence(items,file,disposition,evidence){
  items.push({
    class:'CORRUPT_BINDINGS_EVIDENCE',
    path:file,
    root:'registry',
    id:file,
    disposition,
    evidence
  });
}

function emitOrphanDeliveryLedger(items,rel,runId,disposition,evidence){
  items.push({
    class:'ORPHAN_DELIVERY_LEDGER',
    path:rel,
    root:'registry',
    id:runId,
    disposition,
    evidence
  });
}

function emitAttachmentRetiredUnverified(items,agentId,row,hasAttachmentDir){
  items.push({
    class:'ATTACHMENT_RETIRED_UNVERIFIED',
    path:'attachment-retention.json',
    root:'registry',
    id:agentId,
    disposition:'verify-then-clear',
    evidence:{
      reason:'ATTACHMENT_RETIRED_UNVERIFIED',
      agentId,
      managed:true,
      retired:true,
      verified:typeof row.verified==='boolean'?row.verified:null,
      hasAttachmentDir
    }
  });
}

function emitStaleIntentConflict(items,rel,id,evidence){
  items.push({
    class:'STALE_INTENT_CONFLICT',
    path:rel,
    root:'registry',
    id,
    disposition:'verify-then-clear',
    evidence
  });
}

function emitMcpControlUnavailableNotice(items,rel,sid,m,hasMcpNotice,hasMcpAvailability){
  items.push({
    class:'MCP_CONTROL_UNAVAILABLE_NOTICE',
    path:rel,
    root:'registry',
    id:sid,
    disposition:'verify-then-clear',
    evidence:{
      reason:'MCP_CONTROL_UNAVAILABLE_NOTICE',
      sid,
      agentId:m.agentId,
      state:m.state,
      noticeKind:hasMcpNotice?m.notice.kind:null,
      hasNoticeId:hasMcpNotice&&typeof m.notice.id==='string'&&m.notice.id.length>0,
      hasMcpNotice,
      hasMcpAvailability
    }
  });
}

function emitDeliveryUnsettled(items,rel,runId,terminalId,confirmed,ownerTerminal,states,unsettledCount,orphan){
  items.push({
    class:'DELIVERY_UNSETTLED',
    path:rel,
    root:'registry',
    id:runId,
    disposition:'block',
    evidence:{
      reason:'DELIVERY_UNSETTLED',
      runId,
      terminalId,
      archiveConfirmed:confirmed,
      ownerTerminal,
      states,
      unsettledCount,
      orphan
    }
  });
}

function loadRegistryState(registry,agentsRoot){
  const managed=new Map();
  const managedByRun=new Map();
  const managedRows=[];
  const managedAgents=new Set();
  const managedDir=path.join(registry,'managed');
  const managedScan=safeScan(managedDir);
  if(managedScan.ok){
    for(const entry of managedScan.entries){
      if(entry.isDirectory()||!entry.name.endsWith('.json'))continue;
      const rel='managed/'+entry.name;
      const res=safeReadJson(path.join(managedDir,entry.name));
      if(!res.ok||res.missing)continue;
      const m=res.value;
      if(!object(m)||m.v!==1||!bridge(m.acpSessionId)||entry.name!==m.acpSessionId+'.json'||!identifier(m.agentId))continue;
      managed.set(m.acpSessionId,{m,rel});
      managedRows.push(m);
      managedAgents.add(m.agentId);
      if(identifier(m.runId))managedByRun.set(m.runId,m.acpSessionId);
    }
  }

  let ledgerValid=true;
  let bindingsState={v:1,bindings:{}};
  let rows=[];
  const ledgerRes=safeReadJson(path.join(registry,'bindings.json'));
  if(!ledgerRes.ok){
    ledgerValid=false;
  }else if(!ledgerRes.missing){
    bindingsState=ledgerRes.value;
    if(!object(bindingsState)||bindingsState.v!==1||!object(bindingsState.bindings)||
       (bindingsState.history!==undefined&&!Array.isArray(bindingsState.history))){
      ledgerValid=false;
    }else{
      rows=[
        ...Object.entries(bindingsState.bindings).map(([terminalId,row])=>({terminalId,row,history:false})),
        ...(bindingsState.history??[]).map(row=>({terminalId:row?.terminalId,row,history:true}))
      ];
      if(rows.some(({row})=>!object(row)))ledgerValid=false;
    }
  }

  const agents=new Map();
  const agentsBySid=new Map();
  if(typeof agentsRoot==='string'&&agentsRoot.length>0){
    const agentsScan=safeScan(agentsRoot);
    if(agentsScan.ok){
      const projects=agentsScan.entries.filter(entry=>entry.isDirectory()).map(entry=>entry.name);
      for(const folder of ['', ...projects]){
        const dir=folder?path.join(agentsRoot,folder):agentsRoot;
        const folderScan=folder?safeScan(dir):agentsScan;
        if(!folderScan.ok)continue;
        for(const file of folderScan.entries){
          if(file.isDirectory()||!file.name.endsWith('.json'))continue;
          const agentId=path.basename(file.name,'.json');
          if(!identifier(agentId)||agents.has(agentId))continue;
          const res=safeReadJson(path.join(dir,file.name));
          if(!res.ok||res.missing||!object(res.value))continue;
          const record=res.value;
          if(record.provider!==provider&&!managedAgents.has(agentId))continue;
          const checked=checkAgentSid(record,agentId);
          let rawSid=checked.sid;
          if(!rawSid&&record.persistence){
            try{rawSid=terminalSessionId(record.persistence);}catch{rawSid=null;}
          }
          agents.set(agentId,{record,sid:rawSid,sidValid:checked.ok});
          if(bridge(rawSid)){
            if(!agentsBySid.has(rawSid))agentsBySid.set(rawSid,new Set());
            agentsBySid.get(rawSid).add(agentId);
          }
        }
      }
    }
  }

  return {managed,managedByRun,managedRows,ledgerValid,bindingsState,rows,agents,agentsBySid};
}

function createRunLookups(registry,ctx){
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
    if(!identifier(runId)||!ctx.ledgerValid)return null;
    let ownerId=runId,reg=readRun(runId);
    if(reg===null&&runId.endsWith('-exit')){
      ownerId=runId.slice(0,-5);
      reg=readRun(ownerId);
    }
    if(!reg||reg.v!==1||reg.runId!==ownerId||!identifier(reg.terminalId)||reg.ended!==true||
       typeof reg.endReason!=='string'||!reg.endReason||['clear','resume'].includes(reg.endReason))return null;
    let confirmed=false;
    for(const [terminalId,b] of Object.entries(ctx.bindingsState.bindings)){
      if(b?.runId===ownerId){
        if(terminalId!==reg.terminalId||b.archived!==true)return null;
        confirmed=true;
      }
    }
    for(const b of ctx.bindingsState.history??[]){
      if(b?.runId===ownerId){
        if(b.terminalId!==reg.terminalId||b.archived!==true)return null;
        confirmed=true;
      }
    }
    const current=readRoot(reg.terminalId);
    if(current&&(current.v!==1||current.terminalId!==reg.terminalId||!current.runId||
       (current.runId===ownerId&&(current.ended!==true||!current.endReason||['clear','resume'].includes(current.endReason)))))return null;
    for(const b of ctx.managedRows){
      if(b.runId===ownerId){
        if(b.terminalId!==reg.terminalId||b.state!=='archived'||b.nativeArchived!==true)return null;
        confirmed=true;
      }
    }
    return confirmed?reg.terminalId:null;
  };
  const findLedgerOrphanInfo=(stem,row)=>{
    if(!identifier(stem))return {orphan:false};
    let ownerId=stem,reg=readRun(stem);
    if(reg===null&&stem.endsWith('-exit')){
      ownerId=stem.slice(0,-5);
      reg=readRun(ownerId);
    }
    if(object(reg)&&reg.v===1&&reg.runId===ownerId){
      if(reg.managedSessionId!==undefined||reg.managedAgentId!==undefined){
        const sid=reg.managedSessionId;
        const mEntry=bridge(sid)?ctx.managed.get(sid):null;
        if(mEntry&&mEntry.m.agentId===reg.managedAgentId)return {orphan:false};
        return {
          orphan:true,
          orphanReason:'MANAGED_RECORD_MISSING',
          managedSessionId:bridge(sid)?sid:null,
          managedAgentId:identifier(reg.managedAgentId)?reg.managedAgentId:null
        };
      }
      return {orphan:false};
    }
    if(ctx.managedByRun.has(ownerId)||ctx.managedByRun.has(stem))return {orphan:false};
    if(ctx.ledgerValid){
      const matching=ctx.rows.filter(entry=>entry.row.runId===ownerId||entry.row.runId===stem);
      if(matching.length){
        if(matching.some(entry=>entry.row.managed!==true))return {orphan:false};
        for(const entry of matching){
          if(bridge(entry.row.acpSessionId)&&ctx.managed.has(entry.row.acpSessionId))return {orphan:false};
          if(ctx.managedRows.some(m=>m.agentId===entry.row.agentId&&(m.runId===ownerId||m.terminalId===entry.terminalId)))return {orphan:false};
        }
        const first=matching[0].row;
        return {
          orphan:true,
          orphanReason:'MANAGED_RECORD_MISSING',
          managedSessionId:bridge(first.acpSessionId)?first.acpSessionId:null,
          managedAgentId:identifier(first.agentId)?first.agentId:null
        };
      }
      if(identifier(row?.terminalId)&&Object.hasOwn(ctx.bindingsState.bindings,row.terminalId)&&
         ctx.bindingsState.bindings[row.terminalId]?.managed!==true){
        return {orphan:false};
      }
    }
    return {orphan:true,orphanReason:'OWNER_MISSING',managedSessionId:null,managedAgentId:null};
  };
  return {archiveConfirmedOwner,findLedgerOrphanInfo};
}

function classifyDeliveryAndOrphans(registry,ctx,items){
  const {archiveConfirmedOwner,findLedgerOrphanInfo}=createRunLookups(registry,ctx);
  const now=Date.now();
  const deliveryEntrySettled=(item,confirmed)=>settledBase(item?.state)||isDeliveryArchiveConfirmedSettled(item,confirmed,now);
  const replayEntrySettled=(item,confirmed)=>settledBase(item?.state)||isReplayArchiveConfirmedSettled(item,confirmed,now);

  const deliveryDir=path.join(registry,'delivery');
  const deliveryScan=safeScan(deliveryDir);
  if(!deliveryScan.ok){
    emitDeliveryUnsettled(items,'delivery','delivery',null,false,null,[deliveryScan.reason],1,false);
  }else{
    for(const entry of deliveryScan.entries){
      if(entry.isDirectory()||!entry.name.endsWith('.json'))continue;
      const rel='delivery/'+entry.name;
      const stem=entry.name.slice(0,-5);
      const res=safeReadJson(path.join(deliveryDir,entry.name));
      const orphanInfo=findLedgerOrphanInfo(stem,res.ok?res.value:null);
      if(!res.ok){
        emitDeliveryUnsettled(items,rel,stem||entry.name,null,false,null,[res.reason],1,orphanInfo.orphan);
        continue;
      }
      if(!identifier(stem)){
        emitDeliveryUnsettled(items,rel,entry.name,null,false,null,['INVALID_DELIVERY_ID'],1,false);
        continue;
      }
      const row=res.value;
      const ownerTerminal=archiveConfirmedOwner(stem);
      const confirmed=ownerTerminal!==null&&object(row)&&row.v===1&&
        (row.runId===undefined||row.runId===stem)&&
        (row.terminalId===undefined||row.terminalId===ownerTerminal);
      if(!object(row)||!Array.isArray(row.entries)){
        emitDeliveryUnsettled(items,rel,stem,identifier(row?.terminalId)?row.terminalId:null,confirmed,ownerTerminal,['invalid-entries'],1,orphanInfo.orphan);
        continue;
      }
      const unsettled=row.entries.filter(item=>{
        const itemConfirmed=confirmed&&(item?.runId===undefined||item.runId===stem||archiveConfirmedOwner(item.runId)!==null);
        return !deliveryEntrySettled(item,itemConfirmed);
      });
      if(unsettled.length){
        const states=[...new Set(unsettled.map(item=>knownDeliveryStates.has(item?.state)?item.state:'invalid'))].sort(compareText);
        emitDeliveryUnsettled(items,rel,stem,identifier(row.terminalId)?row.terminalId:null,confirmed,ownerTerminal,states,unsettled.length,orphanInfo.orphan);
        continue;
      }
      if(orphanInfo.orphan){
        const nonBase=row.entries.filter(item=>!settledBase(item?.state));
        const states=[...new Set(nonBase.map(item=>knownDeliveryStates.has(item?.state)?item.state:'invalid'))].sort(compareText);
        const disposition=orphanInfo.orphanReason==='OWNER_MISSING'||nonBase.length?'user':'verify-then-clear';
        emitOrphanDeliveryLedger(items,rel,stem,disposition,{
          reason:'ORPHAN_DELIVERY_LEDGER',
          orphanReason:orphanInfo.orphanReason,
          runId:stem,
          terminalId:identifier(row.terminalId)?row.terminalId:null,
          managedSessionId:orphanInfo.managedSessionId,
          managedAgentId:orphanInfo.managedAgentId,
          entryCount:row.entries.length,
          unsettledCount:nonBase.length,
          states,
          archiveConfirmed:confirmed
        });
      }
    }
  }

  const replayDir=path.join(registry,'delivery-replay');
  const replayScan=safeScan(replayDir);
  if(replayScan.ok){
    for(const entry of replayScan.entries){
      if(entry.isDirectory()||!entry.name.endsWith('.json'))continue;
      const rel='delivery-replay/'+entry.name;
      const stem=entry.name.slice(0,-5);
      const res=safeReadJson(path.join(replayDir,entry.name));
      if(!res.ok||!identifier(stem))continue;
      const row=res.value;
      if(!object(row)||!Array.isArray(row.entries))continue;
      const ownerTerminal=archiveConfirmedOwner(stem);
      const confirmed=ownerTerminal!==null&&row.v===1&&
        (row.runId===undefined||row.runId===stem)&&
        (row.terminalId===undefined||row.terminalId===ownerTerminal);
      const unsettled=row.entries.filter(item=>{
        const itemConfirmed=confirmed&&(item?.runId===undefined||item.runId===stem||archiveConfirmedOwner(item.runId)!==null);
        return !replayEntrySettled(item,itemConfirmed);
      });
      if(unsettled.length)continue;
      const orphanInfo=findLedgerOrphanInfo(stem,row);
      if(!orphanInfo.orphan)continue;
      const nonBase=row.entries.filter(item=>!settledBase(item?.state));
      const states=[...new Set(nonBase.map(item=>knownDeliveryStates.has(item?.state)?item.state:'invalid'))].sort(compareText);
      const disposition=orphanInfo.orphanReason==='OWNER_MISSING'||nonBase.length?'user':'verify-then-clear';
      emitOrphanDeliveryLedger(items,rel,stem,disposition,{
        reason:'ORPHAN_DELIVERY_LEDGER',
        orphanReason:orphanInfo.orphanReason,
        runId:stem,
        terminalId:identifier(row.terminalId)?row.terminalId:null,
        managedSessionId:orphanInfo.managedSessionId,
        managedAgentId:orphanInfo.managedAgentId,
        entryCount:row.entries.length,
        unsettledCount:nonBase.length,
        states,
        archiveConfirmed:confirmed
      });
    }
  }
}

function classifyAttachmentRetention(registry,items){
  const res=safeReadJson(path.join(registry,'attachment-retention.json'));
  if(!res.ok||res.missing||!object(res.value)||res.value.v!==1||!object(res.value.agents))return;
  const attScan=safeScan(path.join(registry,'attachments'));
  const attDirs=new Set();
  if(attScan.ok){
    for(const entry of attScan.entries){
      if(!entry.isSymbolicLink()&&entry.isDirectory())attDirs.add(entry.name.toLowerCase());
    }
  }
  for(const agentId of Object.keys(res.value.agents).sort(compareText)){
    const row=res.value.agents[agentId];
    if(object(row)&&row.managed===true&&row.retired===true&&row.verified!==true){
      emitAttachmentRetiredUnverified(items,agentId,row,attDirs.has(agentId.toLowerCase()));
    }
  }
}

function isIntentIdentityInvalid(intent,entryName){
  return !object(intent)||!identifier(intent.agentId)||!bridge(intent.acpSessionId)||entryName!==intent.acpSessionId+'.json';
}

function isManagedOwnerMismatch(intent,b){
  return Boolean(b&&(b.acpSessionId!==intent.acpSessionId||b.agentId!==intent.agentId));
}

function isBindingProjectionConflict(intent,b,ctx){
  if(!ctx.ledgerValid)return false;
  const projection=b?.terminalId&&Object.hasOwn(ctx.bindingsState.bindings,b.terminalId)
    ?ctx.bindingsState.bindings[b.terminalId]:null;
  return Boolean(projection&&(projection.managed!==true||projection.agentId!==intent.agentId||
    (projection.workspaceId&&b.workspaceId&&projection.workspaceId!==b.workspaceId)||
    (projection.acpSessionId&&projection.acpSessionId!==intent.acpSessionId)));
}

function isBindingOwnerConflict(intent,b,ctx){
  if(!ctx.ledgerValid)return false;
  for(const {row} of ctx.rows){
    if(row.acpSessionId!==intent.acpSessionId&&row.agentId!==intent.agentId&&(!b?.runId||row.runId!==b.runId))continue;
    if(row.managed!==true||row.agentId!==intent.agentId||
       (row.acpSessionId&&row.acpSessionId!==intent.acpSessionId)||
       (b?.workspaceId&&row.workspaceId&&row.workspaceId!==b.workspaceId)){
      return true;
    }
  }
  return false;
}

function isAgentOwnerMismatch(intent,ctx){
  const agent=ctx.agents.get(intent.agentId);
  return Boolean(agent&&(agent.record.id!==intent.agentId||agent.record.provider!==provider||!agent.sidValid||agent.sid!==intent.acpSessionId));
}

function isSessionOwnedByOtherAgent(intent,ctx){
  const owners=ctx.agentsBySid.get(intent.acpSessionId);
  return Boolean(owners&&[...owners].some(id=>id!==intent.agentId));
}

async function isRebuiltIntentUnproven(registry,intent,b,ctx){
  if(!ctx.ledgerValid||ctx.bindingsState.unprovenBindings!==true||identifiesManagedSession(b,intent))return false;
  const agent=ctx.agents.get(intent.agentId);
  if(b||intent.recoveryRequired||intent.resumeRequest||intent.restartRequest||
     intent.takeoverRequest||intent.directClosed||(!b&&(!agent||agent.record?.archivedAt)))return true;
  return hasRebuildTrace(registry,ctx.bindingsState.preRebuildFiles,intent,()=>{});
}

async function classifyStaleIntents(registry,ctx,items){
  const intentsDir=path.join(registry,'intents');
  const intentsScan=safeScan(intentsDir);
  if(!intentsScan.ok)return;
  for(const entry of intentsScan.entries){
    if(entry.isDirectory()||!entry.name.endsWith('.json'))continue;
    const rel='intents/'+entry.name;
    const stem=entry.name.slice(0,-5);
    const res=safeReadJson(path.join(intentsDir,entry.name));
    if(!res.ok||res.missing)continue;
    const intent=res.value;
    let conflictReason=null;
    let b=null;
    if(isIntentIdentityInvalid(intent,entry.name)){
      conflictReason='INTENT_IDENTITY_INVALID';
    }else if(object(intent)&&identifier(intent.agentId)&&bridge(intent.acpSessionId)){
      b=ctx.managed.get(intent.acpSessionId)?.m??null;
      if(isManagedOwnerMismatch(intent,b))conflictReason='MANAGED_OWNER_MISMATCH';
      else if(isBindingProjectionConflict(intent,b,ctx))conflictReason='BINDING_PROJECTION_CONFLICT';
      else if(isBindingOwnerConflict(intent,b,ctx))conflictReason='BINDING_OWNER_CONFLICT';
      else if(isAgentOwnerMismatch(intent,ctx))conflictReason='AGENT_OWNER_MISMATCH';
      else if(isSessionOwnedByOtherAgent(intent,ctx))conflictReason='SESSION_OWNED_BY_OTHER_AGENT';
      else if(await isRebuiltIntentUnproven(registry,intent,b,ctx))conflictReason='REBUILT_INTENT_UNPROVEN';
    }
    if(conflictReason){
      const sid=bridge(intent?.acpSessionId)?intent.acpSessionId:(stem||entry.name);
      emitStaleIntentConflict(items,rel,sid,{
        reason:conflictReason,
        conflictReason,
        sid:bridge(intent?.acpSessionId)?intent.acpSessionId:null,
        intentAgentId:identifier(intent?.agentId)?intent.agentId:null,
        managedAgentId:b?.agentId??null
      });
    }
  }
}

function hasStricterManagedClass(m,sid,ctx){
  if(!terminalStates.has(m.state))return true;
  if(!identifier(m.terminalId)||!identifier(m.runId))return true;
  const agent=ctx.agents.get(m.agentId);
  if(!agent||!agent.sidValid||agent.sid!==sid)return true;
  if(ctx.ledgerValid){
    const related=ctx.rows.filter(({row,terminalId,history})=>row.agentId===m.agentId||row.acpSessionId===sid||
      row.runId===m.runId||(!history&&terminalId===m.terminalId));
    const currentMatches=related.filter(({row,terminalId,history})=>!history&&terminalId===m.terminalId&&row.runId===m.runId);
    if(related.length>0&&currentMatches.length===0&&related.every(entry=>isValidOldEpochRow(entry,m,m.agentId,sid)))return true;
  }
  return false;
}

function classifyMcpUnavailableNotice(ctx,items){
  for(const [sid,{m,rel}] of ctx.managed){
    const hasMcpNotice=object(m.notice)&&m.notice.kind==='mcp-control-unavailable';
    const hasMcpAvailability=object(m.mcpAvailability)&&m.mcpAvailability.source==='native-mcp-control';
    if(!hasMcpNotice&&!hasMcpAvailability)continue;
    if(hasStricterManagedClass(m,sid,ctx))continue;
    emitMcpControlUnavailableNotice(items,rel,sid,m,hasMcpNotice,hasMcpAvailability);
  }
}

export async function classifyAux({registry,agentsRoot}){
  const items=[];
  const regScan=safeScan(registry);
  if(!regScan.ok)return items;
  const ctx=loadRegistryState(registry,agentsRoot);

  if(ctx.ledgerValid&&ctx.bindingsState.unprovenBindings===true){
    emitUnprovenBindings(items,ctx.bindingsState);
  }

  for(const entry of regScan.entries){
    if(!corruptEvidencePattern.test(entry.name))continue;
    const bytesRes=safeReadBytes(path.join(registry,entry.name));
    if(bytesRes.ok&&!bytesRes.missing){
      emitCorruptBindingsEvidence(items,entry.name,'verify-then-clear',{
        reason:'CORRUPT_BINDINGS_EVIDENCE',
        file:entry.name,
        size:bytesRes.size,
        sha256:bytesRes.sha256
      });
    }else if(!bytesRes.ok){
      emitCorruptBindingsEvidence(items,entry.name,'user',{
        reason:bytesRes.reason,
        file:entry.name,
        size:null,
        sha256:null
      });
    }
  }

  classifyDeliveryAndOrphans(registry,ctx,items);
  classifyAttachmentRetention(registry,items);
  await classifyStaleIntents(registry,ctx,items);
  classifyMcpUnavailableNotice(ctx,items);
  return items;
}

export async function deliveryStateStats({registry}){
  const delivery={};
  const replay={};
  let files=0;
  const buckets=[
    ['delivery',delivery],
    ['delivery-replay',replay]
  ];
  for(const [sub,target] of buckets){
    const dir=path.join(registry,sub);
    const scanRes=safeScan(dir);
    if(!scanRes.ok){
      target.corrupt=(target.corrupt??0)+1;
      continue;
    }
    for(const entry of scanRes.entries){
      if(entry.isDirectory()||!entry.name.endsWith('.json'))continue;
      files++;
      const res=safeReadJson(path.join(dir,entry.name));
      if(!res.ok||res.missing){
        target.corrupt=(target.corrupt??0)+1;
        continue;
      }
      const row=res.value;
      if(!object(row)||row.v!==1||!Array.isArray(row.entries)){
        target.corrupt=(target.corrupt??0)+1;
        continue;
      }
      for(const item of row.entries){
        const state=object(item)&&knownDeliveryStates.has(item.state)?item.state:'invalid';
        target[state]=(target[state]??0)+1;
      }
    }
  }
  return {
    version:1,
    delivery:sortedCounts(delivery),
    replay:sortedCounts(replay),
    files
  };
}

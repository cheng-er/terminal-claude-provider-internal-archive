import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {fail,sha} from './platform.mjs';
import {terminalSessionId} from '../stage/terminal-chat/provider-persistence.mjs';
import {directExitMatches,directProcessIdentity} from '../stage/terminal-chat/direct-mcp.mjs';

const provider='terminal-claude';
const identifier=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value);
const bridge=value=>identifier(value)&&value.startsWith('terminal-')&&value.length>9;
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const conflict=()=>fail('ROLLBACK_PROJECTION_CONFLICT');
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const digest=raw=>raw===null?null:sha(raw);

function document(raw){
  let source,value;
  try{
    source=decoder.decode(raw);
    value=JSON.parse(source.replace(/^\uFEFF/,''));
  }catch{conflict();}
  const tokens=source.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s{}\[\],:"]+/g);
  let token=tokens.next().value;
  const take=()=>{const current=token;token=tokens.next().value;return current;};
  function parseNode(){
    const first=take(), start=first.index;
    const range={start,end:start+first[0].length};
    if(first[0]==='{'){
      range.fields=new Map();
      while(token[0]!=='}'){
        const key=JSON.parse(take()[0]);
        take();
        if(range.fields.has(key))conflict();
        const child=parseNode();
        range.fields.set(key,child);
        range.appendAt=child.end;
        if(token[0]===',')take();
      }
      range.appendAt??=range.end;
      range.end=take().index+1;
    }else if(first[0]==='['){
      range.items=[];
      while(token[0]!==']'){
        range.items.push(parseNode());
        if(token[0]===',')take();
      }
      range.end=take().index+1;
    }
    return range;
  }
  const root=parseNode(), edits=[];
  function set(parent,updates){
    if(!parent?.fields)conflict();
    const additions=[];
    for(const [key,next] of Object.entries(updates)){
      const field=parent.fields.get(key), encoded=JSON.stringify(next);
      if(field){
        if(!equal(JSON.parse(source.slice(field.start,field.end)),next))edits.push({...field,text:encoded});
      }else additions.push(JSON.stringify(key)+':'+encoded);
    }
    if(additions.length)edits.push({start:parent.appendAt,end:parent.appendAt,
      text:(parent.fields.size?',':'')+additions.join(',')});
  }
  function output(){
    let updated=source;
    for(const {start,end,text} of edits.sort((a,b)=>b.start-a.start))updated=updated.slice(0,start)+text+updated.slice(end);
    return Buffer.from(updated);
  }
  return {value,root,set,output};
}

function identity(row,agentId){
  const persistence=row.persistence;
  if(row.id!==agentId||row.provider!==provider||persistence?.provider!==provider||
     [row.cwd,row.createdAt,row.updatedAt].some(value=>typeof value!=='string')||
     typeof persistence.sessionId!=='string'||(persistence.metadata!==undefined&&!object(persistence.metadata)))conflict();
  let sid, encoded;
  try{
    sid=terminalSessionId(persistence);
    if(persistence.sessionId.startsWith('plugin:'))encoded=JSON.parse(persistence.sessionId.slice(7));
  }catch{conflict();}
  const metadata=persistence.metadata?.pluginProviderPersistence;
  const expected={version:1,data:{sessionId:sid}};
  if(!bridge(sid)||metadata!==undefined&&!equal(metadata,expected)||
    encoded!==undefined&&!equal(encoded,expected)||
    persistence.nativeHandle!==undefined&&persistence.nativeHandle!==sid)conflict();
  return {sid,metadata:expected};
}

function projectAgent(raw,agentId,sid){
  const doc=document(raw), {sid:fromAgent,metadata}=identity(doc.value,agentId);
  if(fromAgent!==sid)conflict();
  const storage=doc.root.fields.get('persistence');
  const fields={sessionId:sid,nativeHandle:sid};
  if(storage.fields.has('metadata'))doc.set(storage.fields.get('metadata'),{pluginProviderPersistence:metadata});
  else fields.metadata={pluginProviderPersistence:metadata};
  doc.set(storage,fields);
  const result=doc.output(), reread=document(result).value;
  if(reread.persistence.sessionId!==sid||reread.persistence.nativeHandle!==sid||identity(reread,agentId).sid!==sid)conflict();
  return result;
}

function project(ledger,managed,agents,registration,preserveExistingBinding=false){
  const changes=[], settled=new Set();
  if(!managed.size&&!agents.size)return {changes,settled};
  const doc=document(ledger.raw??Buffer.from('{"v":1,"bindings":{}}\n')), state=doc.value;
  if(state?.v!==1||!object(state.bindings)||state.history!==undefined&&!Array.isArray(state.history))conflict();
  const current=doc.root.fields.get('bindings'), history=doc.root.fields.get('history');
  const rows=[
    ...Object.entries(state.bindings).map(([terminalId,row])=>({terminalId,row,range:current.fields.get(terminalId)})),
    ...(state.history??[]).map((row,index)=>({terminalId:row?.terminalId,row,range:history.items[index],history:true}))
  ];
  if(rows.some(({row})=>!object(row)))conflict();
  const additions=new Map(), used=new Set(), expected=[];
  for(const [agentId,agent] of agents){
    const {sid}=identity(agent.record,agentId), m=managed.get(sid);
    const related=rows.filter(({row,terminalId,history})=>row.agentId===agentId||row.acpSessionId===sid||
      m&&(row.runId===m.runId||!history&&terminalId===m.terminalId));
    let found;
    if(related.length>1){
      if(!m)conflict();
      const currentMatches=related.filter(({row,terminalId,history})=>!history&&terminalId===m.terminalId&&row.runId===m.runId);
      if(currentMatches.length!==1)conflict();
      found=currentMatches[0];
      for(const entry of related){
        if(entry===found)continue;
        const {row,terminalId,history}=entry;
        if(history||terminalId===m.terminalId||row.runId===m.runId||row.managed!==true||row.archived!==true||
          row.agentId!==agentId||row.acpSessionId!==undefined&&row.acpSessionId!==sid||
          row.terminalId!==undefined&&row.terminalId!==terminalId||
          row.workspaceId!==undefined&&row.workspaceId!==m.workspaceId||
          !identifier(terminalId)||!identifier(row.runId))conflict();
      }
    }else{
      if(!m&&!related.length)conflict();
      found=related[0];
    }
    const old=found?.row;
    const terminalId=m?.terminalId??found?.terminalId,runId=m?.runId??old?.runId;
    const archived=m?['archived','closed','stopped'].includes(m.state):old?.archived;
    if(!identifier(terminalId)||!identifier(runId)||typeof archived!=='boolean'||used.has(sid))conflict();
    if(m&&(m.agentId!==agentId||!['archived','closed','stopped'].includes(m.state)))conflict();
    used.add(sid);
    if(old&&(found.terminalId!==terminalId||old.terminalId!==undefined&&old.terminalId!==terminalId||
      old.agentId!==agentId||old.runId!==runId||old.archived!==archived||
      old.acpSessionId!==undefined&&old.acpSessionId!==sid||
      (m?old.managed!==true||old.workspaceId!==undefined&&old.workspaceId!==m.workspaceId:
        old.managed!==undefined&&old.managed!==false)))conflict();
    const {run,terminal}=registration(runId,terminalId);
    if(run?.v!==1||run.runId!==runId||run.terminalId!==terminalId||run.ended!==true||run.pendingSessionStart||
      !uuid(run.sessionId)||typeof run.startId!=='string'||!run.startId||
      typeof run.workspaceId!=='string'||!run.workspaceId||!path.isAbsolute(run.transcriptPath??'')||
      (m?(m.claudeSessionId!==run.sessionId||run.managedAgentId!==agentId||run.managedSessionId!==sid||
        (m.terminalWorkspaceId??m.workspaceId)!==run.workspaceId):
        (run.managedAgentId!==undefined||run.managedSessionId!==undefined)))conflict();
    if(found?.history){
      if(!archived||terminal?.v!==1||terminal.terminalId!==terminalId)conflict();
      if(terminal.runId===runId&&!equal(terminal,run))conflict();
      if(terminal.runId!==runId&&(!Object.hasOwn(state.bindings,terminalId)||
        state.bindings[terminalId].runId!==terminal.runId||!equal(registration(terminal.runId,terminalId).run,terminal)))conflict();
    }else if(!equal(run,terminal))conflict();
    if(m&&!found){
      if(Object.hasOwn(state.bindings,terminalId)||additions.has(terminalId)||!Number.isFinite(Date.parse(m.startedAt))||
         typeof m.workspaceId!=='string'||!m.workspaceId)conflict();
      additions.set(terminalId,{agentId,acpSessionId:sid,runId,lastStartId:run.startId,
        workspaceId:m.workspaceId,createdAt:m.startedAt,managed:true,archived});
    }else if(!preserveExistingBinding&&old.acpSessionId===undefined)doc.set(found.range,{acpSessionId:sid});
    if(!found?.history)settled.add(terminalId);
    expected.push({terminalId,runId,agentId,sid,archived,managed:!!m,history:!!found?.history,existing:!!found});
    changes.push({...agent,output:projectAgent(agent.raw,agentId,sid)});
  }
  if([...managed.keys()].some(sid=>!used.has(sid)))conflict();
  doc.set(current,Object.fromEntries(additions));
  const output=doc.output();
  const projected=document(output).value;
  for(const item of expected){
    const rows=item.history?projected.history.filter(b=>b.agentId===item.agentId):[projected.bindings[item.terminalId]];
    const [binding]=rows;
    const acpOk=preserveExistingBinding&&item.existing?(binding?.acpSessionId===undefined||binding.acpSessionId===item.sid):binding?.acpSessionId===item.sid;
    if(rows.length!==1||binding?.agentId!==item.agentId||binding.runId!==item.runId||
       !acpOk||binding.archived!==item.archived||Boolean(binding.managed)!==item.managed)conflict();
  }
  changes.push({...ledger,output});
  return {changes:changes.filter(({raw,output})=>!raw?.equals(output)),settled};
}

function unresolvedLaunch(diagnostic){
  throw Object.assign(Error('UNRESOLVED_DIRECT_LAUNCH'),{code:'UNRESOLVED_DIRECT_LAUNCH',diagnostic});
}

function confirmProcessGone({pid,createdAt}){
  let observed;
  try{observed=directProcessIdentity(pid);}catch(error){
    unresolvedLaunch(error.code==='DIRECT_MCP_PROCESS_IDENTITY_INVALID'?error.code:'DIRECT_MCP_PROCESS_PROBE_FAILED');
  }
  if(observed){
    if(observed.createdAt===createdAt)unresolvedLaunch('DIRECT_MCP_PROCESS_STILL_ALIVE');
    return;
  }
  try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return;}
  unresolvedLaunch('DIRECT_MCP_PROCESS_PROBE_FAILED');
}

export function rollbackProjectionIO(s,{noLinks,read,write,agentsRoot=path.join(s.home,'.paseo','agents'),preserveExistingBinding=false}){
  const issued=new WeakSet();
  const overlaps=(a,b)=>{
    const rel=path.relative(a,b);
    return rel===''||!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
  };
  for(const root of [s.registry,s.install,s.source,s.state,s.backup,s.evidence,s.privateRoot,s.settings,s.config]){
    if(overlaps(root,agentsRoot)||overlaps(agentsRoot,root))fail('ROLLBACK_AGENT_PATH_OVERLAP');
  }
  const registryFile=(folder,id)=>{
    if(!identifier(id))conflict();
    return path.join(s.registry,folder,id+'.json');
  };
  function scan(root){
    noLinks(root);
    try{return fs.readdirSync(root,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return [];throw error;}
  }
  function input(file,key){
    noLinks(file);
    return {key,file,raw:read(file)};
  }
  const row=entry=>entry.raw===null?null:document(entry.raw).value;
  function receipts(){
    const hashes={}, processExits=[];
    for(const [scope,root] of [['private',s.privateRoot],['registry',s.registry]]){
      const launch=path.join(root,'launch');
      const entries=scan(launch).filter(entry=>entry.name.endsWith('.json')).sort((a,b)=>a.name.localeCompare(b.name));
      const get=name=>{
        const entry=input(path.join(launch,name),scope+'/'+name);
        hashes[entry.key]=digest(entry.raw);
        try{return row(entry);}catch{fail('UNRESOLVED_DIRECT_LAUNCH');}
      };
      const runs=new Map();
      for(const entry of entries){
        const match=/^([A-Za-z0-9_-]{1,128})\.started\.json$/.exec(entry.name);
        if(match){
          const started=get(entry.name);
          if(!object(started))fail('UNRESOLVED_DIRECT_LAUNCH');
          runs.set(match[1],{...runs.get(match[1]),started});
        }
        else if(scope==='registry'&&/^([A-Za-z0-9_-]{1,128})\.json$/.test(entry.name)){
          const job=get(entry.name);
          if(job?.directMcp){
            const runId=entry.name.slice(0,-5);
            runs.set(runId,{...runs.get(runId),job});
          }else delete hashes[scope+'/'+entry.name];
        }
      }
      for(const [runId,{started,job}] of runs){
        const run=started??job, exitName=runId+'.exit.json', exit=get(exitName);
        if(run?.runId!==runId||!identifier(run.agentId)||(job&&(job.agentId!==run.agentId||job.runId!==runId)))fail('UNRESOLVED_DIRECT_LAUNCH');
        const pending=started?.identityPending===true&&started.createdAt===undefined;
        const timed=typeof started?.createdAt==='string'&&/^\d{17,18}$/.test(started.createdAt);
        if(started&&(!identifier(started.terminalId)||(!pending&&!timed)||
           !Number.isSafeInteger(started.pid)||started.pid<=0))unresolvedLaunch('DIRECT_MCP_PROCESS_IDENTITY_INVALID');
        if(hashes[scope+'/'+exitName]===null){
          if(started?.identityPending===true)unresolvedLaunch('DIRECT_MCP_PROCESS_IDENTITY_PENDING');
          if(!started)unresolvedLaunch('DIRECT_MCP_PROCESS_IDENTITY_INVALID');
          confirmProcessGone(started);
          processExits.push({receipt:scope+'/'+runId+'.started.json',pid:started.pid,createdAt:started.createdAt,reason:'process-identity-gone'});
          continue;
        }
        if(!directExitMatches(run,exit))fail('UNRESOLVED_DIRECT_LAUNCH');
        if(!Object.hasOwn(exit,'code')||(exit.code!==null&&!Number.isInteger(exit.code)))unresolvedLaunch('DIRECT_MCP_EXIT_CODE_INVALID');
        if(started&&(started.pid!==exit.pid||exit.neverStarted===true))fail('UNRESOLVED_DIRECT_LAUNCH');
        if(timed&&BigInt(started.createdAt)/10000n>BigInt(Date.parse(exit.exitedAt))+11644473600000n)fail('UNRESOLVED_DIRECT_LAUNCH');
      }
    }
    return {hashes,processExits};
  }
  function plan(){
    const managed=new Map(), managedAgents=new Set(), agents=new Map(), agentHashes={}, storedIds=new Map();
    const dir=path.join(s.registry,'managed');
    for(const entry of scan(dir).filter(entry=>entry.name.endsWith('.json'))){
      const m=row(input(path.join(dir,entry.name)));
      if(m?.v!==1||!bridge(m.acpSessionId)||entry.name!==m.acpSessionId+'.json'||!identifier(m.agentId))conflict();
      managed.set(m.acpSessionId,m);
      managedAgents.add(m.agentId);
    }
    const rootEntries=scan(agentsRoot).sort((a,b)=>a.name.localeCompare(b.name));
    const projects=rootEntries.filter(entry=>entry.isDirectory()).map(entry=>entry.name);
    for(const folder of ['',...projects]){
      const dir=path.join(agentsRoot,folder);
      const files=(folder?scan(dir).sort((a,b)=>a.name.localeCompare(b.name)):rootEntries);
      for(const file of files){
        if(file.isDirectory()||!file.name.endsWith('.json'))continue;
        const key=['agent',...(folder?[folder]:[]),file.name].join('/');
        const entry=input(path.join(dir,file.name),key),record=row(entry),agentId=path.basename(file.name,'.json');
        if(identifier(record?.id))storedIds.set(record.id,(storedIds.get(record.id)??0)+1);
        if(record?.provider!==provider&&!managedAgents.has(agentId))continue;
        if(!identifier(agentId)||agents.has(agentId)||entry.raw[0]===0xef&&entry.raw[1]===0xbb&&entry.raw[2]===0xbf)conflict();
        agents.set(agentId,{...entry,record});
        agentHashes[entry.key]=digest(entry.raw);
      }
    }
    if([...agents.keys()].some(agentId=>storedIds.get(agentId)!==1))conflict();
    const ledger=input(path.join(s.registry,'bindings.json'),'bindings.json');
    const registration=(runId,terminalId)=>({run:row(input(registryFile('runs',runId))),terminal:row(input(registryFile('',terminalId)))});
    const {changes,settled}=project(ledger,managed,agents,registration,preserveExistingBinding);
    for(const change of changes)issued.add(Object.freeze(change));
    return {changes,settled,agents:agentHashes};
  }
  return {plan,receipts,async apply(change,reviewed,owner,assertStopped){
    if(!owner||!await owner())fail('ROLLBACK_LEASE_LOST');
    assertStopped();
    if(!issued.has(change)||!equal(describeProjection(change),reviewed))fail('STALE_ROLLBACK_PROJECTION');
    const {file,raw,output}=change;
    write(file,output,digest(raw));
  }};
}

export function describeProjection({key,raw,output}){
  return {key,before:digest(raw),after:digest(output)};
}

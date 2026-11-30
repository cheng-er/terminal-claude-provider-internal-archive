import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {hookSettings} from '../stage/terminal-chat/hook-settings.mjs';
import {canonicalPath,sha} from './platform.mjs';

const generatorHooks=path.resolve(import.meta.dirname,'../stage/terminal-chat/hook');
const idPattern='[A-Za-z0-9_-]{1,128}';
const uuidPattern='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const sidPattern='terminal-[A-Za-z0-9-]{1,119}';
const digestPattern='[a-f0-9]{64}';
const id=value=>typeof value==='string'&&new RegExp('^'+idPattern+'$').test(value);
const uuid=value=>typeof value==='string'&&new RegExp('^'+uuidPattern+'$').test(value);
const sid=value=>typeof value==='string'&&new RegExp('^'+sidPattern+'$').test(value);
const digest=value=>typeof value==='string'&&new RegExp('^'+digestPattern+'$').test(value);
const obj=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const pid=value=>Number.isSafeInteger(value)&&value>0;
const epoch=value=>Number.isSafeInteger(value)&&value>=0;
const date=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const absolute=value=>typeof value==='string'&&path.isAbsolute(value);
const samePath=(a,b)=>absolute(a)&&absolute(b)&&canonicalPath(a)===canonicalPath(b);
const managedStates=new Set(['new','recovery-missing','starting','running','stopped','start-failed','close-timeout','archived']);
const receiptStates=new Set(['in-flight','unknown','complete']);
const receiptResults=new Set(['admitted','command-exit','not-started','rejected','writers-terminated-outcome-unknown','mcp-complete']);
const queueEntries=entries=>Array.isArray(entries)&&entries.every(entry=>obj(entry)&&id(entry.id)&&typeof entry.state==='string');
const registration=row=>row?.v===1&&id(row.terminalId)&&id(row.runId)&&id(row.sessionId)&&absolute(row.transcriptPath);
const managed=(row,session)=>row?.v===1&&row.acpSessionId===session&&id(row.agentId)&&epoch(row.epoch)&&managedStates.has(row.state);
const intent=(row,session)=>row?.acpSessionId===session&&id(row.agentId)&&absolute(row.cwd)&&obj(row.pendingOptions??row.options);
const ownerStateRoot=s=>s.stateRoot??s.state;
const trustedShims=s=>absolute(ownerStateRoot(s))?path.join(ownerStateRoot(s),'shims'):null;
const launch=(row,run,s)=>id(run)&&row?.runId===run&&id(row.agentId)&&sid(row.acpSessionId)&&
  samePath(row.registry,s.registry)&&absolute(row.program)&&Array.isArray(row.args)&&
  (row.stateRoot===undefined||samePath(row.stateRoot,ownerStateRoot(s)))&&
  (row.shimsDir===undefined||samePath(row.shimsDir,trustedShims(s)));
const match=(name,pattern)=>new RegExp('^'+pattern+'$').exec(name);
const jsonName=pattern=>pattern+'\\.json';
const utf8=new TextDecoder('utf-8',{fatal:true});
const decode=data=>JSON.parse(utf8.decode(data));
function parsed(data){
  if(!data)return null;
  try{const row=decode(data);return obj(row)?row:null;}catch{return null;}
}
function rows(data){
  if(!data?.length)return null;
  try{
    const entries=utf8.decode(data).trimEnd().split(/\r?\n/).map(line=>JSON.parse(line));
    return entries.every(obj)?entries:null;
  }catch{return null;}
}
function picture(type,data){
  if(type==='png')return data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
  if(type==='jpg')return data.subarray(0,3).equals(Buffer.from('ffd8ff','hex'));
  if(type==='gif')return ['GIF87a','GIF89a'].includes(data.toString('ascii',0,6));
  return data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP'&&
    ['VP8 ','VP8L','VP8X'].includes(data.toString('ascii',12,16));
}

function view(files,read){
  const cache=new Map(), names=Object.keys(files);
  return {names,bytes(name){
    if(!Object.hasOwn(files,name))return null;
    if(!cache.has(name)){
      const data=read(name,files[name]);
      cache.set(name,data&&sha(data)===files[name]?data:null);
    }
    return cache.get(name);
  },row(name){return parsed(this.bytes(name));}};
}

function productView(s,source){
  const row=name=>source.row(name);
  const runRecord=run=>{
    const r=row('runs/'+run+'.json');
    return registration(r)&&r.runId===run?r:null;
  };
  const bindingRows=()=>{
    const b=row('bindings.json');
    return [...Object.entries(b?.bindings??{}).map(([terminal,value])=>({...value,terminalId:terminal})),...(Array.isArray(b?.history)?b.history.filter(obj):[])];
  };
  const identityFor=session=>['managed','intents','intents-done']
    .map(dir=>row(dir+'/'+session+'.json')).find(r=>r?.acpSessionId===session&&id(r.agentId));
  const runKnown=(run,terminal)=>[runRecord(run),...bindingRows().filter(b=>b.runId===run)].some(r=>r&&(!terminal||r.terminalId===terminal))||
    (!terminal&&launch(row('launch/'+run+'.json'),run,s));
  const terminalKnown=terminal=>{
    const reg=row(terminal+'.json');
    return registration(reg)&&reg.terminalId===terminal||bindingRows().some(b=>b.terminalId===terminal);
  };
  const agentKnown=agent=>bindingRows().some(b=>b.agentId===agent)||source.names.some(name=>
    /^(?:managed|intents|intents-done)\/terminal-[A-Za-z0-9-]+\.json$/.test(name)&&row(name)?.agentId===agent);
  const recognizedLogId=(role,prefix)=>bindingRows().some(b=>String(role==='register'?b.terminalId:b.agentId??b.terminalId).slice(0,8)===prefix)||
    source.names.some(name=>{
      if(role==='register')return name.startsWith(prefix)&&!name.includes('/')&&registration(row(name))&&row(name).terminalId.slice(0,8)===prefix;
      if(!/^managed\/terminal-[A-Za-z0-9-]+\.json$/.test(name))return false;
      const r=row(name);
      return id(r?.agentId)&&r.agentId.slice(0,8)===prefix;
    });

  function rootFile(name,data,r){
    if(name==='bindings.json')return r?.v===1&&obj(r.bindings)&&Object.entries(r.bindings).every(([terminal,b])=>
      id(terminal)&&obj(b)&&(b.terminalId===undefined||b.terminalId===terminal)&&(b.agentId==null||id(b.agentId))&&(b.runId==null||id(b.runId)))&&
      (r.history===undefined||Array.isArray(r.history)&&r.history.every(b=>obj(b)&&id(b.terminalId)));
    if(name==='managed-workspace.json')return /^wks_[A-Za-z0-9_-]+$/.test(r?.workspaceId??'');
    if(name==='attachment-retention.json')return r?.v===1&&obj(r.agents)&&Object.entries(r.agents).every(([agent,item])=>
      id(agent)&&typeof item?.managed==='boolean'&&(item.managed?typeof item.retired==='boolean':
        typeof item.archived==='boolean'&&Number.isFinite(item.at)));
    if(name==='native-mcp-context.json')return r?.version===1&&pid(r.pid)&&samePath(r.directory,s.registry)&&uuid(r.bootToken)&&
      digest(r.targetHash)&&typeof r.ready==='boolean'&&(r.connectionNonce===null||uuid(r.connectionNonce));
    if(name==='native-mcp-status.json')return r?.version===1&&pid(r.pid)&&uuid(r.token)&&date(r.at)&&
      ['starting','available','unavailable','disabled'].includes(r.state);
    const log=/^terminal-chat-(?:(bridge|register)-([A-Za-z0-9_-]{1,8})-|coordinator-)(\d+)\.ndjson(?:\.1)?$/.exec(name);
    if(log){
      const [,role,prefix,writer]=log, entries=rows(data);
      return !!entries?.length&&entries.every(e=>e.pid===Number(writer)&&date(e.at)&&typeof e.event==='string'&&e.direction===e.event)&&
        (!role||recognizedLogId(role,prefix)||role==='bridge'&&prefix==='unbound'&&entries.some(e=>e.event==='process'&&e.message?.terminalId==null));
    }
    const terminal=match(name,jsonName('('+uuidPattern+')'))?.[1];
    return !!terminal&&registration(r)&&r.terminalId===terminal;
  }

  function launchFile(parts,data,r){
    if(parts.length===2){
      const name=parts[1];
      let m=match(name,jsonName('('+idPattern+')\\.('+idPattern+')\\.start-registration'));
      if(m)return r?.v===1&&r.runId===m[1]&&epoch(r.epoch)&&registration(r.record)&&
        r.record.runId===m[1]&&r.record.terminalId===m[2];
      m=match(name,jsonName('('+idPattern+')\\.(started|exit)'));
      if(m){
        const [,run,kind]=m,job=row('launch/'+run+'.json');
        return job?.runId===run&&id(job.agentId)&&r?.runId===run&&r.agentId===job.agentId&&
          (kind==='started'||Number.isInteger(r.code)||r.code===null&&(typeof r.error==='string'||date(r.exitedAt)));
      }
      m=match(name,jsonName('('+idPattern+')\\.settings'));
      if(m){
        const [,run]=m;
        const job=row('launch/'+run+'.json');
        if(!launch(job,run,s)||!absolute(job.runtimeFile)||!Number.isInteger(job.hookPort)||job.hookPort<1||job.hookPort>65535)return false;
        const expected=hookSettings({port:job.hookPort,runtimeFile:job.runtimeFile,node:s.nodePath,
          shimsDir:job.shimsDir===undefined?undefined:trustedShims(s)});
        const relocated=JSON.parse(JSON.stringify(expected).replaceAll(
          JSON.stringify(generatorHooks).slice(1,-1),JSON.stringify(path.join(s.install,'hook')).slice(1,-1)));
        return isDeepStrictEqual(r,relocated);
      }
      return launch(r,match(name,jsonName('('+idPattern+')'))?.[1],s);
    }
    if(parts.length!==3)return false;
    const run=match(parts[1],'('+idPattern+')\\.bin')?.[1];
    const job=run&&row('launch/'+run+'.json');
    if(!launch(job,run,s))return false;
    const runner=path.join(s.registry,'launch',parts[1],'paseo-runner.mjs'), jobFile=path.join(s.registry,'launch',run+'.json');
    const body=data.toString('utf8');
    switch(parts[2]){
      case 'paseo-command.json':return samePath(r?.program,s.nodePath)&&Array.isArray(r.args)&&r.args.length===1&&
        samePath(r.args[0],runner)&&isDeepStrictEqual(r.env,{ELECTRON_RUN_AS_NODE:'1'});
      case 'paseo-runner.mjs':{
        const shims=trustedShims(s);
        const candidates=job.shimsDir===undefined?[path.join(s.install,'native-identity.mjs')]:[];
        if(shims)candidates.push(path.join(shims,'native-cli-shim.mjs'));
        return candidates.some(entry=>body==='import {runNativeCli} from '+JSON.stringify(pathToFileURL(entry).href)+
          ';process.exitCode=1;await runNativeCli('+JSON.stringify(jobFile)+',process.argv.slice(2));\n');
      }
      case 'paseo-hidden-hook.cmd':return body===':; exit 0\n@exit /b 0\n';
      case 'paseo.cmd':return body==='@echo off\r\n@set "ELECTRON_RUN_AS_NODE=1"\r\n@"'+s.nodePath+'" "'+runner+'" %*\r\n@exit /b %errorlevel%\r\n';
      default:return false;
    }
  }

  function validateFile(name){
    const data=source.bytes(name);
    if(!data)return false;
    const parts=name.split('/'),r=/\.(?:json|answer|archive)$/.test(name)?parsed(data):null;
    if(parts.length===1)return rootFile(name,data,r);
    const [dir,a,b]=parts, stem=parts.length===2?match(a,jsonName('('+idPattern+')'))?.[1]:undefined;
    switch(dir){
      // managed-bridge, managed-owner, registration and managed-launcher
      case 'managed':return sid(stem)&&managed(r,stem);
      case 'intents':case 'intents-done':return sid(stem)&&intent(r,stem);
      case 'runs':return !!stem&&registration(r)&&r.runId===stem;
      case 'launch':return launchFile(parts,data,r);
      case 'foreground':return uuid(stem)&&r?.v===1&&r.state==='foreground'&&pid(r.pid)&&r.pid<=0xffffffff&&
        (r.processCreated===undefined||typeof r.processCreated==='string'&&/^\d+$/.test(r.processCreated))&&
        Object.keys(r).every(key=>['v','state','pid','processCreated'].includes(key));
      // delivery, recovery access and run-specific records
      case 'delivery':return !!stem&&r?.v===1&&r.runId===stem&&id(r.terminalId)&&queueEntries(r.entries);
      case 'delivery-replay':return !!stem&&r?.v===1&&queueEntries(r.entries)&&
        (runKnown(stem.replace(/-exit$/,''))||terminalKnown(stem))&&
        r.entries.every(entry=>entry.runId===undefined||entry.runId===stem);
      case 'recovery-access':return sid(stem)&&Number.isFinite(r?.accessedAt)&&!!identityFor(stem)&&
        (r.issuedOpen===undefined||r.issuedOpen?.version===1&&r.issuedOpen.agentId===identityFor(stem).agentId&&
          pid(r.issuedOpen.ordinal)&&typeof r.issuedOpen.generation==='string');
      case 'native-send-receipts':case 'native-mcp-observations':{
        const key=parts.length===3&&sid(a)&&match(b,jsonName('('+uuidPattern+')'))?.[1];
        if(!key||r?.sessionId!==a||!id(r.agentId)||!id(r.runId)||
          identityFor(a)&&identityFor(a).agentId!==r.agentId)return false;
        return dir==='native-send-receipts'?r.version===1&&r.attemptId===key&&pid(r.ownerPid)&&
          receiptStates.has(r.phase)&&(r.phase!=='complete'||receiptResults.has(r.result)):
          r.requestRef===key&&epoch(r.epoch)&&typeof r.rpcMethod==='string';
      }
      // streaming, hook-interactions, hook/notify and terminal-lease
      case 'streams':{
        const mapping=stem?.startsWith('mapping-')&&stem.slice(8);
        if(mapping)return r?.v===2&&obj(r.mapping)&&epoch(r.checkpoint)&&epoch(r.pendingStart)&&
          (runKnown(mapping)||terminalKnown(mapping));
        const stream=parts.length===2&&match(a,'('+idPattern+')(?:\\.('+idPattern+'))?\\.ndjson(?:\\.1)?');
        const entries=stream&&rows(data);
        return !!entries?.length&&entries.every(e=>e.terminalId===stream[1]&&id(e.runId)&&
          (!stream[2]||e.runId===stream[2])&&id(e.session_id)&&Number.isFinite(e.receivedAt)&&typeof e.hook_event_name==='string');
      }
      case 'interactions':{
        const entry=parts.length===3&&id(a)&&match(b,'('+uuidPattern+')\\.(json|answer)');
        return !!entry&&r?.id===entry[1]&&r.context?.runEpoch===a&&id(r.context.terminalId)&&id(r.context.sessionId)&&
          (entry[2]==='answer'?Object.hasOwn(r,'response'):typeof r.state==='string'&&pid(r.owner?.pid));
      }
      case 'interaction-corrupt':{
        const copy=parts.length===3&&id(a)&&match(b,uuidPattern+'-('+uuidPattern+')\\.json');
        return !!copy&&r?.id===copy[1]&&r.context?.runEpoch===a&&id(r.context.terminalId)&&typeof r.state==='string';
      }
      case 'notifications':return parts.length===3&&id(a)&&!!r&&uuid(r.id)&&b===r.id+'.json'&&r.runId===a&&id(r.terminalId)&&id(r.sessionId);
      case 'interaction-owners':return uuid(stem)&&r?.token===stem&&pid(r.pid)&&Number.isFinite(r.startedAt);
      case 'terminal-writes':{
        const archived=parts.length===2&&match(a,'('+idPattern+')\\.archive')?.[1];
        return archived?!!r&&id(r.runId)&&runKnown(r.runId,archived):
          !!stem?.startsWith('stop-')&&sid(stem.slice(5))&&r?.v===1&&managed(r.binding,stem.slice(5))&&intent(r.intent,stem.slice(5))&&
          r.binding.agentId===r.intent.agentId&&typeof r.stopped==='boolean';
      }
      // attachments, native-commands, local-command and title-sync
      case 'attachments':{
        if(parts.length!==3||!id(a))return false;
        const attachmentManifest=(m,record)=>record?.version===1&&record.agentId===a&&typeof record.messageKey==='string'&&
          m==='.message-'+sha(record.messageKey)+'.json'&&digest(record.fingerprint)&&Number.isFinite(record.createdAt)&&
          Array.isArray(record.files)&&record.files.every(file=>match(file,idPattern+'\\.(png|jpg|gif|webp)'))&&Array.isArray(record.rejected);
        if(match(b,'\\.message-'+digestPattern+'\\.json'))return attachmentManifest(b,r);
        const image=match(b,idPattern+'\\.(png|jpg|gif|webp)');
        const prefix='attachments/'+a+'/';
        return !!image&&picture(image[1],data)&&source.names.some(file=>{
          if(!file.startsWith(prefix))return false;
          const rest=file.slice(prefix.length);
          if(!match(rest,'\\.message-'+digestPattern+'\\.json'))return false;
          const record=row(file);
          return attachmentManifest(rest,record)&&record.files.includes(b);
        });
      }
      case 'command-cache':return digest(stem)&&r?.v===1&&r.key===stem&&Number.isFinite(r.at)&&!!r.commands?.length&&
        Array.isArray(r.commands)&&r.commands.every(c=>typeof c?.name==='string'&&!!c.name&&typeof c.description==='string');
      case 'local-command-output':return digest(stem)&&r?.v===1&&typeof r.id==='string'&&sha(r.id)===stem&&
        ['plain','markdown'].includes(r.format)&&typeof r.text==='string';
      case 'titles':return !!stem&&agentKnown(stem)&&!!r&&(r.defaultTitle===null||typeof r.defaultTitle==='string')&&
        (r.lastAuto===undefined||typeof r.lastAuto==='string')&&(r.manual===undefined||typeof r.manual==='boolean');
      // takeover worker, takeover store and delivery transfer
      case 'takeover':return sid(stem)&&r?.v===1&&r.key===stem&&id(r.source?.agentId)&&id(r.source?.runId)&&typeof r.state==='string';
      case 'takeover-run-gates':{
        const takeover=r&&sid(r.key)&&row('takeover/'+r.key+'.json');
        return !!stem&&epoch(r?.epoch)&&typeof r.operation==='string'&&takeover?.key===r.key&&takeover.source?.runId===stem;
      }
      case 'takeover-effects':return digest(stem)&&r?.v===1&&typeof r.operationId==='string'&&sha(r.operationId)===stem&&
        sid(r.key)&&typeof r.kind==='string'&&['pending','applied'].includes(r.status);
      case 'delivery-transfers':return !!stem&&r?.source?.runId===stem&&id(r.source.terminalId)&&id(r.target?.runId)&&id(r.target?.terminalId);
      default:return false;
    }
  }
  return validateFile;
}

// Both sides of a modified file must be valid. For removals, the reviewed B2
// objects supply the original bytes and the identities of pruned companions.
export function onlineProductChanges(s,baseline,current,readBackup,readCurrent){
  const before=productView(s,view(baseline,readBackup)),after=productView(s,view(current,readCurrent));
  return (file,previous,next)=>(previous===null||before(file))&&(next===null||after(file));
}

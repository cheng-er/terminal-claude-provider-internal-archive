import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {after,test} from 'node:test';
import * as dispose from '../../deploy/maintenance/dispose.mjs';
import {disposeApply,disposePreview} from '../../deploy/maintenance/dispose.mjs';
import {classifyMaintenance} from '../../deploy/maintenance/index.mjs';
import {saveImages} from '../../stage/terminal-chat/attachments.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {withNativeAdmissionRecord} from '../../stage/terminal-chat/native-run-guard.mjs';
import {atomicJson,withRegistrationLock} from '../../stage/terminal-chat/registration.mjs';
import {AT,BODY_MARKER,createPf1Harness,createTemplatePool,payload,put,readJson} from './plugin-p1-pf1-fixtures.mjs';
import {cleanupAttachments as historicalCleanupAttachments9fef8bc} from './fixtures/historical/attachment-retention-9fef8bc.mjs';
import {HistoricalManagedOwnerMcp} from './fixtures/historical/managed-owner-mcp-availability-8961bec-parent.mjs';

const execFileAsync=promisify(execFile);
const STAGE_DIR=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const PRELOAD_URL=pathToFileURL(path.join(import.meta.dirname,'coordinator-flow-preload.mjs')).href;
const PNG_BLOCK={type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0F0AAAAASUVORK5CYII='};
const OLD_ARCHIVE_AT='2020-01-01T00:00:00.000Z';
const CLEARABLE=['RUN_NOT_ENDED','UNPROVEN_BINDINGS','CORRUPT_BINDINGS_EVIDENCE','ORPHAN_DELIVERY_LEDGER',
  'ATTACHMENT_RETIRED_UNVERIFIED','STALE_INTENT_CONFLICT','MCP_CONTROL_UNAVAILABLE_NOTICE','CLEAR_RECEIPT_RESIDUE'];
const pool=createTemplatePool();
after(()=>pool.dispose());

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
  return JSON.stringify(value);
}

function treeHashes(root){
  const out={};
  function walk(dir){
    if(!fs.existsSync(dir))return;
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      const full=path.join(dir,entry.name);
      const rel=path.relative(root,full).split(path.sep).join('/');
      if(entry.isDirectory()){out[rel+'/']='dir';walk(full);continue;}
      out[rel]=sha256(fs.readFileSync(full));
    }
  }
  walk(root);
  return out;
}

function treeMeta(root){
  const out={};
  function walk(dir){
    if(!fs.existsSync(dir))return;
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      const full=path.join(dir,entry.name);
      const rel=path.relative(root,full).split(path.sep).join('/');
      const stat=fs.lstatSync(full);
      if(entry.isDirectory()){out[rel+'/']={mtimeMs:stat.mtimeMs};walk(full);continue;}
      out[rel]={size:stat.size,mtimeMs:stat.mtimeMs,nlink:stat.nlink,sha256:sha256(fs.readFileSync(full))};
    }
  }
  walk(root);
  return out;
}

function withoutKeys(value,keys){
  return Object.fromEntries(Object.entries(value).filter(([key])=>!keys.includes(key)));
}

function changedPaths(before,after){
  return [...new Set([...Object.keys(before),...Object.keys(after)])].filter(key=>before[key]!==after[key]).sort();
}

function io(h,tag='main'){
  return {
    registry:h.s.registry,
    agentsRoot:h.agentsRoot,
    backupDir:path.join(h.s.state,'dispose-backup-'+tag),
    journalFile:path.join(h.s.state,'dispose-journal-'+tag+'.json')
  };
}

async function preview(h){
  return disposePreview({registry:h.s.registry,agentsRoot:h.agentsRoot});
}

async function apply(h,reviewHash,{tag='main',hooks}={}){
  return disposeApply({...io(h,tag),reviewHash,...(hooks?{hooks}:{})});
}

async function runCoordinatorOnce(h){
  const runtimeFile=path.join(h.s.state,'ds-coordinator-runtime.json');
  const sdkFile=path.join(h.s.state,'ds-coordinator-sdk.json');
  await atomicJson(runtimeFile,{registry:h.s.registry,managedEnabled:true,hiddenTerminal:true,nativeMcpPrivateRoot:h.s.privateRoot});
  await atomicJson(sdkFile,{terminals:[],calls:path.join(h.s.state,'ds-coordinator-calls.ndjson'),version:'0.16.2',agents:{}});
  const env={SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:h.s.state,TMP:h.s.state,USERPROFILE:h.s.home,HOME:h.s.home,
    TERMINAL_CHAT_RUNTIME:runtimeFile,M6_COORDINATOR_FLOW_FIXTURE:sdkFile};
  await execFileAsync(process.execPath,['--import',PRELOAD_URL,path.join(STAGE_DIR,'coordinator.mjs'),'--terminal-chat-direct-mcp',
    '--registry',h.s.registry,'--url','ws://127.0.0.1:1/ws','--once'],{env,windowsHide:true,timeout:15000});
}

async function rebuildBindings(h){
  fs.writeFileSync(h.ledgerFile,'{"v":1,"bindings":{"old":"'+BODY_MARKER);
  await runCoordinatorOnce(h);
  const rebuilt=readJson(h.ledgerFile);
  assert.equal(rebuilt.unprovenBindings,true);
  for(const key of Object.keys(h.state))delete h.state[key];
  Object.assign(h.state,rebuilt);
  return fs.readdirSync(h.s.registry).filter(name=>/^bindings\.json\.corrupt-[a-f0-9-]+$/.test(name));
}

async function seedRealDeliveryEntries(h,session,{entries,replay=false}){
  const {terminalId,runId}=session.binding;
  for(const spec of entries){
    const q=new DeliveryQueue({
      directory:h.s.registry,terminalId,runId,managed:true,retainCount:replay?0:500,now:Date.now,verifyMs:60000,
      pause:async()=>{},
      inspect:async()=>({ready:true,present:true,sessionId:session.claudeSessionId,transcriptPath:session.transcriptPath,awaitingTranscript:true}),
      write:async()=>({}),emit(){}
    });
    const text=BODY_MARKER+'-'+spec.mode;
    const [entry]=q.enqueue({messageId:'msg-'+spec.mode+'-'+randomUUID(),prompt:[{type:'text',text}]},'turn');
    q.settle(entry,spec.mode,text);
    await q.close();
  }
}

async function evictManagedRecord(h,session){
  const managedFile=h.registry('managed/'+session.sid+'.json');
  await atomicJson(managedFile,{...readJson(managedFile),terminalAt:OLD_ARCHIVE_AT});
}

async function seedLegacyUnverifiedRetiredAttachment(h,agentId){
  const root=h.registry('attachments');
  await saveImages({agentId,messageKey:'msg-legacy-'+agentId,blocks:[PNG_BLOCK]},{root});
  const junctionTarget=path.join(h.s.state,'junction-target-'+randomUUID());
  fs.mkdirSync(junctionTarget,{recursive:true});
  const junctionPath=path.join(root,'aaa-interrupt-junction');
  fs.symlinkSync(junctionTarget,junctionPath,'junction');
  let threw=false;
  try{await historicalCleanupAttachments9fef8bc(h.s.registry,{records:[],bindings:{},retiredAgentIds:[agentId]});}
  catch{threw=true;}
  finally{if(fs.existsSync(junctionPath))fs.unlinkSync(junctionPath);}
  assert.equal(threw,true);
  assert.deepEqual(readJson(h.registry('attachment-retention.json')).agents[agentId.toLowerCase()],{managed:true,retired:true});
}

function hookEnv(h,binding){
  return {
    PASEO_TERMINAL_ID:binding.terminalId,
    PASEO_WORKSPACE_ID:binding.terminalWorkspaceId??binding.workspaceId,
    TERMINAL_MIRROR_REGISTRY:h.s.registry,
    TERMINAL_CHAT_MANAGED_SESSION:binding.acpSessionId,
    TERMINAL_CHAT_MANAGED_AGENT:binding.agentId,
    TERMINAL_CHAT_MANAGED_RUN:binding.runId,
    TERMINAL_CHAT_LAUNCH_CWD:h.s.home,
    TERMINAL_CHAT_MANAGED_FRESH:binding.freshSession?'1':''
  };
}

function sendHook(h,binding,hookEventName,sessionId,transcriptPath,extra={}){
  const input=JSON.stringify({hook_event_name:hookEventName,session_id:sessionId,cwd:h.s.home,transcript_path:transcriptPath,...extra});
  return register(input,hookEnv(h,binding));
}

function clearReceipts(h,binding){
  const dir=h.registry('launch');
  if(!fs.existsSync(dir))return [];
  return fs.readdirSync(dir).filter(name=>name.startsWith(binding.runId+'.'+binding.terminalId+'.clear-')&&/\.clear-[0-9a-f]{16}\.json$/.test(name)).map(name=>'launch/'+name);
}

async function busyClearEnd(h,session){
  const out=await withRegistrationLock(h.s.registry,session.binding.terminalId,()=>
    sendHook(h,session.binding,'SessionEnd',session.claudeSessionId,session.transcriptPath,{reason:'clear'}));
  assert.equal(out.written,false);
  const receipts=clearReceipts(h,session.binding);
  assert.equal(receipts.length,1);
  return receipts[0];
}

async function seedCompletedClearResidue(h,session){
  const receipt=await busyClearEnd(h,session);
  const nextSession=randomUUID(),nextTranscript=path.join(h.s.home,nextSession+'.jsonl');
  put(nextTranscript,'');
  const originalUnlink=fsp.unlink;
  fsp.unlink=async function(target,...rest){
    if(/\.clear-[0-9a-f]{16}\.json$/.test(String(target)))throw Object.assign(Error('busy'),{code:'EBUSY'});
    return originalUnlink.call(this,target,...rest);
  };
  let out;
  try{out=await sendHook(h,session.binding,'SessionStart',nextSession,nextTranscript,{source:'clear'});}
  finally{fsp.unlink=originalUnlink;}
  assert.equal(out.written,true);
  const run=readJson(h.registry('runs/'+session.binding.runId+'.json'));
  assert.equal(run.generation>readJson(h.registry(receipt)).generation,true);
  assert.deepEqual(clearReceipts(h,session.binding),[receipt]);
  return receipt;
}

async function seedEndedClearResidue(h,session,pid){
  const receipt=await busyClearEnd(h,session);
  await h.hookEvent(session.binding,'SessionEnd',session.claudeSessionId,session.transcriptPath,{reason:'prompt_input_exit'});
  await h.stopRunningSession(session,{archive:true,pid,sendSessionEnd:false});
  assert.equal(readJson(h.registry('runs/'+session.binding.runId+'.json')).ended,true);
  assert.deepEqual(clearReceipts(h,session.binding),[receipt]);
  return receipt;
}

function setHistoricalMcp(row){
  new HistoricalManagedOwnerMcp({mcp:null}).setMcpAvailability(row,'EADDRINUSE');
  assert.equal(row.notice.kind,'mcp-control-unavailable');
  assert.equal(row.mcpAvailability.source,'native-mcp-control');
  return row;
}

async function buildMixed(h){
  const evidence=await rebuildBindings(h);
  assert.equal(evidence.length,1);

  const odl=await h.startSession({agentId:'ds-odl',sid:'terminal-ds-odl'});
  await seedRealDeliveryEntries(h,odl,{entries:[{mode:'delivered'}],replay:true});
  await seedRealDeliveryEntries(h,odl,{entries:[{mode:'delivered'}],replay:false});
  await h.stopRunningSession(odl,{archive:true,pid:26001});
  const odu=await h.startSession({agentId:'ds-odu',sid:'terminal-ds-odu'});
  await seedRealDeliveryEntries(h,odu,{entries:[{mode:'unverified'}],replay:true});
  await h.stopRunningSession(odu,{archive:true,pid:26002});
  const att=await h.startSession({agentId:'ds-att-gone',sid:'terminal-ds-att-gone'});
  await h.stopRunningSession(att,{archive:true,pid:26007});
  await evictManagedRecord(h,odl);
  await evictManagedRecord(h,odu);
  await evictManagedRecord(h,att);
  await h.owner.cleanup(h.state,h.save,[]);
  assert.equal(fs.existsSync(h.registry('managed/'+att.sid+'.json')),false);
  assert.equal(fs.existsSync(h.registry('managed/'+odl.sid+'.json')),false);
  assert.equal(fs.existsSync(h.registry('managed/'+odu.sid+'.json')),false);

  const rne=await h.startSession({agentId:'ds-rne',sid:'terminal-ds-rne'});
  await h.stopRunningSession(rne,{archive:true,pid:26003,sendSessionEnd:false});
  const rnb=await h.startSession({agentId:'ds-rnb',sid:'terminal-ds-rnb'});
  await h.stopRunningSession(rnb,{archive:true,pid:26004,sendSessionEnd:false});
  fs.unlinkSync(h.registry('launch/'+rnb.binding.runId+'.exit.json'));
  const live=h.currentProcessIdentity(process.pid);
  h.writeLaunchExit(rnb.binding,live.pid,{createdAt:live.createdAt,skipExit:true});

  await seedLegacyUnverifiedRetiredAttachment(h,'ds-att-gone');

  const sic=await h.startSession({agentId:'ds-sic',sid:'terminal-ds-sic'});
  fs.renameSync(h.registry('intents/'+sic.sid+'.json'),h.registry('intents/'+sic.sid+'-moved.json'));

  const mcp=await h.startSession({agentId:'ds-mcp',sid:'terminal-ds-mcp'});
  await h.stopRunningSession(mcp,{archive:true,pid:26005});
  const mcpFile=h.registry('managed/'+mcp.sid+'.json');
  await atomicJson(mcpFile,setHistoricalMcp(readJson(mcpFile)));
  const mcpRun=await h.startSession({agentId:'ds-mcpr',sid:'terminal-ds-mcpr'});
  const mcpRunFile=h.registry('managed/'+mcpRun.sid+'.json');
  await atomicJson(mcpRunFile,setHistoricalMcp(readJson(mcpRunFile)));

  const clearDone=await h.startSession({agentId:'ds-clrd',sid:'terminal-ds-clrd'});
  const doneReceipt=await seedCompletedClearResidue(h,clearDone);
  const clearEnded=await h.startSession({agentId:'ds-clre',sid:'terminal-ds-clre'});
  const endedReceipt=await seedEndedClearResidue(h,clearEnded,26006);
  const clearWait=await h.startSession({agentId:'ds-clrw',sid:'terminal-ds-clrw'});
  const waitReceipt=await busyClearEnd(h,clearWait);

  const identity={runId:mcpRun.binding.runId,agentId:mcpRun.agentId,epoch:mcpRun.binding.epoch};
  await assert.rejects(withNativeAdmissionRecord({directory:h.s.registry,sessionId:mcpRun.sid,identity,assertCurrent:()=>{}},()=>{throw Error('unknown');}),/unknown/);
  const nativeReceipts=fs.readdirSync(h.registry('native-send-receipts/'+mcpRun.sid)).map(name=>'native-send-receipts/'+mcpRun.sid+'/'+name);
  assert.equal(nativeReceipts.length,1);

  const evidenceDir='bindings.json.corrupt-'+randomUUID();
  fs.mkdirSync(h.registry(evidenceDir));

  return {
    evidence:evidence[0],evidenceDir,
    odl:{runId:odl.binding.runId},odu:{runId:odu.binding.runId},
    rne:{runId:rne.binding.runId,terminalId:rne.binding.terminalId},
    rnb:{runId:rnb.binding.runId},
    sic:{sid:sic.sid},
    mcp:{sid:mcp.sid},mcpRun:{sid:mcpRun.sid},
    doneReceipt,endedReceipt,waitReceipt,nativeReceipts
  };
}

async function mixedClone(t){
  const tpl=await pool.getTemplate('ds-mixed',buildMixed);
  return pool.cloneFrom(t,tpl);
}

async function rneClone(t){
  const tpl=await pool.getTemplate('ds-rne',async h=>{
    const s=await h.startSession({agentId:'ds-rne1',sid:'terminal-ds-rne1'});
    await h.stopRunningSession(s,{archive:true,pid:26101,sendSessionEnd:false});
    return {binding:s.binding};
  });
  return pool.cloneFrom(t,tpl);
}

function expectedMixedActions(meta){
  return [
    ['ATTACHMENT_RETIRED_UNVERIFIED','attachment-retention.json','mark-attachment-verified'],
    ['CLEAR_RECEIPT_RESIDUE',meta.doneReceipt,'remove-clear-receipt'],
    ['CLEAR_RECEIPT_RESIDUE',meta.endedReceipt,'remove-clear-receipt'],
    ['CORRUPT_BINDINGS_EVIDENCE',meta.evidence,'remove-corrupt-bindings-evidence'],
    ['MCP_CONTROL_UNAVAILABLE_NOTICE','managed/'+meta.mcp.sid+'.json','clear-mcp-notice'],
    ['ORPHAN_DELIVERY_LEDGER','delivery-replay/'+meta.odl.runId+'.json','remove-orphan-ledger'],
    ['ORPHAN_DELIVERY_LEDGER','delivery/'+meta.odl.runId+'.json','remove-orphan-ledger'],
    ['RUN_NOT_ENDED',meta.rne.terminalId+'.json','end-run-current'],
    ['RUN_NOT_ENDED','runs/'+meta.rne.runId+'.json','end-run'],
    ['STALE_INTENT_CONFLICT','intents/'+meta.sic.sid+'-moved.json','remove-stale-intent'],
    ['UNPROVEN_BINDINGS','bindings.json','clear-unproven-bindings']
  ].map(([cls,file,action])=>cls+'|'+file+'|'+action).sort();
}

function actionKeys(result){
  return result.actions.map(a=>a.class+'|'+a.path+'|'+a.action).sort();
}

function assertPreviewShape(result){
  assert.equal(result.version,1);
  assert.match(result.reviewHash,/^[a-f0-9]{64}$/);
  assert.equal(result.reviewHash,sha256(canonical({version:result.version,actions:result.actions,untouched:result.untouched})));
  for(const action of result.actions){
    for(const key of ['class','root','path','id','action','beforeSha256'])assert.ok(Object.hasOwn(action,key),key);
    assert.ok(Object.hasOwn(action,'afterSha256'));
    assert.equal(action.root,'registry');
    assert.equal(action.path.includes('\\'),false);
  }
  for(const item of result.untouched)assert.deepEqual(Object.keys(item).sort(),['class','disposition','id','path','root']);
  const counts={};
  const seen=new Set();
  for(const action of result.actions){
    const key=action.class+'|'+action.id+'|'+(action.action==='end-run-current'?'runs/'+action.id+'.json':action.path);
    if(seen.has(key))continue;
    seen.add(key);counts[action.class]=(counts[action.class]??0)+1;
  }
  for(const item of result.untouched)counts[item.class]=(counts[item.class]??0)+1;
  assert.deepEqual(result.counts,counts);
  assert.equal(JSON.stringify(result).includes(BODY_MARKER),false);
}

const slow={timeout:300000};

test('DS preview is read-only, deterministic and hash-addressed',slow,async t=>{
  const h=await mixedClone(t);
  const before={registry:treeMeta(h.s.registry),agents:treeMeta(h.agentsRoot)};
  const first=await preview(h);
  const second=await preview(h);
  assert.equal(JSON.stringify(first),JSON.stringify(second));
  assertPreviewShape(first);
  assert.deepEqual({registry:treeMeta(h.s.registry),agents:treeMeta(h.agentsRoot)},before);
  assert.equal(fs.existsSync(io(h).backupDir),false);
  assert.equal(fs.existsSync(io(h).journalFile),false);
});

test('DS every clearable class is planned, applied, and leaves the classifier',slow,async t=>{
  const h=await mixedClone(t);
  const mcpBefore=readJson(h.registry('managed/'+h.meta.mcp.sid+'.json'));
  const ledgerBefore=readJson(h.registry('bindings.json'));
  const attachmentsBefore=readJson(h.registry('attachment-retention.json'));
  const planned=await preview(h);
  const classes=new Set(planned.actions.map(a=>a.class));
  for(const cls of CLEARABLE)assert.ok(classes.has(cls),'missing action for '+cls);
  const classified=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  const acted=new Set(planned.actions.filter(a=>a.class!=='CLEAR_RECEIPT_RESIDUE').map(a=>a.class+'|'+a.id));
  for(const key of acted)assert.ok(classified.items.some(item=>item.class+'|'+item.id===key),'classifier lacks '+key);
  const result=await apply(h,planned.reviewHash);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.code,null);
  const afterward=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  for(const key of acted)assert.equal(afterward.items.some(item=>item.class+'|'+item.id===key),false,'still classified '+key);
  assert.equal(fs.existsSync(h.registry(h.meta.doneReceipt)),false);
  assert.equal(fs.existsSync(h.registry(h.meta.endedReceipt)),false);
  const again=await preview(h);
  assert.deepEqual(again.actions,[]);
  const ledger=readJson(h.registry('bindings.json'));
  assert.equal(Object.hasOwn(ledger,'unprovenBindings'),false);
  assert.equal(Object.hasOwn(ledger,'preRebuildFiles'),false);
  const run=readJson(h.registry('runs/'+h.meta.rne.runId+'.json'));
  assert.equal(run.ended,true);
  assert.deepEqual(run,readJson(h.registry(h.meta.rne.terminalId+'.json')));
  assert.deepEqual(readJson(h.registry('attachment-retention.json')).agents['ds-att-gone'],{managed:true,verified:true,retired:true});
  const mcpRow=readJson(h.registry('managed/'+h.meta.mcp.sid+'.json'));
  assert.equal(Object.hasOwn(mcpRow,'notice'),false);
  assert.equal(Object.hasOwn(mcpRow,'mcpAvailability'),false);
  const mcpAction=planned.actions.find(a=>a.action==='clear-mcp-notice');
  assert.deepEqual(mcpAction.summary.removedFields,['mcpAvailability','notice']);
  assert.equal(JSON.stringify(mcpRow),JSON.stringify(withoutKeys(mcpBefore,mcpAction.summary.removedFields)));
  assert.equal(JSON.stringify(ledger),JSON.stringify(withoutKeys(ledgerBefore,['unprovenBindings','preRebuildFiles'])));
  assert.equal(JSON.stringify(readJson(h.registry('attachment-retention.json'))),
    JSON.stringify({...attachmentsBefore,agents:{...attachmentsBefore.agents,'ds-att-gone':{managed:true,verified:true,retired:true}}}));
});

test('DS mixed tree: only clearable files change, everything else is byte-identical',slow,async t=>{
  const h=await mixedClone(t);
  const planned=await preview(h);
  assert.deepEqual(actionKeys(planned),expectedMixedActions(h.meta));
  const untouched=new Set(planned.untouched.map(item=>item.class+'|'+item.path+'|'+item.disposition));
  assert.ok(untouched.has('RUN_NOT_ENDED|runs/'+h.meta.rnb.runId+'.json|block'));
  assert.ok(untouched.has('ORPHAN_DELIVERY_LEDGER|delivery-replay/'+h.meta.odu.runId+'.json|user'));
  assert.ok(untouched.has('ORPHAN_DELIVERY_LEDGER|delivery/'+h.meta.odu.runId+'.json|user'));
  assert.ok(untouched.has('CORRUPT_BINDINGS_EVIDENCE|'+h.meta.evidenceDir+'|user'));
  assert.ok(untouched.has('CLEAR_RECEIPT_RESIDUE|'+h.meta.waitReceipt+'|user'));
  assert.ok(untouched.has('MANAGED_RUNNING|managed/'+h.meta.mcpRun.sid+'.json|block'));
  const registryBefore=treeHashes(h.s.registry),agentsBefore=treeHashes(h.agentsRoot);
  const result=await apply(h,planned.reviewHash);
  assert.equal(result.ok,true,JSON.stringify(result));
  const registryAfter=treeHashes(h.s.registry);
  assert.deepEqual(changedPaths(registryBefore,registryAfter),[...new Set(planned.actions.map(a=>a.path))].sort());
  assert.deepEqual(treeHashes(h.agentsRoot),agentsBefore);
  for(const file of h.meta.nativeReceipts)assert.equal(registryAfter[file],registryBefore[file],file);
  for(const file of [h.meta.waitReceipt,'delivery-replay/'+h.meta.odu.runId+'.json','delivery/'+h.meta.odu.runId+'.json','runs/'+h.meta.rnb.runId+'.json','managed/'+h.meta.mcpRun.sid+'.json']){
    assert.equal(registryAfter[file],registryBefore[file],file);
  }
  assert.equal(fs.statSync(h.registry(h.meta.evidenceDir)).isDirectory(),true);
});

async function checkUntouched(h,rel,expected){
  const planned=await preview(h);
  assert.equal(planned.actions.some(a=>a.path===rel),false,'unexpected action on '+rel);
  if(expected)assert.ok(planned.untouched.some(item=>item.path===rel&&item.class===expected.class&&item.disposition===expected.disposition),
    JSON.stringify(planned.untouched));
  const bytes=fs.statSync(h.registry(rel)).isDirectory()?null:fs.readFileSync(h.registry(rel));
  const result=await apply(h,planned.reviewHash);
  assert.equal(result.ok,true,JSON.stringify(result));
  if(bytes)assert.deepEqual(fs.readFileSync(h.registry(rel)),bytes);
  else assert.equal(fs.statSync(h.registry(rel)).isDirectory(),true);
}

test('DS near-miss RUN_NOT_ENDED: process still alive stays block',slow,async t=>{
  const h=await rneClone(t);
  fs.unlinkSync(h.registry('launch/'+h.meta.binding.runId+'.exit.json'));
  const live=h.currentProcessIdentity(process.pid);
  h.writeLaunchExit(h.meta.binding,live.pid,{createdAt:live.createdAt,skipExit:true});
  await checkUntouched(h,'runs/'+h.meta.binding.runId+'.json',{class:'RUN_NOT_ENDED',disposition:'block'});
});

test('DS near-miss UNPROVEN_BINDINGS: flagged ledger with an invalid history field is not cleared',slow,async t=>{
  const h=createPf1Harness(t);
  await rebuildBindings(h);
  for(const name of fs.readdirSync(h.s.registry).filter(n=>n.startsWith('bindings.json.corrupt-')))fs.unlinkSync(h.registry(name));
  await atomicJson(h.ledgerFile,{...readJson(h.ledgerFile),history:'invalid'});
  await checkUntouched(h,'bindings.json',{class:'PROJECTION_OTHER',disposition:'user'});
});

test('DS near-miss CORRUPT_BINDINGS_EVIDENCE: unreadable evidence entry stays user',slow,async t=>{
  const h=createPf1Harness(t);
  const name='bindings.json.corrupt-'+randomUUID();
  fs.mkdirSync(h.registry(name));
  await checkUntouched(h,name,{class:'CORRUPT_BINDINGS_EVIDENCE',disposition:'user'});
});

test('DS near-miss ORPHAN_DELIVERY_LEDGER: ledger with an unsettled entry stays user',slow,async t=>{
  const h=createPf1Harness(t);
  const s=await h.startSession({agentId:'ds-nm-odu',sid:'terminal-ds-nm-odu'});
  await seedRealDeliveryEntries(h,s,{entries:[{mode:'unverified'}],replay:true});
  await h.stopRunningSession(s,{archive:true,pid:26201});
  await evictManagedRecord(h,s);
  await h.owner.cleanup(h.state,h.save,[]);
  await checkUntouched(h,'delivery-replay/'+s.binding.runId+'.json',{class:'ORPHAN_DELIVERY_LEDGER',disposition:'user'});
});

test('DS near-miss ATTACHMENT_RETIRED_UNVERIFIED: legacy row whose managed record still exists is not verified',slow,async t=>{
  const h=createPf1Harness(t);
  const s=await h.startSession({agentId:'ds-nm-att',sid:'terminal-ds-nm-att'});
  await h.stopRunningSession(s,{archive:true,pid:26202});
  await seedLegacyUnverifiedRetiredAttachment(h,s.agentId);
  await checkUntouched(h,'attachment-retention.json',{class:'ATTACHMENT_RETIRED_UNVERIFIED',disposition:'user'});
});

test('DS near-miss ATTACHMENT_RETIRED_UNVERIFIED: host agent record still live is not verified',slow,async t=>{
  const h=createPf1Harness(t);
  const s=await h.startSession({agentId:'ds-nm-host',sid:'terminal-ds-nm-host'});
  await h.stopRunningSession(s,{archive:true,pid:26203});
  await evictManagedRecord(h,s);
  await h.owner.cleanup(h.state,h.save,[]);
  assert.equal(fs.existsSync(h.registry('managed/'+s.sid+'.json')),false);
  await seedLegacyUnverifiedRetiredAttachment(h,s.agentId);
  const live={...s.agentRecord};
  delete live.archivedAt;
  put(h.agentFile(s.agentId),live);
  const attachmentsBefore=treeHashes(h.registry('attachments'));
  await checkUntouched(h,'attachment-retention.json',{class:'ATTACHMENT_RETIRED_UNVERIFIED',disposition:'user'});
  assert.deepEqual(treeHashes(h.registry('attachments')),attachmentsBefore);
});

test('DS CORRUPT_BINDINGS_EVIDENCE without a valid bindings.json stays user',slow,async t=>{
  const h=createPf1Harness(t);
  const evidence=await rebuildBindings(h);
  assert.equal(evidence.length,1);
  fs.unlinkSync(h.ledgerFile);
  await checkUntouched(h,evidence[0],{class:'CORRUPT_BINDINGS_EVIDENCE',disposition:'user'});
});

for(const [reason,corrupt] of [
  ['INVALID_BINDINGS_LEDGER',state=>{state.history='invalid';}],
  ['INVALID_BINDING_ROW',state=>{state.bindings['rv2-invalid']=null;}]
]){
  test('DS corrupt bindings evidence stays user on '+reason,slow,async t=>{
    const h=createPf1Harness(t);
    const [rel]=await rebuildBindings(h);
    const state=readJson(h.ledgerFile);
    delete state.preRebuildFiles;
    delete state.unprovenBindings;
    corrupt(state);
    await atomicJson(h.ledgerFile,state);
    const classified=await classifyMaintenance(io(h));
    assert.ok(classified.items.some(item=>item.path==='bindings.json'&&item.evidence.reason===reason));
    const before=fs.readFileSync(h.registry(rel));
    const planned=await preview(h);
    const result=await apply(h,planned.reviewHash);
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.ok(fs.existsSync(h.registry(rel)),'corrupt evidence was removed');
    assert.deepEqual(fs.readFileSync(h.registry(rel)),before);
    assert.ok(planned.untouched.some(item=>item.path===rel&&item.class==='CORRUPT_BINDINGS_EVIDENCE'&&item.disposition==='user'));
  });
}

async function archivedHostFixture(t){
  const h=createPf1Harness(t);
  const session=await h.startSession({agentId:'rv2-host',sid:'terminal-rv2-host'});
  const live=structuredClone(session.agentRecord);
  await h.stopRunningSession(session,{archive:true,pid:26208});
  await evictManagedRecord(h,session);
  await h.owner.cleanup(h.state,h.save,[]);
  assert.equal(fs.existsSync(h.registry('managed/'+session.sid+'.json')),false);
  await seedLegacyUnverifiedRetiredAttachment(h,session.agentId);
  return {h,session,live,host:h.agentFile(session.agentId)};
}

for(const variant of ['duplicateId','missingId']){
  test('DS retired attachment stays user for host '+variant,slow,async t=>{
    const {h,session,live,host}=await archivedHostFixture(t);
    if(variant==='duplicateId')put(h.agentFile('rv2-other'),live);
    else{
      const invalid=readJson(host);
      delete invalid.id;
      put(host,invalid);
    }
    const classified=await classifyMaintenance(io(h));
    const identityDiagnostic=item=>item.root==='agentsRoot'&&item.id===session.agentId&&item.evidence.reason==='STORED_AGENT_ID_COUNT';
    assert.ok(classified.items.some(identityDiagnostic));
    const rel='attachment-retention.json';
    const before=fs.readFileSync(h.registry(rel));
    const attachmentsBefore=treeHashes(h.registry('attachments'));
    const planned=await preview(h);
    const result=await apply(h,planned.reviewHash);
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.deepEqual(fs.readFileSync(h.registry(rel)),before);
    assert.deepEqual(treeHashes(h.registry('attachments')),attachmentsBefore);
    assert.ok(planned.untouched.some(item=>item.path===rel&&item.class==='ATTACHMENT_RETIRED_UNVERIFIED'&&item.disposition==='user'));
    const withoutDiagnostic={...classified,items:classified.items.filter(item=>!identityDiagnostic(item))};
    const direct=await dispose.disposePlanFor({...io(h),classification:withoutDiagnostic});
    assert.ok(direct.untouched.some(item=>item.path===rel&&item.class==='ATTACHMENT_RETIRED_UNVERIFIED'&&item.disposition==='user'));
  });
}

for(const [variant,changeHost] of [
  ['liveBeforeWrite',({host,live})=>put(host,live)],
  ['archivedBytesBeforeWrite',({host})=>fs.appendFileSync(host,' ')],
  ['duplicateBeforeWrite',({h,live})=>put(h.agentFile('rv2-other'),live)]
]){
  test('DS attachment write refuses host drift '+variant,slow,async t=>{
    const fixture=await archivedHostFixture(t);
    const {h}=fixture;
    const rel='attachment-retention.json';
    const before=fs.readFileSync(h.registry(rel));
    const attachmentsBefore=treeHashes(h.registry('attachments'));
    const planned=await preview(h);
    assert.ok(planned.actions.some(item=>item.action==='mark-attachment-verified'));
    const result=await apply(h,planned.reviewHash,{hooks:{beforeWrite(step){
      if(step.action==='mark-attachment-verified')changeHost(fixture);
    }}});
    assert.equal(result.code,'DISPOSE_STATE_DRIFT');
    assert.deepEqual(fs.readFileSync(h.registry(rel)),before);
    assert.deepEqual(treeHashes(h.registry('attachments')),attachmentsBefore);
  });
}

test('DS near-miss STALE_INTENT_CONFLICT: intent under its own name is not removed',slow,async t=>{
  const h=createPf1Harness(t);
  const s=await h.startSession({agentId:'ds-nm-sic',sid:'terminal-ds-nm-sic'});
  await checkUntouched(h,'intents/'+s.sid+'.json',null);
});

test('DS near-miss MCP_CONTROL_UNAVAILABLE_NOTICE: running record keeps its fields',slow,async t=>{
  const h=createPf1Harness(t);
  const s=await h.startSession({agentId:'ds-nm-mcp',sid:'terminal-ds-nm-mcp'});
  const file=h.registry('managed/'+s.sid+'.json');
  await atomicJson(file,setHistoricalMcp(readJson(file)));
  await checkUntouched(h,'managed/'+s.sid+'.json',{class:'MANAGED_RUNNING',disposition:'block'});
});

test('DS near-miss CLEAR_RECEIPT_RESIDUE: receipt of a clear still in flight stays user',slow,async t=>{
  const h=createPf1Harness(t);
  const s=await h.startSession({agentId:'ds-nm-clr',sid:'terminal-ds-nm-clr'});
  const receipt=await busyClearEnd(h,s);
  await checkUntouched(h,receipt,{class:'CLEAR_RECEIPT_RESIDUE',disposition:'user'});
});

async function goneByIdentity(h){
  const child=spawn(process.execPath,['-e','process.stdin.resume()'],{windowsHide:true,stdio:['pipe','ignore','ignore']});
  const done=once(child,'exit');
  await once(child,'spawn');
  const identity=h.currentProcessIdentity(child.pid);
  child.stdin.end();
  await done;
  fs.unlinkSync(h.registry('launch/'+h.meta.binding.runId+'.exit.json'));
  h.writeLaunchExit(h.meta.binding,identity.pid,{createdAt:identity.createdAt,skipExit:true});
}

async function standIn(t){
  const child=spawn(process.execPath,['-e','process.stdin.resume()'],{windowsHide:true,stdio:['pipe','ignore','ignore']});
  const done=once(child,'exit');
  t.after(async()=>{child.stdin.end();await done;});
  await once(child,'spawn');
  return child;
}

test('DS RUN_NOT_ENDED stand-in back before apply: reviewHash mismatch, nothing written',slow,async t=>{
  const h=await rneClone(t);
  await goneByIdentity(h);
  const planned=await preview(h);
  assert.ok(planned.actions.some(a=>a.class==='RUN_NOT_ENDED'&&a.action==='end-run'));
  const child=await standIn(t);
  const identity=h.currentProcessIdentity(child.pid);
  h.writeLaunchExit(h.meta.binding,identity.pid,{createdAt:identity.createdAt,skipExit:true});
  const before=treeHashes(h.s.registry);
  const result=await apply(h,planned.reviewHash);
  assert.equal(result.ok,false);
  assert.equal(result.code,'DISPOSE_REVIEW_HASH_MISMATCH');
  assert.deepEqual(treeHashes(h.s.registry),before);
  assert.equal(fs.existsSync(io(h).journalFile),false);
  assert.equal(fs.existsSync(io(h).backupDir),false);
});

test('DS RUN_NOT_ENDED stand-in back right before the write: end write refused',slow,async t=>{
  const h=await rneClone(t);
  await goneByIdentity(h);
  const planned=await preview(h);
  const index=planned.actions.findIndex(a=>a.action==='end-run');
  const runFile='runs/'+h.meta.binding.runId+'.json';
  const runBytes=fs.readFileSync(h.registry(runFile));
  const child=await standIn(t);
  const identity=h.currentProcessIdentity(child.pid);
  const result=await apply(h,planned.reviewHash,{hooks:{beforeWrite:({index:at})=>{
    if(at===index)h.writeLaunchExit(h.meta.binding,identity.pid,{createdAt:identity.createdAt,skipExit:true});
  }}});
  assert.equal(result.ok,false);
  assert.equal(result.code,'DISPOSE_RUN_PROCESS_ALIVE');
  assert.deepEqual(fs.readFileSync(h.registry(runFile)),runBytes);
});

test('DS end-run rechecks the terminal pointer under the registration lock',slow,async t=>{
  const h=await rneClone(t);
  const planned=await preview(h);
  const index=planned.actions.findIndex(a=>a.action==='end-run');
  assert.ok(index>=0);
  const current=h.meta.binding.terminalId+'.json';
  let injected;
  const result=await apply(h,planned.reviewHash,{hooks:{beforeWrite:({index:at})=>{
    if(at!==index)return;
    const row=readJson(h.registry(current));
    injected=Buffer.from(JSON.stringify({...row,runId:'ds-newer-run',sessionId:'ds-newer-session',generation:(row.generation??0)+1,ended:false,updatedAt:new Date().toISOString()})+'\n');
    fs.writeFileSync(h.registry(current),injected);
  }}});
  assert.equal(result.ok,false,JSON.stringify(result));
  assert.equal(result.code,'DISPOSE_STATE_DRIFT');
  assert.deepEqual(fs.readFileSync(h.registry(current)),injected);
});

async function planWithClassification(h,edit){
  const classified=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  return dispose.disposePlanFor({registry:h.s.registry,agentsRoot:h.agentsRoot,classification:{...classified,items:classified.items.map(edit)}});
}

test('DS defence in depth: ORPHAN_DELIVERY_LEDGER not marked verify-then-clear is not planned',slow,async t=>{
  const h=await mixedClone(t);
  const rel='delivery/'+h.meta.odl.runId+'.json';
  const planned=await planWithClassification(h,item=>item.class==='ORPHAN_DELIVERY_LEDGER'&&item.path===rel?{...item,disposition:'user'}:item);
  assert.equal(planned.actions.some(a=>a.path===rel),false);
  assert.ok(planned.untouched.some(u=>u.class==='ORPHAN_DELIVERY_LEDGER'&&u.path===rel&&u.disposition==='user'));
});

test('DS defence in depth: MCP_CONTROL_UNAVAILABLE_NOTICE outside the registry root is not planned',slow,async t=>{
  const h=await mixedClone(t);
  const rel='managed/'+h.meta.mcp.sid+'.json';
  const planned=await planWithClassification(h,item=>item.class==='MCP_CONTROL_UNAVAILABLE_NOTICE'&&item.path===rel?{...item,root:'agentsRoot'}:item);
  assert.equal(planned.actions.some(a=>a.path===rel),false);
  assert.ok(planned.untouched.some(u=>u.class==='MCP_CONTROL_UNAVAILABLE_NOTICE'&&u.path===rel&&u.root==='agentsRoot'&&u.disposition==='user'));
});

test('DS wrong reviewHash changes nothing',slow,async t=>{
  const h=await mixedClone(t);
  const planned=await preview(h);
  const wrong=(planned.reviewHash[0]==='0'?'1':'0')+planned.reviewHash.slice(1);
  const before={registry:treeHashes(h.s.registry),agents:treeHashes(h.agentsRoot)};
  const result=await apply(h,wrong);
  assert.equal(result.ok,false);
  assert.equal(result.code,'DISPOSE_REVIEW_HASH_MISMATCH');
  assert.deepEqual({registry:treeHashes(h.s.registry),agents:treeHashes(h.agentsRoot)},before);
  assert.equal(fs.existsSync(io(h).journalFile),false);
  assert.equal(fs.existsSync(io(h).backupDir),false);
});

test('DS registry lock held by another owner: existing lock behaviour, nothing written',slow,async t=>{
  const h=await mixedClone(t);
  const planned=await preview(h);
  put(h.registry('coordinator.lock'),{pid:process.pid,token:randomUUID(),startedAt:AT});
  const before=treeHashes(h.s.registry);
  const result=await apply(h,planned.reviewHash);
  assert.equal(result.ok,false);
  assert.equal(result.code,'EEXIST');
  assert.deepEqual(treeHashes(h.s.registry),before);
  assert.equal(fs.existsSync(io(h).journalFile),false);
  assert.equal(fs.existsSync(io(h).backupDir),false);
});

test('DS journal holds no body or raw bytes and every original is restorable from objects',slow,async t=>{
  const h=await mixedClone(t);
  const planned=await preview(h);
  const originals=new Map();
  for(const action of planned.actions)if(!originals.has(action.path))originals.set(action.path,fs.readFileSync(h.registry(action.path)));
  const result=await apply(h,planned.reviewHash);
  assert.equal(result.ok,true,JSON.stringify(result));
  const {journalFile,backupDir}=io(h);
  const text=fs.readFileSync(journalFile,'utf8');
  assert.equal(text.includes(BODY_MARKER),false);
  const journal=JSON.parse(text);
  assert.deepEqual(Object.keys(journal).sort(),['entries','reviewHash','status','version']);
  assert.equal(journal.status,'done');
  assert.equal(journal.reviewHash,planned.reviewHash);
  assert.equal(journal.entries.length,planned.actions.length);
  for(const [index,entry] of journal.entries.entries()){
    const action=planned.actions[index];
    const keys=['action','afterSha256','beforeSha256','path','state'];
    if(action.action==='end-run')keys.push('pointer');
    if(action.action==='mark-attachment-verified')keys.push('host');
    assert.deepEqual(Object.keys(entry).sort(),keys.sort());
    if(action.action==='end-run')assert.deepEqual(entry.pointer,action.summary.pointer);
    if(action.action==='mark-attachment-verified'){
      const host=h.agentFile('ds-att-gone');
      const rel=path.relative(h.agentsRoot,host).split(path.sep).join('/');
      const recordSha256=sha256(fs.readFileSync(host));
      const recordsSha256=sha256(canonical([{path:rel,sha256:recordSha256}]));
      assert.deepEqual(action.summary.host,{recordSha256,recordsSha256});
      assert.deepEqual(entry.host,action.summary.host);
    }
    assert.equal(entry.state,'applied');
    assert.deepEqual([entry.path,entry.action,entry.beforeSha256,entry.afterSha256],[action.path,action.action,action.beforeSha256,action.afterSha256]);
  }
  for(const [rel,bytes] of originals){
    const object=path.join(backupDir,'objects',sha256(bytes)+'.bin');
    assert.ok(fs.existsSync(object),rel);
    assert.deepEqual(fs.readFileSync(object),bytes);
  }
  for(const action of planned.actions){
    assert.equal(sha256(fs.readFileSync(path.join(backupDir,'objects',action.beforeSha256+'.bin'))),action.beforeSha256);
  }
  assert.deepEqual(fs.readdirSync(backupDir).sort(),['objects','preview.json']);
  assert.equal(fs.readFileSync(path.join(backupDir,'preview.json'),'utf8').includes(BODY_MARKER),false);
});

test('DS second apply after completion is idempotent',slow,async t=>{
  const h=await mixedClone(t);
  const planned=await preview(h);
  const first=await apply(h,planned.reviewHash);
  assert.equal(first.ok,true,JSON.stringify(first));
  const registry=treeHashes(h.s.registry),journal=fs.readFileSync(io(h).journalFile),backup=treeHashes(io(h).backupDir);
  const second=await apply(h,planned.reviewHash);
  assert.deepEqual(second,first);
  assert.deepEqual(treeHashes(h.s.registry),registry);
  assert.deepEqual(fs.readFileSync(io(h).journalFile),journal);
  assert.deepEqual(treeHashes(io(h).backupDir),backup);
  assert.deepEqual((await preview(h)).actions,[]);
});

test('DS interrupted journal rejects undeclared fields',slow,async t=>{
  const h=await rneClone(t);
  const planned=await preview(h);
  const interrupted=await apply(h,planned.reviewHash,{hooks:{afterWrite(){
    throw Object.assign(Error('interrupted'),{code:'TEST_INTERRUPT'});
  }}});
  assert.equal(interrupted.code,'TEST_INTERRUPT');
  const {journalFile}=io(h);
  const partial=readJson(journalFile);
  assert.equal(partial.entries[0].state,'prepared');
  const before=treeHashes(h.s.registry);
  for(const select of [journal=>journal.entries[0],journal=>journal,journal=>journal.entries[0].pointer]){
    const journal=structuredClone(partial);
    select(journal).rv2Extra='synthetic';
    await atomicJson(journalFile,journal);
    const injected=fs.readFileSync(journalFile);
    const resumed=await apply(h,planned.reviewHash);
    assert.equal(resumed.code,'DISPOSE_JOURNAL_INVALID');
    assert.deepEqual(fs.readFileSync(journalFile),injected);
    assert.deepEqual(treeHashes(h.s.registry),before);
  }
});

let oneShotRun;
function oneShot(t){
  oneShotRun??=(async()=>{
    const h=await mixedClone(t);
    const planned=await preview(h);
    const result=await apply(h,planned.reviewHash);
    assert.equal(result.ok,true,JSON.stringify(result));
    return {
      planned,result,
      registry:treeHashes(h.s.registry),
      journal:fs.readFileSync(io(h).journalFile),
      backup:treeHashes(io(h).backupDir)
    };
  })();
  return oneShotRun;
}

for(const label of ['first','middle','last']){
  for(const phase of ['before','after']){
    test('DS resume after interrupt '+phase+' write of '+label+' action',slow,async t=>{
      const expected=await oneShot(t);
      const count=expected.planned.actions.length;
      assert.ok(count>=3);
      const index={first:0,middle:Math.floor(count/2),last:count-1}[label];
      const h=await mixedClone(t);
      const planned=await preview(h);
      assert.equal(planned.reviewHash,expected.planned.reviewHash);
      const hook=({index:at})=>{if(at===index)throw Object.assign(Error('interrupted'),{code:'TEST_INTERRUPT'});};
      const broken=await apply(h,planned.reviewHash,{hooks:phase==='before'?{beforeWrite:hook}:{afterWrite:hook}});
      assert.equal(broken.ok,false);
      assert.equal(broken.code,'TEST_INTERRUPT');
      const resumed=await apply(h,planned.reviewHash);
      assert.equal(resumed.ok,true,JSON.stringify(resumed));
      assert.deepEqual(resumed,expected.result);
      assert.deepEqual(treeHashes(h.s.registry),expected.registry);
      assert.deepEqual(fs.readFileSync(io(h).journalFile),expected.journal);
      assert.deepEqual(treeHashes(io(h).backupDir),expected.backup);
    });
  }
}

test('DS apply classifies in a fresh child process; same-process apply then preview is not stale',slow,async t=>{
  const h=createPf1Harness(t);
  const agentId='ds-cache',sid='terminal-ds-cache';
  await atomicJson(h.registry('notifications/past.json'),{owner:agentId,note:BODY_MARKER});
  await rebuildBindings(h);
  put(h.agentFile(agentId),{
    id:agentId,provider:'terminal-claude',workspaceId:h.projectWs,cwd:h.s.home,createdAt:AT,updatedAt:AT,title:'Cache '+BODY_MARKER,
    persistence:{provider:'terminal-claude',sessionId:'plugin:'+JSON.stringify(payload(sid)),metadata:{pluginProviderPersistence:payload(sid)}}
  });
  await atomicJson(h.registry('intents/'+sid+'.json'),{
    agentId,acpSessionId:sid,cwd:h.s.home,activateRequest:randomUUID(),pendingOptions:defaults(),
    daemonEnv:{PASEO_AGENT_ID:agentId,PASEO_WORKSPACE_ID:h.projectWs,PASEO_AGENT_CWD:h.s.home}
  });
  const warm=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  assert.ok(warm.items.some(item=>item.class==='STALE_INTENT_CONFLICT'&&item.evidence.reason==='REBUILT_INTENT_UNPROVEN'));
  fs.unlinkSync(h.registry('notifications/past.json'));
  const planned=await preview(h);
  assert.equal(planned.actions.some(a=>a.class==='STALE_INTENT_CONFLICT'),false);
  assert.ok(planned.actions.some(a=>a.class==='UNPROVEN_BINDINGS'));
  const result=await apply(h,planned.reviewHash);
  assert.equal(result.ok,true,JSON.stringify(result));
  const fresh=await classifyMaintenance({registry:h.s.registry,agentsRoot:h.agentsRoot});
  assert.equal(fresh.items.some(item=>['UNPROVEN_BINDINGS','CORRUPT_BINDINGS_EVIDENCE','STALE_INTENT_CONFLICT'].includes(item.class)),false);
  assert.deepEqual((await preview(h)).actions,[]);
  assert.ok(fs.existsSync(h.registry('intents/'+sid+'.json')));
});

async function runDisposeCli(h,...args){
  const file=path.join(h.s.state,'dispose-spec.json');
  // PF1 keeps host agents under home/.paseo while its generic deploy fixture
  // puts config.json directly under home. Point the CLI at the PF1 host layout.
  const config=path.join(path.dirname(h.agentsRoot),'config.json');
  await fsp.copyFile(h.s.config,config);
  await atomicJson(file,{...h.s,config});
  const cli=path.resolve(import.meta.dirname,'../../deploy/maintenance/dispose-cli.mjs');
  try{
    const {stdout}=await execFileAsync(process.execPath,[cli,'--spec',file,...args],{windowsHide:true});
    return {status:0,result:JSON.parse(stdout)};
  }catch(error){
    assert.ok(error.stdout,error.stderr);
    return {status:error.code,result:JSON.parse(error.stdout)};
  }
}

test('U4 default CLI preview writes evidence and keeps the registry unchanged',slow,async t=>{
  const h=await rneClone(t),before=treeHashes(h.s.registry);
  const {status,result}=await runDisposeCli(h);
  assert.equal(status,0,JSON.stringify(result));
  assert.match(result.reviewHash,/^[a-f0-9]{64}$/);
  assert.ok(result.actions.some(a=>a.class==='RUN_NOT_ENDED'));
  assert.deepEqual(readJson(path.join(h.s.evidence,'dispose-preview.json')),result);
  assert.deepEqual(treeHashes(h.s.registry),before);
});

test('U4 CLI applies reviewed actions and writes the done journal',slow,async t=>{
  const h=await rneClone(t);
  const reviewed=await runDisposeCli(h);
  assert.equal(reviewed.status,0);
  const {reviewHash}=reviewed.result;
  const {status,result}=await runDisposeCli(h,'--apply','--review-hash',reviewHash);
  assert.equal(status,0,JSON.stringify(result));
  assert.ok(result.applied.some(a=>a.action==='end-run'));
  assert.equal(readJson(h.registry('runs/'+h.meta.binding.runId+'.json')).ended,true);
  assert.equal(readJson(path.join(h.s.evidence,'dispose-journal.json')).status,'done');
  assert.equal(readJson(path.join(h.s.backup,'dispose','preview.json')).reviewHash,reviewHash);
});

test('U4 CLI rejects an unreviewed hash',slow,async t=>{
  const h=await rneClone(t),before=treeHashes(h.s.registry);
  const {status,result}=await runDisposeCli(h,'--apply','--review-hash','0'.repeat(64));
  assert.equal(status,1);assert.equal(result.code,'DISPOSE_REVIEW_HASH_MISMATCH');
  assert.deepEqual(treeHashes(h.s.registry),before);
});

test('U4 CLI blocks preview and apply when the run is still alive',slow,async t=>{
  const h=await rneClone(t);
  fs.unlinkSync(h.registry('launch/'+h.meta.binding.runId+'.exit.json'));
  const live=h.currentProcessIdentity(process.pid);
  h.writeLaunchExit(h.meta.binding,live.pid,{createdAt:live.createdAt,skipExit:true});
  const before=treeHashes(h.s.registry);
  const {status,result}=await runDisposeCli(h,'--preview');
  assert.equal(status,1);
  assert.ok(result.untouched.some(a=>a.class==='RUN_NOT_ENDED'&&a.disposition==='block'));
  assert.deepEqual(readJson(path.join(h.s.evidence,'dispose-preview.json')),result);
  assert.equal((await runDisposeCli(h,'--apply','--review-hash',result.reviewHash)).status,1);
  assert.deepEqual(treeHashes(h.s.registry),before);
  assert.equal(fs.existsSync(path.join(h.s.evidence,'dispose-journal.json')),false);
});

test('U4 CLI rejects conflicting modes and missing apply hash',slow,async t=>{
  const h=createPf1Harness(t);
  for(const [args,code] of [[['--preview','--apply'],'PREVIEW_APPLY_CONFLICT'],[['--apply'],'DISPOSE_REVIEW_HASH_REQUIRED']]){
    const result=await runDisposeCli(h,...args);
    assert.equal(result.status,2);assert.equal(result.result.code,code);
  }
});

import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {isDeepStrictEqual, parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {ManagedOwner} from '../stage/terminal-chat/managed-owner.mjs';
import {freezeRegistration, registrationPath, validRegistrationId} from '../stage/terminal-chat/registration.mjs';
import {assertNativeRunChangeAllowed, nativeRunStatus} from '../stage/terminal-chat/native-run-guard.mjs';
import {interactionDir} from '../stage/terminal-chat/interactions.mjs';
import {noLinks, recoverToolLock, tree, validate} from './engine.mjs';
import {fail, inventory, processIdentity, protect, ps, sha, withRegistryLock} from './platform.mjs';

const ageLimit = 2 * 60 * 60 * 1000;
const digest = /^[a-f0-9]{64}$/;
const ordinaryLock = 'coordinator.lock';
const roots = s => path.join(s.evidence, 'archived-convergence');
const preparation = s => path.join(s.evidence, 'convergence-preparation.json');
const read = file => {
  try { return fs.readFileSync(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const json = bytes => bytes === null ? null : JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
const bytes = value => Buffer.from(JSON.stringify(value) + '\n');
const hash = data => data === null ? null : sha(data);
const specHash = s => sha(Buffer.from(JSON.stringify(s, null, 2) + '\n'));
const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');
const realPath = file => path.normalize(file).toLowerCase();

function checkHash(file, expected) {
  if (hash(read(file)) !== expected) fail('CONVERGENCE_TARGET_CHANGED');
}

function atomic(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const temporary = file + '.converge-' + randomUUID();
  try {
    fs.writeFileSync(temporary, value, {flag:'wx'});
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function requireOrdinary(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.isSymbolicLink()) fail('CONVERGENCE_LINK_FORBIDDEN');
}
function loadEvidence(file) {
  if (!path.isAbsolute(file ?? '')) fail('ABSOLUTE_EVIDENCE_REQUIRED');
  const root = path.dirname(file);
  if (realPath(fs.realpathSync(root)) !== realPath(root)) fail('CONVERGENCE_LINK_FORBIDDEN');
  const load = name => {
    const target = path.join(root, name);
    if (!fs.existsSync(target)) fail('ARCHIVE_EVIDENCE_MISSING');
    requireOrdinary(target);
    return fs.readFileSync(target);
  };
  const raw = load(path.basename(file)), manifest = json(raw);
  if (manifest?.version !== 1 || !object(manifest.agents) || !digest.test(manifest.terminalsSha256 ?? '')) fail('ARCHIVE_EVIDENCE_INVALID');
  const age = Date.now() - Date.parse(manifest.capturedAt);
  if (!Number.isFinite(age) || age < 0 || age > ageLimit) fail('ARCHIVE_EVIDENCE_EXPIRED');
  const checked = (name, expected) => {
    if (!digest.test(expected ?? '')) fail('ARCHIVE_EVIDENCE_INVALID');
    const b = load(name);
    if (sha(b) !== expected) fail('ARCHIVE_EVIDENCE_HASH');
    return json(b);
  };
  const terminals = checked('terminals.json', manifest.terminalsSha256);
  if (!Array.isArray(terminals) || terminals.some(row => !validRegistrationId(row?.id))) fail('ARCHIVE_TERMINALS_INVALID');
  const agents = new Map();
  for (const [id, value] of Object.entries(manifest.agents)) {
    if (!validRegistrationId(id)) fail('ARCHIVE_EVIDENCE_INVALID');
    const agent = checked(id + '.json', value);
    if (!object(agent) || agent.Id !== id) fail('ARCHIVE_AGENT_IDENTITY');
    agents.set(id, agent);
  }
  return {agents, terminalIds:new Set(terminals.map(row => row.id)), sha256:sha(raw)};
}

export function capture(s,root,o={}) {
  validate(s,{...o,existingServerNames:[]});
  if (!path.isAbsolute(root??'') || fs.existsSync(root) ||
      realPath(path.dirname(root))!==realPath(s.evidence)) fail('CONVERGENCE_CAPTURE_LOCATION');
  noLinks(s.registry);
  if(!fs.lstatSync(s.registry).isDirectory())fail('CONVERGENCE_CAPTURE_REGISTRY');
  const managed=path.join(s.registry,'managed'),runtimeFile=path.join(s.registry,'terminal-chat-runtime.json');
  noLinks(managed);
  const entries=fs.lstatSync(managed,{throwIfNoEntry:false})?fs.readdirSync(managed,{withFileTypes:true}):[];
  const agents=[...new Set(entries.filter(entry=>entry.name.endsWith('.json')).flatMap(entry=>{
    const file=path.join(managed,entry.name);
    noLinks(file);
    if(!entry.isFile())fail('CONVERGENCE_CAPTURE_MANAGED');
    const row=json(read(file));
    return row?.state==='running'?[row.agentId]:[];
  }))];
  noLinks(runtimeFile);
  const runtime=json(read(runtimeFile));
  const endpoint = new URL(runtime?.url);
  if (endpoint.protocol!=='ws:' || endpoint.username || endpoint.password ||
      !['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname) || !endpoint.port) fail('CONVERGENCE_CAPTURE_URL');
  if (o.rehearsal && [16868,18468,19660,19468,19662,18470].includes(Number(endpoint.port))) fail('CONVERGENCE_CAPTURE_URL');
  for (const id of agents) if (!validRegistrationId(id)) fail('CONVERGENCE_RECORD_IDENTITY');
  fs.mkdirSync(s.evidence,{recursive:true});
  protect(root);
  const app=s.paseoInstallRoot, res=path.join(app,'resources');
  const args=['--disable-warning=DEP0040',path.join(res,'app.asar.unpacked/dist/daemon/node-entrypoint-runner.js'),
    'node-script',path.join(res,'app.asar/node_modules/@getpaseo/cli/dist/index.js')];
  const run = (command,file) => {
    const data=execFileSync(path.join(app,'Paseo.exe'),[...args,...command,'--host',endpoint.host,'--json'],
      {env:{...process.env,ELECTRON_RUN_AS_NODE:'1',PASEO_NODE_ENV:'production',NODE_OPTIONS:''},
        stdio:['ignore','pipe','pipe'],maxBuffer:64*1024*1024,windowsHide:true,timeout:45000});
    json(data);
    fs.writeFileSync(path.join(root,file),data,{flag:'wx'});
    return sha(data);
  };
  const capturedAt=new Date().toISOString();
  const manifest={version:1,capturedAt,agents:Object.fromEntries(agents.map(id=>[id,run(['inspect',id],id+'.json')])),
    terminalsSha256:run(['terminal','ls','--all'],'terminals.json')};
  const evidence=path.join(root,'capture.json');
  atomic(evidence,bytes(manifest));
  loadEvidence(evidence);
  return {ok:true,evidence,capturedAt,agentCount:agents.length,captureSha256:sha(fs.readFileSync(evidence))};
}
function liveProcesses(o) {
  return (o.boundaries?.processes ?? (() => ps(
    '@{rows=@(Get-CimInstance Win32_Process -Property ProcessId | ForEach-Object {[int]$_.ProcessId})}|ConvertTo-Json -Compress'
  ).rows))();
}

function requireOffline(s,o) {
  if ((o.boundaries?.inventory ?? inventory)(s).length) fail('CONVERGENCE_PROCESS_PRESENT');
}

function relatedPids(value, pids = new Set()) {
  if (!object(value) && !Array.isArray(value)) return pids;
  for (const [key, item] of Object.entries(value)) {
    if (/^(?:pid|.*Pid)$/.test(key) && Number.isSafeInteger(item) && item > 0) pids.add(item);
    if (object(item) || Array.isArray(item)) relatedPids(item,pids);
  }
  return pids;
}

function archivedRegistration(row, binding) {
  return row.v === 1 && row.managedAgentId === binding.agentId &&
    row.managedSessionId === binding.acpSessionId && row.terminalId === binding.terminalId &&
    row.runId === binding.runId && (row.acpSessionId === undefined || row.acpSessionId === binding.acpSessionId);
}

async function planDelivery(s,b,pending,evidencePath) {
  const scratch = fs.mkdtempSync(path.join(path.dirname(evidencePath),'.archive-plan-'));
  const names = ['delivery/'+b.runId+'.json','delivery-replay/'+b.runId+'.json',
    'terminal-writes/'+b.terminalId+'.archive'];
  const local = name=>path.join(scratch,name);
  try {
    for (const name of [...names,'terminal-chat-runtime.json',b.terminalId+'.json',
      'takeover/'+b.acpSessionId+'.json','delivery-transfers/'+b.runId+'.json']) {
      const file=path.join(s.registry,name), data=read(file);
      if (data!==null) {
        fs.mkdirSync(path.dirname(local(name)),{recursive:true});
        fs.writeFileSync(local(name),data,{flag:'wx'});
      }
    }
    const queueOwner=new ManagedOwner({directory:scratch,runtime:{},log:(event)=>{
      if (event==='delivery-archive-error') fail('CONVERGENCE_DELIVERY_PLAN_FAILED');
    }});
    await queueOwner.stop(null,structuredClone(b),[]);
    for (const name of names) {
      const data=read(local(name));
      if (data!==null) pending.set(name,data);
    }
  } finally {
    fs.rmSync(scratch,{recursive:true,force:true});
  }
}
async function plan(s,evidencePath,o) {
  const proof = loadEvidence(evidencePath);
  if (proof.sha256!==o.expectedEvidenceSha256) fail('ARCHIVE_EVIDENCE_BINDING');
  const files = tree(s.registry), live = new Set(liveProcesses(o));
  const local = name => path.join(s.registry,name);
  const load = name => json(read(local(name)));
  const owner = new ManagedOwner({directory:s.registry,runtime:{},log:()=>{}});
  const state = load('bindings.json'), skipped = [], accepted = [], changes = new Map();
  if (state?.v !== 1 || !object(state.bindings)) fail('CONVERGENCE_BINDINGS_INVALID');
  const lock = load(ordinaryLock);
  if (files[ordinaryLock] !== undefined) {
    if (!object(lock) || Object.hasOwn(lock,'tool') || Object.hasOwn(lock,'transactionId') ||
        !Number.isSafeInteger(lock.pid) || lock.pid < 1 || typeof lock.token !== 'string' ||
        !Number.isFinite(Date.parse(lock.startedAt))) fail('COORDINATOR_LOCK_UNSUPPORTED');
    if (live.has(lock.pid)) fail('LIVE_COORDINATOR_LOCK');
  }
  const names = Object.keys(files).filter(name => /^managed\/[^/]+\.json$/.test(name));
  const running = names.map(name => [name,load(name)]).filter(([,row]) => row?.state === 'running');
  for (const [,row] of running) if (!proof.agents.has(row.agentId)) fail('ARCHIVE_EVIDENCE_MISSING');
  for (const [name,b] of running) {
    const agent = proof.agents.get(b.agentId), pending = new Map(), at = new Date().toISOString();
    try {
      for (const id of [b.agentId,b.acpSessionId,b.terminalId,b.runId]) if (!validRegistrationId(id)) fail('CONVERGENCE_RECORD_IDENTITY');
      if (name !== 'managed/'+b.acpSessionId+'.json' || !Number.isSafeInteger(b.epoch) || b.epoch < 0) fail('CONVERGENCE_RECORD_IDENTITY');
      // Paseo can load an archived agent back into idle without reopening it.
      if (agent.Provider !== 'terminal-claude' || agent.Archived !== true || !['closed', 'idle'].includes(agent.Status)) fail('AGENT_NOT_CLOSED_ARCHIVED');
      if (proof.terminalIds.has(b.terminalId)) fail('TERMINAL_STILL_PRESENT');
      assertNativeRunChangeAllowed({directory:s.registry,sessionId:b.acpSessionId});
      const receiptRows = nativeRunStatus({directory:s.registry,sessionId:b.acpSessionId}).filter(row=>row.runId===b.runId);
      const intentName = 'intents/'+b.acpSessionId+'.json', intent = load(intentName);
      if (intent && (intent.agentId !== b.agentId || intent.acpSessionId !== b.acpSessionId)) fail('CONVERGENCE_INTENT_IDENTITY');
      const bindings = Object.entries(state.bindings).filter(([id,v])=>!v.archived&&(id===b.terminalId||v.agentId===b.agentId||v.runId===b.runId));
      if (bindings.some(([,v])=>v.managed!==true||v.agentId!==b.agentId||v.runId!==b.runId)) fail('CONVERGENCE_BINDING_IDENTITY');
      const terminals = new Set([b.terminalId,...bindings.map(([id])=>id)]);
      for (const id of terminals) {
        if (!validRegistrationId(id)) fail('CONVERGENCE_BINDING_IDENTITY');
        if (proof.terminalIds.has(id)) fail('TERMINAL_STILL_PRESENT');
      }
      const registrations = [...terminals].map(id=>[id,registrationPath(s.registry,id)]);
      registrations.push([null,registrationPath(s.registry,b.terminalId,b.runId)]);
      const regRows = registrations.map(([id,file])=>[relative(s.registry,file),json(read(file)),id]);
      if (regRows.some(([,row,id])=>row!==null&&(!terminals.has(row.terminalId)||
          (id!==null&&row.terminalId!==id)||!archivedRegistration(row,{...b,terminalId:row.terminalId})))) {
        fail('CONVERGENCE_REGISTRATION_IDENTITY');
      }
      const terminalLeases = [...terminals].map(id=>load('terminal-writes/'+id+'.lock'));
      if (terminalLeases.some(lease=>lease!==null&&(!Number.isSafeInteger(lease.pid)||lease.pid<1))) fail('CONVERGENCE_TERMINAL_LEASE');
      const launch = ['launch/'+b.runId+'.json','launch/'+b.runId+'.exit.json'].map(load);
      if (launch.some(row=>row!==null&&(row.runId!==b.runId||row.agentId!==b.agentId))) fail('CONVERGENCE_LAUNCH_IDENTITY');
      const interactions = relative(s.registry,interactionDir(s.registry,b.runId))+'/';
      const removed = Object.keys(files).filter(file=>file.startsWith(interactions)||file.startsWith('notifications/'+b.runId+'/'));
      const pids = relatedPids([b,intent,...bindings.map(([,v])=>v),...regRows.map(([,v])=>v),...terminalLeases,...launch,...receiptRows,
        ...removed.filter(file=>file.startsWith(interactions)&&file.endsWith('.json')).map(load)]);
      if ([...pids].some(pid=>live.has(pid))) fail('RELATED_PROCESS_LIVE');
      for (const [file,row] of regRows) if (row && !row.ended) {
        pending.set(file,bytes(await freezeRegistration({...row,event:'SessionEnd',ended:true,endReason:'archived',updatedAt:at})));
      }
      const archived = {...b,state:'archived',nativeArchived:true,terminalAt:at,notice:null,error:null};
      delete archived.stopFailure;
      delete archived.stopWait;
      delete archived.recoveryStart;
      if (archived.recoveryRestart?.status === 'pending') {
        archived.recoveryRestart = {...archived.recoveryRestart,status:'failed',error:'Recovery startup interrupted by stop'};
      }
      owner.clearMcpAvailability(archived);
      if (intent?.activateRequest !== undefined) archived.lastActivation = intent.activateRequest;
      pending.set(name,bytes(archived));
      if (intent) {
        pending.set('intents-done/'+b.acpSessionId+'.json',read(local(intentName)));
        pending.set(intentName,null);
      }
      for (const file of removed) pending.set(file,null);
      await planDelivery(s,b,pending,evidencePath);
      for (const file of pending.keys()) if (changes.has(file)) fail('CONVERGENCE_TARGET_OVERLAP');
      await owner.archiveBinding(b,state,async()=>{});
      for (const [file,data] of pending) changes.set(file,data);
      accepted.push({agentId:b.agentId,sessionId:b.acpSessionId,runId:b.runId,pids:[...pids]});
    } catch (error) {
      if (!/^(?:AGENT_|TERMINAL_|RELATED_|NATIVE_RUN_|CONVERGENCE_)[A-Z0-9_]+$/.test(error.code ?? '')) throw error;
      skipped.push({agentId:b.agentId,sessionId:b.acpSessionId,code:error.code});
    }
  }
  if (accepted.length) changes.set('bindings.json',bytes(state));
  const ops = [...changes].flatMap(([file,data])=>{
    const before = files[file] ?? null, after = hash(data);
    return before === after ? [] : [{file,before,after,action:after===null?'delete':before===null?'create':'replace'}];
  });
  const lockOp = lock && (!skipped.length || accepted.length) ? {
    file:ordinaryLock,to:ordinaryLock+'.stale-'+randomUUID(),before:files[ordinaryLock],after:files[ordinaryLock],action:'rename',pid:lock.pid
  } : null;
  return {proof,accepted,skipped,changes,ops,lockOp,registryBefore:files};
}

function protectedPath(dir,name) {
  const file = path.join(dir,name);
  requireOrdinary(file);
  return fs.readFileSync(file);
}

function leaseArgs(t, save) {
  return {transactionId:t.transactionId,onAcquire(row){
    t.locks.push({...row,state:'prepared'});save();
  },onRelease(row){
    t.locks.find(lock=>lock.tokenSha256===row.tokenSha256).state='released';save();
  }};
}

async function underRunLeases(s,accepted,t,save,run,index=0) {
  if (index===accepted.length) return run();
  const sessionId=accepted[index].sessionId;
  const file='terminal-writes/recovery-'+sessionId+'.lock';
  const claim=file+'.'+t.transactionId+'.claim';
  const abs=path.join(s.registry,file), pending=path.join(s.registry,claim);
  checkHash(abs,null);
  checkHash(pending,null);
  const owner=t.locks.at(-1);
  const data=Buffer.from(JSON.stringify({pid:owner.pid,token:randomUUID()}));
  const after=sha(data);
  t.runLeases.push({file,claim,before:null,after,pid:owner.pid,createdAt:owner.createdAt});
  save();
  fs.mkdirSync(path.dirname(abs),{recursive:true});
  fs.writeFileSync(pending,data,{flag:'wx'});
  let acquired=false;
  try {
    // File.Move publishes complete bytes atomically on this volume and refuses an existing lease.
    ps('[IO.File]::Move($v.from,$v.to);@{ok=$true}|ConvertTo-Json',{from:pending,to:abs});
    acquired=true;
    assertNativeRunChangeAllowed({directory:s.registry,sessionId});
    return await underRunLeases(s,accepted,t,save,run,index+1);
  } finally {
    if (acquired) { checkHash(abs,after);fs.unlinkSync(abs); }
    if (fs.existsSync(pending)) { checkHash(pending,after);fs.unlinkSync(pending); }
  }
}
export function restorePreparation(s,o={}) {
  validate(s,{...o,existingServerNames:[]});
  requireOffline(s,o);
  const base=roots(s);
  if (!fs.existsSync(base)&&!fs.existsSync(preparation(s))) return {ok:true,untouched:true};
  if (fs.existsSync(base)&&Object.keys(tree(base)).some(name=>name.endsWith('/transaction.json'))) fail('CONVERGENCE_RESTORE_REQUIRED');
  const proof=json(read(preparation(s)));
  if (proof?.version!==1||proof.specHash!==specHash(s)||!isDeepStrictEqual(tree(s.registry),proof.registryBefore)) fail('CONVERGENCE_PREPARATION_UNPROVEN');
  return {ok:true,untouched:true};
}

export async function converge(s,evidencePath,o={}) {
  validate(s,{...o,existingServerNames:[]});
  requireOffline(s,o);
  if (read(path.join(s.evidence,'transaction.json'))) fail('DEPLOY_TRANSACTION_EXISTS');
  const p = await plan(s,evidencePath,o);
  const result = {ok:p.skipped.length===0,dryRun:!!o.dryRun,accepted:p.accepted.map(({pids,...row})=>row),
    skipped:p.skipped,changes:[...p.ops,...(p.lockOp?[p.lockOp]:[])]};
  if (o.dryRun || !result.changes.length) return result;
  fs.mkdirSync(s.evidence,{recursive:true});
  atomic(preparation(s),bytes({version:1,specHash:specHash(s),registryBefore:p.registryBefore}));
  const base = roots(s);
  fs.mkdirSync(base);
  const dir = path.join(base,new Date().toISOString().replaceAll(':','-'));
  protect(dir);
  const backup = path.join(dir,'objects');
  fs.mkdirSync(backup);
  const manifest = path.join(dir,'transaction.json'), txSpec = {...s,evidence:dir};
  const t = {version:1,phase:'archived-convergence',transactionId:randomUUID(),specHash:specHash(txSpec),
    status:'prepared',ops:p.ops,lockOp:p.lockOp,proofSha256:p.proof.sha256,registryBefore:p.registryBefore,locks:[],runLeases:[]};
  const save = ()=>atomic(manifest,bytes(t));
  const local = file=>path.join(s.registry,file);
  for (const op of result.changes) {
    const original = read(local(op.file));
    if (hash(original)!==op.before) fail('CONVERGENCE_TARGET_CHANGED');
    if (original!==null && !fs.existsSync(path.join(backup,op.before))) fs.writeFileSync(path.join(backup,op.before),original,{flag:'wx'});
  }
  save();
  requireOffline(s,o);
  if (loadEvidence(evidencePath).sha256!==p.proof.sha256) fail('ARCHIVE_EVIDENCE_CHANGED');
  const live = new Set(liveProcesses(o));
  if (p.accepted.some(row=>row.pids.some(pid=>live.has(pid)))) fail('RELATED_PROCESS_LIVE');
  if (p.lockOp) {
    if (live.has(p.lockOp.pid)) fail('LIVE_COORDINATOR_LOCK');
    checkHash(local(ordinaryLock),p.lockOp.before);
    checkHash(local(p.lockOp.to),null);
    fs.renameSync(local(ordinaryLock),local(p.lockOp.to));
  } else checkHash(local(ordinaryLock),null);
  await withRegistryLock(txSpec,owner=>underRunLeases(s,p.accepted,t,save,async()=>{
    for (const op of p.ops) checkHash(local(op.file),op.before);
    for (const op of p.ops) {
      if (!await owner()) fail('CONVERGENCE_LEASE_LOST');
      checkHash(local(op.file),op.before);
      if (op.after===null) fs.unlinkSync(local(op.file));
      else atomic(local(op.file),p.changes.get(op.file));
      checkHash(local(op.file),op.after);
    }
    t.status='applied';
    save();
  }),leaseArgs(t,save));
  return {...result,manifest};
}

function allowedOp(file) {
  if (typeof file!=='string'||file.split('/').some(part=>!part||part==='.'||part==='..'||/[\\:]/.test(part))) return false;
  return /^[a-zA-Z0-9_-]+\.json$/.test(file)||
    /^(?:managed|intents|intents-done|runs)\/[a-zA-Z0-9_-]+\.json$/.test(file)||
    /^terminal-writes\/[a-zA-Z0-9_-]+\.archive$/.test(file)|| /^(?:delivery|delivery-replay)\/[a-zA-Z0-9_-]+\.json$/.test(file)|| /^(?:interactions|notifications)\/[a-zA-Z0-9_-]+\/[^\\:]+$/.test(file);
}

export async function restore(s,manifest,o={}) {
  validate(s,{...o,existingServerNames:[]});
  requireOffline(s,o);
  const deployment = json(read(path.join(s.evidence,'transaction.json')));
  if (deployment && deployment.status!=='rolledBack') fail('DEPLOY_ROLLBACK_REQUIRED');
  if (!path.isAbsolute(manifest??'')) fail('ABSOLUTE_MANIFEST_REQUIRED');
  const dir = path.dirname(manifest), base = roots(s);
  if (realPath(path.dirname(dir))!==realPath(base)||path.basename(manifest)!=='transaction.json'||
      realPath(fs.realpathSync(dir))!==realPath(dir)) fail('CONVERGENCE_MANIFEST_LOCATION');
  tree(s.registry);
  tree(dir);
  const t = json(protectedPath(dir,'transaction.json')), txSpec={...s,evidence:dir};
  if (t?.phase!=='archived-convergence'||t.version!==1||t.specHash!==specHash(txSpec)||!Array.isArray(t.ops)||!object(t.registryBefore)||!Array.isArray(t.runLeases)||
      !['prepared','interrupted','applied','restored'].includes(t.status)) fail('CONVERGENCE_MANIFEST_INVALID');
  if (new Set(t.ops.map(op=>op.file)).size!==t.ops.length || t.ops.some(op=>!allowedOp(op.file)||
      [op.before,op.after].some(value=>value!==null&&!digest.test(value??'')))) fail('CONVERGENCE_MANIFEST_INVALID');
  if (t.lockOp!==null && (t.lockOp?.file!==ordinaryLock || !/^coordinator\.lock\.stale-[a-f0-9-]{36}$/.test(t.lockOp.to) ||
      !digest.test(t.lockOp.before??'') || t.lockOp.before!==t.lockOp.after)) fail('CONVERGENCE_MANIFEST_INVALID');
  const save = ()=>atomic(manifest,bytes(t)), local=file=>path.join(s.registry,file);
  const originals = new Map();
  for (const op of t.ops) {
    if (op.before===null) continue;
    const original = protectedPath(path.join(dir,'objects'),op.before);
    if (sha(original)!==op.before) fail('CONVERGENCE_BACKUP_CHANGED');
    originals.set(op.file,original);
  }
  const checkOps = ()=>{for (const op of t.ops) {
    const current=hash(read(local(op.file)));
    if (current!==op.before && current!==op.after) fail('CONVERGENCE_TARGET_CHANGED');
  }};
  const verifyRunLeases=()=>{
    const files=new Set();
    for (const lease of t.runLeases) {
      if (!/^terminal-writes\/recovery-terminal-[a-zA-Z0-9-]+\.lock$/.test(lease.file)||files.has(lease.file)||
          lease.claim!==lease.file+"."+t.transactionId+".claim"||lease.before!==null||!digest.test(lease.after)||!Number.isSafeInteger(lease.pid)||
          !t.locks.some(lock=>lock.pid===lease.pid&&lock.createdAt===lease.createdAt)) fail('CONVERGENCE_MANIFEST_INVALID');
      files.add(lease.file);
      files.add(lease.claim);
      const staged=hash(read(local(lease.claim)));
      if (staged!==null&&staged!==lease.after) fail('CONVERGENCE_RUN_LEASE_CHANGED');
      const current=hash(read(local(lease.file)));
      if (current===null&&staged===null) continue;
      if (current!==null&&current!==lease.after) fail('CONVERGENCE_RUN_LEASE_CHANGED');
      const owner=(o.boundaries?.processIdentity??processIdentity)(lease.pid);
      if (owner?.createdAt===lease.createdAt) fail('CONVERGENCE_RUN_LEASE_LIVE');
    }
    return files;
  };
  const special=new Set([ordinaryLock,...t.ops.map(op=>op.file),...verifyRunLeases(),...(t.lockOp?[t.lockOp.to]:[])]);
  const unaffected=map=>Object.fromEntries(Object.entries(map).filter(([file])=>!special.has(file)));
  if (!isDeepStrictEqual(unaffected(tree(s.registry)),unaffected(t.registryBefore))) fail('CONVERGENCE_REGISTRY_CHANGED');
  checkOps();
  let held = json(read(local(ordinaryLock)));
  if (held?.tool==='m6-d1' && held.transactionId===t.transactionId) {
    if (o.dryRun) fail('CONVERGENCE_LEASE_RECOVERY_REQUIRED');
    await recoverToolLock(txSpec,o);
    Object.assign(t,json(read(manifest)));
    held = json(read(local(ordinaryLock)));
  }
  if (held && (!t.lockOp || hash(read(local(ordinaryLock)))!==t.lockOp.before ||
      liveProcesses(o).includes(held.pid))) fail('CONVERGENCE_LOCK_CHANGED');
  const lockOriginal = t.lockOp ? protectedPath(path.join(dir,'objects'),t.lockOp.before) : null;
  if (t.lockOp && sha(lockOriginal)!==t.lockOp.before) fail('CONVERGENCE_BACKUP_CHANGED');
  const moved = t.lockOp ? hash(read(local(t.lockOp.to))) : null;
  if (t.lockOp && (held ? moved!==null && moved!==t.lockOp.after : moved!==t.lockOp.after)) fail('CONVERGENCE_LOCK_CHANGED');
  if (o.dryRun) return {ok:true,dryRun:true,manifest,changes:t.ops.length+(t.lockOp?1:0)};
  if (held && !t.ops.every(op=>hash(read(local(op.file)))===op.before)) fail('CONVERGENCE_LOCK_CHANGED');
  if (!held) {
    await withRegistryLock(txSpec,async owner=>{
      checkOps();
      for (const file of verifyRunLeases()) {
        if (fs.existsSync(local(file))) fs.unlinkSync(local(file));
      }
      for (const op of [...t.ops].reverse()) {
        if (!await owner()) fail('CONVERGENCE_LEASE_LOST');
        const file=local(op.file);
        if (hash(read(file))===op.before) continue;
        if (op.before===null) fs.unlinkSync(file);
        else atomic(file,originals.get(op.file));
        checkHash(file,op.before);
      }
    },leaseArgs(t,save));
    if (t.lockOp) {
      checkHash(local(ordinaryLock),null);
      checkHash(local(t.lockOp.to),t.lockOp.after);
      // Exclusive creation cannot overwrite a new owner. A retry accepts the restored lock plus its archive.
      fs.writeFileSync(local(ordinaryLock),lockOriginal,{flag:'wx'});
      fs.unlinkSync(local(t.lockOp.to));
      checkHash(local(ordinaryLock),t.lockOp.before);
    }
  }
  if (held && moved!==null) {
    checkHash(local(t.lockOp.to),t.lockOp.after);
    fs.unlinkSync(local(t.lockOp.to));
  }
  if (!isDeepStrictEqual(tree(s.registry),t.registryBefore)) fail('CONVERGENCE_RESTORE_HASH_MISMATCH');
  t.status='restored';
  save();
  return {ok:true,manifest,changes:t.ops.length+(t.lockOp?1:0)};
}

if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const {values:v}=parseArgs({options:{spec:{type:'string'},evidence:{type:'string'},restore:{type:'string'},capture:{type:'string'},
      'expected-sha':{type:'string'},'restore-preparation':{type:'boolean'},'dry-run':{type:'boolean'},rehearsal:{type:'boolean'}}});
    if (!path.isAbsolute(v.spec??'') || [v.capture,v.evidence,v.restore,v['restore-preparation']].filter(Boolean).length!==1 || v.capture&&v['dry-run']) fail('CONVERGENCE_USAGE');
    const s=json(read(v.spec)), o={rehearsal:v.rehearsal,dryRun:v['dry-run'],expectedEvidenceSha256:v['expected-sha']};
    const result=v.capture?capture(s,v.capture,o):v['restore-preparation']?restorePreparation(s,o):v.restore?await restore(s,v.restore,o):await converge(s,v.evidence,o);
    console.log(JSON.stringify(result));if(!result.ok)process.exitCode=1;
  } catch(error) {
    console.error(JSON.stringify({ok:false,code:/^[A-Z][A-Z0-9_]+$/.test(error.code??'')?error.code:'CONVERGENCE_FAILED'}));
    process.exitCode=2;
  }
}

import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {createNativeMcpPrivateStore} from './native-mcp-private-config.mjs';
import {createNativeMcpRunAdapter} from './native-run-guard.mjs';
import {createNativeMcpTransport} from './native-mcp-transport.mjs';
import {createMcpContext} from './native-mcp-context.mjs';
import {createMcpAdmissionAdapter} from './native-mcp-admission.mjs';
import {processCreated} from './process-created.mjs';
import {atomicJson} from './registration.mjs';
import {readIssuedOpen,sameIssuedOpen} from './recovery-access.mjs';
import {readCoordinatorLease} from './coordinator-lease.mjs';
import {PASEO_MCP_READY_WAIT_MS,recordMcpObservation} from './native-mcp-observation.mjs';
const fail=code=>Object.assign(Error(code),{code});
const identity=b=>({agentId:b.agentId,sessionId:b.acpSessionId,runId:b.runId,epoch:b.epoch});
const same=(a,b)=>a&&b&&['agentId','sessionId','runId','epoch'].every(key=>a[key]===b[key]);
const refEqual=(a,b)=>a===null&&b===null||a&&b&&['version','kind','id','generation'].every(key=>a[key]===b[key]);
const key=id=>JSON.stringify([id.sessionId,id.runId,id.epoch]);
const publishable=b=>['starting','running'].includes(b.state)&&(!b.ownerSuppressed||b.terminalVisible===true);
export async function createNativeMcpCoordinator({directory,runtime,url,bootToken,log=()=>{},connectionAlive=()=>true,tlsVerification,https=()=>null,listenerAlive=()=>true,ownerAlive=null}){
 const store=await createNativeMcpPrivateStore({directory,privateRoot:runtime.nativeMcpPrivateRoot,tlsVerification});
 const context=createMcpContext({directory,url,bootToken,processCreated:await processCreated(process.pid,log)});
 const opens=new Map(),runs=new Map(),staged=new Map(),routes=new Map(),seen=new Map();
 let connected=false,closing=false,connection=new AbortController();
 const activeConnection=()=>connected&&!closing&&!connection.signal.aborted&&connectionAlive()&&listenerAlive();
 const tlsState=()=>{const value=https();return value?Object.freeze({origin:value.origin,tlsRef:value.tlsRef,assertRegistryOwner:value.assertRegistryOwner}):null;};
 const readExpectation=tls=>tls?{https:{origin:tls.origin,tlsRef:tls.tlsRef}}:{};
 const clearRun=sid=>{runs.get(sid)?.controller.abort();runs.delete(sid);};
 const clearOpen=sid=>{clearRun(sid);opens.get(sid)?.controller.abort();opens.delete(sid);};
 const current=id=>{
  const run=runs.get(id.sessionId),open=opens.get(id.sessionId);
  return activeConnection()&&run&&same(run.identity,id)&&run.open===open&&!run.signal.aborted&&context.matches(run.generation)?run:null;
 };
 const requireCurrent=(id,run)=>{if(!run||current(id)!==run)throw fail('MCP_UPSTREAM_UNAVAILABLE');};
 const checkIssued=(issued,open)=>{if(!sameIssuedOpen(issued,open.issued))throw fail('MCP_OPEN_SUPERSEDED');};
 async function getRunSnapshot(id,{lease}){
  const run=current(id);requireCurrent(id,run);
  const issued=await readIssuedOpen(directory,id.sessionId);checkIssued(issued,run.open);
  const binding=JSON.parse(await fs.readFile(path.join(directory,'managed',id.sessionId+'.json'),'utf8'));
  if(!same(identity(binding),id)||!publishable(binding)||!refEqual(binding.nativeMcpLaunchContext?.runConfig,run.ref)||binding.nativeMcpLaunchContext?.openGeneration!==run.generation)throw fail('MCP_RUN_REJECTED');
  await store.locked.verifyRunConfig(run.ref,{expectedOwner:{...id,generation:run.ref.generation},...readExpectation(tlsState()),lease});
  const coordinator=await readCoordinatorLease(directory);
  if(coordinator?.pid!==process.pid||coordinator.token!==bootToken)throw fail('MCP_UPSTREAM_UNAVAILABLE');
  // No IO or await after checking the current period/connection at return.
  requireCurrent(id,run);return {identity:Object.freeze({...id}),generation:run.generation,state:'committed'};
 }
 const realAdapter=createNativeMcpRunAdapter({directory,getRunSnapshot,
  async getUpstreamSnapshot({identity:id,generation,lease}){
   const run=current(id);requireCurrent(id,run);if(run.generation!==generation)throw fail('MCP_UPSTREAM_UNAVAILABLE');
   checkIssued(await readIssuedOpen(directory,id.sessionId),run.open);
   const value=await store.locked.readUpstreamSnapshot(run.open.ref,{expectedOpen:{agentId:id.agentId,sessionId:id.sessionId,generation},lease});
   requireCurrent(id,run);return {generation,upstream:value.upstream};
  },
 });
 const adapter=createMcpAdmissionAdapter({adapter:realAdapter,getAuthority:current,async beforeBegin({identity:id,rpcMethod},signal){
  if(rpcMethod!=='initialize'&&rpcMethod!=='tools/list')return;
  // The owner publishes startup registration only while no receipt is in
  // flight. Give it that opportunity before reserving the first handshake.
  const end=Date.now()+PASEO_MCP_READY_WAIT_MS;
  for(;;){
   signal.throwIfAborted();
   const b=JSON.parse(await fs.readFile(path.join(directory,'managed',id.sessionId+'.json'),'utf8'));
   if(!same(identity(b),id))throw fail('MCP_RUN_REJECTED');
   if(b.state!=='starting'||!b.launchName)return;
   if(Date.now()>=end)throw fail('MCP_UPSTREAM_UNAVAILABLE');
   await sleep(50,undefined,{signal});
  }
 }});
 const routeFor=(entry,auth)=>{
  const old=routes.get(auth.routePath);
  if(old){if(!same(old.identity,entry.identity)||!refEqual(old.ref,entry.ref))throw fail('MCP_PRIVATE_ROUTE_CONFLICT');return old;}
  return {identity:entry.identity,ref:entry.ref,routePath:auth.routePath,transport:createNativeMcpTransport({routePath:auth.routePath,secret:auth.secret,identity:entry.identity,adapter,log,recordObservation:value=>recordMcpObservation(directory,value)})};
 };
 function observeBinding(binding){
  const id=identity(binding),sid=id.sessionId,entry=staged.get(key(id)),open=opens.get(sid),launch=binding.nativeMcpLaunchContext,old=runs.get(sid);
  if(entry&&open?.ref&&same(entry.identity,id)&&publishable(binding)&&refEqual(entry.ref,launch?.runConfig)&&launch.openGeneration===open.generation&&activeConnection()&&context.matches(open.generation)){
   if(old&&same(old.identity,id)&&old.open===open&&refEqual(old.ref,entry.ref))return;
   clearRun(sid);const controller=new AbortController();entry.pending=false;
   runs.set(sid,Object.freeze({identity:Object.freeze(id),generation:open.generation,open,ref:entry.ref,controller,signal:AbortSignal.any([controller.signal,open.controller.signal,connection.signal])}));
  }else clearRun(sid);
 }
 async function existingRun(binding,open,lease){
  const ref=binding.nativeMcpLaunchContext?.runConfig;if(!ref)return null;
  const id=identity(binding),auth=await store.locked.readRunAuth(ref,{expectedOwner:{...id,generation:ref.generation},...readExpectation(tlsState()),lease});
  const entry={identity:Object.freeze(id),ref,pending:false};return {entry,route:routeFor(entry,auth)};
 }
 function revokeAuthority(sid){const prior=seen.get(sid);if(prior)seen.set(sid,{...prior,blocked:true});clearOpen(sid);}
 const loseConnection=()=>{connected=false;connection.abort();for(const sid of [...opens.keys()])clearOpen(sid);};
 return Object.freeze({store,context,tls:()=>https(),
  async connecting(){loseConnection();connection=new AbortController();return context.connecting();},
  async connected(nonce){
   if(!connectionAlive())throw fail('MCP_UPSTREAM_UNAVAILABLE');await context.connected(nonce);
   if(!connectionAlive()||connection.signal.aborted){loseConnection();await context.invalidate();throw fail('MCP_UPSTREAM_UNAVAILABLE');}connected=true;
  },
  invalidate(){loseConnection();return context.invalidate();},
  async acceptOpen(binding,intent,{lease,file}){
   const sid=binding.acpSessionId,proposal=intent.nativeMcpOpen;let issued,publicationStarted=false;
   try{
    issued=await readIssuedOpen(directory,sid);
    if(!proposal||proposal.version!==1||Object.keys(proposal).length!==3||intent.agentId!==binding.agentId||intent.acpSessionId!==sid||issued?.agentId!==binding.agentId||issued.generation!==proposal.generation||!activeConnection()||!context.matches(proposal.generation))throw fail('MCP_UPSTREAM_UNAVAILABLE');
    const prior=seen.get(sid);
    if(prior&&(issued.ordinal<prior.issued.ordinal||issued.ordinal===prior.issued.ordinal&&(prior.blocked||!sameIssuedOpen(issued,prior.issued)||!refEqual(proposal.ref,prior.ref))))throw fail('MCP_OPEN_SUPERSEDED');
    const previous=opens.get(sid);
    if(previous&&sameIssuedOpen(previous.issued,issued)&&refEqual(previous.ref,proposal.ref)){observeBinding(binding);return binding;}
    publicationStarted=true;
    const owner={agentId:binding.agentId,sessionId:sid,generation:proposal.generation};
    if(proposal.ref!==null)await store.locked.readUpstreamSnapshot(proposal.ref,{expectedOpen:owner,lease});
    const open=Object.freeze({agentId:binding.agentId,ref:proposal.ref,generation:proposal.generation,issued,controller:new AbortController()});
    const existing=proposal.ref&&binding.runId?await existingRun(binding,open,lease):null;
    const next={...binding};if(existing)next.nativeMcpLaunchContext={version:1,runConfig:existing.entry.ref,openGeneration:open.generation};else delete next.nativeMcpLaunchContext;
    if(JSON.stringify(next)!==JSON.stringify(binding))await atomicJson(file,next);
    if(!activeConnection()||!context.matches(open.generation))throw fail('MCP_UPSTREAM_UNAVAILABLE');
    clearOpen(sid);opens.set(sid,open);seen.set(sid,{issued,ref:proposal.ref,blocked:false});
    if(existing){staged.set(key(existing.entry.identity),existing.entry);routes.set(existing.route.routePath,existing.route);}
    observeBinding(next);return next;
   }catch(error){
    if(publicationStarted&&issued){const prior=seen.get(sid);if(!prior||issued.ordinal>=prior.issued.ordinal)seen.set(sid,{issued,ref:proposal?.ref??null,blocked:true});}
    const held=opens.get(sid);
    if(publicationStarted||!held||!sameIssuedOpen(issued,held.issued)||!activeConnection()||!context.matches(held.generation))clearOpen(sid);
    throw error;
   }
  },
  async prepareRun(binding,{lease,pending=false,runConfig}){
   if(ownerAlive&&!await ownerAlive())throw fail('MCP_UPSTREAM_UNAVAILABLE');
   const sid=binding.acpSessionId,open=opens.get(sid);
   if(!activeConnection()||!open||!context.matches(open.generation)||open.agentId!==binding.agentId)throw fail('MCP_UPSTREAM_UNAVAILABLE');
   checkIssued(await readIssuedOpen(directory,sid),open);if(open.ref===null)return null;
   const id=identity(binding),generation=randomUUID(),routePath='/native-mcp/'+randomUUID().replaceAll('-',''),tls=tlsState();
   const localUrl=tls?tls.origin+routePath:'http://127.0.0.1:'+runtime.hookPort+routePath;
   const ref=runConfig??await store.locked.createRunConfig({owner:{...id,generation},serverName:'paseo',localUrl,existingServerNames:runtime.nativeMcpExistingServerNames??[],...(tls?{https:tls}:{}),lease});
   const auth=await store.locked.readRunAuth(ref,{expectedOwner:{...id,generation:ref.generation},...readExpectation(tls),lease});
   if(!activeConnection()||opens.get(sid)!==open||!context.matches(open.generation))throw fail('MCP_UPSTREAM_UNAVAILABLE');
   const entry={identity:Object.freeze(id),ref,pending},route=routeFor(entry,auth);staged.set(key(id),entry);routes.set(route.routePath,route);
   return Object.freeze({version:1,runConfig:ref,openGeneration:open.generation});
  },
  // In-process proof consumed immediately after acceptOpen under its lease.
  verifiedOpen(sid){const open=opens.get(sid),value=context.snapshot();return open&&activeConnection()&&context.matches(open.generation)?Object.freeze({issued:Object.freeze({...open.issued}),bootToken:value.bootToken,connectionNonce:value.connectionNonce}):null;},
  observeBinding,revokeAuthority,revokeRun:clearRun,
  attachJob(job,launch){if(launch){job.nativeMcpRunConfig=launch.runConfig;job.nativeMcpOpenGeneration=launch.openGeneration;}return job;},
  async handle(req,res){
   const pathname=typeof req.url==='string'?req.url.split('?')[0]:'',route=routes.get(pathname);
   if(route)return route.transport.handle(req,res);
   if(pathname.startsWith('/native-mcp/')){res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'MCP_UPSTREAM_UNAVAILABLE'}));return true;}return false;
  },
  async close(){
   if(closing)return;closing=true;loseConnection();
   const results=await Promise.allSettled([context.invalidate(),...[...routes.values()].map(route=>route.transport.close())]);
   routes.clear();staged.clear();await context.close();const errors=results.filter(result=>result.status==='rejected').map(result=>result.reason);if(errors.length)throw new AggregateError(errors,'MCP shutdown has unresolved settlement');
  },
 });
}

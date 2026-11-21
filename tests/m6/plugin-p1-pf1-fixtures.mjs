import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {noLinks,tree} from '../../deploy/engine.mjs';
import {rollbackProjectionIO} from '../../deploy/rollback-projection.mjs';
import {fixture,ownRoot} from '../../deploy/test-support.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {directProcessIdentity,prepareDirectOpen} from '../../stage/terminal-chat/direct-mcp.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';

export const AT='2026-11-20T00:00:00.000Z';
export const BODY_MARKER='PF1-UNIQUE-SECRET-BODY-MARKER-7b4d91';
export const encode=value=>JSON.stringify(value,null,2)+'\n';
export const readBytes=file=>{try{return fs.readFileSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
export const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8'));
export const payload=sid=>({version:1,data:{sessionId:sid}});

export function put(file,value){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,typeof value==='string'||Buffer.isBuffer(value)?value:encode(value));
}

export function snapshotTreeMeta(root){
  const files={};
  function walk(dir){
    if(!fs.existsSync(dir))return;
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      const full=path.join(dir,entry.name);
      const rel=path.relative(root,full).split(path.sep).join('/');
      if(entry.isDirectory())walk(full);
      else{
        const stat=fs.lstatSync(full);
        files[rel]={size:stat.size,mtimeMs:stat.mtimeMs,nlink:stat.nlink};
      }
    }
  }
  walk(root);
  return {hashes:fs.existsSync(root)?tree(root):{},files,count:Object.keys(files).length};
}

export function createPf1Harness(t){
  const s=fixture(t);
  const agentsRoot=path.join(s.home,'.paseo','agents');
  fs.mkdirSync(agentsRoot,{recursive:true});
  const projectWs='wks_project',backgroundWs='wks_background';
  const runtime={
    hiddenTerminal:true,
    managedEnabled:true,
    url:'ws://127.0.0.1:29660/ws',
    hookPort:28468,
    claudePath:process.execPath,
    paseoCli:{program:process.execPath,args:[]},
    nativeMcpPrivateRoot:s.privateRoot
  };
  const registry=name=>path.join(s.registry,name);
  const agentFile=id=>path.join(agentsRoot,'project',id+'.json');
  const agents=new Map();
  let terminals=[],ptySeq=0;
  let killTerminalBehavior=null;
  const ledgerFile=registry('bindings.json');
  const state={v:1,bindings:{}};
  const save=()=>atomicJson(ledgerFile,state);
  const client={
    isConnected:true,
    fetchAgent:async({agentId})=>({agent:agents.get(agentId)??null}),
    createWorkspace:async()=>({workspace:{id:backgroundWs}}),
    createTerminal:async(_cwd,name,_opts,{workspaceId})=>{
      const id='pty-'+(++ptySeq);
      terminals.push({id,name,workspaceId});
      return {terminal:{id,name,workspaceId}};
    },
    renameTerminal:async()=>({}),
    listTerminals:async()=>({terminals:[...terminals]}),
    killTerminal:async id=>{
      if(killTerminalBehavior)return killTerminalBehavior(id);
      terminals=terminals.filter(row=>row.id!==id);
      return {};
    }
  };
  const owner=new ManagedOwner({directory:s.registry,runtime,log(){}});
  t.after(()=>owner.drain());

  async function hookEvent(binding,hookEventName,sessionId,transcriptPath,extra={}){
    const input=JSON.stringify({
      hook_event_name:hookEventName,
      session_id:sessionId,
      cwd:s.home,
      transcript_path:transcriptPath,
      ...extra
    });
    const env={
      PASEO_TERMINAL_ID:binding.terminalId,
      PASEO_WORKSPACE_ID:binding.terminalWorkspaceId??binding.workspaceId,
      TERMINAL_MIRROR_REGISTRY:s.registry,
      TERMINAL_CHAT_MANAGED_SESSION:binding.acpSessionId,
      TERMINAL_CHAT_MANAGED_AGENT:binding.agentId,
      TERMINAL_CHAT_MANAGED_RUN:binding.runId,
      TERMINAL_CHAT_LAUNCH_CWD:s.home,
      TERMINAL_CHAT_MANAGED_FRESH:binding.freshSession?'1':''
    };
    const out=await register(input,env);
    assert.equal(out.written||out.staged,true,JSON.stringify({hookEventName,out}));
  }

  function writeLaunchExit(binding,pid,{code=0,createdAt='134123456789000000',exitedAt=AT,skipExit=false}={}){
    put(registry('launch/'+binding.runId+'.started.json'),{
      runId:binding.runId,agentId:binding.agentId,terminalId:binding.terminalId,
      pid,createdAt
    });
    if(!skipExit){
      put(registry('launch/'+binding.runId+'.exit.json'),{
        runId:binding.runId,agentId:binding.agentId,pid,code,exitedAt
      });
    }
  }

  async function startStartingSession({agentId,sid,resumeRequest,claudeSessionId=randomUUID()}){
    const directMcp=prepareDirectOpen(s.privateRoot,sid,{
      url:'http://127.0.0.1:29660/mcp/agents?callerAgentId='+agentId,headers:{}
    });
    const agentRecord={
      id:agentId,provider:'terminal-claude',workspaceId:projectWs,cwd:s.home,
      createdAt:AT,updatedAt:AT,title:'Hidden '+agentId+' '+BODY_MARKER,
      persistence:{
        provider:'terminal-claude',
        sessionId:'plugin:'+JSON.stringify(payload(sid)),
        metadata:{retained:{tag:agentId,note:BODY_MARKER},pluginProviderPersistence:payload(sid)}
      }
    };
    agents.set(agentId,agentRecord);
    put(agentFile(agentId),agentRecord);
    await atomicJson(registry('intents/'+sid+'.json'),{
      agentId,acpSessionId:sid,cwd:s.home,activateRequest:randomUUID(),
      ...(resumeRequest?{resumeRequest}:{}),
      pendingOptions:defaults(),directMcp,
      daemonEnv:{PASEO_AGENT_ID:agentId,PASEO_WORKSPACE_ID:projectWs,PASEO_AGENT_CWD:s.home}
    });
    await owner.tick(client,terminals,state,save);
    const binding=readJson(registry('managed/'+sid+'.json'));
    assert.equal(binding.state,'starting');
    const transcriptPath=path.join(s.home,claudeSessionId+'.jsonl');
    put(transcriptPath,JSON.stringify({type:'user',text:BODY_MARKER})+'\n');
    return {agentId,sid,binding,claudeSessionId,transcriptPath,agentRecord};
  }

  async function promoteToRunning(session){
    await hookEvent(session.binding,'SessionStart',session.claudeSessionId,session.transcriptPath,{source:session.binding.freshSession?'startup':'resume'});
    await owner.tick(client,terminals,state,save);
    const binding=readJson(registry('managed/'+session.sid+'.json'));
    assert.equal(binding.state,'running');
    session.binding=binding;
    return session;
  }

  async function startSession(opts){
    const session=await startStartingSession(opts);
    return promoteToRunning(session);
  }

  async function stopRunningSession(session,{archive=false,pid=20001,sendSessionEnd=true,endReason='prompt_input_exit',writeExit=true}={}){
    if(sendSessionEnd)await hookEvent(session.binding,'SessionEnd',session.claudeSessionId,session.transcriptPath,{reason:endReason});
    if(writeExit)writeLaunchExit(session.binding,pid);
    if(archive){
      session.agentRecord.archivedAt=AT;
      put(agentFile(session.agentId),session.agentRecord);
    }else{
      terminals=terminals.filter(row=>row.id!==session.binding.terminalId);
    }
    await owner.tick(client,terminals,state,save);
    if(owner.stops.has(session.sid))await owner.stops.get(session.sid);
    const binding=readJson(registry('managed/'+session.sid+'.json'));
    session.binding=binding;
    return session;
  }

  async function seedStartFailed({agentId,sid,pid=20201}){
    const session=await startStartingSession({agentId,sid});
    writeLaunchExit(session.binding,pid,{code:1});
    await owner.tick(client,terminals,state,save);
    const binding=readJson(registry('managed/'+sid+'.json'));
    assert.equal(binding.state,'start-failed');
    session.binding=binding;
    return session;
  }

  async function seedRecoveryMissing({agentId,sid}){
    const agentRecord={
      id:agentId,provider:'terminal-claude',workspaceId:projectWs,cwd:s.home,
      createdAt:AT,updatedAt:AT,title:'Missing '+agentId+' '+BODY_MARKER,
      persistence:{
        provider:'terminal-claude',
        sessionId:'plugin:'+JSON.stringify(payload(sid)),
        metadata:{retained:{tag:agentId},pluginProviderPersistence:payload(sid)}
      }
    };
    agents.set(agentId,agentRecord);
    put(agentFile(agentId),agentRecord);
    await atomicJson(registry('intents/'+sid+'.json'),{
      agentId,acpSessionId:sid,cwd:s.home,activateRequest:randomUUID(),
      recoveryRequired:true,pendingOptions:defaults(),
      daemonEnv:{PASEO_AGENT_ID:agentId,PASEO_WORKSPACE_ID:projectWs,PASEO_AGENT_CWD:s.home}
    });
    await owner.tick(client,terminals,state,save);
    const binding=readJson(registry('managed/'+sid+'.json'));
    assert.equal(binding.state,'recovery-missing');
    return {agentId,sid,binding,agentRecord};
  }

  async function seedDirectClosedWithoutRun({agentId,sid}){
    const agentRecord={
      id:agentId,provider:'terminal-claude',workspaceId:projectWs,cwd:s.home,
      createdAt:AT,updatedAt:AT,title:'DirectClosed '+agentId,
      persistence:{
        provider:'terminal-claude',
        sessionId:'plugin:'+JSON.stringify(payload(sid)),
        metadata:{retained:{tag:agentId},pluginProviderPersistence:payload(sid)}
      }
    };
    agents.set(agentId,agentRecord);
    put(agentFile(agentId),agentRecord);
    await atomicJson(registry('intents/'+sid+'.json'),{
      agentId,acpSessionId:sid,cwd:s.home,activateRequest:randomUUID(),
      directClosed:true,pendingOptions:defaults(),
      daemonEnv:{PASEO_AGENT_ID:agentId,PASEO_WORKSPACE_ID:projectWs,PASEO_AGENT_CWD:s.home}
    });
    await owner.tick(client,terminals,state,save);
    const binding=readJson(registry('managed/'+sid+'.json'));
    assert.equal(binding.state,'stopped');
    assert.equal(binding.terminalId,undefined);
    assert.equal(binding.runId,undefined);
    return {agentId,sid,binding,agentRecord};
  }

  async function seedCloseTimeout({agentId,sid,pid=20301}){
    const session=await startSession({agentId,sid});
    await hookEvent(session.binding,'SessionEnd',session.claudeSessionId,session.transcriptPath,{reason:'prompt_input_exit'});
    writeLaunchExit(session.binding,pid);
    const intentFile=registry('intents/'+sid+'.json');
    const intent=readJson(intentFile);
    delete intent.directMcp;
    await atomicJson(intentFile,intent);
    session.agentRecord.archivedAt=AT;
    put(agentFile(session.agentId),session.agentRecord);
    killTerminalBehavior=()=>({error:'SIMULATED_KILL_FAILURE '+BODY_MARKER});
    try{
      await owner.tick(client,terminals,state,save);
      if(owner.stops.has(session.sid))await owner.stops.get(session.sid);
      const lockFile=registry('terminal-writes/recovery-'+session.sid+'.lock');
      for(let i=0;i<50&&fs.existsSync(lockFile);i++)await new Promise(r=>setTimeout(r,20));
    }finally{
      killTerminalBehavior=null;
    }
    const binding=readJson(registry('managed/'+sid+'.json'));
    assert.equal(binding.state,'close-timeout');
    session.binding=binding;
    return session;
  }

  async function seedDeliveryQueue(session,{mode,replay=false,body=BODY_MARKER}){
    const {terminalId,runId}=session.binding;
    const now=mode==='verifying-expired'?()=>Date.now()-60000:Date.now;
    const verifyMs=mode==='verifying-expired'?1000:60000;
    const q=new DeliveryQueue({
      directory:s.registry,terminalId,runId,managed:true,
      retainCount:replay?0:500,now,verifyMs,
      pause:async()=>{},
      inspect:async()=>({ready:true,present:true,sessionId:session.claudeSessionId,transcriptPath:session.transcriptPath,awaitingTranscript:true}),
      write:async()=>({}),
      emit(){}
    });
    const [entry]=q.enqueue({messageId:'msg-'+mode,prompt:[{type:'text',text:body}]},'turn');
    if(['delivered','expired','cancelled','unverified'].includes(mode)){
      q.settle(entry,mode,mode==='cancelled'?'对话已归档':body);
      await q.close();
    }else if(mode==='queued'){
      await q.close();
    }else if(mode==='verifying-active'||mode==='verifying-expired'){
      q.paused=false;
      await q.step().finally(()=>q.close());
    }
    return q;
  }

  function planDirect(){
    return rollbackProjectionIO(s,{noLinks,read:readBytes,write(){throw Error('unexpected write');}}).plan();
  }

  function currentProcessIdentity(pid=process.pid){
    const identity=directProcessIdentity(pid);
    assert.ok(identity);
    return {pid,createdAt:identity.createdAt};
  }

  return {
    s,agentsRoot,projectWs,backgroundWs,owner,state,save,registry,agentFile,ledgerFile,
    hookEvent,writeLaunchExit,startStartingSession,promoteToRunning,startSession,stopRunningSession,
    seedStartFailed,seedRecoveryMissing,seedDirectClosedWithoutRun,seedCloseTimeout,seedDeliveryQueue,
    planDirect,currentProcessIdentity,
    getTerminals:()=>terminals,
    setTerminals:next=>{terminals=next;}
  };
}

export function createTemplatePool(){
  const cleanups=[];
  const cache=new Map();
  const rootContext={after:fn=>cleanups.push(fn)};

  async function getTemplate(key,builder){
    if(!cache.has(key)){
      const h=createPf1Harness(rootContext);
      const meta=await builder(h);
      cache.set(key,{h,meta});
    }
    return cache.get(key);
  }

  function cloneFrom(t,tpl){
    const s=fixture(t);
    const agentsRoot=path.join(s.home,'.paseo','agents');
    fs.rmSync(s.registry,{recursive:true,force:true});
    fs.cpSync(tpl.h.s.registry,s.registry,{recursive:true});
    fs.cpSync(tpl.h.agentsRoot,agentsRoot,{recursive:true});
    const registry=name=>path.join(s.registry,name);
    const agentFile=id=>path.join(agentsRoot,'project',id+'.json');
    const ledgerFile=registry('bindings.json');
    const state=readJson(ledgerFile);
    const save=()=>atomicJson(ledgerFile,state);
    return {
      s,agentsRoot,projectWs:tpl.h.projectWs,backgroundWs:tpl.h.backgroundWs,
      state,save,registry,agentFile,ledgerFile,
      meta:structuredClone(tpl.meta),
      writeLaunchExit:(binding,pid,{code=0,createdAt='134123456789000000',exitedAt=AT,skipExit=false}={})=>{
        put(registry('launch/'+binding.runId+'.started.json'),{
          runId:binding.runId,agentId:binding.agentId,terminalId:binding.terminalId,pid,createdAt
        });
        if(!skipExit){
          put(registry('launch/'+binding.runId+'.exit.json'),{
            runId:binding.runId,agentId:binding.agentId,pid,code,exitedAt
          });
        }
      },
      planDirect:()=>rollbackProjectionIO(s,{noLinks,read:readBytes,write(){throw Error('unexpected write');}}).plan(),
      currentProcessIdentity:(pid=process.pid)=>{
        const identity=directProcessIdentity(pid);
        assert.ok(identity);
        return {pid,createdAt:identity.createdAt};
      }
    };
  }

  async function dispose(){
    while(cleanups.length){
      const fn=cleanups.pop();
      await fn();
    }
    cache.clear();
  }

  return {getTemplate,cloneFrom,dispose,ownRoot};
}

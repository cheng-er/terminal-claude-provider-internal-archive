import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {EventEmitter,once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {tree} from './engine.mjs';
import {sha} from './platform.mjs';
import {ownRoot} from './test-support.mjs';
import {onlineProductChanges} from './rollback-product-paths.mjs';
import {cleanupAttachments} from '../stage/terminal-chat/attachment-retention.mjs';
import {saveImages} from '../stage/terminal-chat/attachments.mjs';
import {DeliveryQueue} from '../stage/terminal-chat/delivery.mjs';
import {HookInteractions} from '../stage/terminal-chat/hook-interactions.mjs';
import {register} from '../stage/terminal-chat/hook/register.mjs';
import {notifyPermission} from '../stage/terminal-chat/hook/notify.mjs';
import {cleanupInteractions,InteractionBridge} from '../stage/terminal-chat/interactions.mjs';
import {LocalOutputChoices} from '../stage/terminal-chat/local-command.mjs';
import {createLogger,processLogFile} from '../stage/terminal-chat/logging.mjs';
import {ManagedBridge} from '../stage/terminal-chat/managed-bridge.mjs';
import {defaults} from '../stage/terminal-chat/managed-contract.mjs';
import {ManagedOwner} from '../stage/terminal-chat/managed-owner.mjs';
import {NativeCommands} from '../stage/terminal-chat/native-commands.mjs';
import {createMcpContext} from '../stage/terminal-chat/native-mcp-context.mjs';
import {recordMcpObservation} from '../stage/terminal-chat/native-mcp-observation.mjs';
import {withNativeAdmissionRecord} from '../stage/terminal-chat/native-run-guard.mjs';
import {issueMcpOpen,recoveryLease} from '../stage/terminal-chat/recovery-access.mjs';
import {writeRegistration} from '../stage/terminal-chat/registration.mjs';
import {appendStream,Streaming,streamMaxBytes} from '../stage/terminal-chat/streaming.mjs';
import {beginArchive} from '../stage/terminal-chat/terminal-lease.mjs';
import {TitleSync} from '../stage/terminal-chat/title-sync.mjs';

const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8'));
function registry(t){
  const directory=ownRoot(t),source=path.resolve(import.meta.dirname,'../stage/terminal-chat');
  const spec={registry:directory,source,install:source,nodePath:process.execPath};
  const terminalId=randomUUID(),runId=randomUUID(),sessionId=randomUUID(),agentId=randomUUID(),sid='terminal-'+randomUUID();
  const reg={v:1,terminalId,runId,sessionId,workspaceId:'wks_fixture',managedAgentId:agentId,managedSessionId:sid,transcriptPath:path.join(directory,'transcript.jsonl')};
  const binding={v:1,terminalId,runId,agentId,acpSessionId:sid,epoch:1,state:'running'};
  const resolve=name=>path.join(directory,name),read=name=>fs.readFileSync(resolve(name));
  const accepted=(...names)=>{
    const files=tree(directory);
    for(const name of names){
      assert.ok(files[name],'Product writer did not create '+name);
      assert.equal(onlineProductChanges(spec,{},files,()=>null,read)(name,null,files[name]),true,name);
      assert.equal(onlineProductChanges(spec,files,{},read,()=>null)(name,files[name],null),true,'removed '+name);
    }
  };
  const single=dir=>{
    const names=fs.readdirSync(resolve(dir)).filter(name=>!name.endsWith('.tmp'));
    assert.equal(names.length,1,dir);return dir+'/'+names[0];
  };
  const rejected=(name,mutate)=>{
    const files=tree(directory),bad=Buffer.from(JSON.stringify(mutate(readJson(resolve(name)))));
    const next={...files,[name]:sha(bad)};
    assert.equal(onlineProductChanges(spec,files,next,read,key=>key===name?bad:read(key))(name,files[name],next[name]),false,name);
  };
  return {directory,spec,terminalId,runId,agentId,sid,reg,binding,resolve,accepted,single,rejected};
}

test('B2 accepts registration, notification, stream, mapping and terminal archive writers',async t=>{
  const {directory,reg,terminalId,runId,accepted,single}=registry(t);
  await writeRegistration(directory,reg);
  assert.equal(await notifyPermission({hook_event_name:'Notification',notification_type:'permission_prompt',session_id:reg.sessionId},{directory,terminalId}),true);
  const entry={terminalId,runId,session_id:reg.sessionId,receivedAt:Date.now(),hook_event_name:'UserPromptSubmit'};
  await appendStream(directory,terminalId,undefined,entry);
  await appendStream(directory,terminalId,runId,{...entry,payload:'x'.repeat(streamMaxBytes)});
  await appendStream(directory,terminalId,runId,entry);
  new Streaming({directory,terminalId,runId,emit(){}}).save();
  beginArchive(directory,terminalId,runId);
  accepted(terminalId+'.json','runs/'+runId+'.json',single('notifications/'+runId),
    'streams/'+terminalId+'.ndjson','streams/'+terminalId+'.'+runId+'.ndjson','streams/'+terminalId+'.'+runId+'.ndjson.1','streams/mapping-'+runId+'.json',
    'terminal-writes/'+terminalId+'.archive');
});

async function waitFor(check,message){
  for(let tries=0;tries<500;tries++){if(check())return;await delay(10);}
  assert.fail(message);
}

test('B2 accepts permission mailboxes, answers, owners and attributable corrupt copies',async t=>{
  const {directory,reg,terminalId,runId,sid,accepted,single,rejected,resolve}=registry(t);
  await writeRegistration(directory,reg);
  const hooks=new HookInteractions({directory,recover:false,hookTimeoutSeconds:90,pollMs:60_000});
  const event={hook_event_name:'PermissionRequest',tool_name:'Read',tool_input:{},session_id:reg.sessionId};
  const response=Object.assign(new EventEmitter(),{destroyed:true}),pending=hooks.handle(null,response,event,reg,Date.now());
  const mailboxDir='interactions/'+runId;
  const bridge=new InteractionBridge({directory,terminalId,runId,sessionId:sid,emit(){},
    requestPermission:async()=>({outcome:{outcome:'cancelled'}})});
  let mailbox;
  try{
    await waitFor(()=>fs.existsSync(resolve(mailboxDir))&&fs.readdirSync(resolve(mailboxDir)).some(name=>name.endsWith('.json')),'No product mailbox');
    mailbox=single(mailboxDir);
    const answer=mailbox.replace(/\.json$/,'.answer');
    await bridge.poll();
    await waitFor(()=>fs.existsSync(resolve(answer)),'No product answer');
    accepted(mailbox,answer,single('interaction-owners'));
    for(const name of [mailbox,answer])rejected(name,row=>({...row,context:{...row.context,runEpoch:'other-run',runId}}));
  }finally{bridge.close();hooks.close();await pending;}
  const damaged=fs.readFileSync(resolve(mailbox),'utf8'),state=readJson(resolve(mailbox)).state;
  assert.ok(['cancelled','answered','expired'].includes(state),state);
  fs.writeFileSync(resolve(mailbox),damaged.replace('"state":"'+state+'"','"state":"damaged"'));
  cleanupInteractions(directory,runId);
  const evidence=single('interaction-corrupt/'+runId);
  accepted(evidence);
  rejected(evidence,row=>({...row,context:{...row.context,runEpoch:'other-run',runId}}));
});

test('B2 accepts managed, intent, recovery and native MCP writers',async t=>{
  const {directory,sid,agentId,runId,binding,resolve,accepted,single}=registry(t);
  const owner=new ManagedOwner({directory,runtime:{},log(){}});
  const bridge=new ManagedBridge({directory,log(){}});
  const intent={acpSessionId:sid,agentId,cwd:directory,pendingOptions:{mode:'default'}};
  bridge.sid=sid;
  await owner.persist(resolve('managed/'+sid+'.json'),binding);
  await bridge.writeIntent(intent);
  accepted('managed/'+sid+'.json','intents/'+sid+'.json','recovery-access/'+sid+'.json');
  await owner.deactivate(intent);
  const context=createMcpContext({directory,url:'ws://127.0.0.1:28470/ws',bootToken:randomUUID(),processCreated:'fixture'});
  const nonce=await context.connecting();await context.connected(nonce);
  await recoveryLease(directory,sid,lease=>issueMcpOpen(directory,sid,{agentId,lifecycleGeneration:'fixture',context:context.snapshot(),lease}));
  const identity={agentId,runId,epoch:binding.epoch};
  await withNativeAdmissionRecord({directory,sessionId:sid,identity,assertCurrent(){}},async()=>({kind:'not-started'}));
  recordMcpObservation(directory,{...identity,sessionId:sid,requestRef:randomUUID(),rpcMethod:'tools/list',handshake:true});
  accepted('intents-done/'+sid+'.json','recovery-access/'+sid+'.json','native-mcp-context.json',
    single('native-send-receipts/'+sid),single('native-mcp-observations/'+sid));
});

test('B2 accepts delivery queue, replay and transfer writers',async t=>{
  const {directory,terminalId,runId,reg,accepted,resolve}=registry(t);
  const target={terminalId:randomUUID(),runId:randomUUID()};
  await writeRegistration(directory,reg);
  await writeRegistration(directory,{...reg,...target});
  const queue=new DeliveryQueue({directory,terminalId,runId,inspect:async()=>({ready:false}),write(){assert.fail('offline fixture');},emit(){},retainCount:0});
  queue.paused=true;
  try{
    const [entry]=queue.enqueue({messageId:randomUUID(),prompt:[{type:'text',text:'fixture'}]},randomUUID());
    queue.settle(entry,'cancelled');
  }finally{await queue.close();}
  accepted('delivery/'+runId+'.json','delivery-replay/'+runId+'.json');
  for(const dir of ['delivery','delivery-replay']){
    const row=readJson(resolve(dir+'/'+runId+'.json'));
    if(dir==='delivery')Object.assign(row,target);
    await fs.promises.writeFile(resolve(dir+'/'+target.runId+'.json'),JSON.stringify(row));
  }
  fs.mkdirSync(resolve('delivery-transfers'));
  fs.writeFileSync(resolve('delivery-transfers/'+runId+'.json'),JSON.stringify({source:{terminalId,runId},target,preserveMessageIds:true}));
  accepted('delivery/'+target.runId+'.json','delivery-replay/'+target.runId+'.json','delivery-transfers/'+runId+'.json');
});

test('B2 accepts attachment, retention, command and title writers',async t=>{
  const {directory,agentId,sid,binding,resolve,accepted,single}=registry(t);
  const owner=new ManagedOwner({directory,runtime:{},log(){}});
  await owner.persist(resolve('managed/'+sid+'.json'),binding);
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+V660AAAAASUVORK5CYII=';
  const blocks=[['png',png],['jpeg','/9j/'],['gif',Buffer.from('GIF89a').toString('base64')],
    ['webp',Buffer.from('RIFF0000WEBPVP8 ').toString('base64')]]
    .map(([mime,data])=>({type:'image',mimeType:'image/'+mime,data}));
  const saved=await saveImages({agentId,messageKey:'fixture-message',blocks},{root:resolve('attachments')});
  assert.equal(saved.paths.length,blocks.length);
  await cleanupAttachments(directory,{records:[binding]});
  new LocalOutputChoices({directory}).choose({id:'fixture:1',format:'plain',text:'fixture'});
  const commands=new NativeCommands({directory,fetch:async()=>[{name:'help',description:'Help'}]});
  try{assert.ok(await commands.refresh(directory));}finally{await commands.close();}
  await new TitleSync({directory,agentId}).apply({fetchAgent:async()=>({agent:{title:null}}),updateAgent:async()=>{}},'Fixture');
  accepted(...fs.readdirSync(resolve('attachments/'+agentId)).map(name=>'attachments/'+agentId+'/'+name),
    'attachment-retention.json',single('local-command-output'),single('command-cache'),'titles/'+agentId+'.json');
});

test('B2 accepts coordinator, register and bridge logs including rotation and unbound bridge',async t=>{
  const {directory,reg,binding,sid,terminalId,agentId,resolve,accepted}=registry(t);
  await writeRegistration(directory,reg);
  await new ManagedOwner({directory,runtime:{},log(){}}).persist(resolve('managed/'+sid+'.json'),binding);
  for(const [role,identity] of [['coordinator',undefined],['register',terminalId],['bridge',agentId],['bridge',undefined]]){
    const file=processLogFile(directory,role,identity),logger=createLogger(file,{maxBytes:600});
    for(let index=0;index<10;index++){
      logger('process',{terminalId:role==='bridge'&&!identity?null:terminalId});await logger.flush();
    }
    accepted(path.basename(file),path.basename(file)+'.1');
  }
});

test('B2 accepts managed workspace, launch job, staged registration and launcher outputs',async t=>{
  const {directory,spec,reg,agentId,sid,terminalId,binding,resolve,accepted,rejected}=registry(t);
  const workspaceId='wks_fixture',terminalWorkspaceId='wks_isolated';
  const runtime={claudePath:process.execPath,paseoCli:{program:process.execPath},hiddenTerminal:true,
    url:'ws://127.0.0.1:9/ws',hookPort:28468};
  const owner=new ManagedOwner({directory,runtime,log(){}}), bridge=new ManagedBridge({directory,log(){}});
  bridge.sid=sid;
  const pendingOptions=defaults();
  await bridge.writeIntent({acpSessionId:sid,agentId,cwd:directory,pendingOptions,daemonEnv:{
    PASEO_AGENT_ID:agentId,PASEO_WORKSPACE_ID:workspaceId,PASEO_AGENT_CWD:directory}});
  const session={...binding,workspaceId,cwd:directory,pendingOptions};
  const file=resolve('managed/'+sid+'.json');
  await owner.start({
    createWorkspace:async()=>({workspace:{id:terminalWorkspaceId}}),
    createTerminal:async()=>({terminal:{id:terminalId}}),
    renameTerminal:async()=>({})
  },session,file);
  const {runId}=session;
  const staged=await register(JSON.stringify({hook_event_name:'SessionStart',source:'startup',
    session_id:reg.sessionId,transcript_path:reg.transcriptPath,cwd:directory}),{
    PASEO_TERMINAL_ID:terminalId,PASEO_WORKSPACE_ID:terminalWorkspaceId,TERMINAL_MIRROR_REGISTRY:directory,
    TERMINAL_CHAT_MANAGED_SESSION:sid,TERMINAL_CHAT_MANAGED_AGENT:agentId,TERMINAL_CHAT_MANAGED_RUN:runId,
    TERMINAL_CHAT_MANAGED_FRESH:'1',TERMINAL_CHAT_LAUNCH_CWD:directory
  });
  assert.equal(staged.staged,true);
  const job='launch/'+runId+'.json',bin='launch/'+runId+'.bin/';
  const launch=spawnSync(process.execPath,[path.join(spec.install,'managed-launcher.mjs'),resolve(job)],{
    cwd:directory,env:{...process.env,NODE_OPTIONS:'',HOME:directory,USERPROFILE:directory,
      PASEO_WORKSPACE_ID:terminalWorkspaceId,PASEO_TERMINAL_ID:terminalId},
    encoding:'utf8',windowsHide:true,timeout:30_000
  });
  assert.equal(launch.error,undefined);
  assert.match(launch.stderr,/bad option: --add-dir/);
  assert.equal(launch.status,9,launch.stdout+launch.stderr);
  accepted('managed-workspace.json',job,'launch/'+runId+'.'+terminalId+'.start-registration.json',
    'launch/'+runId+'.exit.json','launch/'+runId+'.settings.json',
    ...['paseo-command.json','paseo-runner.mjs','paseo-hidden-hook.cmd','paseo.cmd'].map(name=>bin+name));
  const settings='launch/'+runId+'.settings.json';
  const originalSpec={...spec,source:path.join(directory,'candidate-source'),install:path.join(directory,'install')};
  const generator=path.join(originalSpec.install,'hook-settings.mjs');
  fs.mkdirSync(originalSpec.install);
  fs.copyFileSync(path.join(spec.install,'hook-settings.mjs'),generator);
  const {hookSettings}=await import(pathToFileURL(generator).href);
  const {hookPort,runtimeFile}=readJson(resolve(job));
  const installedSettings=Buffer.from(JSON.stringify(hookSettings({port:hookPort,runtimeFile,node:process.execPath})));
  const files={...tree(directory),[settings]:sha(installedSettings)};
  const fromSavedTool=onlineProductChanges(originalSpec,{},files,()=>null,name=>name===settings?installedSettings:fs.readFileSync(resolve(name)));
  assert.equal(fromSavedTool(settings,null,files[settings]),true,'saved tool must recognize installed hook settings');
  rejected(job,row=>({...row,runId:randomUUID()}));
});

test('B2 accepts takeover journal, gate, effect receipt and stop handoff writers',async t=>{
  const {directory,sid,agentId,runId,binding,resolve,accepted,single}=registry(t);
  const owner=new ManagedOwner({directory,runtime:{},log(){}});
  const source={...binding},operation=randomUUID(),operationId=operation+':pause';
  for(const [dir,name,row] of [
    ['takeover',sid,{v:1,key:sid,epoch:1,revision:1,source,operation,state:'preparing'}],
    ['takeover-run-gates',runId,{key:sid,operation,epoch:1}],
    ['takeover-effects',sha(operationId),{v:1,operationId,key:sid,kind:'pause',arg:{source},status:'applied',value:null}]
  ]){
    fs.mkdirSync(resolve(dir),{recursive:true});
    fs.writeFileSync(resolve(dir+'/'+name+'.json'),JSON.stringify(row));
  }
  const intent={acpSessionId:sid,agentId,cwd:directory,pendingOptions:defaults()};
  const bridge=new ManagedBridge({directory,log(){}});
  bridge.sid=sid;
  await bridge.writeIntent(intent);
  const file=resolve('managed/'+sid+'.json');
  await owner.persist(file,binding);
  await recoveryLease(directory,sid,async lease=>{
    owner.scheduleStop({},binding,[],{bindings:{}},async()=>{},intent,file,true,{lease});
    await owner.stopJobs.get(sid).handoff('fixture: coordinator stopping',true);
  });
  accepted('takeover/'+sid+'.json','takeover-run-gates/'+runId+'.json',single('takeover-effects'),
    'terminal-writes/stop-'+sid+'.json');
});

test('B2 accepts coordinator native MCP status writer',async t=>{
  const {directory,spec,resolve,accepted}=registry(t);
  const server=createServer({pauseOnConnect:true},socket=>socket.destroy());
  await new Promise((done,fail)=>server.listen(0,'127.0.0.1',done).once('error',fail));
  t.after(()=>new Promise(done=>server.close(done)));
  const runtime=resolve('runtime.json'),port=server.address().port;
  fs.writeFileSync(runtime,JSON.stringify({nativeMcpPrivateRoot:resolve('unused-private')}));
  const child=spawn(process.execPath,[path.join(spec.install,'coordinator.mjs'),'--registry',directory,
    '--url','ws://127.0.0.1:'+port+'/ws','--once'],{
    cwd:directory,env:{...process.env,NODE_OPTIONS:'',HOME:directory,USERPROFILE:directory,TERMINAL_CHAT_RUNTIME:runtime},
    windowsHide:true,timeout:30_000,stdio:['ignore','pipe','pipe']
  });
  const output=[];
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>output.push(chunk));
  const [code,signal]=await once(child,'close');
  assert.equal(code,0,signal+' '+Buffer.concat(output).toString('utf8'));
  accepted('native-mcp-status.json');
});

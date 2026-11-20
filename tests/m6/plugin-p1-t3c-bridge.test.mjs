import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';

const base=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/t3c1/fixtures'));
const request='_terminal_chat/permission_requested';
const withdrawn='_terminal_chat/permission_resolved';

async function waitFor(check,label) {
  const end=Date.now()+12000;
  while(Date.now()<end){const result=check();if(result)return result;await delay(25);}
  assert.fail(label);
}

test('bridge rejects cross-run and cross-request replies and withdraws each stale card without the old callback', {timeout:35000}, async t => {
  fs.mkdirSync(base,{recursive:true});
  const root=fs.mkdtempSync(path.join(base,'approval-bridge-'));
  const sid='terminal-fixture',agentId='fixture-agent',claudeSessionId=randomUUID(),transcriptPath=path.join(root,'transcript.jsonl');
  const runtime=path.join(root,'runtime.json'), config=path.join(root,'config.json'), dist=path.join(root,'sdk');
  const trace=path.join(root,'sdk-trace'), managed=path.join(root,'managed',sid+'.json');
  const transcript={type:'assistant',uuid:randomUUID(),sessionId:claudeSessionId,timestamp:new Date().toISOString(),
    message:{role:'assistant',id:'fixture',content:[{type:'text',text:'Synthetic history'}]}};
  fs.writeFileSync(transcriptPath,JSON.stringify(transcript)+'\n');
  const effectiveOptions=defaults();
  const binding=runId=>({v:1,acpSessionId:sid,agentId,runId,epoch:1,cwd:root,transcriptPath,claudeSessionId,
    terminalId:runId,workspaceId:'project',terminalWorkspaceId:'background',state:'running',effectiveOptions,pendingOptions:effectiveOptions});
  async function writeRun(runId) {
    const reg={v:1,managedSessionId:sid,managedAgentId:agentId,terminalId:runId,runId,sessionId:claudeSessionId,cwd:root,
      workspaceId:'background',startId:'start-'+runId,transcriptPath,sessions:[{sessionId:claudeSessionId,transcriptPath}]};
    await atomicJson(path.join(root,runId+'.json'),reg);
    await atomicJson(path.join(root,'runs',runId+'.json'),reg);
    await atomicJson(managed,binding(runId));
  }
  const row=(id,runId)=>({id,state:'pending',questionIndex:0,context:{sessionId:sid,terminalId:runId,runEpoch:runId,claudeSessionId},
    params:{sessionId:sid,toolCall:{toolCallId:'tool-'+id,title:'Fixture'},options:[{optionId:'allow',name:'Allow',kind:'allow_once'}]}});
  const interaction=(runId,id,suffix='.json')=>path.join(root,'interactions',runId,id+suffix);
  await writeRun('run-a');
  await atomicJson(path.join(root,'intents',sid+'.json'),{acpSessionId:sid,agentId,pendingOptions:effectiveOptions});
  await atomicJson(runtime,{managedEnabled:true,hiddenTerminal:true,url:'ws://127.0.0.1:9/ws',registry:root,claudePath:process.execPath});
  await atomicJson(config,{});
  await atomicJson(path.join(root,'coordinator.lock'),{pid:process.pid,token:randomUUID(),startedAt:new Date().toISOString()});
  await atomicJson(path.join(root,'agent.json'),{id:agentId,provider:'terminal-claude',title:'Fixture',cwd:root,workspaceId:'project',
    status:'idle',persistence:{sessionId:sid},pendingPermissions:[{id:'legacy-b',
      metadata:{rawRequest:{_meta:{'terminal-chat/request-id':'b'},toolCall:{toolCallId:'tool-b'}}}}]});
  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(dist,'package.json'),'{"type":"module"}');
  fs.writeFileSync(path.join(dist,'index.js'),'export const createPaseoApi=()=>({agents:{subscribe:()=>()=>{},list:async()=>[]},dispose:async()=>{}});');
  fs.writeFileSync(path.join(dist,'daemon-client.js'),`
    import fs from 'node:fs'; import path from 'node:path';
    const root=process.env.APPROVAL_FIXTURE;
    const record=event=>fs.appendFileSync(path.join(root,'sdk-trace'),event+'\\n');
    export class DaemonClient{
      constructor(options){this.clientId=options.clientId;}
      async connect(){record('connect');}
      async close(){}
      getLastServerInfoMessage(){return {version:'0.16.0-beta.2'};}
      async fetchAgent(){return this.clientId==='managed-start-check'?{}:{agent:JSON.parse(fs.readFileSync(path.join(root,'agent.json'),'utf8'))};}
      async fetchAgentTimeline(){return {entries:[],hasOlder:false,hasNewer:false};}
      async listTerminals(){return {terminals:[{id:'run-a',workspaceId:'background'},{id:'run-b',workspaceId:'background'}]};}
      async captureTerminal(){return {lines:['─'.repeat(60),'❯ ','─'.repeat(60),'']};}
      async updateAgent(){}
      async respondToPermissionAndWait(){record('private-permission');}
    }`);

  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(PASEO_|TERMINAL_CHAT_|NODE_TEST_|NODE_CHANNEL_|CLAUDE_)/i.test(key)));
  Object.assign(env,{NODE_OPTIONS:'',HOME:root,USERPROFILE:root,APPROVAL_FIXTURE:root,TERMINAL_CHAT_SDK_DIST:dist,
    TERMINAL_CHAT_RUNTIME:runtime,TERMINAL_CHAT_REGISTRY:root,TERMINAL_CHAT_DAEMON_URL:'ws://127.0.0.1:9/ws',
    TERMINAL_CHAT_LOG_DIR:root,PASEO_AGENT_ID:agentId,TERMINAL_CHAT_PASEO_CONFIG:config,TERMINAL_CHAT_NO_WATCH:'1'});
  const child=spawn(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs')],{
    env,windowsHide:true,stdio:['pipe','pipe','pipe'],
  });
  const exit=once(child,'close'),messages=[];
  readline.createInterface({input:child.stdout}).on('line',line=>messages.push(JSON.parse(line)));
  child.stderr.resume();
  t.after(async()=>{
    child.stdin.end();
    const timer=setTimeout(()=>child.kill(),5000);
    try {await exit;} finally {clearTimeout(timer);}
    assert.equal(path.dirname(root),base);
    fs.rmSync(root,{recursive:true,force:true});
  });
  const send=row=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...row})+'\n');
  send({id:1,method:'session/load',params:{sessionId:sid,cwd:root}});
  await waitFor(()=>messages.find(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId==='run-a'),'initial binding missing');
  for(const id of ['a','b','c','d'])await atomicJson(interaction('run-a',id),row(id,'run-a'));
  await waitFor(()=>messages.filter(m=>m.method===request).length===4,'cards missing');
  const answer={sessionId:sid,runId:'run-a',requestId:'a',questionIndex:0,result:{outcome:{outcome:'selected',optionId:'allow'}}};
  for(const changed of [{runId:'run-b'},{requestId:'absent'}]){
    send({method:'_terminal_chat/permission_reply',params:{...answer,...changed}});
  }
  send({id:2,method:'initialize',params:{}});
  await waitFor(()=>messages.find(m=>m.id===2),'bridge did not process wrong-ID replies');
  await delay(150);
  assert.equal(fs.existsSync(interaction('run-a','a','.answer')),false);
  assert.equal(fs.existsSync(interaction('run-a','absent','.answer')),false);
  send({method:'_terminal_chat/permission_reply',params:answer});
  const file=interaction('run-a','a','.answer');
  await waitFor(()=>fs.existsSync(file),'correct reply was not written to the original mailbox');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).response,answer.result);

  await atomicJson(interaction('run-a','b'),{...row('b','run-a'),state:'cancelled',invalidated:true,httpFinished:true,
    completion:{update:{sessionUpdate:'tool_call_update',toolCallId:'tool-b',status:'completed'}}});
  await waitFor(()=>messages.some(m=>m.method===withdrawn&&m.params.requestId==='b'),'mailbox invalidation did not withdraw');
  await writeRun('run-b');
  await waitFor(()=>messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId==='run-b'),'rebind missing');
  assert.deepEqual(messages.filter(m=>m.method===withdrawn).map(m=>m.params.requestId).sort(),['b','c','d']);
  const calls=fs.readFileSync(trace,'utf8').trim().split('\n');
  assert.ok(calls.includes('connect'),'the SDK spy was installed');
  assert.equal(calls.filter(call=>call==='private-permission').length,0);
});

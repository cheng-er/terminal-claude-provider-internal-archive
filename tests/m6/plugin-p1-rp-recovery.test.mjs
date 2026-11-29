import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {directServers} from './project-run-fixture.mjs';
import {directFlag} from '../../stage/terminal-chat/direct-mcp.mjs';
import {missingRecoveryNotice} from '../../stage/terminal-chat/recovery-access.mjs';

const stage=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const bridgePath=path.join(stage,'bridge.mjs');
const roots=[];
test.after(()=>{for(const root of roots)fs.rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value));fs.renameSync(temp,file);};
const waitFor=async(fn,label,ms=10000)=>{const end=Date.now()+ms;for(;;){const value=await fn();if(value)return value;if(Date.now()>=end)throw Error('timed out: '+label);await delay(25);}};
const noticeOf=message=>message.method==='_terminal_chat/notice'?message.params:null;

function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'m6-rp-a-'));
 roots.push(root);
 const dist=path.join(root,'sdk');
 fs.mkdirSync(dist);
 fs.writeFileSync(path.join(dist,'package.json'),'{"type":"module"}');
 fs.writeFileSync(path.join(dist,'index.js'),'export const createPaseoApi=()=>({agents:{subscribe:()=>()=>{},list:async()=>[]},dispose:async()=>{}});');
 fs.writeFileSync(path.join(dist,'daemon-client.js'),`export class DaemonClient{
  constructor(options){this.clientId=options?.clientId;}
  async connect(){}
  async close(){}
  getLastServerInfoMessage(){return {version:'0.16.0-beta.2'};}
  async fetchAgent(){return {agent:{id:process.env.PASEO_AGENT_ID,status:'idle'}};}
  async fetchAgentTimeline(){return {entries:[],hasOlder:false,hasNewer:false};}
  async listTerminals(){return {terminals:[]};}
  async captureTerminal(){return {lines:['❯ ']};}
  async sendTerminalInput(){}
  async updateAgent(){}
  async respondToPermissionAndWait(){}
 }`);
 const runtimeFile=path.join(root,'runtime.json');
 put(runtimeFile,{managedEnabled:true,url:'ws://127.0.0.1:31741/ws',claudePath:process.execPath,paseoCli:{program:process.execPath,args:[]}});
 fs.writeFileSync(path.join(root,'config.json'),'{}');
 const agentId='rp-agent-'+randomUUID(),sid='terminal-'+randomUUID();
 return {root,dist,runtimeFile,agentId,sid};
}

function launch(t,f){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(PASEO_|TERMINAL_CHAT_|NODE_TEST_|NODE_CHANNEL_|CLAUDE_)/i.test(key)));
 Object.assign(env,{NODE_OPTIONS:'',HOME:f.root,USERPROFILE:f.root,TERMINAL_CHAT_SDK_DIST:f.dist,TERMINAL_CHAT_RUNTIME:f.runtimeFile,
  TERMINAL_CHAT_REGISTRY:f.root,TERMINAL_CHAT_DAEMON_URL:'ws://127.0.0.1:31741/ws',TERMINAL_CHAT_LOG_DIR:f.root,PASEO_AGENT_ID:f.agentId,
  TERMINAL_CHAT_PASEO_CONFIG:path.join(f.root,'config.json'),TERMINAL_CHAT_NO_WATCH:'1'});
 const child=spawn(process.execPath,[bridgePath,directFlag],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
 const messages=[];let stderr='';let sequence=0;
 readline.createInterface({input:child.stdout}).on('line',line=>messages.push(JSON.parse(line)));
 child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
 t.after(async()=>{try{child.stdin.end();}catch{}const timer=setTimeout(()=>child.kill(),5000);try{await once(child,'close');}catch{}finally{clearTimeout(timer);}});
 const send=message=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
 const request=async(method,params={})=>{const id=++sequence;send({id,method,params});return waitFor(()=>messages.find(message=>message.id===id),method);};
 return {child,messages,stderr:()=>stderr,request};
}

async function load(engine,f){
 await engine.request('initialize',{});
 return engine.request('session/load',{sessionId:f.sid,cwd:f.root,mcpServers:directServers('ws://127.0.0.1:31741/ws',f.agentId)});
}

test('A1 unbound ordinary message keeps the missing recovery notice',{timeout:30000},async t=>{
 const f=fixture(),engine=launch(t,f);
 const opened=await load(engine,f);
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(message=>noticeOf(message)?.message==='缺少恢复信息，无法接回终端。请打开新对话。'),'load notice');
 const before=engine.messages.length;
 const reply=await engine.request('session/prompt',{sessionId:f.sid,prompt:[{type:'text',text:'hello'}]});
 assert.equal(reply.error?.code,-32001);
 assert.equal(reply.error?.data?.type,'PromptNotSent');
 assert.deepEqual(engine.messages.slice(before).map(noticeOf).filter(Boolean).map(n=>[n.level,n.message]),[['error','缺少恢复信息，消息未送出。请打开新对话。']]);
 assert.equal(fs.existsSync(path.join(f.root,'intents')),false);
});

test('A2 unbound /restart-terminal reports the aligned notice instead of an internal error',{timeout:30000},async t=>{
 const f=fixture(),engine=launch(t,f);
 const opened=await load(engine,f);
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(message=>noticeOf(message)?.message==='缺少恢复信息，无法接回终端。请打开新对话。'),'load notice');
 const before=engine.messages.length;
 const reply=await engine.request('session/prompt',{sessionId:f.sid,prompt:[{type:'text',text:'/restart-terminal'}]});
 assert.equal(reply.error?.code,-32001);
 assert.equal(reply.error?.data?.type,'PromptNotSent');
 assert.deepEqual(engine.messages.slice(before).map(noticeOf).filter(Boolean).map(n=>[n.level,n.message]),[['error','缺少恢复信息，无法重开终端。请打开新对话。']]);
 assert.equal(fs.existsSync(path.join(f.root,'intents')),false);
});

import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import assert from 'node:assert/strict';import {waitFor} from './m5-3f-bridge-harness.mjs';import {fakeSdkEnv} from '../support/fake-sdk.mjs';
export async function reload(t,h){
 h.child.stdin.end();await waitFor(()=>h.child.exitCode!==null,10000);
 const child=spawn(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,M5_3F_FIXTURE:h.dir,...fakeSdkEnv(h.dir+'/sdk'),TERMINAL_CHAT_RUNTIME:h.dir+'/runtime.json',TERMINAL_CHAT_REGISTRY:h.dir,TERMINAL_CHAT_DAEMON_URL:'ws://127.0.0.1:6960/ws',PASEO_AGENT_ID:h.agentId,TERMINAL_CHAT_PASEO_CONFIG:h.dir+'/config.json',TERMINAL_CHAT_NO_WATCH:'1'}});
 const messages=[];let buffer='',stderr='';child.stdout.on('data',b=>{buffer+=b;let n;while((n=buffer.indexOf('\n'))>=0){messages.push(JSON.parse(buffer.slice(0,n)));buffer=buffer.slice(n+1);}});child.stderr.on('data',b=>stderr+=b);
 const send=m=>child.stdin.write(JSON.stringify(m)+'\n'),request=async(id,method,params={})=>{send({jsonrpc:'2.0',id,method,params});return waitFor(()=>messages.find(m=>m.id===id));};
 // Register cleanup before the fixture's directory cleanup by using after on
 // this test's returned promise rather than relying on hook ordering.
 const stop=async()=>{child.stdin.end();await waitFor(()=>child.exitCode!==null,10000);assert.equal(child.exitCode,0,stderr);};
 try{await request(1,'initialize');await request(2,'session/load',{sessionId:h.sid,cwd:h.dir});}catch(e){await stop();throw e;}
 return {...h,child,messages,send,request,stop};
}
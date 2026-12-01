import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';
export function readinessCase(t,source){
 const dir=fs.mkdtempSync(path.join(process.env.TEMP,'m5-6-rw4-ready-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(dir+'/package.json','{"type":"module"}');fs.writeFileSync(dir+'/index.js',`export const createPaseoApi=()=>({agents:{subscribe(){},list:async()=>[]},dispose:async()=>{}});`);
 fs.writeFileSync(dir+'/daemon-client.js',`import fs from 'node:fs';export class DaemonClient{async connect(){}async close(){}getLastServerInfoMessage(){return {version:'0.18.2',serverId:'fixture',permissions:['daemon.read'],protocolVersion:1};}async getDaemonStatus(){return {serverId:'fixture'};}async fetchAgentTimeline(){const url=new URL('./calls.json',import.meta.url),n=fs.existsSync(url)?JSON.parse(fs.readFileSync(url))+1:1;fs.writeFileSync(url,JSON.stringify(n));const snapshots=JSON.parse(fs.readFileSync(new URL('./snapshots.json',import.meta.url)));return {entries:snapshots[Math.min(n-1,snapshots.length-1)],hasOlder:false,hasNewer:false};}}`);
 fs.writeFileSync(dir+'/worker.mjs',`import assert from 'node:assert/strict';import fs from 'node:fs';import {pathToFileURL} from 'node:url';
 const {ReadinessBarrier,incompleteNotice}=await import(pathToFileURL(process.env.M5_SUT+'/readiness.mjs'));
 const chunk=(messageId,text,sessionUpdate='agent_message_chunk')=>({sessionUpdate,messageId,content:{type:'text',text}});
 const item=u=>u.toolCallId?{type:'tool_call',callId:u.toolCallId,status:u.status==='failed'?'failed':'completed',...(u.rawOutput?.message?{error:{message:u.rawOutput.message}}:{})}:{type:u.sessionUpdate==='agent_thought_chunk'?'reasoning':u.sessionUpdate==='user_message_chunk'?'user_message':'assistant_message',...(u.sessionUpdate==='agent_thought_chunk'?{}:{messageId:u.messageId}),text:u.content.text};
 let seq=0;const now=Date.now(),env=(u,old=false)=>({provider:'terminal-claude',item:item(u),timestamp:new Date(now+(old?-3600000:1000)).toISOString(),seqStart:++seq,seqEnd:seq,sourceSeqRanges:[],collapsed:[]});
 const out=[],logs=[],b=new ReadinessBarrier({agentId:'a',url:'ws://127.0.0.1:6960/ws',emit:u=>out.push(u),log:(...x)=>logs.push(x),timeoutMs:700,reconcileDelayMs:1});await b.prepare();
 const snapshots=x=>fs.writeFileSync(new URL('./snapshots.json',import.meta.url),JSON.stringify(x)),fetches=()=>JSON.parse(fs.readFileSync(new URL('./calls.json',import.meta.url)));
 ${source}
 await b.close();console.log(JSON.stringify({fetches:fetches(),logs,emitted:out}));`);
 const r=spawnSync(process.execPath,[dir+'/worker.mjs'],{env:{...process.env,TERMINAL_CHAT_SDK_DIST:dir},encoding:'utf8',windowsHide:true});console.log(r.stdout);assert.equal(r.status,0,r.stderr);
}

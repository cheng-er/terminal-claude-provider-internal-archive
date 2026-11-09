// Offline TUI fixture. No Claude executable, API or model is used.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {spawnSync} from 'node:child_process';
const root=process.env.M5_FAKE_ROOT??import.meta.dirname,name=process.env.TERMINAL_CHAT_MANAGED_RUN??process.argv[2],directory=process.env.TERMINAL_MIRROR_REGISTRY??root+'/fixture/registry';
const terminalId=process.env.PASEO_TERMINAL_ID,workspaceId=process.env.PASEO_WORKSPACE_ID;
if(!terminalId||!workspaceId)throw Error('Launch only in isolated Paseo terminal');
let rewriteImages=false,exitTranscript=true,switchSource,hookCwd=process.env.TERMINAL_CHAT_MANAGED_AGENT?process.cwd():root+'/fixture/cwd';
let mode='idle',draft='',input='',pasting=false,buffer='',cursor=0,escAt=0,noReceipt=false,autoBusy=true,finishTimer,duration=30000;
let nativeLocalCommands=false,nativeActivity=false;
const nativeHook=async(event,payload={})=>{try{const {nativeHook}=await import('./m5-7-rw1-native-hook.mjs');log('native-hook',await nativeHook(event,payload));}catch(e){log('native-hook-error',{error:String(e)});}};
// M5-6 formats come only from logs/m5-6-evidence-records.json.
let pastedContent=false,queueReceipts=false;const receiptQueue=[];
function flushReceiptQueue(){for(const body of receiptQueue.splice(0)){append('queue-operation',undefined,{uuid:undefined,message:undefined,operation:'dequeue'});append('user',body,{promptSource:'queued'});}}
const resumeIndex=process.argv.indexOf('--resume');let sessionId=resumeIndex>=0?process.argv[resumeIndex+1]:randomUUID(),file=path.join(root,'fixture',(process.env.TERMINAL_CHAT_MANAGED_RUN?sessionId:name)+'.jsonl'),control=root+'/fixture/control-'+name+'.ndjson';
const lazy=process.env.M5_FAKE_LAZY!=='0';
fs.mkdirSync(path.dirname(file),{recursive:true});fs.mkdirSync(root+'/logs',{recursive:true});if(resumeIndex<0&&!lazy)fs.writeFileSync(file,'');fs.writeFileSync(control,'');
const log=(event,extra={})=>fs.appendFileSync(root+'/logs/fake-'+name+'.ndjson',JSON.stringify({at:Date.now(),pid:process.pid,terminalId,event,...extra})+'\n');
const hook=(event,error,extra={})=>{if(nativeActivity)void nativeHook(event,extra);if(['Stop','StopFailure'].includes(event)){fetch((process.env.M5_FAKE_HOOK_URL??'http://127.0.0.1:18460')+'/terminal-chat/'+event,{method:'POST',headers:{'Content-Type':'application/json','X-Paseo-Terminal-Id':terminalId},body:JSON.stringify({hook_event_name:event,session_id:sessionId,...(error?{error}:{})})}).catch(e=>log('hook-error',{error:String(e)}));return;}const r=spawnSync(process.execPath,[root+'/../../stage/terminal-chat/hook/register.mjs'],{input:JSON.stringify({hook_event_name:event,source:event==='SessionStart'?(resumeIndex>=0?'resume':'startup'):undefined,session_id:sessionId,transcript_path:file,cwd:hookCwd,...extra}),encoding:'utf8',windowsHide:true,env:{...process.env,TERMINAL_MIRROR_REGISTRY:directory,TERMINAL_CHAT_DAEMON_URL:process.env.TERMINAL_CHAT_DAEMON_URL??'ws://127.0.0.1:6960/ws'}});log('hook',{eventName:event,status:r.status,err:r.stderr,cwd:hookCwd});};
const append=(type,content,extra={})=>{const r={type,uuid:randomUUID(),sessionId,timestamp:new Date().toISOString(),message:{role:type,content},...extra};fs.appendFileSync(file,JSON.stringify(r)+'\n');log('receipt',{record:r});return r;};
function render(){
 let lines=[];
 if(mode==='shell')lines=['PS D:\\fake>'];
 else if(mode==='blank')lines=[];
 else if(mode==='detail')lines=['Showing detailed transcript','ctrl+o to collapse'];
 else if(['menu','old-menu','review','permission','rewind'].includes(mode))lines=[mode==='review'?'Review your answers':mode==='permission'?'Do you want to proceed?':'Choose an answer','❯ 1. yes','  2. no',mode==='old-menu'?'Enter to select · ↑/↓ to navigate':'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'];
 else lines=[...(mode==='busy'||mode==='busy-short'?['✻ Working… (1m 58s · ↓ 9.6k tokens)']:[]),'─'.repeat(60),'❯ '+(draft||input),'─'.repeat(60),'  ⏵⏵ bypass permissions on · '+(mode==='busy'?'esc to interrupt':mode==='busy-short'?'esc to in…':''),'  ● high · /effort','  ✘ Auto-update failed'];
 process.stdout.write('\x1b[2J\x1b[H'+lines.join('\r\n')+'\r\n');
}
if(lazy&&resumeIndex>=0&&!fs.existsSync(file)){log('resume-missing',{sessionId});process.exit(24);}
const delayFile=root+'/fixture/start-delay-'+process.env.TERMINAL_CHAT_MANAGED_SESSION+'.json';if(fs.existsSync(delayFile))await new Promise(r=>setTimeout(r,JSON.parse(fs.readFileSync(delayFile)).ms));
const startBarrier=process.env.M5_FAKE_START_BARRIER;if(startBarrier&&fs.existsSync(startBarrier)){log('startup-barrier-wait');while(fs.existsSync(startBarrier))await new Promise(r=>setTimeout(r,20));log('startup-barrier-release');}
hook('SessionStart');render();log('ready',{name,file,sessionId,workspaceId,lazy,launchCwd:hookCwd,program:process.execPath,args:process.argv});
process.stdin.setRawMode?.(true);process.stdin.resume();
process.stdin.on('data',bytes=>{
 const s=bytes.toString('utf8');log('input',{data:s,mode});
 if(mode==='shell'){log('shell-command',{data:s});return;}
 buffer+=s;
 while(buffer){
  if(pasting){const n=buffer.indexOf('\x1b[201~');if(n<0){const keep=Math.min(5,buffer.length);input+=buffer.slice(0,-keep||undefined);buffer=buffer.slice(-keep);break;}input+=buffer.slice(0,n);buffer=buffer.slice(n+6);pasting=false;render();continue;}
  if(buffer.startsWith('\x1b[200~')){pasting=true;buffer=buffer.slice(6);continue;}
  if('\x1b[200~'.startsWith(buffer)&&buffer.length>1)break;
  const ch=buffer[0];buffer=buffer.slice(1);
  if(ch==='\r'){
   log('submit',{text:input,mode});
   if(nativeLocalCommands&&mode==='idle'&&['/context','/compact','/fake-menu'].includes(input)){
    const name=input;input='';append('system',undefined,{subtype:'local_command',content:'<command-name>'+name+'</command-name><command-message>'+name.slice(1)+'</command-message><command-args></command-args>',message:undefined});
    if(name==='/context'){append('system',undefined,{subtype:'local_command',content:'<local-command-stdout>\x1b[32mContext Usage\x1b[0m\nPlaceholder 123 tokens</local-command-stdout>',message:undefined});append('user','## Context Usage\n\n| Category | Tokens |\n|---|---|\n| Placeholder | 123 |',{isMeta:true});mode='idle';render();}
    else if(name==='/compact'){mode='busy';render();finishTimer=setTimeout(()=>{append('system',undefined,{subtype:'compact_boundary',content:'Conversation compacted',message:undefined,compactMetadata:{trigger:'manual',preTokens:461999,postTokens:1234}});append('system',undefined,{subtype:'local_command',content:'<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>',message:undefined});mode='idle';render();hook('Stop');},3500);}
    else {mode='menu';render();}continue;
   }
   if(mode==='idle'&&(input==='/clear'||/^\/resume [0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input))){const command=input;input='';switchSession(command);continue;}
   if(input==='/exit'&&mode==='idle'){if(exitTranscript&&(!lazy||fs.existsSync(file)))append('user',input);hook('SessionEnd',undefined,{reason:'prompt_input_exit'});log('exit');process.exit(0);}
   if(input&&input!=='/exit')hook('UserPromptSubmit');
   if(!noReceipt){if(mode.startsWith('busy')&&queueReceipts){append('queue-operation',undefined,{uuid:undefined,message:undefined,operation:'enqueue',content:input});receiptQueue.push(input);}else if(mode.startsWith('busy'))append('attachment',undefined,{attachment:{type:'queued_command',origin:{kind:'human'},prompt:input}});else if(pastedContent)append('user','\n\n<pasted_content id="b079">\n'+input+'\n</pasted_content id="b079">\n');else if(rewriteImages&&input.includes('（附图：')){const paths=[...input.matchAll(/（附图：([^）]+)）/g)].map(m=>m[1]);append('user',[{type:'text',text:input.replace(/\n?（附图：[^）]+）/g,'')},...paths.map(path=>({type:'image',source:{type:'file',path}}))]);}else append('user',input);}
   if(input.startsWith('FAKE_BASH_CD ')){const target=path.resolve(hookCwd,input.slice(13)),old=hookCwd;fs.mkdirSync(target,{recursive:true});append('assistant',[{type:'tool_use',id:randomUUID(),name:'Bash',input:{command:'cd '+target}}]);hookCwd=target;log('bash-cd',{from:old,to:hookCwd});}
    input='';if(autoBusy&&!noReceipt){mode='busy';clearTimeout(finishTimer);finishTimer=setTimeout(()=>{mode='idle';render();log('turn-ended');hook('Stop');},duration);}render();
  }else if(ch==='\x1b'){log('escape');if(requests.size){for(const [id,request]of requests){log('hook-abort-requested',{id,reason:'Esc'});request.abort();}append('user',[{type:'text',text:'[Request interrupted by user]'}]);mode='idle';}else if(Date.now()-escAt<2000&&mode==='idle')mode='rewind';else if(mode==='menu'&&nativeLocalCommands)mode='idle';else if(mode.startsWith('busy')){append('user',[{type:'text',text:'[Request interrupted by user]'}]);mode='idle';}escAt=Date.now();render();}
  else input+=ch;
 }
});
let holdSessionStart=false,pendingSwitch;
function switchSession(command){
 const reason=command==='/clear'?'clear':'resume',next=reason==='clear'?randomUUID():command.slice(8);
 const target=path.join(root,'fixture',next+'.jsonl');
 if(reason==='resume'&&!fs.existsSync(target)){log('resume-missing',{sessionId:next});return;}
 clearTimeout(finishTimer);hook('SessionEnd',undefined,{reason});pendingSwitch={sessionId:next,file:target,source:reason};mode='blank';render();log('session-end-window',{reason,next});
 if(!holdSessionStart)completeSwitch();
}
function completeSwitch(){if(!pendingSwitch)return;({sessionId,file}=pendingSwitch);const source=pendingSwitch.source;pendingSwitch=null;hook('SessionStart',undefined,{source:switchSource===undefined?source:switchSource});mode='idle';render();log('session-switched',{sessionId,file,source,pid:process.pid});}
const supplement=mode=>{if(!nativeActivity)return;const r=spawnSync('C:/Program Files/Git/bin/bash.exe',[root+'/fixtures/m5-7-attention.sh',mode],{input:'{}',encoding:'utf8',windowsHide:true,env:{...process.env,TEMP:root+'/tmp'}});log('supplement-hook',{mode,status:r.status});};
const requests=new Map();
async function interaction(c){
 supplement('ask');
 const id=c.id??randomUUID(),toolName=c.toolName??'Bash',event=toolName==='AskUserQuestion'?'PreToolUse':'PermissionRequest';
 const toolInput=c.toolInput??{command:'echo safe',description:c.title??'M5-3 fake approval'};
 append('assistant',[{type:'tool_use',id,name:toolName,input:toolInput}]);mode='permission';clearTimeout(finishTimer);render();
 const abort=new AbortController();requests.set(id,abort);
 try{const r=await fetch((process.env.M5_FAKE_HOOK_URL??'http://127.0.0.1:18460')+'/terminal-chat/'+event,{method:'POST',signal:abort.signal,headers:{'Content-Type':'application/json','X-Paseo-Terminal-Id':terminalId},body:JSON.stringify({hook_event_name:event,tool_name:toolName,tool_input:toolInput,tool_use_id:id,session_id:sessionId,...(c.permissionSuggestions?{permission_suggestions:c.permissionSuggestions}:{})})});const body=await r.text();log('hook-response',{id,status:r.status,body});
  append('user',[{type:'tool_result',tool_use_id:id,content:body||'Returned to visible terminal'}]);
  if(toolName==='AskUserQuestion'&&body.includes('这个界面不支持'))append('assistant',[{type:'text',text:'请在下一条消息回答：选择 A 还是 B？'}]);
 }catch(e){log('hook-aborted',{id,error:e.name});}finally{requests.delete(id);mode='idle';render();supplement('resume');hook('Stop');}
}
setInterval(()=>{try{const commands=fs.readFileSync(control,'utf8').trim().split('\n').filter(Boolean);while(cursor<commands.length){const c=JSON.parse(commands[cursor++]);if(c.op==='native-hook'){void nativeHook(c.eventName,c.payload);}else if(c.op==='mode'){mode=c.mode;draft='';input=c.draft??'';noReceipt=!!c.noReceipt;if(mode==='shell')hook('SessionEnd');render();}else if(c.op==='flush-queue'){flushReceiptQueue();}else if(c.op==='configure'){nativeActivity=c.nativeActivity??nativeActivity;pastedContent=c.pastedContent??pastedContent;queueReceipts=c.queueReceipts??queueReceipts;nativeLocalCommands=c.nativeLocalCommands??nativeLocalCommands;exitTranscript=c.exitTranscript??exitTranscript;if(Object.hasOwn(c,'switchSource'))switchSource=c.switchSource;holdSessionStart=c.holdSessionStart??holdSessionStart;autoBusy=c.autoBusy??autoBusy;duration=c.duration??duration;rewriteImages=c.rewriteImages??rewriteImages;}else if(c.op==='subagent'){if(!/^[a-zA-Z0-9_-]+$/.test(c.agentId))throw Error('invalid fake agent id');const d=path.join(path.dirname(file),path.basename(file,'.jsonl'),'subagents');fs.mkdirSync(d,{recursive:true});for(const r of c.records??[])fs.appendFileSync(path.join(d,'agent-'+c.agentId+'.jsonl'),JSON.stringify({...r,sessionId})+'\n');if(c.meta)fs.writeFileSync(path.join(d,'agent-'+c.agentId+'.meta.json'),JSON.stringify(c.meta));}else if(c.op==='emit')append(c.type??'assistant',c.content??[{type:'text',text:c.text}]);else if(c.op==='emit-record')append(c.type??'assistant',c.content,c.extra??{});else if(c.op==='interaction')void interaction(c);else if(c.op==='abort-hook')requests.get(c.id)?.abort();else if(c.op==='finish'){clearTimeout(finishTimer);mode='idle';render();hook('Stop');}else if(c.op==='complete-switch')completeSwitch();else if(c.op==='repeat-hook')hook('SessionStart',undefined,c.hook??{});else if(c.op==='late-hook')hook(c.eventName??'UserPromptSubmit',undefined,c.hook??{});else throw Error('unknown command');log('command-complete',{nonce:c.nonce});}}catch(e){log('error',{error:String(e)});}},25);

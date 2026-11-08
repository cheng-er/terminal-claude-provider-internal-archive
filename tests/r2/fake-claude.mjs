// Offline TUI fixture. No Claude executable, API or model is used.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {spawnSync} from 'node:child_process';
const root=process.env.M5_FAKE_ROOT??import.meta.dirname,name=process.env.TERMINAL_CHAT_MANAGED_RUN??process.argv[2],directory=process.env.TERMINAL_MIRROR_REGISTRY??root+'/fixture/registry';
const terminalId=process.env.PASEO_TERMINAL_ID,workspaceId=process.env.PASEO_WORKSPACE_ID;
if(!terminalId||!workspaceId)throw Error('Launch only in isolated Paseo terminal');
let mode='idle',draft='',input='',pasting=false,buffer='',cursor=0,escAt=0,noReceipt=false,autoBusy=true,finishTimer,duration=30000;
const resumeIndex=process.argv.indexOf('--resume'),sessionId=resumeIndex>=0?process.argv[resumeIndex+1]:randomUUID(),file=path.join(root,'fixture',(process.env.TERMINAL_CHAT_MANAGED_RUN?sessionId:name)+'.jsonl'),control=root+'/fixture/control-'+name+'.ndjson';
fs.mkdirSync(path.dirname(file),{recursive:true});fs.mkdirSync(root+'/logs',{recursive:true});if(resumeIndex<0)fs.writeFileSync(file,'');fs.writeFileSync(control,'');
const log=(event,extra={})=>fs.appendFileSync(root+'/logs/fake-'+name+'.ndjson',JSON.stringify({at:Date.now(),pid:process.pid,terminalId,event,...extra})+'\n');
const hook=(event,error)=>{if(['Stop','StopFailure'].includes(event)){fetch((process.env.M5_FAKE_HOOK_URL??'http://127.0.0.1:18460')+'/terminal-chat/'+event,{method:'POST',headers:{'Content-Type':'application/json','X-Paseo-Terminal-Id':terminalId},body:JSON.stringify({hook_event_name:event,session_id:sessionId,...(error?{error}:{})})}).catch(e=>log('hook-error',{error:String(e)}));return;}const r=spawnSync(process.execPath,[root+'/../../stage/terminal-chat/hook/register.mjs'],{input:JSON.stringify({hook_event_name:event,session_id:sessionId,transcript_path:file,cwd:process.env.TERMINAL_CHAT_MANAGED_AGENT?process.cwd():root+'/fixture/cwd'}),encoding:'utf8',windowsHide:true,env:{...process.env,TERMINAL_MIRROR_REGISTRY:directory,TERMINAL_CHAT_DAEMON_URL:process.env.TERMINAL_CHAT_DAEMON_URL??'ws://127.0.0.1:6960/ws'}});log('hook',{eventName:event,status:r.status,err:r.stderr});};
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
hook('SessionStart');render();log('ready',{name,file,sessionId,workspaceId,program:process.execPath,args:process.argv});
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
   if(input==='/exit'&&mode==='idle'){append('user',input);hook('SessionEnd');log('exit');process.exit(0);}
   if(!noReceipt){if(mode.startsWith('busy'))append('attachment',undefined,{attachment:{type:'queued_command',origin:{kind:'human'},prompt:input}});else append('user',input);}
    input='';if(autoBusy&&!noReceipt){mode='busy';clearTimeout(finishTimer);finishTimer=setTimeout(()=>{mode='idle';render();log('turn-ended');hook('Stop');},duration);}render();
  }else if(ch==='\x1b'){log('escape');if(Date.now()-escAt<2000&&mode==='idle')mode='rewind';else if(mode.startsWith('busy')){append('user',[{type:'text',text:'[Request interrupted by user]'}]);mode='idle';}escAt=Date.now();render();}
  else input+=ch;
 }
});
setInterval(()=>{try{const commands=fs.readFileSync(control,'utf8').trim().split('\n').filter(Boolean);while(cursor<commands.length){const c=JSON.parse(commands[cursor++]);if(c.op==='mode'){mode=c.mode;draft=c.draft??'';input='';noReceipt=!!c.noReceipt;if(mode==='shell')hook('SessionEnd');render();}else if(c.op==='configure'){autoBusy=c.autoBusy??autoBusy;duration=c.duration??duration;}else if(c.op==='emit')append(c.type??'assistant',c.content??[{type:'text',text:c.text}]);else if(c.op==='repeat-hook')hook('SessionStart');else throw Error('unknown command');log('command-complete',{nonce:c.nonce});}}catch(e){log('error',{error:String(e)});}},25);

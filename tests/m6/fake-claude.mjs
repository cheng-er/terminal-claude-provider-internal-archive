// Interactive PTY fixture for the unmodified terminal entry point.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
const root=process.env.M6_FAKE_ROOT;
if(!root||!process.env.TERMINAL_CHAT_MANAGED_AGENT)throw Error('M6 managed PTY required');
const runtimeFile=process.env.TERMINAL_CHAT_REGISTRY?path.join(process.env.TERMINAL_CHAT_REGISTRY,'terminal-chat-runtime.json'):null,hookPort=runtimeFile&&fs.existsSync(runtimeFile)?JSON.parse(fs.readFileSync(runtimeFile,'utf8')).hookPort:19468,hookBase='http://127.0.0.1:'+hookPort;
fs.mkdirSync(root,{recursive:true});
const resume=process.argv.indexOf('--resume');
const sid=resume>=0?process.argv[resume+1]:randomUUID(),file=path.join(root,sid+'.jsonl');
if(!fs.existsSync(file))fs.writeFileSync(file,'');
let input='',busy=false,turn,timer,buffer='',pasting=false;
const log=(event,extra={})=>fs.appendFileSync(path.join(root,'process.ndjson'),JSON.stringify({event,pid:process.pid,agentId:process.env.PASEO_AGENT_ID,runId:process.env.TERMINAL_CHAT_MANAGED_RUN,...extra})+'\n');
async function hook(name){
 if(['SessionStart','UserPromptSubmit','SessionEnd'].includes(name))return register(JSON.stringify({hook_event_name:name,source:resume>=0?'resume':'startup',...(name==='SessionEnd'?{reason:'prompt_input_exit'}:{}),session_id:sid,transcript_path:file,cwd:process.cwd()}));
 const response=await fetch(hookBase+'/terminal-chat/'+name,{method:'POST',headers:{'Content-Type':'application/json','X-Paseo-Terminal-Id':process.env.PASEO_TERMINAL_ID},body:JSON.stringify({hook_event_name:name,session_id:sid,turn_id:turn})});
 if(!response.ok)throw Error('Hook rejected '+response.status);
}
function append(type,text,extra={}){fs.appendFileSync(file,JSON.stringify({type,uuid:randomUUID(),sessionId:sid,timestamp:new Date().toISOString(),message:{role:type,content:text,...(type==='assistant'?{stop_reason:'end_turn'}:{})},...extra})+'\n');}
function render(){process.stdout.write('\x1b[2J\x1b[H'+[...(busy?['✻ Working… (1m 58s · ↓ 9.6k tokens)']:[]),'─'.repeat(60),'❯ '+input,'─'.repeat(60),'  ⏵⏵ bypass permissions on · '+(busy?'esc to interrupt':''),'  ● high · /effort'].join('\r\n')+'\r\n');}
process.stdin.setRawMode(true);process.stdin.resume();
process.stdin.on('data',async bytes=>{
 buffer+=bytes.toString('utf8');
 while(buffer){
  if(pasting){
   const end=buffer.indexOf('\x1b[201~');
   if(end<0){const keep=Math.min(5,buffer.length);input+=buffer.slice(0,-keep||undefined);buffer=buffer.slice(-keep);break;}
   input+=buffer.slice(0,end);buffer=buffer.slice(end+6);pasting=false;continue;
  }
  if(buffer.startsWith('\x1b[200~')){pasting=true;buffer=buffer.slice(6);continue;}
  if('\x1b[200~'.startsWith(buffer)&&buffer.length>1)break;
  const ch=buffer[0];buffer=buffer.slice(1);
  if(ch==='\r'||ch==='\n'){
   if(!input.trim())continue;
   const body=input;input='';turn=randomUUID();
   const command=body.startsWith('【来自 Paseo 智能体')?body.slice(body.indexOf('\n')+1):body;
   if(body==='/exit'){await hook('SessionEnd');log('exited');process.exit(0);}
   if(body==='M6_AUTONOMOUS')append('user','<task-notification><task-id>synthetic-child</task-id><status>completed</status><summary>Wake parent</summary></task-notification>',{origin:{kind:'task-notification'}});
   else{await hook('UserPromptSubmit');append('user',body);}
   busy=true;log('started');render();
   if(command==='M6_RUN_MCP'){
    const at=process.argv.indexOf('--mcp-config'),configFile=at>=0?process.argv[at+1]:undefined;
    if(!configFile)throw Error('Owned run MCP configuration is missing');
    const child=spawn('C:/Program Files/Paseo/Paseo.exe',['--disable-warning=DEP0040','C:/Program Files/Paseo/resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js','node-script',path.join(import.meta.dirname,'terminal-mcp-client.mjs'),configFile,path.join(root,'mcp-request-'+process.env.PASEO_AGENT_ID+'.json')],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1',NODE_OPTIONS:''},windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    await atomicJson(path.join(root,'mcp-result-'+process.env.PASEO_AGENT_ID+'.json'),{code,stdout,stderr,sourceAgentId:process.env.PASEO_AGENT_ID,hasNativeMcpConfig:true});
    append('assistant','Synthetic terminal MCP finished');busy=false;render();await hook(code===0?'Stop':'StopFailure');log('mcp-finished',{code});continue;
   }
   if(command==='M6_RUN_CLI'){
    const request=JSON.parse(fs.readFileSync(path.join(root,'cli-request-'+process.env.PASEO_AGENT_ID+'.json'),'utf8'));
    if(request.parentId!==process.env.PASEO_AGENT_ID||typeof request.targetId!=='string'||typeof request.prompt!=='string')throw Error('Invalid owned CLI fixture');
    const cli=JSON.parse(fs.readFileSync(process.env.TERMINAL_CHAT_PASEO_COMMAND_FILE,'utf8'));
    const child=spawn(cli.program,[...cli.args,'send',request.targetId,request.prompt,'--json'],{env:{...process.env,...cli.env},windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    await atomicJson(path.join(root,'cli-result-'+process.env.PASEO_AGENT_ID+'.json'),{code,stdout,stderr,sourceAgentId:process.env.PASEO_AGENT_ID,hasUnreviewedNodeOptions:!!process.env.NODE_OPTIONS});
    append('assistant','Synthetic terminal CLI finished');busy=false;render();await hook(code===0?'Stop':'StopFailure');log('cli-finished',{code});continue;
   }
   if(command==='M6_PERMISSION'){
    const response=await fetch(hookBase+'/terminal-chat/PermissionRequest',{method:'POST',headers:{'Content-Type':'application/json','X-Paseo-Terminal-Id':process.env.PASEO_TERMINAL_ID},body:JSON.stringify({hook_event_name:'PermissionRequest',session_id:sid,tool_name:'Bash',tool_use_id:'permission-'+turn,tool_input:{command:'echo synthetic',description:'M6 synthetic permission'}})});
    if(!response.ok)throw Error('Permission hook rejected '+response.status);
    await response.text();log('permission-resolved');
   }
   if(command==='M6_FAIL'){
    append('assistant','Synthetic failure');busy=false;render();await hook('StopFailure');log('failed');continue;
   }
   clearTimeout(timer);timer=setTimeout(async()=>{append('assistant','Synthetic completed');busy=false;render();await hook('Stop');log('completed');},body==='M6_LONG_TASK'?15000:5000);
  }else if(ch==='\x1b'){
   clearTimeout(timer);append('user','[Request interrupted by user]');busy=false;render();log('interrupted');
  }else input+=ch;
 }
 render();
});
await new Promise(resolve=>setTimeout(resolve,500));
if(process.env.TERMINAL_CHAT_TERMINAL_VISIBLE==='1'){
 const gate=path.join(root,'mcp-sessionstart-gate-'+process.env.PASEO_AGENT_ID+'.json');
 if(fs.existsSync(gate)&&JSON.parse(fs.readFileSync(gate,'utf8')).hold){
  log('waiting-sessionstart');const deadline=Date.now()+20000;
  while(JSON.parse(fs.readFileSync(gate,'utf8')).hold){if(Date.now()>deadline)throw Error('Owned SessionStart gate expired');await new Promise(resolve=>setTimeout(resolve,50));}
 }
}
const mcpAt=process.argv.indexOf('--mcp-config'),mcpConfig=mcpAt>=0?process.argv[mcpAt+1]:null,caKeys=Object.keys(process.env).filter(key=>key.toUpperCase()==='NODE_EXTRA_CA_CERTS');let caMatches=null;
if(mcpConfig&&caKeys.length===1&&process.env[caKeys[0]])try{caMatches=fs.realpathSync(process.env[caKeys[0]])===fs.realpathSync(path.join(path.dirname(mcpConfig),'ca.pem'));}catch{caMatches=false;}
log('started-process',{mcpConfigPresent:!!mcpConfig,nodeExtraCaCertsKeys:caKeys.length,nodeExtraCaCertsMatchesRunCa:caMatches});await hook('SessionStart');render();

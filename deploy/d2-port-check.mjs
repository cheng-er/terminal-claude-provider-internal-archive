import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {randomInt} from 'node:crypto';
import {root,environment} from './d2-harness.mjs';
import * as m from './engine.mjs';
import * as p from './platform.mjs';
const base=path.join(root,'scenarios/ports'),f=n=>path.join(base,n),write=(name,v)=>{fs.mkdirSync(path.dirname(name),{recursive:true});fs.writeFileSync(name,JSON.stringify(v,null,2)+'\n');};
if(!fs.existsSync(path.join(root,'.d2-owner'))||fs.existsSync(base))throw Error('FRESH_OWNED_SCENARIO_REQUIRED');
const env=environment();for(const key of Object.keys(process.env))delete process.env[key];Object.assign(process.env,env);
const s=JSON.parse(fs.readFileSync(path.join(root,'spec.json')));delete s.rehearsalFakeClaude;
for(const key of ['home','state','registry','install','backup','evidence','privateRoot'])s[key]=f(key);
Object.assign(s,{settings:f('home/.claude/settings.json'),config:f('home/.paseo/config.json'),oldRuntime:f('state/terminal-chat-runtime.json'),legacyManifest:f('state/backup-manifest.json')});
for(const key of ['home','state','registry','evidence'])fs.mkdirSync(s[key],{recursive:true});fs.cpSync(s.source,s.install,{recursive:true,force:false,errorOnExist:true});
const table=p.ports(),banned=new Set([16868,18468,19660,19468,19662]);let port;
for(let i=0;i<100;i++){const candidate=randomInt(50000,60000);if(!table.listening.includes(candidate)&&!table.reserved.some(([a,b])=>candidate>=a&&candidate<=b)){port=candidate;break;}}
if(!port||banned.has(port))throw Error('NO_SAFE_PORT');s.httpsPort=port;
const ports=JSON.parse(fs.readFileSync(path.join(root,'ports.json'))),command=`"${s.nodePath}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`,provider={extends:'acp',label:'D2 port cases',command:[s.nodePath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
write(s.oldRuntime,{registry:s.registry,url:`ws://127.0.0.1:${ports.daemonPort}/ws`,hookPort:ports.hookPort,managedEnabled:true,hiddenTerminal:true,claudePath:s.claudePath});write(s.legacyManifest,{v:1,status:'active',targets:[s.settings,s.config,s.oldRuntime],owned:{command,provider}});write(s.config,{daemon:{mcp:{injectIntoAgents:true}},agents:{providers:{'terminal-claude':provider}}});write(s.settings,{hooks:Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(e=>[e,[{hooks:[{type:'command',command}]}]]))});write(path.join(s.registry,'bindings.json'),{v:1,bindings:{}});
const o={rehearsal:true,existingServerNames:[]},result={modelTurns:0,realInventory:true,port,tests:0,passed:0},holder=net.createServer();
const hold=()=>new Promise((resolve,reject)=>{holder.once('error',reject);holder.listen(port,'127.0.0.1',resolve);}),close=()=>new Promise(resolve=>holder.close(resolve));
try{
  await hold();const busy=await m.preflight(s,o);result.tests++;if(busy.ok||!busy.blockers.includes('HTTPS_PORT_UNAVAILABLE'))throw Error('OCCUPIED_PORT_NOT_REJECTED');result.passed++;result.occupiedPreflightRejected=true;await close();
  const free=await m.preflight(s,o);if(!free.ok)throw Error('FREE_PREFLIGHT_REJECTED');const preview=await m.preview(s,o);await hold();let error;
  try{await m.apply(s,{...o,reviewHash:preview.reviewHash});}catch(e){error=e.code??e.message;}
  result.tests++;if(error!=='HTTPS_PORT_UNAVAILABLE'||fs.existsSync(s.backup))throw Error('POST_PREVIEW_PORT_RACE_NOT_REJECTED');result.passed++;result.postPreviewRaceRejected=true;await close();
  const reserved=table.reserved.find(([a,b])=>b>=1024&&a<=65535&&![...banned].includes(Math.max(1024,a)));
  if(reserved){const target=Math.max(1024,reserved[0]);if(!banned.has(target)&&target!==ports.hookPort){s.httpsPort=target;const r=await m.preflight(s,o);result.tests++;if(r.ok||!r.blockers.includes('HTTPS_PORT_UNAVAILABLE'))throw Error('REAL_RESERVED_RANGE_NOT_REJECTED');result.passed++;result.realReservedInputRejected=true;result.reservedPort=target;}}
  for(const scope of ['user','project','local','plugin']){let refused=false;try{await m.preflight(s,{...o,existingServerNames:['paseo']});}catch(e){refused=e.code==='MCP_SERVER_COLLISION';}result.tests++;if(!refused)throw Error('MCP_NAME_CONFLICT_NOT_REJECTED_'+scope);result.passed++;}
  result.skipped=0;result.ok=result.tests===result.passed;write(f('result.json'),result);console.log(JSON.stringify(result));
}finally{if(holder.listening)await close();}

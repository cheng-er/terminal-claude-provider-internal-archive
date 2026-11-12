// Synthetic ACP only: never forwards a prompt or records MCP capabilities.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {randomUUID} from 'node:crypto';
import {defaults,select,configOptions} from '../../stage/terminal-chat/managed-contract.mjs';
const evidence=process.env.M6_FIELD_ARM;
if(!evidence||!path.isAbsolute(evidence)||!evidence.includes(path.join('artifacts','m6','persistence-fields')))throw Error('Synthetic field arm required');
let sessionId,options=defaults();
const result=(id,value)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result:value})+'\n');
const session=()=>({sessionId,configOptions:configOptions(options),modes:{currentModeId:options.mode,availableModes:['default','acceptEdits','plan','bypassPermissions'].map(id=>({id,name:id}))},models:{currentModelId:options.model,availableModels:[{modelId:options.model,name:options.model}]}});
readline.createInterface({input:process.stdin}).on('line',async line=>{
 const m=JSON.parse(line),p=m.params??{};
 if(m.method==='initialize')result(m.id,{protocolVersion:1,agentCapabilities:{loadSession:true}});
 else if(['session/new','session/load'].includes(m.method)){
  sessionId=p.sessionId??randomUUID();
  fs.appendFileSync(path.join(evidence,'opens.ndjson'),JSON.stringify({method:m.method,sessionId,agentId:process.env.PASEO_AGENT_ID??null,syntheticEnv:process.env.M6_FIELD_MARKER==='synthetic-only'})+'\n');result(m.id,session());
 }else if(m.method==='session/set_config_option'){options=select(options,p.configId,p.value);result(m.id,{configOptions:configOptions(options)});}
 else if(m.method==='session/set_mode'){options=select(options,'mode',p.modeId);result(m.id,{});}
 else if(m.method==='session/set_model'){options=select(options,'model',p.modelId);result(m.id,{});}
 else if(m.method==='session/prompt'){fs.appendFileSync(path.join(evidence,'turns.ndjson'),JSON.stringify({sessionId})+'\n');setTimeout(()=>result(m.id,{stopReason:'end_turn'}),250);}
 else if(m.id!==undefined)result(m.id,{});
});

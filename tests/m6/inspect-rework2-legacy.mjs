// Read-only metadata for this round's explicitly synthetic legacy terminals.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),registry=path.join(root,'pty-registry');
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const createClient=()=>new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-lifecycle-'+randomUUID(),clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
const own=new Map();for(const name of fs.readdirSync(registry).filter(name=>name.endsWith('.json'))){const row=read(path.join(registry,name));if(row?.v===1&&!row.managedAgentId&&row.cwd?.startsWith(path.join(root,'lifecycle-1596','rework2-native-')))own.set(row.terminalId,{runId:row.runId,cwd:row.cwd});}
const client=createClient();try{await client.connect();const response=await client.fetchAgents(),agents=(response.entries??[]).map(row=>row.agent??row),terminals=(await client.listTerminals()).terminals;const result=[...own].map(([terminalId,row])=>({terminalId,runId:row.runId,present:terminals.some(item=>item.id===terminalId),agents:agents.filter(agent=>agent.labels?.['terminal-chat.terminal']===terminalId).map(agent=>({id:agent.id,model:agent.model??null,status:agent.status,archived:!!agent.archivedAt}))}));fs.writeFileSync(path.join(root,'rework2','legacy-metadata.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));}finally{await client.close();}

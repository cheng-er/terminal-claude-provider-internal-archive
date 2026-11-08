// Explicit opt-in; list-only by default. Never reloads unrelated agents.
import fs from 'node:fs';import path from 'node:path';import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
const arg=k=>{const i=process.argv.indexOf('--'+k);return i<0?undefined:process.argv[i+1];};
const registry=arg('registry'),url=arg('url');if(!registry||!path.isAbsolute(registry)||!url)throw Error('Provide --registry <absolute> --url <explicit loopback ws URL>');
const u=new URL(url);if(u.protocol!=='ws:'||!['127.0.0.1','localhost','[::1]'].includes(u.hostname))throw Error('loopback only');
const c=new DaemonClient({url,clientId:'terminal-chat-reload-bound',clientType:'cli',reconnect:{enabled:false}});await c.connect();
try{for(const [terminalId,b]of Object.entries(JSON.parse(fs.readFileSync(path.join(registry,'bindings.json'))).bindings)){if(b.archived)continue;const {agent}=await c.fetchAgent({agentId:b.agentId});if(agent?.labels?.['terminal-chat.terminal']!==terminalId||agent.labels?.['terminal-chat.run']!==b.runId)throw Error('Binding label mismatch '+b.agentId);console.log(JSON.stringify({terminalId,agentId:b.agentId,apply:process.argv.includes('--apply')}));if(process.argv.includes('--apply'))await c.refreshAgent(b.agentId);}}finally{await c.close();}

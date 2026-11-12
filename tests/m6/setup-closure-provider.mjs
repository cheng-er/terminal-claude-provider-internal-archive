import fs from 'node:fs';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..');
const source=path.join(root,'stage/terminal-chat/provider');
const target=path.join(root,'artifacts/m6/closure-provider');
fs.mkdirSync(target,{recursive:true});
fs.cpSync(path.join(source,'server'),path.join(target,'server'),{recursive:true});
fs.copyFileSync(path.join(source,'paseo-plugin.json'),path.join(target,'paseo-plugin.json'));
fs.writeFileSync(path.join(target,'server/product-entry.ts'),fs.readFileSync(path.join(source,'index.server.ts'),'utf8').replaceAll("from './server/","from './"));
fs.writeFileSync(path.join(target,'index.server.ts'),`
import contribute from './server/product-entry';
export default function fixture(server) {
 return contribute({...server, registerProvider(provider) {
  server.registerProvider({...provider, async connect(request) {
   const connection=await provider.connect(request);
   return {...connection, async send(input) {
    if(input.type==='session.open'&&['M6 closure parent','M6 MCP boundary caller A'].includes(input.config.title)){
     const receiver=new URL('http://127.0.0.1:19662/');
     if(receiver.href!=='http://127.0.0.1:19662/')throw Error('Unexpected fixture receiver');
     const capability=input.config.mcpServers.paseo;
     if(!capability)throw Error('Fixture missing daemon MCP capability');
     if(new URL(capability.url).searchParams.get('callerAgentId')!==input.config.env.PASEO_AGENT_ID)throw Error('Fixture caller mismatch');
     const response=await fetch(receiver,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agentId:input.config.env.PASEO_AGENT_ID,capability})});
     if(!response.ok)throw Error('Fixture capability handoff rejected');
    }
    return connection.send(input);
   }};
  }});
 }});
}
`);
console.log('Prepared isolated provider with memory-only MCP handoff');

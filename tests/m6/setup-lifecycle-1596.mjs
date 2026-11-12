import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const work=path.resolve(import.meta.dirname,'../..'),source=path.join(work,'stage/terminal-chat/provider'),out=path.join(work,'artifacts/m6/lifecycle-1596'),target=path.join(out,'provider'),gates=path.join(out,'fresh-gates');
fs.mkdirSync(gates,{recursive:true});fs.mkdirSync(path.join(target,'server'),{recursive:true});
fs.cpSync(path.join(source,'server'),path.join(target,'server'),{recursive:true});fs.copyFileSync(path.join(source,'paseo-plugin.json'),path.join(target,'paseo-plugin.json'));
const entry=fs.readFileSync(path.join(source,'index.server.ts'),'utf8').replaceAll("from './server/","from './");fs.writeFileSync(path.join(target,'server/product-entry.ts'),entry);
fs.writeFileSync(path.join(target,'index.server.ts'),`
import fs from 'node:fs';
import path from 'node:path';
import contribute from './server/product-entry';
const gateRoot=${JSON.stringify(gates)},events=${JSON.stringify(path.join(out,'open-events.ndjson'))};
export default function fixture(server){return contribute({...server,registerProvider(provider){server.registerProvider({...provider,async connect(request){const connection=await provider.connect(request);return {...connection,async send(input){
 if(input.type==='session.open'){
  const agentId=input.config.env?.PASEO_AGENT_ID;
  if(typeof agentId==='string'&&/^[a-f0-9-]{36}$/.test(agentId)){
   const gate=path.join(gateRoot,agentId+'.json');
   if(fs.existsSync(gate)&&JSON.parse(fs.readFileSync(gate,'utf8')).hold===true){
    fs.appendFileSync(events,JSON.stringify({event:'fresh-open-held',agentId,providerSessionId:input.sessionId,at:Date.now()})+'\\n');
    const until=Date.now()+12000;
    while(JSON.parse(fs.readFileSync(gate,'utf8')).hold===true){if(Date.now()>until)throw Error('M6_FRESH_OPEN_GATE_EXPIRED');await new Promise(resolve=>setTimeout(resolve,25));}
   }
  }
 }
 return connection.send(input);
}};}});}});}
`);
const original=fs.readFileSync(path.join(import.meta.dirname,'start.ps1'),'utf8'),needle="[IO.File]::WriteAllText((Join-Path $run 'home/config.json')";
if(!original.includes(needle))throw Error('Reviewed start fixture boundary changed');
const injected="$config.plugins['terminal-claude-provider'].path=Join-Path $run 'lifecycle-1596/provider'\n";
fs.writeFileSync(path.join(import.meta.dirname,'start-lifecycle-1596.ps1'),original.replace(needle,injected+needle));
const hashes={baseCommit:'1596a4b58c6f458e867c189f93efd0a0f30f681b',candidateSourceHashes:{},copiedServer:{}};
for(const name of ['coordinator.mjs','managed-owner.mjs','managed-notice.mjs','native-mcp-coordinator.mjs','native-mcp-refresh.mjs','takeover.mjs','takeover-worker.mjs'])hashes.candidateSourceHashes[name]=createHash('sha256').update(fs.readFileSync(path.join(work,'stage/terminal-chat',name))).digest('hex');
for(const name of fs.readdirSync(path.join(source,'server'))){const bytes=fs.readFileSync(path.join(source,'server',name));const copy=fs.readFileSync(path.join(target,'server',name));if(!bytes.equals(copy))throw Error('Provider copy changed');hashes.copiedServer[name]=createHash('sha256').update(bytes).digest('hex');}
fs.writeFileSync(path.join(out,'fixture-hashes.json'),JSON.stringify(hashes,null,2));console.log('Prepared transparent lifecycle fixture; product source unchanged');

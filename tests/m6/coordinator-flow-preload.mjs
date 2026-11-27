// Test-only SDK seam. The real coordinator, ManagedOwner, takeover poll,
// lifecycle logic and persistence run unchanged in a child process.
import fs from 'node:fs';
import {registerHooks} from 'node:module';
const fixture=process.env.M6_COORDINATOR_FLOW_FIXTURE;if(!fixture)throw Error('Owned flow fixture required');
registerHooks({load(url,context,next){if(url.endsWith('/stage/terminal-chat/sdk.mjs'))return {format:'module',shortCircuit:true,source:`
import fs from 'node:fs';
const file=${JSON.stringify(fixture)},f=JSON.parse(fs.readFileSync(file,'utf8'));
const log=(event,details={})=>fs.appendFileSync(f.calls,JSON.stringify({event,...details})+'\\n');
export class DaemonClient{
 constructor(){this.isConnected=false;log('construct');}
 getLastServerInfoMessage(){return {version:f.version,serverId:'one',permissions:['daemon.read'],protocolVersion:1};}
 async getDaemonStatus(){return {serverId:f.wrongIdentity?'other':'one'};}
 subscribeConnectionStatus(fn){this.status=fn;return ()=>{};}
 async connect(){this.isConnected=true;this.status?.({status:'connected'});log('connect');}
 async close(){this.isConnected=false;log('close');}
 async listTerminals(){return {terminals:f.terminals};}
 async fetchAgent(arg){const id=typeof arg==='string'?arg:arg.agentId;log('fetch',{agentId:id});if(f.disconnect&&id==='bad'){this.isConnected=false;this.status?.({status:'disconnected'});}return {agent:f.agents[id]};}
 async createTerminal(){log('createTerminal');return {terminal:{id:'unexpected-terminal'}};}
 sendTerminalInput(){log('input');}
 async createAgent(arg){log('create',{terminalId:arg.labels['terminal-chat.terminal'],hasModel:Object.hasOwn(arg.config,'model'),model:arg.config.model,provider:arg.config.provider,envKeys:Object.keys(arg.env).sort(),idempotencyKey:arg.idempotencyKey,labels:arg.labels});return {id:'legacy-new'};}
 async refreshAgent(id){log('refresh',{agentId:id});}
 async archiveAgent(id){log('archive',{agentId:id});}
}
`};return next(url,context);}});

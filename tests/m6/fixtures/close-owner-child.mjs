import fs from 'node:fs';
import readline from 'node:readline';
import {registerHooks} from 'node:module';

const trace=process.env.CLOSE_FIXTURE_TRACE;
const record=row=>fs.appendFileSync(trace,JSON.stringify(row)+'\n');
const direct=new URL('../../../stage/terminal-chat/direct-mcp.mjs',import.meta.url).href;
const traced=`export * from ${JSON.stringify(direct)};
import {requestDirectExit as verify} from ${JSON.stringify(direct)};
import fs from 'node:fs';
export function requestDirectExit(directory,binding,options){
  fs.appendFileSync(process.env.CLOSE_FIXTURE_TRACE,JSON.stringify({check:binding.runId})+'\\n');
  return verify(directory,binding,{deadline:Date.now()+1600,probeTimeoutMs:400,...options});
}`;
const hooks=registerHooks({resolve(spec,context,next){
  if(context.parentURL?.endsWith('/managed-bridge.mjs')&&spec==='./direct-mcp.mjs')
    return {url:'data:text/javascript,'+encodeURIComponent(traced),shortCircuit:true};
  return next(spec,context);
}});
const {ManagedBridge}=await import('../../../stage/terminal-chat/managed-bridge.mjs');
hooks.deregister();
const owner=new ManagedBridge({directory:process.env.TERMINAL_CHAT_REGISTRY,runtimeFile:process.env.TERMINAL_CHAT_RUNTIME,directMcp:true,log(){}});
const write=owner.writeIntent.bind(owner);
owner.writeIntent=async intent=>{await write(intent);record({activation:intent.activateRequest});};
const code=Number(process.env.CLOSE_FIXTURE_CODE);
for await(const line of readline.createInterface({input:process.stdin})){
  const {id,params}=JSON.parse(line);
  try{
    await owner.open(params.sessionId,params.cwd,true,{mcpServers:params.mcpServers});
    process.stdout.write(JSON.stringify({id,result:{pid:process.pid,sessionId:params.sessionId}})+'\n');
  }catch(error){
    process.stdout.write(JSON.stringify({id,error:{code:error.code,message:error.message}})+'\n');
  }
}
process.exitCode=code;

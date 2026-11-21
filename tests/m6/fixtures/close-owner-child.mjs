import fs from 'node:fs';
import readline from 'node:readline';
import {registerHooks} from 'node:module';

const trace=process.env.CLOSE_FIXTURE_TRACE;
const record=row=>fs.appendFileSync(trace,JSON.stringify(row)+'\n');
const exitFixture=new URL('./close-owner-probe.mjs',import.meta.url).href;
const hooks=registerHooks({resolve(spec,context,next){
  if(context.parentURL?.endsWith('/managed-bridge.mjs')&&spec==='./direct-mcp.mjs')
    return {url:exitFixture,shortCircuit:true};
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

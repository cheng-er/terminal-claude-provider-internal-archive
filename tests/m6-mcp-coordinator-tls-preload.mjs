// Test-only seams for the real coordinator child. No product fault switches.
import fs from 'node:fs';
import https from 'node:https';
import {registerHooks} from 'node:module';
const fixtureFile=process.env.M6_COORDINATOR_TLS_FIXTURE;
if(!fixtureFile)throw Error('M6_COORDINATOR_TLS_FIXTURE required');
const fixture=JSON.parse(fs.readFileSync(fixtureFile,'utf8'));
const calls=fixture.calls;
export const record=(event,details={})=>{try{fs.appendFileSync(calls,JSON.stringify({event,...details})+'\n');}catch{}};

if(fixture.injectOwnerMismatch){
 const real=fs.promises.readFile.bind(fs.promises);let broken=false;
 fs.promises.readFile=async function(target,...args){
  if(!broken&&typeof target==='string'&&target.endsWith('coordinator.lock')){
   broken=true;const value=JSON.parse(await real(target,...args));return JSON.stringify({...value,token:'replaced-owner-token'});
  }
  return real(target,...args);
 };
}
if(fixture.injectServerErrorMs){
 const realCreate=https.createServer.bind(https);
 https.createServer=(options,handler)=>{
  const server=realCreate(options,handler);
  const timer=setTimeout(()=>{try{server.emit('error',Object.assign(Error('injected server error'),{code:'EINJECTED_SERVER_ERROR'}));}catch{}},fixture.injectServerErrorMs);
  if(typeof timer.unref==='function')timer.unref();
  return server;
 };
}

const sdkSource=`
import fs from 'node:fs';
const f=JSON.parse(fs.readFileSync(${JSON.stringify(fixtureFile)},'utf8'));
const log=(event,details={})=>fs.appendFileSync(f.calls,JSON.stringify({event,...details})+'\\n');
export class DaemonClient{
 constructor(){this.isConnected=false;log('construct');}
 getLastServerInfoMessage(){return {version:f.version};}
 subscribeConnectionStatus(fn){this.status=fn;return ()=>{};}
 async connect(){this.isConnected=true;this.status?.({status:'connected'});log('connect');}
 async close(){this.isConnected=false;log('close');}
 async listTerminals(){return {terminals:f.terminals??[]};}
 async fetchAgent(arg){const id=typeof arg==='string'?arg:arg.agentId;return {agent:f.agents?.[id]??null};}
 async createAgent(arg){log('create',{terminalId:arg.labels?.['terminal-chat.terminal']});return {id:'legacy-new'};}
 async refreshAgent(id){log('refresh',{agentId:id});}
 async archiveAgent(id){log('archive',{agentId:id});}
}
`;
const coordinatorSource=`
import * as real from URL_REAL;
import fs from 'node:fs';
const record=(event,details={})=>{try{fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({event,...details})+'\\n');}catch{}};
export async function createNativeMcpCoordinator(options){
 const value=await real.createNativeMcpCoordinator(options);
 const closeFailure=${JSON.stringify(!!fixture.injectCloseFailure)}?Object.assign(Error('MCP_SETTLEMENT_FAILED'),{code:'MCP_SETTLEMENT_FAILED'}):null;
 return Object.freeze({...value,
  tls(){return value.tls();},
  handle(req,res){record('mcp-handle',{url:req.url});return value.handle(req,res);},
  invalidate(){record('mcp-invalidate');return value.invalidate();},
  close(){record('mcp-close-start');if(closeFailure){record('mcp-close-error',{code:closeFailure.code});return Promise.reject(closeFailure);}return Promise.resolve(value.close()).then(()=>{record('mcp-close-end');},error=>{record('mcp-close-error',{code:error?.code??'MCP_CLOSE_FAILED'});throw error;});}
 });
}
`;
const listenerSource=`
import * as real from URL_REAL;
import fs from 'node:fs';
const record=(event,details={})=>{try{fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({event,...details})+'\\n');}catch{}};
export async function startNativeMcpTlsListener(options){
 const value=await real.startNativeMcpTlsListener(options);
 return Object.freeze({...value,
  stopAccepting(){record('listener-stop-accepting');return value.stopAccepting();},
  close(){record('listener-close-start');return Promise.resolve(value.close()).then(result=>{record('listener-close-end');return result;},error=>{record('listener-close-error',{code:error?.code??'MCP_TLS_LISTENER_CLOSE_FAILED'});throw error;});}
 });
}
`;
const sourceFor=(file,source)=>source.replace('URL_REAL',JSON.stringify(file+'?real'));
registerHooks({load(url,context,next){
 if(url.endsWith('/stage/terminal-chat/sdk.mjs'))return {format:'module',shortCircuit:true,source:sdkSource};
 if(url.endsWith('/stage/terminal-chat/native-mcp-coordinator.mjs'))return {format:'module',shortCircuit:true,source:sourceFor(url,coordinatorSource)};
 if(url.endsWith('/stage/terminal-chat/native-mcp-tls-listener.mjs'))return {format:'module',shortCircuit:true,source:sourceFor(url,listenerSource)};
 return next(url,context);
}});

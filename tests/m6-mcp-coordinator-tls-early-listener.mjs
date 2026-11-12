// Test-only early listener server error: emit after the real HTTPS server has
// started but before startNativeMcpTlsListener returns to the coordinator.
import https from 'node:https';
import {registerHooks} from 'node:module';
let server=null;
const realCreate=https.createServer.bind(https);
https.createServer=(...args)=>{server=realCreate(...args);return server;};
const fire=()=>{if(server)server.emit('error',Object.assign(Error('early listener error'),{code:'EEARLY_SERVER_ERROR'}));};
registerHooks({load(url,context,next){
 if(url.endsWith('/native-mcp-tls-listener.mjs?real'))return {format:'module',shortCircuit:true,source:`
import * as real from ${JSON.stringify(url+'-probe')};
export async function startNativeMcpTlsListener(options){
 const value=await real.startNativeMcpTlsListener(options);
 globalThis.__m6EarlyListenerError();
 await new Promise(resolve=>setTimeout(resolve,30));
 return value;
}
`};
 return next(url,context);
}});
globalThis.__m6EarlyListenerError=fire;

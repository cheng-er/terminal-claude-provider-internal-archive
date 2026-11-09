// Test boundary: actual 0.15.2 Claude resolver and authenticated isolated route.
import {claudeAgentHookProvider} from '../../probe/source-0.15.2/node_modules/@getpaseo/server/dist/server/terminal/agent-hooks/claude/claude.js';
export async function nativeHook(event,payload={}){
 const url=process.env.PASEO_TERMINAL_ACTIVITY_URL;
 if(!url||new URL(url).hostname!=='127.0.0.1'||new URL(url).port!=='6960')throw Error('Isolated activity URL required');
 const state=await claudeAgentHookProvider.resolveActivity({event,input:{isTTY:false,read:async()=>JSON.stringify(payload)}});
 if(!state)return {eventName:event,state:null};
 const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({terminalId:process.env.PASEO_TERMINAL_ID,token:process.env.PASEO_ACTIVITY_TOKEN,state})});
 if(r.status!==204)throw Error('Activity route rejected '+r.status);
 return {eventName:event,state,status:r.status};
}

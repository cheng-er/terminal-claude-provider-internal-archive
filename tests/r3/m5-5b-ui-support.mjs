import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
import {connect,click,js,shot,close,sleep} from './cdp.mjs';
export {click,js,shot,sleep};
export const root=import.meta.dirname,sample=JSON.parse(fs.readFileSync(new URL('./fixtures/m5-5b-records.json',import.meta.url),'utf8'));
export const wait=async(f,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){const x=await f();if(x)return x;await sleep(60);}throw Error('M5-5b UI timeout');};
export async function setup(){
 const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'m5-5b-ui',clientType:'cli',reconnect:{enabled:false}});await c.connect();let a,sid;
 const binding=()=>{try{return JSON.parse(fs.readFileSync(root+'/sol-registry/managed/'+sid+'.json'));}catch{return null;}};
 const events=()=>{try{return fs.readFileSync(root+'/logs/fake-'+binding().runId+'.ndjson','utf8').trim().split('\n').filter(Boolean).map(JSON.parse);}catch{return [];}};
 const control=async(op,extra={})=>{const nonce=randomUUID();fs.appendFileSync(root+'/fixture/control-'+binding().runId+'.ndjson',JSON.stringify({op,nonce,...extra})+'\n');await wait(()=>events().some(e=>e.nonce===nonce));};
 const w=await c.createWorkspace({source:{kind:'directory',path:root+'/fixture/cwd'},title:'M5-5b 验证'});fs.writeFileSync(root+'/fixture/workspace.json',JSON.stringify(w));a=await c.createAgent({workspaceId:w.workspace.id,config:{provider:'terminal-claude',cwd:root+'/fixture/cwd',title:'M5-5b 审批与子智能体',modeId:'default',model:'claude-opus-5-5',thinkingOptionId:'high'}});sid=a.persistence.sessionId;
 await wait(()=>binding()?.state==='running');await control('configure',{duration:60000});await c.sendAgentMessage(a.id,'initialize M5-5b',{messageId:randomUUID()});await wait(()=>events().some(e=>e.event==='submit'&&e.text==='initialize M5-5b'));await control('finish');await wait(async()=>(await c.fetchAgent(a.id)).agent.status==='idle');await connect();await click('[data-testid="workspace-tab-agent_'+a.id+'"]');
 return {c,a,sid,binding,events,control,body:()=>js('document.body.innerText'),timeline:async()=>(await c.fetchAgentTimeline(a.id,{limit:1000})).entries,emit:r=>control('emit-record',{type:r.type,content:r.message?.content??r.content,extra:Object.fromEntries(Object.entries(r).filter(([k])=>!['type','uuid','sessionId','message','timestamp'].includes(k)))}),bottom:()=>js('for(const e of document.querySelectorAll("div"))if(e.scrollHeight>e.clientHeight+50&&e.clientHeight>100)e.scrollTop=e.scrollHeight'),finish:async()=>{await c.archiveAgent(a.id).catch(()=>{});await c.close();await close();}};
}

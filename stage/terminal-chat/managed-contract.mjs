import fs from 'node:fs';
import {getClaudeManifestModels} from './vendor/claude-model-manifest.mjs';
import {isClaudeThinkingEffort} from './vendor/claude-thinking-rules.mjs';
export const catalog=getClaudeManifestModels().filter(m=>m.isSelectable!==false&&m.thinkingOptions?.some(o=>!['default','off','ultracode'].includes(o.id)));
export const modes=['default','acceptEdits','plan','bypassPermissions'];
const model=id=>{const m=catalog.find(m=>m.id===id);if(!m)throw Error('Unsupported model: '+id);return m;};
const efforts=m=>m.thinkingOptions.filter(o=>isClaudeThinkingEffort(o.id));
export function defaults(id=(catalog.find(m=>m.isDefault)??catalog[0]).id){const m=model(id);return {model:id,effort:m.defaultThinkingOptionId,mode:'default'};}
export function select(current,id,value){const next={...current};if(id==='model'){const m=model(value);next.model=value;if(!efforts(m).some(o=>o.id===next.effort))next.effort=m.defaultThinkingOptionId;}else if(id==='effort'){if(!efforts(model(next.model)).some(o=>o.id===value))throw Error('Unsupported effort');next.effort=value;}else if(id==='mode'){if(!modes.includes(value))throw Error('Unsupported mode');next.mode=value;}else throw Error('Unsupported config option');return next;}
export function configOptions(v){return [{id:'model',category:'model',name:'模型',type:'select',currentValue:v.model,options:catalog.map(m=>({value:m.id,name:m.label}))},{id:'effort',category:'thought_level',name:'思考强度',type:'select',currentValue:v.effort,options:efforts(model(v.model)).map(o=>({value:o.id,name:o.label}))},{id:'mode',category:'mode',name:'权限模式',type:'select',currentValue:v.mode,options:modes.map(value=>({value,name:value}))}];}
export function argv(v,resume){if(resume&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resume))throw Error('Invalid Claude session UUID');select(select(select(defaults(),'model',v.model),'effort',v.effort),'mode',v.mode);return ['--model',v.model,'--effort',v.effort,'--permission-mode',v.mode,...(resume?['--resume',resume]:[])];}
export const notice='Paseo 重启后发了一条自动续做消息，终端 Claude 不受影响，没有送进终端。如果这条是你发的，请再发一次。';
export function readResumePrompt(file,log=()=>{}){try{const c=JSON.parse(fs.readFileSync(file,'utf8'));return typeof c.agents?.resumePrompt==='string'?c.agents.resumePrompt:'Resume working.';}catch(e){log('resume-config-default',{code:e.code??'INVALID_JSON'});return 'Resume working.';}}
export class ResumeGuard{
 constructor(prompt='Resume working.',now=Date.now){this.prompt=prompt;this.now=now;this.sessions=new Map();}
 loaded(id){if(!this.sessions.has(id))this.sessions.set(id,{at:this.now(),seen:false});}
 intercept(id,text){const s=this.sessions.get(id);if(!s||s.seen)return false;s.seen=true;return this.now()-s.at<=120000&&this.now()>=s.at&&text.trim()===this.prompt;}
}
export function action(agent,binding){if(agent.archivedAt)return 'stop';if(binding.state==='archived')return 'resume';return 'keep';}

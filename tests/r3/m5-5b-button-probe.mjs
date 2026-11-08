import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {setup,wait,shot,js,click,sleep,root} from './m5-5b-ui-support.mjs';import {cdp} from './cdp.mjs';
const out={checks:[],facts:[]};let h;
try{
 h=await setup();const b=h.binding(),dir=path.join(root,'sol-registry/interactions',b.runId);fs.mkdirSync(dir,{recursive:true});
 for(const count of [1,3]){
  const id='button-probe-'+count,lines=['Bash(npm test:*) → 本项目，仅本机（.claude/settings.local.json）','Read(project/**) → 本项目，随项目共享（.claude/settings.json）','Edit(global/**) → 所有项目，写入全局配置 ~/.claude/settings.json'].slice(0,count),name='总是允许：'+lines.join('；');
  const row={id,state:'pending',questionIndex:0,deadline:Date.now()+120000,context:{terminalId:b.terminalId,runEpoch:b.runId,sessionId:h.sid},params:{sessionId:h.sid,toolCall:{toolCallId:id,title:'长按钮布局实测 '+count+' 条规则',kind:'execute',status:'pending',rawInput:{command:'echo safe'},content:[]},options:[{optionId:'allow_once',name:'允许这一次',kind:'allow_once'},{optionId:'allow_always',name,kind:'allow_always'},{optionId:'reject_once',name:'拒绝',kind:'reject_once'}]}};
  const file=path.join(dir,id+'.json');fs.writeFileSync(file,JSON.stringify(row));await wait(async()=>(await h.body()).includes(name));
  for(const width of [1440,390]){
   await cdp('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});await sleep(350);
   const metrics=await js(`(()=>{const e=document.querySelector('[data-testid="permission-request-action-allow_always"]');e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {text:e.innerText,rect:r.toJSON(),scrollWidth:e.scrollWidth,clientWidth:e.clientWidth,scrollHeight:e.scrollHeight,clientHeight:e.clientHeight,whiteSpace:s.whiteSpace,overflow:s.overflow,textOverflow:s.textOverflow,html:e.outerHTML,body:document.body.innerText};})()`);
   assert.equal(metrics.text,name);const shotName='m5-5b-button-'+count+'-'+width;await shot(shotName);out.facts.push({count,width,name,metrics,shot:shotName+'.png'});out.checks.push('observed '+count+' rules at '+width+'px');
  }
  await js(`(()=>{const e=[...document.querySelectorAll('button')].find(e=>e.innerText==='拒绝');if(!e)throw Error('Missing visible reject');e.click();})()`);await wait(()=>fs.existsSync(file.replace(/\.json$/,'.answer')));row.state='answered';row.httpFinished=true;row.completion={update:{sessionUpdate:'tool_call_update',toolCallId:id,status:'completed'}};fs.writeFileSync(file,JSON.stringify(row));await wait(async()=>!(await h.body()).includes(name));
 }
}catch(e){out.error=e.stack;process.exitCode=1;}finally{if(h)await h.finish();fs.writeFileSync(new URL('../../logs/m5-5b-button-probe.json',import.meta.url),JSON.stringify(out,null,2));console.log(JSON.stringify({checks:out.checks,error:out.error}));}

import fs from 'node:fs';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {setup,wait,shot,sleep,click,js} from './m5-5b-ui-support.mjs';import {cdp} from './cdp.mjs';
const out={checks:[],facts:{cards:[]}};let h;
const pending=(id,except)=>wait(async()=>((await h.c.fetchAgent(h.a.id)).agent.pendingPermissions??[]).find(p=>p.metadata?.toolCallId===id&&p.id!==except));
const choose=async(p,label)=>{const a=p.actions.find(a=>a.label===label);assert(a,'action '+label);await click('[data-testid="permission-request-action-'+a.id+'"]');};
async function inspect(p,q,name){
 const selectors=p.actions.map(a=>'[data-testid="permission-request-action-'+a.id+'"]');
 await wait(async()=>{await h.bottom();return js('!!document.querySelector('+JSON.stringify(selectors[0])+')');});await sleep(250);
 const data=await js(`(()=>{const selectors=${JSON.stringify(selectors)},q=${JSON.stringify(q)},buttons=selectors.map(s=>document.querySelector(s));let card=buttons[0];while(card&&!(card.innerText.includes(q.question)&&buttons.every(b=>card.contains(b))))card=card.parentElement;if(!card)throw Error('Missing card with question and actions');const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};const ancestors=[];for(let e=buttons[0],i=0;e&&i<7;e=e.parentElement,i++)ancestors.push({testId:e.getAttribute('data-testid'),rect:rect(e),border:getComputedStyle(e).borderWidth});return {card:rect(card),text:card.innerText,html:card.outerHTML,buttons:buttons.map(e=>({text:e.innerText,rect:rect(e),scrollWidth:e.scrollWidth,clientWidth:e.clientWidth})),ancestors,viewport:{width:innerWidth,height:innerHeight},detail:${JSON.stringify(p.detail)}};})()`);
 out.facts.cards.push({name,...data});
 assert.equal(data.text.split(q.question).length-1,1,'question appears exactly once');assert(data.card.left>=-1&&data.card.right<=data.viewport.width+1,'card inside viewport');
 for(const b of data.buttons){assert(b.rect.width>0&&b.rect.height>0,'visible button');assert(b.rect.left>=data.card.left-1&&b.rect.right<=data.card.right+1&&b.rect.top>=data.card.top-1&&b.rect.bottom<=data.card.bottom+1,'button inside card: '+b.text);assert(b.scrollWidth<=b.clientWidth+1,'button text fits: '+b.text);}
 for(const o of q.options.filter(o=>o.description))assert(data.text.includes('· '+o.label+'：'+o.description),'description visible: '+o.label);
 if(!q.options.some(o=>o.description)){assert.equal(p.detail.type,'plain_text');assert(data.text.includes(q.multiSelect?'选择所需选项后提交。':'请选择下方选项。'));assert(!data.text.includes('"questions"'),'no raw input JSON fallback');}
 await shot(name);return data;
}
try{
 h=await setup();
 for(const width of [1440,390]){
  await cdp('Emulation.setDeviceMetricsOverride',{width,height:width===390?844:1000,deviceScaleFactor:1,mobile:width===390});
  for(const kind of ['single','multi','empty-single','empty-multi']){
   const multiSelect=kind.endsWith('multi'),empty=kind.startsWith('empty'),question='RW3 '+width+' '+kind+'：请选择方案';
   const options=empty?[{label:'甲'},{label:'乙'}]:[{label:'方案甲',description:'优先保留当前行为并逐项核对显示效果，确认按钮边界与卡片一致。'.repeat(7)},{label:'方案乙',description:'采用另一种布局，完成后记录核对结果。'},{label:'暂不调整'}];
   const q={question,multiSelect,options},id='rw3-question-'+randomUUID();await h.control('interaction',{id,toolName:'AskUserQuestion',toolInput:{questions:[q]}});let p=await pending(id);
   await inspect(p,q,'m5-6-rw3-'+width+'-'+kind);
   if(multiSelect){await choose(p,'选 '+options[0].label);p=await pending(id,p.id);await inspect(p,q,'m5-6-rw3-'+width+'-'+kind+'-selected');await choose(p,'提交');}else await choose(p,options[0].label);
   const response=await wait(()=>h.events().find(e=>e.event==='hook-response'&&e.id===id));assert.equal(JSON.parse(response.body).hookSpecificOutput.updatedInput.answers[question],options[0].label);
   await wait(async()=>!((await h.c.fetchAgent(h.a.id)).agent.pendingPermissions??[]).some(p=>p.metadata?.toolCallId===id));
   out.checks.push(width+'px '+kind+' card contains buttons descriptions and one question; exact label answer');
  }
 }
}catch(error){out.error=error.stack;out.facts.failureDom=await js('document.body.innerText').catch(()=>null);await shot('m5-6-rw3-question-failure').catch(()=>{});process.exitCode=1;}
finally{if(h)await h.finish();fs.writeFileSync(new URL('../../logs/m5-6-rw3-question-ui.json',import.meta.url),JSON.stringify(out,null,2));console.log(JSON.stringify({checks:out.checks,error:out.error}));}

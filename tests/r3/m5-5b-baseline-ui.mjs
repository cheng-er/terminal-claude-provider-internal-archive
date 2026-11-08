import fs from 'node:fs';import assert from 'node:assert/strict';
import {setup,sample,wait,shot,sleep} from './m5-5b-ui-support.mjs';
const out={checks:[],facts:{}};let h;
try{
 h=await setup();await h.control('mode',{mode:'busy'});await h.emit(sample.notification);await h.control('emit',{text:'placeholder autonomous reply'});await wait(async()=>(await h.body()).includes('placeholder autonomous reply'));await sleep(1500);out.facts.status=(await h.c.fetchAgent(h.a.id)).agent.status;out.facts.timeline=await h.timeline();out.facts.dom=await h.body();await h.bottom();await shot('m5-5b-baseline-autonomous-status');assert.equal(out.facts.status,'idle');assert(!out.facts.timeline.some(e=>e.item.type==='tool_call'&&e.item.status==='running'));out.checks.push('B5a autonomous continuation stays idle despite fake terminal being busy');assert(!out.facts.dom.includes('placeholder completion'));out.checks.push('B5a drops task notification while assistant reply is visible');
}catch(e){out.error=e.stack;process.exitCode=1;}finally{if(h)await h.finish();fs.writeFileSync(new URL('../../logs/m5-5b-baseline-ui.json',import.meta.url),JSON.stringify(out,null,2));console.log(JSON.stringify(out));}

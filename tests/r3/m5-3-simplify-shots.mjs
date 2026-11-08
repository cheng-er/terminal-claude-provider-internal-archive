import fs from 'node:fs';
const file=new URL('./m5-3-scenarios.mjs',import.meta.url);let source=fs.readFileSync(file,'utf8');
const start=source.indexOf('await wait(()=>ui.js(\'document.body.innerText.includes("已创建 1 项任务")\'))');
const end=source.indexOf(";check('plan, recorded thinking",start);
if(start<0||end<start)throw Error('Missing screenshot-only boundary');
source=source.slice(0,start)+`out.facts.extrasDom=await ui.js('document.body.innerText');await focusText('0/1 项任务');await ui.shot('m5-3-plan-thinking-usage')`+source.slice(end);
fs.writeFileSync(file,source);

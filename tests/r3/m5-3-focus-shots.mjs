import fs from 'node:fs';
const file=new URL('./m5-3-scenarios.mjs',import.meta.url);let source=fs.readFileSync(file,'utf8');
source=source.replace("await reply(await pending(plan),'allow','allow_once')",`const planChooser=await pending(plan);await wait(()=>ui.js('document.body.innerText.includes("M5-3 计划正文")'));await focusText('M5-3 计划正文');await ui.shot('m5-3-plan-approval');await reply(planChooser,'allow','allow_once')`);
source=source.replace("await focusText('M5-3 计划正文');await ui.shot('m5-3-plan-thinking-usage')",`await ui.js('for(const b of [...document.querySelectorAll("button")])if(/^(运行了|使用了)/.test(b.innerText.trim())&&b.getAttribute("aria-expanded")!=="true")b.click()');out.facts.extrasDom=await ui.js('document.body.innerText');await focusText('ExitPlanMode');await ui.shot('m5-3-plan-thinking-usage')`);
fs.writeFileSync(file,source);

import fs from 'node:fs';
const file=new URL('./m5-3-scenarios.mjs',import.meta.url);let source=fs.readFileSync(file,'utf8');
source=source.replace(`await ui.js('for(const b of [...document.querySelectorAll("button")])if(/^(运行了|使用了)/.test(b.innerText.trim())&&b.getAttribute("aria-expanded")!=="true")b.click()');out.facts.extrasDom=await ui.js('document.body.innerText');await focusText('ExitPlanMode')`,
`await wait(()=>ui.js('document.body.innerText.includes("已创建 1 项任务")'));await ui.js('[...document.querySelectorAll("button")].filter(b=>/^(运行了|使用了)/.test(b.innerText.trim())&&b.getBoundingClientRect().height).at(-1).click()');await wait(()=>ui.js('document.body.innerText.includes("ExitPlanMode")'));out.facts.extrasDom=await ui.js('document.body.innerText');await focusText('ExitPlanMode')`);
fs.writeFileSync(file,source);

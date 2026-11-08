import fs from 'node:fs';
const file=new URL('./m5-3-scenarios.mjs',import.meta.url);let s=fs.readFileSync(file,'utf8');
s=s.replace("await wait(()=>ui.js('document.body.innerText.includes(\"已过期，已拒绝\")'));",`out.facts.expiryGroups=await ui.js('[...document.querySelectorAll("button")].map(b=>({text:b.innerText,testid:b.getAttribute("data-testid"),expanded:b.getAttribute("aria-expanded")})).filter(b=>/运行了|使用了/.test(b.text))');await ui.js('for(const b of [...document.querySelectorAll("button")])if(/^(运行了|使用了)/.test(b.innerText.trim())&&b.getAttribute("aria-expanded")!=="true")b.click()');await wait(()=>ui.js('document.body.innerText.includes("已过期，已拒绝")'));await ui.shot('m5-3-expired');`);
s=s.replace("some(i=>i?.type==='plan')","some(i=>i?.type==='todo')");
s=s.replace("out.facts.planItems=items.filter(i=>JSON.stringify(i).includes(plan));","out.facts.planItems=items.filter(i=>i?.callId===plan);assert.equal(out.facts.planItems.length,1);");
fs.writeFileSync(file,s);

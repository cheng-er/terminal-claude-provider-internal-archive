import fs from 'node:fs';
const file=new URL('./m5-3-scenarios.mjs',import.meta.url);let source=fs.readFileSync(file,'utf8');
source=source.replace(`await ui.js('[...document.querySelectorAll("button")].filter(b=>/^(运行了|使用了)/.test(b.innerText.trim())&&b.getBoundingClientRect().height).at(-1).click()')`,
`await ui.js('[...document.querySelectorAll("button")].filter(b=>/^(运行了|使用了)/.test(b.innerText.trim())&&b.getBoundingClientRect().height).at(-1).setAttribute("data-m5-extras","true")');await ui.click('[data-m5-extras]')`);
fs.writeFileSync(file,source);

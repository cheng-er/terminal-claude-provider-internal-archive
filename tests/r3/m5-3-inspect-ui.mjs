import fs from 'node:fs';import {connect,click,js,close,sleep,shot} from './cdp.mjs';
const info=JSON.parse(fs.readFileSync(new URL('./fixture/m5-agent.json',import.meta.url)));
try{await connect();await click('[data-testid="workspace-tab-agent_'+info.agentId+'"]');await sleep(700);
 console.log(JSON.stringify(await js(`[...document.querySelectorAll('button')].filter(b=>/^(运行了|使用了)/.test(b.innerText.trim())).map(b=>({text:b.innerText,html:b.outerHTML.slice(0,1300),parent:b.parentElement.outerHTML.slice(0,400),rect:JSON.stringify(b.getBoundingClientRect())}))`)));
 console.log(JSON.stringify(await js(`document.body.innerText`)));
 await shot('m5-3-debug-extras');
}finally{await close();}

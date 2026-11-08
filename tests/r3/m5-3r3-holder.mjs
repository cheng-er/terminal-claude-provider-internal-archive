import {processCreated} from '../../stage/terminal-chat/process-created.mjs';
console.log(JSON.stringify({pid:process.pid,processCreated:await processCreated(process.pid)}));
process.stdin.resume();process.stdin.once('data',()=>process.exit(0));

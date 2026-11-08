import http from 'node:http';import fs from 'node:fs';import {HookInteractions} from '../../stage/terminal-chat/hook-interactions.mjs';import {createHookHandler} from '../../stage/terminal-chat/hook-server.mjs';
const directory=process.argv[2],interactions=new HookInteractions({directory,pollMs:5}),server=http.createServer(createHookHandler({directory,interactions}));
if(Number(process.env.M5_S1_READY_DELAY_MS)>0)interactions.ready=interactions.ready.then(()=>new Promise(resolve=>setTimeout(resolve,Number(process.env.M5_S1_READY_DELAY_MS))));
interactions.ready.then(()=>fs.writeFileSync(directory+'/owner-ready.json',JSON.stringify({at:Date.now(),owner:interactions.owner})));
// The printed port is this fixture's ready signal, not just a bound socket.
// Keep the parent test's four-second pending-mailbox deadline unchanged.
await interactions.ready;
server.listen(0,'127.0.0.1',()=>console.log(server.address().port));
// Intentional abrupt owner exit, with no close/finally settlement.
process.stdin.once('data',()=>process.exit(0));

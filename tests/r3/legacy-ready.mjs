import fs from 'node:fs';import {aid,sleep} from './common.mjs';
const end=Date.now()+30000;for(const name of ['r1-beta','r1-zeta']){while(true){try{if(aid(name))break;}catch{}if(Date.now()>end)throw Error('No legacy binding '+name);await sleep(100);}}console.log('legacy bindings ready');

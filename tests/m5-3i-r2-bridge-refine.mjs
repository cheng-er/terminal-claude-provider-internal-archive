import fs from 'node:fs';
const file='m5/stage/terminal-chat/managed-bridge.mjs';let s=fs.readFileSync(file,'utf8');
const old="  if(b&&b.state!=='recovery-missing'";if(!s.includes(old))throw Error('binding guard missing');s=s.replace(old,"  if(!handoff&&b&&b.state!=='recovery-missing'");fs.writeFileSync(file,s);

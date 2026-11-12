import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname),pair=JSON.parse(fs.readFileSync(path.join(root,'field-pair-current.json'))),group=pair.groups.find(g=>g.name===process.argv[2]);assert(group);
const client=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-field-'+group.name,clientType:'cli',appVersion:pair.version,reconnect:{enabled:false}}),stages=[];
setTimeout(()=>{console.error('Field probe exceeded deadline');process.exit(1);},45000).unref();
const read=()=>JSON.parse(fs.readFileSync(group.file,'utf8'));
const capture=name=>{const record=read();stages.push({name,record});fs.writeFileSync(path.join(group.arm,name+'.json'),JSON.stringify(record,null,2));};
async function wait(label,test){for(let i=0;i<150;i++){if(await test())return;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out '+label);}
try{
 await client.connect();const before=(await client.fetchAgent(group.id)).agent;assert.equal(before.id,group.id);capture('cold');
 const refresh=await client.refreshAgent(group.id);assert(!refresh.error,refresh.error);
 await wait('actual ACP session/load',()=>fs.existsSync(path.join(group.arm,'opens.ndjson'))&&fs.readFileSync(path.join(group.arm,'opens.ndjson'),'utf8').includes('session/load'));
 await new Promise(r=>setTimeout(r,300));capture('ready');
 await client.updateAgent(group.id,{name:'M6 field renamed'});await wait('title disk',()=>read().title==='M6 field renamed');capture('title');
 await client.setAgentMode(group.id,'acceptEdits');await wait('config disk',()=>read().config?.modeId==='acceptEdits'||read().lastModeId==='acceptEdits');capture('config');
 const turns=path.join(group.arm,'turns.ndjson');await client.sendAgentMessage(group.id,'M6 synthetic field turn');await wait('turn sent',()=>fs.existsSync(turns));await wait('turn idle',async()=>(await client.fetchAgent(group.id)).agent.status==='idle');await new Promise(r=>setTimeout(r,300));capture('turn');
 const after=(await client.fetchAgent(group.id)).agent;assert.equal(after.id,group.id);console.log(JSON.stringify({arm:group.name,stages:stages.map(s=>s.name),idPreserved:true,actualLoad:true,configUpdated:true,turnCompleted:true}));
}finally{fs.writeFileSync(path.join(group.arm,'stages.json'),JSON.stringify(stages,null,2));await client.close();}

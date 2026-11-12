import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),registry=path.join(root,'pty-registry'),version=JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname,'../../stage/terminal-chat/vendor/VERSION.json'))).paseoVersion;
const client=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-terminal-cli',clientType:'cli',appVersion:version,reconnect:{enabled:false}}),results=[];
setTimeout(()=>{console.error('Terminal CLI deadline');process.exit(1);},55000).unref();
async function wait(label,test){for(let i=0;i<350;i++){const value=await test();if(value){results.push({label,passed:true});return value;}await new Promise(r=>setTimeout(r,100));}throw Error('Timed out '+label);}
const unknowns=()=>fs.readdirSync(path.join(registry,'native-send-receipts')).flatMap(sessionId=>nativeRunStatus({directory:registry,sessionId})).filter(row=>row.phase==='unknown').map(row=>row.attemptId).sort();
try{
 const before=unknowns();assert(before.length>0);await client.connect();const cwd=path.join(root,'terminal-cli-project');fs.mkdirSync(cwd,{recursive:true});
 const parent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 terminal CLI parent'}}),target=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 terminal CLI target'}});
 fs.writeFileSync(path.join(root,'pty-fake','cli-request-'+parent.id+'.json'),JSON.stringify({parentId:parent.id,targetId:target.id,prompt:'M6 real terminal descendant CLI'}));
 await client.sendAgentMessage(parent.id,'M6_RUN_CLI');
 await wait('new healthy session starts despite another unknown receipt',async()=>(await client.fetchAgent(parent.id)).agent.status==='running');
 const resultFile=path.join(root,'pty-fake','cli-result-'+parent.id+'.json');const done=await wait('actual PTY fake Claude child runs official default CLI to completion',()=>fs.existsSync(resultFile)?JSON.parse(fs.readFileSync(resultFile)):null);
 assert.equal(done.code,0);assert.equal(done.sourceAgentId,parent.id);assert.equal(done.hasUnreviewedNodeOptions,false);assert.match(done.stdout,/completed/i);
 await wait('caller native lifecycle ends after terminal child finishes',async()=>(await client.fetchAgent(parent.id)).agent.status==='idle');
 const targetBinding=JSON.parse(fs.readFileSync(path.join(registry,'managed',terminalSessionId(target.persistence)+'.json'))),entries=JSON.parse(fs.readFileSync(path.join(registry,'delivery',targetBinding.runId+'.json'))).entries;
 assert(entries.some(row=>row.source===parent.id&&row.human===false&&row.state==='delivered'));assert.deepEqual(unknowns(),before);results.push({label:'terminal descendant keeps true sender and earlier unknown evidence untouched',passed:true});
 console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'terminal-cli-results.json'),JSON.stringify(results,null,2));await client.close();}

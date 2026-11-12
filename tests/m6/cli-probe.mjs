import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),registry=path.join(root,'pty-registry');
const daemon=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-direct-cli-probe',clientType:'cli',appVersion:'0.16.0-beta.1',reconnect:{enabled:false}});
const results=[];
setTimeout(()=>{console.error('CLI deadline');process.exit(1);},65000).unref();
async function wait(label,read){for(let i=0;i<300;i++){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);}
try{
 await daemon.connect();const cwd=path.join(root,'cli-project');fs.mkdirSync(cwd,{recursive:true});
 const caller=await daemon.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 direct CLI caller'}});
 const target=await daemon.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 direct CLI target'}});
 await daemon.sendAgentMessage(caller.id,'M6 setup caller');
 const file=path.join(registry,'managed',terminalSessionId(caller.persistence)+'.json');
 const binding=await wait('caller managed terminal ready',()=>{try{const row=JSON.parse(fs.readFileSync(file,'utf8'));return row.state==='running'?row:null;}catch{return null;}});
 await wait('caller setup idle',async()=>(await daemon.fetchAgent(caller.id)).agent.status==='idle');
 const job=JSON.parse(fs.readFileSync(path.join(registry,'launch',binding.runId+'.json'),'utf8'));
 assert.equal(path.resolve(job.nativeIdentity.env.PASEO_HOME),path.join(root,'home'));
 const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('PASEO_'))delete env[key];
 env.ELECTRON_RUN_AS_NODE='1';env.PASEO_TERMINAL_ID=binding.terminalId;env.PASEO_WORKSPACE_ID=binding.terminalWorkspaceId;
 const runner=path.join(registry,'launch',binding.runId+'.bin/paseo-runner.mjs');
 const started=Date.now();const child=spawn('C:/Program Files/nodejs/node.exe',[runner,'send',target.id,'M6 actual CLI child','--json'],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';child.stdout.on('data',bytes=>stdout+=bytes);child.stderr.on('data',bytes=>stderr+=bytes);
 const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
 const elapsedMs=Date.now()-started;
 fs.writeFileSync(path.join(root,'direct-cli.stdout.log'),stdout);fs.writeFileSync(path.join(root,'direct-cli.stderr.log'),stderr);
 assert.equal(code,0);assert.match(stdout,/completed/i);assert(elapsedMs>=5000);
 results.push({label:'official CLI default waits for actual child completion',passed:true,elapsedMs,exitCode:code});
 const targetBinding=JSON.parse(fs.readFileSync(path.join(registry,'managed',terminalSessionId(target.persistence)+'.json'),'utf8'));
 const entries=JSON.parse(fs.readFileSync(path.join(registry,'delivery',targetBinding.runId+'.json'),'utf8')).entries;
 assert(entries.some(entry=>entry.source===caller.id&&entry.human===false&&entry.state==='delivered'));
 results.push({label:'CLI target receives correct agent provenance on isolated daemon',passed:true});
 fs.writeFileSync(path.join(root,'direct-cli-agents.json'),JSON.stringify({caller,target},null,2));
 console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'direct-cli-results.json'),JSON.stringify(results,null,2));await daemon.close();}

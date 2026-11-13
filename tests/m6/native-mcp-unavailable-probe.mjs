import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(process.env.M6_HTTPS_ROOT??'');
if(!root||!fs.existsSync(path.join(root,'run.json')))throw Error('M6_HTTPS_ROOT required');
const exitFile=process.env.M6_PROBE_EXIT_FILE;process.on('exit',code=>{try{if(exitFile)fs.writeFileSync(exitFile,String(code));}catch{}});
const run=JSON.parse(fs.readFileSync(path.join(root,'run.json'),'utf8')),registry=path.join(root,'registry'),fake=path.join(root,'fake'),results=[];
const client=new DaemonClient({url:run.daemonUrl,clientId:'m6-mcp-unavailable',clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const wait=async(label,read,timeout=90000)=>{const end=Date.now()+timeout;while(Date.now()<end){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);};
let parent;
try{
 await client.connect();const cwd=path.join(root,'unavailable-project');fs.mkdirSync(cwd,{recursive:true});parent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 MCP unavailable terminal'}});
 const sid=terminalSessionId(parent.persistence),binding=()=>read(path.join(registry,'managed',sid+'.json'));
 const status=await wait('coordinator publishes unavailable status',()=>{const row=read(path.join(registry,'native-mcp-status.json'));return row?.state==='unavailable'?row:null;});
 const bound=await wait('terminal starts despite unavailable MCP',()=>{const b=binding();return b?.state==='running'&&b.terminalId?b:null;});
 assert.equal(bound.nativeMcpLaunchContext,undefined);
 const notice=await wait('binding carries MCP unavailable notice',()=>{const b=binding();return b?.notice?.kind==='mcp-control-unavailable'?b.notice:b?.mcpAvailability?.source==='native-mcp-control'?b.mcpAvailability:null;});
 const event=await wait('synthetic terminal starts without --mcp-config',()=>fs.existsSync(path.join(fake,'process.ndjson'))?fs.readFileSync(path.join(fake,'process.ndjson'),'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)).find(row=>row.agentId===parent.id&&row.event==='started-process'):null);
 assert.equal(event.mcpConfigPresent,false);assert.equal(event.nodeExtraCaCertsKeys,0);
 const holderPid=run.holderPid??JSON.parse(fs.readFileSync(path.join(root,'start.json'),'utf8')).holderPid;assert(Number.isSafeInteger(holderPid));
 assert(fs.existsSync(path.join(root,'logs','holder.stdout.log')));
 fs.writeFileSync(path.join(root,'logs','mcp-unavailable.json'),JSON.stringify({status,binding:{state:bound.state,terminalId:bound.terminalId,nativeMcpLaunchContext:bound.nativeMcpLaunchContext??null,mcpAvailability:bound.mcpAvailability??null,notice:bound.notice??null},notice,started:event,holderPid},null,2));
 console.log(JSON.stringify({results,passed:true,status,notice,started:event},null,2));
}finally{fs.writeFileSync(path.join(root,'logs','mcp-unavailable-results.json'),JSON.stringify({results,parentId:parent?.id},null,2));await client.close();}

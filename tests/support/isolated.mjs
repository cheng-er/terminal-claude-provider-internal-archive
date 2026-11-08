import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
export class IsolatedEnvironment {
 constructor({work,runRoot,env}){Object.assign(this,{work,runRoot,env});this.cwd=path.join(work,'tests/r3');this.commands=[];}
 async command(program,args,label){const log=path.join(this.runRoot,'s1t-environment-'+label+'.log'),c=spawn(program,args,{cwd:this.cwd,env:this.env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';for(const stream of [c.stdout,c.stderr])stream.on('data',b=>{output+=b;});c.once('exit',()=>setTimeout(()=>{c.stdout.destroy();c.stderr.destroy();},150));const exit=await new Promise((resolve,reject)=>{c.on('error',reject);c.on('close',resolve);});fs.writeFileSync(log,JSON.stringify({program,args,exit})+'\n'+output);this.commands.push({program,args,exit,log});if(exit!==0)throw Error(label+' failed '+exit+': '+output.slice(-2400));return output;}
 async create(){
  // start.ps1 checks port 6960; check both ports before creating anything.
  await this.command('powershell',['-NoProfile','-Command',"if(Get-NetTCPConnection -LocalPort 6960,18460 -State Listen -ErrorAction SilentlyContinue){throw 'isolated port occupied'}"],'ports');
  await this.command(process.execPath,['m5-setup.mjs'],'setup');
  const runtimeFile=path.join(this.cwd,'sol-registry/terminal-chat-runtime.json'),runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));delete runtime.hookPort;runtime.externalHookPort=18460;fs.writeFileSync(runtimeFile,JSON.stringify(runtime,null,2));
  // The supported start script retains its provider/config/log assertions. Its
  // preload is rebound to an equivalent strict run-root implementation.
  const preload=path.join(this.work,'tests/isolation-preload.mjs');fs.copyFileSync(path.join(import.meta.dirname,'isolation-preload.mjs'),preload);
  let start=fs.readFileSync(path.join(this.cwd,'start.ps1'),'utf8');start=start.replace("$env:NODE_OPTIONS='--import=\"'+$safetyModule+'\"'","$env:NODE_OPTIONS='--import=\"'+$safetyModule+'\" --import=\"'+$env:M5_GUARD_URI+'\"'");fs.writeFileSync(path.join(this.cwd,'start.ps1'),start);
  this.env.M5_GUARD_URI=pathToFileURL(path.join(this.runRoot,'runtime-guard.mjs')).href;
  await this.command('powershell',['-NoProfile','-ExecutionPolicy','Bypass','-File','start.ps1','-PreserveConfig'],'start');
  await this.command('powershell',['-NoProfile','-ExecutionPolicy','Bypass','-File','m5-3g-r2-start-web.ps1'],'web');
  const config=JSON.parse(fs.readFileSync(path.join(this.work,'paseo-home-r4/config.json'),'utf8'));
  const disabled=Object.entries(config.agents.providers).filter(([k,v])=>k!=='terminal-claude'&&v.enabled===false).map(([k])=>k);
  const log=fs.readFileSync(path.join(this.work,'paseo-home-r4/daemon.log'),'utf8');
  if(disabled.length!==12||config.pluginsEnabled!==false||config.daemon.usage.enabled!==false||!log.includes('M5 isolation enforced')||/"pluginId":"claude-usage-source"|"provider":"claude"|"msg":"Loaded plugin"/.test(log))throw Error('Runtime isolation proof failed');
  const versions=[...new Set([...log.matchAll(/"daemonVersion":"([^"]+)"/g)].map(m=>m[1]))];if(!versions.length||versions.some(v=>v!=='0.15.2'))throw Error('Unexpected isolated Paseo version');
  this.proof={disabled,pluginsEnabled:false,usageEnabled:false,fakeOnly:true,forbiddenEvents:0,versions,externalHookPort:18460};
  fs.writeFileSync(path.join(this.runRoot,'isolation.json'),JSON.stringify(this.proof,null,2));return this;
 }
 async close(){
  await this.command('powershell',['-NoProfile','-ExecutionPolicy','Bypass','-File','m5-3g-r2-cleanup.ps1'],'cleanup');
  await this.command('powershell',['-NoProfile','-ExecutionPolicy','Bypass','-File','m5-3g-r2-health.ps1'],'health');
  const health=JSON.parse(fs.readFileSync(path.join(this.work,'logs/m5-3g-r2-health.json'),'utf8').replace(/^\uFEFF/,''));
  if(health.listenerCount!==0||health.remainingOwnedCount!==0)throw Error('Isolated process/listener cleanup failed');return health;
 }
}

import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
import * as commands from '../../stage/terminal-chat/commands.mjs';
const temp=t=>{const directory=fs.mkdtempSync(path.join(process.env.TEMP,'m5-5a-c1-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));return directory;};
const deadPid=async()=>{const c=spawn(process.execPath,['-e','process.exit(0)'],{windowsHide:true,stdio:'ignore'}),pid=c.pid;await new Promise((r,j)=>{c.once('error',j);c.once('close',r);});return pid;};
test('M5-5a-c1 command cache reclaims only expired locks of a confirmed dead process',async t=>{
 assert.equal(typeof commands.NativeCommands,'function');const directory=temp(t),pid=await deadPid(),cwd=directory+'/cwd';let now=1000,fetches=0;
 const c=new commands.NativeCommands({directory,now:()=>now,staleMs:100,timeoutMs:20,fetch:async()=>{fetches++;return [{name:'recovered',description:'native'}];}});t.after(()=>c.close());fs.mkdirSync(c.directory,{recursive:true});const lock=path.join(c.directory,c.key(cwd)+'.lock');
 fs.writeFileSync(lock,JSON.stringify({pid,token:'dead-young',at:now-50}));const fallback=await commands.discoverCommands();c.open(cwd,{fresh:true,fallback});await c.idle();assert.equal(fetches,0);assert(fs.existsSync(lock),'young lock retained');
 now+=200;c.open(cwd,{fresh:true,fallback});await c.idle();assert.equal(fetches,1,'dead expired lock must allow refresh');assert(!fs.existsSync(lock));assert(c.open(cwd,{fallback}).commands.some(x=>x.name==='recovered'));
});
test('M5-5a-c1 command cache never reclaims a live or unverifiable lock owner',async t=>{
 assert.equal(typeof commands.NativeCommands,'function');const directory=temp(t),cwd=directory+'/cwd';let fetches=0;const c=new commands.NativeCommands({directory,now:()=>100000,staleMs:1,timeoutMs:15,fetch:async()=>{fetches++;return [];}});t.after(()=>c.close());fs.mkdirSync(c.directory,{recursive:true});const file=path.join(c.directory,c.key(cwd)+'.lock'),fallback=await commands.discoverCommands();
 for(const owner of [{pid:process.pid,token:'alive',at:0},{pid:-1,token:'unknown',at:0}]){fs.writeFileSync(file,JSON.stringify(owner));c.open(cwd,{fresh:true,fallback});await c.idle();assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),owner);assert.equal(fetches,0);}
});
test('M5-5a-c1 competing cache instances recover one dead lock with one fetch',async t=>{
 assert.equal(typeof commands.NativeCommands,'function');const directory=temp(t),pid=await deadPid(),cwd=directory+'/cwd';let calls=0;const options={directory,now:()=>100000,staleMs:10,timeoutMs:1000,fetch:async()=>{calls++;await new Promise(r=>setTimeout(r,100));return [{name:'one',description:'one'}];}},a=new commands.NativeCommands(options),b=new commands.NativeCommands(options);t.after(async()=>{await a.close();await b.close();});fs.mkdirSync(a.directory,{recursive:true});fs.writeFileSync(path.join(a.directory,a.key(cwd)+'.lock'),JSON.stringify({pid,token:'dead',at:0}));const fallback=await commands.discoverCommands(),updates=[];a.open(cwd,{fresh:true,fallback,onUpdate:x=>updates.push(x)});b.open(cwd,{fresh:true,fallback,onUpdate:x=>updates.push(x)});await Promise.all([a.idle(),b.idle()]);assert.equal(calls,1);assert.equal(updates.length,2);
});

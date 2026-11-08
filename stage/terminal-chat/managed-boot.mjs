// A short-lived launcher, like the existing SessionStart hook, releases ownership.
import {spawn} from 'node:child_process';import path from 'node:path';
const [directory,url,runtimeFile]=process.argv.slice(2);
const c=spawn(process.execPath,[path.join(import.meta.dirname,'coordinator.mjs'),'--registry',directory,'--url',url],{detached:true,stdio:'ignore',windowsHide:true,env:{...process.env,TERMINAL_CHAT_RUNTIME:runtimeFile}});
c.on('error',e=>{console.error(e);process.exitCode=1;});c.unref();

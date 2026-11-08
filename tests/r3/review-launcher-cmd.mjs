// Reviewer repro: what the managed launcher does when claudePath is a .cmd shim (npm-style install). Uses a harmless local echo.cmd, no Claude.
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';
const dir=fs.mkdtempSync(path.join(import.meta.dirname,'launcher-'));fs.mkdirSync(dir+'/launch');
const cmd=path.join(dir,'echo-shim.cmd');fs.writeFileSync(cmd,'@echo shim-ran %*\r\n');
const job=path.join(dir,'job.json');fs.writeFileSync(job,JSON.stringify({program:cmd,args:['--model','x'],cwd:dir,workspaceId:'w1',terminalWorkspaceId:'w1',agentId:'a',acpSessionId:'s',runId:'run-cmd',registry:dir,url:'ws://x',env:{}}));
const launcher=path.resolve(import.meta.dirname,'../../stage/terminal-chat/managed-launcher.mjs');
const r=spawnSync(process.execPath,[launcher,job],{encoding:'utf8',env:{...process.env,PASEO_TERMINAL_ID:'t1',PASEO_WORKSPACE_ID:'w1'}});
console.log(JSON.stringify({exit:r.status,stdout:r.stdout.trim(),stderr:r.stderr.split('\n').filter(l=>/Error|EINVAL|code/.test(l)).slice(0,3),exitReceiptWritten:fs.existsSync(dir+'/launch/run-cmd.exit.json')}));

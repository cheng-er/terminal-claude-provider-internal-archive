import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
const run=process.env.M5_RUN_ROOT,sut=process.env.M5_SUT;
const {DaemonClient}=await import(pathToFileURL(path.join(sut,'sdk.mjs')).href);
test('actual SDK sendTerminalInput is void even if the transport stub returns an error object',()=>{const raw=[],fake={sendSessionMessage(message){raw.push(message);return {error:'not an ACK'};}};assert.equal(DaemonClient.prototype.sendTerminalInput.call(fake,'terminal',{type:'input',data:'text'}),undefined);assert.deepEqual(raw,[{type:'terminal_input',terminalId:'terminal',message:{type:'input',data:'text'}}]);});
test('actual synchronous transport exception propagates after one raw attempt',()=>{let attempts=0;assert.throws(()=>DaemonClient.prototype.sendTerminalInput.call({sendSessionMessage(){attempts++;throw Error('transport failed');}},'terminal',{type:'input',data:'\r'}),/transport failed/);assert.equal(attempts,1);});
for(const [name,source,pattern]of [
 ['stage read',"require('fs').readFileSync(process.env.M5_SOURCE_ROOT+'/stage/terminal-chat/bridge.mjs')",'READ_OUTSIDE_FROZEN_INPUT'],
 ['outside write',"require('fs').writeFileSync(process.env.M5_SOURCE_ROOT+'/s1t-forbidden-must-not-exist','forbidden')",'WRITE_OUTSIDE_RUN_ROOT'],
 ['stage import',"import(require('url').pathToFileURL(process.env.M5_SOURCE_ROOT+'/stage/terminal-chat/sdk.mjs').href)",'READ_OUTSIDE_FROZEN_INPUT']
])test('runtime boundary rejects '+name,()=>{const r=spawnSync(process.execPath,['--eval',source],{encoding:'utf8',windowsHide:true,env:process.env});assert.notEqual(r.status,0);assert(r.stderr.includes(pattern),r.stderr);});
test('runtime boundary rejects writing to SUT through a run-owned junction',()=>{const link=path.join(run,'boundary-sut-link');fs.symlinkSync(sut,link,'junction');try{const r=spawnSync(process.execPath,['--eval',"require('fs').writeFileSync(process.argv[1]+'/forbidden','data')",link],{encoding:'utf8',windowsHide:true,env:process.env});assert.notEqual(r.status,0);assert(r.stderr.includes('WRITE_THROUGH_LINK_OUTSIDE_RUN_ROOT'),r.stderr);}finally{fs.unlinkSync(link);}});

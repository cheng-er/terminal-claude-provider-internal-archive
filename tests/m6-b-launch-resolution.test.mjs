import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {options,planDeploy,resolveClaudeExecutable} from '../stage/terminal-chat/deployment.mjs';
import {LOCKED_CLAUDE_VERSION} from './helpers/claude-cli-lock.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b2-resolution-'));
after(()=>fs.rmSync(dir,{recursive:true,force:true}));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

function packageFixture(){
 const root=path.join(dir,'package-'+Math.random().toString(16).slice(2)),pkg=path.join(root,'node_modules','@anthropic-ai','claude-code');
 fs.mkdirSync(path.join(pkg,'bin'),{recursive:true});fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'@anthropic-ai/claude-code',version:LOCKED_CLAUDE_VERSION}));fs.writeFileSync(path.join(pkg,'bin','claude.exe'),'synthetic claude bytes');
 return {root,pkg,exe:path.join(pkg,'bin','claude.exe')};
}
function deploymentArgs(root,extra=[]){return ['--settings',path.join(root,'settings.json'),'--config',path.join(root,'config.json'),'--state',path.join(root,'state.json'),'--url','ws://127.0.0.1:6960/ws',...extra];}

test('B2 deployment follows a PowerShell npm shim to the package exe and records minimum version instead of a hash',()=>{
 const f=packageFixture(),shim=path.join(f.root,'claude.ps1');fs.writeFileSync(shim,'# generated shim');
 assert.equal(resolveClaudeExecutable(shim),path.normalize(f.exe));
 const o=options(deploymentArgs(f.root,['--claude-path',shim])),plan=planDeploy(o),runtime=JSON.parse(plan.changes[2].after);
 assert.equal(runtime.claudePath,path.normalize(f.exe));
 assert.equal(runtime.claudeMinVersion,LOCKED_CLAUDE_VERSION);
 assert.equal(Object.hasOwn(runtime,'claudeSha256'),false);
});

test('B2 deployment replaces a stale legacy claudeSha256 unless strict mode is explicit',()=>{
 const f=packageFixture(),args=deploymentArgs(f.root,['--claude-path',f.exe]),runtimeFile=path.join(f.root,'terminal-chat-runtime.json');
 fs.writeFileSync(runtimeFile,JSON.stringify({managedEnabled:true,hiddenTerminal:true,claudePath:f.exe,claudeSha256:'a'.repeat(64),keep:'yes'}));
 const runtime=JSON.parse(planDeploy(options(args)).changes[2].after);
 assert.equal(runtime.claudeSha256,undefined);assert.equal(runtime.keep,'yes');assert.equal(runtime.claudeMinVersion,LOCKED_CLAUDE_VERSION);
 const explicit=sha(fs.readFileSync(f.exe));
 const strict=JSON.parse(planDeploy(options([...args,'--claude-sha256',explicit])).changes[2].after);
 assert.equal(strict.claudeSha256,explicit);
 assert.throws(()=>options([...args,'--claude-sha256','not-a-hash']),/claude-sha256/);
});


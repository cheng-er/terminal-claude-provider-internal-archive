import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const repo=path.resolve(import.meta.dirname,'../..');
const product=path.join(repo,'stage/terminal-chat');
const gateSource=path.join(product,'runtime/host-version-gate.ts');
const manifestFile=path.join(product,'paseo-plugin.json');
const id='srv_HRLowerBound1';
let sequence=0;
function client(version,overrides={}){
  const info={version,serverId:id,permissions:['daemon.read'],protocolVersion:1,...overrides};
  return {getLastServerInfoMessage:()=>info,getDaemonStatus:async()=>({version,serverId:id})};
}
async function gate(t,manifest){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'hr-lower-bound-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'runtime'));
  fs.copyFileSync(gateSource,path.join(root,'runtime/host-version-gate.ts'));
  fs.writeFileSync(path.join(root,'paseo-plugin.json'),JSON.stringify(manifest));
  return (await import(pathToFileURL(path.join(root,'runtime/host-version-gate.ts')).href+'?'+(++sequence))).qualifyHost;
}

test('H1 清单 requirements.paseo 只写最低版本且其余字节不变',()=>{
  const bytes=fs.readFileSync(manifestFile,'utf8');
  assert.equal(JSON.parse(bytes).requirements.paseo,'>=0.16.2');
  assert.equal(bytes,'{\n  "id": "terminal-claude-provider",\n  "name": "终端 Claude",\n  "description": "在 Paseo 里使用原版 Claude 终端",\n  "icon": "assets/icon.png",\n  "build": [["node", "tools/stamp-instance.mjs"]],\n  "requirements": {\n    "paseo": ">=0.16.2"\n  }\n}\n');
});

test('runtime admission ignores version and manifest range',async t=>{
  for(const manifest of [{requirements:{paseo:'>=0.16.2'}},{requirements:{paseo:'>=0.16.2 <0.17.0'}},{}]){
    const qualifyHost=await gate(t,manifest);
    for(const version of ['0.16.1','0.16.2','0.17.4','0.18.0','9.9.9','invalid'])
      assert.equal(await qualifyHost(client(version)),'AVAILABLE',version);
  }
});

test('H5 身份、权限、协议号三道检查保持原样',async t=>{
  const qualifyHost=await gate(t,{requirements:{paseo:'>=0.16.2 <0.17.0'}});
  assert.equal(await qualifyHost(client('0.16.3')),'AVAILABLE');
  assert.equal(await qualifyHost(client('0.16.3',{serverId:'srv_Other0000001'})),'WRONG_IDENTITY');
  assert.equal(await qualifyHost(client('0.16.3',{permissions:[]})),'MISSING_CAPABILITY');
  assert.equal(await qualifyHost(client('0.16.3',{protocolVersion:2})),'UNKNOWN_ABI');
});

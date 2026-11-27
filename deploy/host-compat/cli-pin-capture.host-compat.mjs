import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {resolveReviewedHost} from '../reviewed-paseo.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b-pin-parent-'));test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const installRoot = process.env.P3_HOST_COMPAT_ROOT;
if (!installRoot) throw new Error('USE_HOST_COMPAT_RUNNER');
const executable=path.join(installRoot,'Paseo.exe'),archive=path.join(installRoot,'resources/app.asar');
const config={program:executable,args:[path.join(installRoot,'resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js'),'node-script',archive+'/node_modules/@getpaseo/cli/dist/index.js'],clientModule:archive+'/node_modules/@getpaseo/client/dist/daemon-client.js',hostModule:archive+'/node_modules/@getpaseo/client/dist/node/index.js'};
const moduleURL=new URL('../../stage/terminal-chat/native-cli-admission.mjs',import.meta.url).href;
function capture(parent,files=[]){
 const env={...process.env};for(const key of Object.keys(env))if(/^(PASEO_|TERMINAL_CHAT_|NODE_OPTIONS$)/i.test(key))delete env[key];Object.assign(env,{ELECTRON_RUN_AS_NODE:'1',PASEO_NODE_ENV:'production'});
 const code=`import {captureNativeCliPin} from ${JSON.stringify(moduleURL)};try{const pin=await captureNativeCliPin(${JSON.stringify({...config,files})},{env:process.env});console.log(JSON.stringify({parentElectron:process.versions.electron??null,files:pin.files,proof:{electronVersion:pin.electronVersion,clientVersion:pin.clientVersion},code:null}));}catch(e){console.log(JSON.stringify({code:e.code??null,message:e.message,parentElectron:process.versions.electron??null}));}`;
 const r=spawnSync(parent,['--input-type=module','--eval',code],{env,encoding:'utf8',timeout:20000,windowsHide:true});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout.trim());
}
test('Electron capture parent is explicitly rejected before it can silently omit the physical archive',()=>{
 const result=capture(executable);fs.writeFileSync(path.join(root,'electron-parent-proof.json'),JSON.stringify(result,null,2));
 assert.ok(result.parentElectron);assert.equal(result.code,'NATIVE_CLI_CAPTURE_REQUIRES_SYSTEM_NODE');assert.match(result.message,/system Node/i);
});
test('system Node capture parent pins the physical archive and still probes the actual Electron factory child',()=>{
 const result=capture(process.execPath);fs.writeFileSync(path.join(root,'node-parent-proof.json'),JSON.stringify(result,null,2));assert.equal(result.code,null);assert.equal(result.parentElectron,null);
 for(const required of [executable,archive,config.args[0]])assert.ok(result.files.some(f=>path.resolve(f.path).toLowerCase()===path.resolve(required).toLowerCase()&&/^[a-f0-9]{64}$/.test(f.sha256)),required);
 const reviewed=resolveReviewedHost({paseoInstallRoot:installRoot,rehearsalRoot:path.dirname(installRoot)});
 assert.ok(result.proof.electronVersion);assert.equal(result.proof.clientVersion,reviewed.version);
});
test('declared directory or missing pin inputs fail explicitly rather than disappearing through file filters',()=>{
 for(const file of [root,path.join(root,'missing-code-file.mjs')])assert.equal(capture(process.execPath,[file]).code,'NATIVE_CLI_PIN_FILE_INVALID');
});

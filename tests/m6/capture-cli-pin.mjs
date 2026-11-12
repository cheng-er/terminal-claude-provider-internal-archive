// Explicit candidate preparation only. Never invoked by start or send.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {captureNativeCliPin} from '../../stage/terminal-chat/native-cli-admission.mjs';
if(process.versions.electron)throw Error('Use the system Node parent so ASAR is inspected as a physical archive; the pin probe spawns reviewed Electron');
const root=path.resolve(import.meta.dirname,'../..'),out=path.join(root,'artifacts/m6/integrated-ebb9');
const reviewedSourceCommit='ebb9d79f038d0da87a2e9a9f7cc7f17a7d62bc2f';
const reviewed=JSON.parse(fs.readFileSync(path.join(root,'artifacts/m6-b/supplement3-production-pin.json'),'utf8')).admissionPin;
const cli={program:'C:/Program Files/Paseo/Paseo.exe',args:['--disable-warning=DEP0040','C:/Program Files/Paseo/resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js','node-script','C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/cli/dist/index.js']};
cli.program=path.resolve(cli.program);cli.args=cli.args.map(arg=>path.isAbsolute(arg)?path.resolve(arg):arg);
const trustedEnv=Object.fromEntries(['SystemRoot','WINDIR','PATH','PATHEXT','COMSPEC','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','PROGRAMFILES'].filter(key=>typeof process.env[key]==='string').map(key=>[key,process.env[key]]));trustedEnv.ELECTRON_RUN_AS_NODE='1';
const admissionPin=await captureNativeCliPin({...cli,clientModule:path.resolve('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'),hostModule:path.resolve('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/node/index.js')},{env:trustedEnv});
for(const key of ['moduleURL','factoryURL','clientImporterURL','nodeVersion','electronVersion','clientVersion','cliVersion','methods','files'])assert.deepEqual(admissionPin[key],reviewed[key],'Reviewed official CLI fingerprint changed: '+key);
const sha=value=>createHash('sha256').update(value).digest('hex');
const local={observer:'native-cli-admission.mjs',runGuard:'native-run-guard.mjs',lease:'terminal-lease.mjs'};
for(const [key,file]of Object.entries(local)){
 const reviewedBytes=execFileSync('git',['show',reviewedSourceCommit+':stage/terminal-chat/'+file],{cwd:root});
 assert.equal(key==='observer'?admissionPin.observerSha256:admissionPin.adapterSha256[key],sha(reviewedBytes),'Reviewed local admission implementation changed: '+key);
}
fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(path.join(out,'reviewed-cli.json'),JSON.stringify({...cli,admissionPin},null,2));
fs.writeFileSync(path.join(out,'cli-pin-review.json'),JSON.stringify({reviewedSourceCommit,officialBaseline:'artifacts/m6-b/supplement3-production-pin.json',officialFingerprintsMatched:true,localFingerprintsMatched:true,observerSha256:admissionPin.observerSha256,adapterSha256:admissionPin.adapterSha256,cliVersion:admissionPin.cliVersion,nodeVersion:admissionPin.nodeVersion,createdAt:new Date().toISOString()},null,2));
console.log(JSON.stringify({officialFingerprintsMatched:true,localFingerprintsMatched:true,cliVersion:admissionPin.cliVersion}));

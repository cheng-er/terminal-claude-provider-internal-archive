import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const work=path.resolve(import.meta.dirname,'../..'),out=path.join(work,'artifacts/m6/lifecycle-1596'),sha=bytes=>createHash('sha256').update(bytes).digest('hex'),read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const sourceHashes=read(path.join(out,'fixture-hashes.json')).candidateSourceHashes;
for(const [name,expected]of Object.entries(sourceHashes))assert.equal(sha(fs.readFileSync(path.join(work,'stage/terminal-chat',name))),expected);
const pin=read(path.join(work,'artifacts/m6/reviewed-cli.json')).admissionPin;
const localFiles={observer:'native-cli-admission.mjs',runGuard:'native-run-guard.mjs',lease:'terminal-lease.mjs'};
for(const [key,name]of Object.entries(localFiles)){
 const bytes=fs.readFileSync(path.join(work,'stage/terminal-chat',name)),reviewed=execFileSync('git',['show','d804651:stage/terminal-chat/'+name],{cwd:work});assert(bytes.equals(reviewed));assert.equal(sha(bytes),key==='observer'?pin.observerSha256:pin.adapterSha256[key]);
}
for(const row of pin.files)assert.equal(sha(fs.readFileSync(row.path)),row.sha256);
const results={sourceHashesMatched:true,reviewedBSourceUnchanged:true,existingPinMatched:true,officialPhysicalFilesMatched:pin.files.length,scenarios:{}};
for(const scenario of ['coordinator','daemon','pending']){const result=read(path.join(out,scenario+'-results.json')),controller=read(path.join(out,scenario+'-controller.json'));assert.equal(result.passed,true);assert.equal(result.unknownUnchanged,true);assert.equal(controller.timedOut,false);assert.equal(controller.exitCode,0);assert(result.results.length>0&&result.results.every(row=>row.passed));assert.deepEqual(result.candidateSourceHashes,sourceHashes);results.scenarios[scenario]={passed:result.results.length,exitCode:controller.exitCode,unresolvedUnchanged:true,agentId:result.agentId,sessionId:result.sessionId};}
fs.writeFileSync(path.join(out,'final-checks.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));

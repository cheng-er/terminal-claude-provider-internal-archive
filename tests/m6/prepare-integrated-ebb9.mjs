// Verification-only copies keep previous evidence and the old capture untouched.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
const work=path.resolve(import.meta.dirname,'../..'),out=path.join(work,'artifacts/m6/integrated-ebb9');fs.mkdirSync(out,{recursive:true});
const sha=b=>createHash('sha256').update(b).digest('hex'),generated=[];
function copy(name,transform){const source=fs.readFileSync(path.join(import.meta.dirname,name),'utf8'),value=transform(source);assert.notEqual(source,value);const target=name.replace(/\.(mjs|ps1)$/,'.integrated-ebb9.$1');fs.writeFileSync(path.join(import.meta.dirname,target),value);generated.push({source:name,target,sourceSha256:sha(source),generatedSha256:sha(value)});}
copy('start.ps1',s=>s.replace("$run=Join-Path $work 'artifacts/m6'","$run=Join-Path $work 'artifacts/m6'\n$evidence=Join-Path $run 'integrated-ebb9'")
 .replace("-LocalPort 19660,19468 ","-LocalPort 19660,19468,19662 ").replace("'pty-fake'","'integrated-ebb9/pty-fake'").replace("'reviewed-cli.json'","'integrated-ebb9/reviewed-cli.json'")
 .replace("(Join-Path $run 'stdout.log')","(Join-Path $evidence 'daemon.stdout.log')").replace("(Join-Path $run 'stderr.log')","(Join-Path $evidence 'daemon.stderr.log')").replace("(Join-Path $run 'resources.json')","(Join-Path $evidence 'resources.json')"));
for(const name of ['cli-probe.mjs','terminal-cli-probe.mjs','native-mcp-probe.mjs'])copy(name,s=>{
 s=s.replace("const root=path.resolve", "const out=path.resolve(import.meta.dirname,'../../artifacts/m6/integrated-ebb9');\nconst root=path.resolve").replace("appVersion:'0.16.0-beta.1'","appVersion:'0.16.0-beta.2'");
 s=s.replaceAll("path.join(root,'pty-fake'", "path.join(out,'pty-fake'");
 for(const suffix of ['cli-project','terminal-cli-project','native-mcp-project','direct-cli.stdout.log','direct-cli.stderr.log','direct-cli-agents.json','direct-cli-capture.json','direct-cli-results.json','terminal-cli-results.json','native-mcp-owned-agents.json','native-mcp-results.json'])s=s.replaceAll("path.join(root,'"+suffix+"'", "path.join(out,'"+suffix+"'");
 s=s.replace("JSON.stringify({caller,target},null,2)","JSON.stringify({callerId:caller.id,targetId:target.id},null,2)");
 return s;
});
fs.writeFileSync(path.join(out,'generated-fixtures.json'),JSON.stringify({generated},null,2));console.log(JSON.stringify({generated:generated.map(v=>v.target)}));

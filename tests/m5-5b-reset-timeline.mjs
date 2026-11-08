import fs from 'node:fs';
import {manifest,sha256} from './support/manifest.mjs';
const root='artifacts/runs/m5-5b-36-ui-final',registry=root+'/evidence/registry',sid='terminal-a08cb324-05e3-4316-8786-a89db5e1ab19';
const rows=[];
for(const file of fs.readdirSync(registry).filter(n=>/coordinator.*ndjson|bridge-8b3d36ad-(37560|4996)/.test(n))){
 fs.readFileSync(registry+'/'+file,'utf8').trim().split('\n').forEach((line,index)=>{const x=JSON.parse(line);if(x.at>='2026-11-07T15:59:11'&&x.at<'2026-11-07T15:59:43'&&x.method!=='session/update'){const {message,direction,...data}=x;rows.push({file:registry+'/'+file,line:index+1,...data});}});
}
fs.readFileSync(root+'/evidence/daemon.log','utf8').split('\n').forEach((line,index)=>{if(!line.includes('8b3d36ad'))return;const x=JSON.parse(line);if(x.time>=1794067151000&&x.time<1794067156000)rows.push({file:root+'/evidence/daemon.log',line:index+1,at:new Date(x.time).toISOString(),event:x.msg,clientId:x.clientId,pid:x.pid});});
fs.readFileSync(root+'/evidence/test-logs/fake-5974bca8-08c3-4e31-9a50-ce31489450aa.ndjson','utf8').trim().split('\n').forEach((line,index)=>{const x=JSON.parse(line);if(x.at>=1794067151000&&x.at<1794067183000)rows.push({file:root+'/evidence/test-logs/fake-5974bca8-08c3-4e31-9a50-ce31489450aa.ndjson',line:index+1,...x,at:new Date(x.at).toISOString()});});
rows.sort((a,b)=>a.at.localeCompare(b.at));
const launchFile=registry+'/launch/5974bca8-08c3-4e31-9a50-ce31489450aa.json',launch=JSON.parse(fs.readFileSync(launchFile));
const report='M5-5b-\u5b9e\u65bd\u62a5\u544a.md';
const out={candidate:manifest('stage/terminal-chat').treeHash,reportPrefix:{bytes:fs.statSync(report).size,sha256:sha256(fs.readFileSync(report))},rows,launchFile,launch,
 limits:'Run 36 retained final binding and launch records, not a per-write binding journal. Exact timestamp/value of every overwrite cannot be recovered. Source-derived writes below are explicitly inferences, not fabricated observations.',
 inferredWrites:[
 {writer:'bridge 37560 then 4996 ManagedBridge.binding/save',source:'managed-bridge.mjs:38-52',value:'load activation intents; two daemon persistence resumes by sol-reset'},
 {writer:'bridge 4996 ManagedBridge.requestResume',source:'managed-bridge.mjs:55-62',value:'restart intent reaches coordinator before start: launch spec already contains lastRestartRequest=e63f6e1e-3517-462b-8342-9cbbc171ba3d'},
 {writer:'coordinator 25740 tickBinding/start',source:'managed-owner.mjs:193-223',value:'consumes restart request before launch; epoch2, new runId, starting; recoveryStart set after launch-spec creation; terminalId null then actual terminalId'},
 {writer:'coordinator tickBinding/absorbRecoveryRestart',source:'managed-owner.mjs:186-190,254-275',value:'starting persists while fake barrier holds; absorption rejects already consumed request (line263), so no recoveryRestart=pending is created'},
 {writer:'coordinator tickBinding',source:'managed-owner.mjs:180-185',value:'after barrier released and registration, running; deletes recoveryStart'},
 {writer:'bridge finishPrompt',source:'managed-bridge.mjs:71-73',value:'removes restartTarget; only removes recoveryRestart if same request exists'}],
 hypothesis:'Fixture sends restart before ensuring automatic archived-load restoration has started. This legally takes first-explicit-restart path, whereas its predicate requires absorbed restart of an already starting restored run. Startup barrier holds readiness, not ordering of load/start versus restart.',
 comparison:'Run33 pending proof has restartTarget.runId equal to epoch2 restored run; run36 launch spec already has request consumed before epoch2 launch. Therefore not evidence that polling missed transient pending.'};
fs.writeFileSync('logs/m5-5b-c1-reset-timeline.json',JSON.stringify(out,null,2));
fs.copyFileSync('tests/r3/sol-reset-runtime.mjs','logs/m5-5b-c1-reset-original.mjs');
console.log(JSON.stringify({candidate:out.candidate,reportPrefix:out.reportPrefix,events:rows.length}));

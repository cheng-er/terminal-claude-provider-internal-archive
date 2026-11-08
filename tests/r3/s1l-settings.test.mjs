// S1-L2: schemaVersion/specHash, passive CLI version evidence, version-trimmed private settings.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import fsp from 'node:fs/promises';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {load,tempDir,binding,UUID,SUT,fixture} from './s1l-common.mjs';
const A=await load('launch-args.mjs'),S=await load('launch-spec.mjs'),C=await load('managed-contract.mjs'),H=await load('hook-settings.mjs'),V=await load('cli-version.mjs'),E=await load('hook/event.mjs');
const floors=fixture('version-floors.json');
const BASE=['Stop','SubagentStop','UserPromptSubmit','SessionStart'];
const NINE=['SessionStart','UserPromptSubmit','SessionEnd','MessageDisplay','Stop','StopFailure','PermissionRequest','PreToolUse','Notification'];
const known=version=>({state:'known',version});

test('S1L-L2-01 support table: before/at/after every baseline floor and the full-profile floor',()=>{
 for(const row of floors.cases){
  const p=H.selectHookProfile(row.version===null?{state:'unknown'}:known(row.version));
  assert.equal(p.profileId,row.profileId,row.version);assert.deepEqual(p.hookEvents,row.events,row.version);
  assert.equal(p.hookPolicyVersion,'terminal-chat-hook-policy-v1');assert.deepEqual(p.settingsKeys,['hooks']);
 }
 for(const bad of [{state:'known',version:'2.1'},{state:'known',version:'2.1.318-beta'},{state:'known',version:'v2.1.318'},null,{}])assert.equal(H.selectHookProfile(bad).profileId,'unknown-baseline-v1');
});

test('S1L-L2-02 unknown-baseline-v1 settings: exactly four early command hooks, no matcher, no Pre/PostToolUse, no http keys',()=>{
 const p=H.selectHookProfile({state:'unknown'}),s=H.profileSettings(p,{port:18460,runtimeFile:'D:\\state\\runtime.json',node:'C:\\node\\node.exe'});
 assert.deepEqual(Object.keys(s),['hooks']);assert.deepEqual(Object.keys(s.hooks),BASE);
 for(const e of BASE){assert.equal(s.hooks[e].length,1);const g=s.hooks[e][0];assert.deepEqual(Object.keys(g),['hooks']);assert.equal(g.hooks.length,1);assert.deepEqual(Object.keys(g.hooks[0]).sort(),['command','timeout','type']);assert.equal(g.hooks[0].type,'command');assert.equal(g.hooks[0].timeout,1);}
 const text=JSON.stringify(s);for(const k of ['PreToolUse','PostToolUse','matcher','http','headers','allowedEnvVars','statusLine','args','SessionEnd','PermissionRequest','MessageDisplay','StopFailure','SubagentStart','Notification'])assert.ok(!text.includes('"'+k+'"'),k);
 assert.equal(s.hooks.SessionStart[0].hooks[0].command,H.registrationCommand('D:\\state\\runtime.json','C:\\node\\node.exe'));assert.equal(s.hooks.UserPromptSubmit[0].hooks[0].command,s.hooks.SessionStart[0].hooks[0].command);
 assert.match(s.hooks.Stop[0].hooks[0].command,/hook[\\/]event\.mjs" --port 18460$/);assert.equal(s.hooks.SubagentStop[0].hooks[0].command,s.hooks.Stop[0].hooks[0].command);
});

test('S1L-L2-03 full-v1 keeps the original nine-event settings byte-for-byte; trimmed stays command-only',()=>{
 const o={port:18460,runtimeFile:'D:\\state\\runtime.json',node:'C:\\node\\node.exe'};
 const full=H.profileSettings(H.selectHookProfile(known('2.1.318')),o);assert.equal(JSON.stringify(full),JSON.stringify(H.hookSettings(o)));assert.deepEqual(Object.keys(full.hooks),NINE);
 assert.equal(full.hooks.PreToolUse[0].matcher,'AskUserQuestion');assert.ok(!('PostToolUse' in full.hooks)&&!('SubagentStart' in full.hooks)&&!('SubagentStop' in full.hooks));
 const t=H.profileSettings(H.selectHookProfile(known('1.0.45')),o);assert.deepEqual(Object.keys(t.hooks),['Stop','SubagentStop']);
 assert.deepEqual(H.profileSettings(H.selectHookProfile(known('1.0.30')),o),{hooks:{}});
 assert.throws(()=>H.profileSettings({profileId:'unknown-baseline-v1',hookEvents:['PreToolUse']},o),/outside command baseline/);
 assert.throws(()=>H.profileSettings({profileId:'mystery',hookEvents:[]},o),/Unknown hook profile/);
});

test('S1L-L2-04 passive banner/transcript parsing: explicit label only; wrapper, conflict, prerelease, old lines => unknown',()=>{
 assert.deepEqual(V.versionFromBanner([' ✻ Welcome','  Claude Code v2.1.318','  cwd: D:\\x']),{state:'known',version:'2.1.318',source:'banner'});
 for(const [lines,reason] of [[['my-wrapper v1.2.3','launching claude'],'no-banner'],[['Claude Code v2.1.318','Claude Code v2.1.320'],'banner-conflict'],[['Claude Code v2.2.0-beta.1'],'no-banner'],[['claude 2.1.318'],'no-banner'],[null,'no-banner']])assert.equal(V.versionFromBanner(lines).reason,reason,JSON.stringify(lines));
 const start='2026-11-06T10:00:00.000Z',rec=(version,timestamp,sessionId=UUID)=>({sessionId,version,timestamp,type:'user'});
 assert.equal(V.versionFromTranscript([rec('2.1.318','2026-11-06T10:00:01Z')],{claudeSessionId:UUID,runStartedAt:start}).version,'2.1.318');
 assert.equal(V.versionFromTranscript([rec('2.1.300','2026-11-05T10:00:00Z')],{claudeSessionId:UUID,runStartedAt:start}).reason,'stale-session-lines');
 assert.equal(V.versionFromTranscript([rec('2.1.318','2026-11-06T10:00:01Z','22222222-2222-4222-8222-222222222222')],{claudeSessionId:UUID,runStartedAt:start}).reason,'no-transcript');
 assert.equal(V.versionFromTranscript([rec('2.1.318','2026-11-06T10:00:01Z'),rec('2.1.319','2026-11-06T10:00:02Z')],{claudeSessionId:UUID,runStartedAt:start}).reason,'transcript-conflict');
 assert.equal(V.versionFromTranscript([rec('2.1.318','2026-11-06T10:00:01Z')],{claudeSessionId:UUID,runStartedAt:'bad'}).state,'unknown');
});

test('S1L-L2-05 version selection: same binding only; stale/conflict/manual-seed conflict => unknown; pin is a sourced candidate',async t=>{
 const dir=await tempDir(t,'receipts'),binding=await V.programBinding({program:process.execPath,launcherEnv:{A:'1'}});
 assert.deepEqual(V.selectCliVersion({binding}),{state:'unknown',version:null,reason:'no-evidence',bindingDigest:binding.digest});
 const r=v=>V.makeReceipt({observed:{state:'known',version:v,source:'banner'},binding,cwd:dir,runId:'run-a',epoch:1,claudeSessionId:UUID,evidence:{lines:2}});
 await V.appendReceipt(dir,r('2.1.318'));const receipts=await V.readReceipts(dir);
 assert.equal(V.selectCliVersion({receipts,binding}).version,'2.1.318');
 const moved={...binding,digest:'0'.repeat(64)};
 // Supplement 1 ruling: a stale binding on the same program path with history >= 2.1.318 is inferred, not unknown.
 assert.equal(V.selectCliVersion({receipts,binding:moved}).state,'inferred-monotonic');assert.equal(V.selectCliVersion({receipts,binding:{...moved,program:'C:\\other\\claude.exe'}}).reason,'no-history-for-program');
 const other=await V.programBinding({program:process.execPath,launcherEnv:{A:'2'}});assert.notEqual(other.digest,binding.digest,'env selection changes binding');
 assert.equal(V.selectCliVersion({receipts:[...receipts,r('2.1.320')],binding}).reason,'conflict');
 const pin={version:'2.1.318',program:process.execPath,source:'manual-ledger 2026-11-05'};
 assert.equal(V.selectCliVersion({pin,binding}).source,'manual-seed');assert.equal(V.selectCliVersion({receipts,pin,binding}).source,'banner+manual-seed');
 assert.equal(V.selectCliVersion({receipts,pin:{...pin,version:'2.1.400'},binding}).reason,'conflict');
 assert.equal(V.selectCliVersion({pin:{...pin,program:'C:\\other\\claude.exe'},binding}).reason,'pin-program-mismatch');
 assert.equal(V.selectCliVersion({pin:{version:'2.1.318',program:process.execPath},binding}).reason,'invalid-pin');
 fs.appendFileSync(V.receiptFile(dir),'{broken\n'+JSON.stringify({...r('2.1.999'),schema:9})+'\n');assert.equal(V.selectCliVersion({receipts:await V.readReceipts(dir),binding}).version,'2.1.318','corrupt/unknown-schema receipts ignored');
 assert.throws(()=>V.makeReceipt({observed:{state:'unknown'},binding}),/Only known/);
 assert.ok(!JSON.stringify(binding).includes('"1"')&&!fs.readFileSync(V.receiptFile(dir),'utf8').includes('"A":"1"'),'env values digested');
});

async function specFor(t,{pin,claudeArgs,launcherEnv={TEST_FLAG:'v'},hookPort=18460}={}){
 const directory=await tempDir(t,'spec');await fsp.mkdir(path.join(directory,'launch'));
 const runtime={claudePath:process.execPath,claudeArgs,url:'ws://127.0.0.1:1/ws',hookPort,launcherEnv,runtimeFile:path.join(directory,'runtime.json'),...(pin?{claudeVersionPin:pin}:{})};
 return {directory,runtime,spec:await S.buildLaunchSpec({directory,runtime,binding:binding(directory,{effectiveOptions:C.defaults()}),sessionId:UUID})};
}
test('S1L-L2-06 spec schema/hash: deterministic for same input, changes with version/profile/selection; canonical form keeps ""/null and array order',async t=>{
 const pin={version:'2.1.318',program:process.execPath,source:'manual-ledger'};
 const a=await specFor(t),b=await S.buildLaunchSpec({directory:a.directory,runtime:a.runtime,binding:binding(a.directory,{effectiveOptions:C.defaults()}),sessionId:UUID});
 assert.equal(a.spec.schemaVersion,2);assert.match(a.spec.specHash,/^[a-f0-9]{64}$/);assert.equal(b.specHash,a.spec.specHash,'same input same hash');
 assert.equal(A.specDigest(a.spec),a.spec.specHash);assert.equal(A.specDigest(JSON.parse(JSON.stringify(a.spec))),a.spec.specHash,'stable across JSON persistence');
 assert.equal(a.spec.cliVersion.state,'unknown');assert.equal(a.spec.profileId,'unknown-baseline-v1');assert.deepEqual(a.spec.hookEvents,BASE);assert.equal(a.spec.versionNotice,H.UNKNOWN_VERSION_NOTICE);
 const k=await S.buildLaunchSpec({directory:a.directory,runtime:{...a.runtime,claudeVersionPin:pin},binding:binding(a.directory,{effectiveOptions:C.defaults()}),sessionId:UUID});
 assert.equal(k.profileId,'full-v1');assert.equal(k.cliVersion.version,'2.1.318');assert.equal(k.versionNotice,null);assert.notEqual(k.specHash,a.spec.specHash);
 const old=await S.buildLaunchSpec({directory:a.directory,runtime:{...a.runtime,claudeVersionPin:{...pin,version:'1.0.45'}},binding:binding(a.directory,{effectiveOptions:C.defaults()}),sessionId:UUID});
 assert.equal(old.profileId,'trimmed-v1');assert.notEqual(old.specHash,k.specHash);
 const x={b:[2,1],a:'',c:null,d:undefined,e:{z:1,y:[null,'']}};assert.equal(A.canonicalJson(x),'{"a":"","b":[2,1],"c":null,"e":{"y":[null,""],"z":1}}');
 assert.notEqual(A.specDigest({...a.spec,hookEvents:[...a.spec.hookEvents].reverse()}),a.spec.specHash,'array order matters');
 assert.throws(()=>A.canonicalJson({n:NaN}),/Non-finite/);
});

test('S1L-L2-07 launcher-side verification: unknown schema, digest tamper, rehashed selection drift and rehashed forbidden args all reject',async t=>{
 const {spec}=await specFor(t),rehash=s=>({...s,specHash:A.specDigest(s)});
 assert.doesNotThrow(()=>S.verifyLaunchSpec(spec));assert.doesNotThrow(()=>H.verifyHookSelection(spec));
 assert.throws(()=>S.verifyLaunchSpec({...spec,schemaVersion:3}),/Unknown launch spec schema/);
 assert.throws(()=>S.verifyLaunchSpec({...spec,schemaVersion:'2'}),/Unknown launch spec schema/);
 assert.throws(()=>S.verifyLaunchSpec({...spec,hookEvents:[...BASE,'PreToolUse']}),/digest mismatch/);
 assert.throws(()=>S.verifyLaunchSpec({...spec,specHash:undefined}),/digest mismatch/);
 // specHash is integrity, not authority: a recomputed hash does not legitimize content.
 assert.throws(()=>H.verifyHookSelection(rehash({...spec,hookEvents:[...BASE,'PreToolUse']})),/selection mismatch/);
 assert.throws(()=>H.verifyHookSelection(rehash({...spec,profileId:'full-v1',hookForm:'command+http',hookEvents:NINE})),/selection mismatch/);
 assert.throws(()=>H.verifyHookSelection(rehash({...spec,settingsKeys:['hooks','statusLine']})),/selection mismatch/);
 assert.throws(()=>S.verifyLaunchSpec(rehash({...spec,args:[...spec.args,'--continue']})),A.LaunchArgsError);
 assert.throws(()=>S.verifyLaunchSpec(rehash({...spec,args:['--settings','D:\\old.json',...spec.args]})),A.LaunchArgsError);
 assert.throws(()=>S.verifyLaunchSpec(rehash({...spec,attachmentRoot:'D:\\elsewhere'})),/attachment root/);
});

function runLauncher(job,file,env={}){
 fs.writeFileSync(file,JSON.stringify(job));
 const started=Date.now(),r=spawnSync(process.execPath,[path.join(SUT,'managed-launcher.mjs'),file],{encoding:'utf8',windowsHide:true,timeout:20000,env:{...process.env,PASEO_TERMINAL_ID:'s1l-terminal',PASEO_WORKSPACE_ID:job.terminalWorkspaceId??job.workspaceId,...env}});
 return {...r,ms:Date.now()-started};
}
test('S1L-L2-08 launcher end to end: v2 writes one fresh private settings for the profile, audits once per run without env plaintext',async t=>{
 const {directory,spec}=await specFor(t,{launcherEnv:{ANTHROPIC_API_KEY:'SECRET-S1L-ENV'}}),file=path.join(directory,'launch',spec.runId+'.json'),settingsFile=path.join(directory,'launch',spec.runId+'.settings.json');
 fs.writeFileSync(settingsFile,'{"stale":"old run"}');
 const r=runLauncher(spec,file);
 const settings=JSON.parse(fs.readFileSync(settingsFile,'utf8'));assert.deepEqual(Object.keys(settings.hooks),BASE,'old settings replaced, not reused');
 const exit=JSON.parse(fs.readFileSync(path.join(directory,'launch',spec.runId+'.exit.json'),'utf8'));assert.equal(exit.runId,spec.runId);assert.notEqual(exit.code,null,'fake program actually spawned and exited');
 const auditFile=path.join(directory,'launch',spec.runId+'.hook-profile.json'),audit=JSON.parse(fs.readFileSync(auditFile,'utf8'));
 assert.equal(audit.versionState,'unknown');assert.equal(audit.versionReason,'no-evidence');assert.equal(audit.profileId,'unknown-baseline-v1');assert.deepEqual(audit.hookEvents,BASE);assert.equal(audit.specHash,spec.specHash);assert.equal(audit.notice,'unknown-version');
 assert.ok(audit.envKeys.includes('ANTHROPIC_API_KEY'));assert.ok(!fs.readFileSync(auditFile,'utf8').includes('SECRET-S1L-ENV'),'no env plaintext in audit log');
 assert.ok(!(r.stdout+r.stderr).includes('SECRET-S1L-ENV'));
 const firstAudit=fs.readFileSync(auditFile,'utf8');runLauncher(spec,file);assert.equal(fs.readFileSync(auditFile,'utf8'),firstAudit,'one audit record per run');
 assert.ok(!fs.readdirSync(path.join(directory,'launch')).some(n=>n.endsWith('.tmp')));
});

test('S1L-L2-09 launcher rejects tampered/unknown v2 jobs before settings or spawn; v1 job keeps original behavior',async t=>{
 const {directory,spec}=await specFor(t),dir=path.join(directory,'launch');
 const cases={schema:{...spec,schemaVersion:3},digest:{...spec,hookEvents:[...BASE,'PreToolUse']},rehashedEvents:(s=>({...s,specHash:A.specDigest(s)}))({...spec,hookEvents:[...BASE,'PreToolUse']}),rehashedArgs:(s=>({...s,specHash:A.specDigest(s)}))({...spec,args:[...spec.args,'--fork-session']})};
 for(const [name,job] of Object.entries(cases)){
  const runId='tamper-'+name,file=path.join(dir,runId+'.json');const j={...job,runId};if(name==='rehashedEvents'||name==='rehashedArgs')j.specHash=A.specDigest(j);
  const r=runLauncher(j,file);assert.notEqual(r.status,0,name);
  for(const suffix of ['.settings.json','.exit.json','.hook-profile.json'])assert.ok(!fs.existsSync(path.join(dir,runId+suffix)),name+suffix);
 }
 const v1={...spec,runId:'legacy-v1'};for(const k of ['schemaVersion','specHash','argsTableVersion','attachmentRoot','cliVersion','versionBinding','hookPolicyVersion','profileId','hookForm','hookEvents','settingsKeys','versionNotice'])delete v1[k];
 runLauncher(v1,path.join(dir,'legacy-v1.json'));
 assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir,'legacy-v1.settings.json'),'utf8')).hooks),NINE,'v1 job: original nine events');
 assert.ok(fs.existsSync(path.join(dir,'legacy-v1.exit.json')));assert.ok(!fs.existsSync(path.join(dir,'legacy-v1.hook-profile.json')));
});

test('S1L-L2-10 no extra probing: builder/version/settings modules never spawn, never run --version, never read the binary',()=>{
 for(const f of ['launch-args.mjs','launch-spec.mjs','cli-version.mjs','hook-settings.mjs','hook/event.mjs']){
  // Code only: drop whole-line // comments and /* */ blocks (docs mention --version as forbidden).
  const src=fs.readFileSync(path.join(SUT,f),'utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/^\s*\/\/.*$/gm,'');
  assert.doesNotMatch(src,/child_process|--version|readFile\(\s*(?:program|runtime\.claudePath)|createReadStream|execFile|spawn\(/,f);
 }
 const cv=fs.readFileSync(path.join(SUT,'cli-version.mjs'),'utf8');assert.match(cv,/fs\.stat\(program\)/);assert.doesNotMatch(cv,/readFile\(program/);
 const launcher=fs.readFileSync(path.join(SUT,'managed-launcher.mjs'),'utf8');assert.equal((launcher.match(/spawn\(/g)??[]).length,1,'launcher spawns only the CLI itself');
});

test('S1L-L2-11 baseline observer: Stop forwards once with terminal header, SubagentStop is shadow-only, no decision output, <1s',async t=>{
 const calls=[];const fetchImpl=async(url,init)=>{calls.push({url,init});return {status:200,arrayBuffer:async()=>new ArrayBuffer(0)};};
 const stop={hook_event_name:'Stop',session_id:UUID,stop_hook_active:false};
 assert.deepEqual(await E.observe(stop,{port:18460,env:{PASEO_TERMINAL_ID:'term-1'},fetchImpl}),{forwarded:true,status:200});
 assert.equal(calls.length,1);assert.equal(calls[0].url,'http://127.0.0.1:18460/terminal-chat/Stop');assert.equal(calls[0].init.headers['X-Paseo-Terminal-Id'],'term-1');assert.deepEqual(JSON.parse(calls[0].init.body),stop);
 assert.deepEqual(await E.observe(stop,{port:0,fetchImpl}),{forwarded:false});assert.deepEqual(await E.observe(stop,{port:18460,fetchImpl:async()=>{throw Error('refused');}}),{forwarded:false});
 const registry=await tempDir(t,'shadow');
 assert.deepEqual(await E.observe({hook_event_name:'SubagentStop',session_id:UUID,agent_id:'sub-1'},{env:{TERMINAL_MIRROR_REGISTRY:registry,TERMINAL_CHAT_MANAGED_RUN:'run-9'},fetchImpl}),{shadow:true});
 const rows=fs.readFileSync(path.join(registry,'hook-shadow','run-9.jsonl'),'utf8').trim().split('\n').map(JSON.parse);assert.equal(rows.length,1);assert.deepEqual(Object.keys(rows[0]).sort(),['agentId','event','receivedAt','sessionId','v']);
 assert.deepEqual(await E.observe({hook_event_name:'SubagentStop'},{env:{TERMINAL_MIRROR_REGISTRY:'relative',TERMINAL_CHAT_MANAGED_RUN:'run-9'}}),{shadow:false});
 assert.deepEqual(await E.observe({hook_event_name:'PreToolUse'},{fetchImpl}),{ignored:true});assert.equal(calls.length,1);
 for(const input of [JSON.stringify({hook_event_name:'SubagentStop',session_id:UUID}),'{not json'])
 {const r=spawnSync(process.execPath,[path.join(SUT,'hook/event.mjs'),'--port','18460'],{input,encoding:'utf8',windowsHide:true,timeout:5000,env:{...process.env,TERMINAL_MIRROR_REGISTRY:registry,TERMINAL_CHAT_MANAGED_RUN:'run-cli'}});
  assert.equal(r.status,0);assert.equal(r.stdout,'','no hook decision printed');}
 assert.equal(fs.readFileSync(path.join(registry,'hook-shadow','run-cli.jsonl'),'utf8').trim().split('\n').length,1);
});

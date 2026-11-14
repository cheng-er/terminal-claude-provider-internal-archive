// Explicit allowlist export. Never copy private store, config, or backup bytes.
import fs from 'node:fs';
import path from 'node:path';
import {root} from './d2-harness.mjs';
import {sha} from './platform.mjs';
const out=path.resolve(import.meta.dirname,'../artifacts/m6-d2/stage2');
const read=n=>JSON.parse(fs.readFileSync(path.join(root,n),'utf8'));
const write=(n,v)=>{const f=path.join(out,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n');};
function text(n,source){const b=fs.readFileSync(source);const s=(b[0]===255&&b[1]===254?b.subarray(2).toString('utf16le'):b.toString('utf8').replace(/^\uFEFF/,''));const f=path.join(out,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,s.replace(/\r+\n/g,'\n').replace(/\r/g,'\n').split('\n').map(l=>l.trimEnd()).join('\n').trimEnd()+'\n');}
const preparation=read('preparation.json');delete preparation.credentialNamespace;write('preparation.json',preparation);
for(const n of ['ports.json','pin-proof.json','reviewed-cli.json','plugin-copy.json','offline-cycle.json','full-legacy-envelope.json','old-read-new.json','traditional-checks.json','stop-budget.json','final-check.json'])write(n,read(n));
for(const n of ['probe.json','old-probe.json','close-timeout-recovery.json','adaptation.json','old-adaptation.json','wrong-resume-probe.json','old-diagnostic-error.json'])write('fake/'+n,read('fake/'+n));
const mcps=fs.readdirSync(path.join(root,'fake/state')).filter(n=>/^mcp-result-.*\.json$/.test(n));
write('fake/mcp.json',mcps.map(n=>{const r=read('fake/state/'+n);const v=JSON.parse(r.stdout);return {source:n,exitCode:r.code,caFromLauncher:v.caFromLauncher,httpsPort:v.httpsPort,tools:v.tools};}));
const records=read('processes.json');write('processes.json',records.map(({pid,createdAt,commandSha256,role,command})=>({pid,createdAt,commandSha256:commandSha256??sha(command),role})));
for(let i=1;i<=4;i++){
  const cycle='cycle-0'+i,t=read('evidence/'+cycle+'/transaction.json');
  write('cycles/'+cycle+'-transaction.json',t);
  for(const name of ['apply','verify','renew-tls','rollback-tls','rollback'])if(fs.existsSync(path.join(root,'evidence',cycle,name+'.json')))write('cycles/'+cycle+'-'+name+'.json',read('evidence/'+cycle+'/'+name+'.json'));
}
for(const n of ['verify-1794626017762.log','verify-1794627123184.log','traditional-config.log'])text('logs/'+n,path.join(root,'logs',n));
write('window.json',read('scenarios/window/result.json'));write('ports-and-names.json',read('scenarios/ports/result.json'));
const fault=read('scenarios/faults/run-60105277-2e04-41ec-830f-17f7ab91dfbf.json');write('physical-interruptions.json',fault);
for(const c of fault.cases){const t=JSON.parse(fs.readFileSync(path.join(c.caseRoot,'evidence/transaction.json'),'utf8'));write(`faults/${c.tactic}-${c.phase}.json`,{result:c,transaction:t});}
for(const c of read('stop-budget.json').cases)text(`logs/stop-${c.defaultBudget?'default':'explicit'}.log`,c.coordinatorLog);
const job='D:/CCSwitch/RemoteAgent/jobs/collab-hardening-1101/m6-native-1111/deploy-1113/D2-stage1';
for(const n of ['stage2-system-complete.log','stage2-node24-complete.log','stage2-red.log','profile-red.log','fake-red.log','fake-green.log'])text('tests/'+n,path.join(job,n));
write('tests/results.json',{runs:[{node:'26.13.0',exitCode:0,tests:62,passed:62,failed:0,skipped:0,durationMs:273406.5633,log:'stage2-system-complete.log'},{node:'24.22.2',exitCode:0,tests:62,passed:62,failed:0,skipped:0,durationMs:274092.0108,log:'stage2-node24-complete.log'}],serial:true,M6_TLS_SHORT_ROOT:'1',failures:[],newScratchRootsRemaining:0,trackedLegacyEvidenceUnchanged:true});
if(fs.existsSync(path.join(root,'cleanup.json')))write('cleanup.json',read('cleanup.json'));
write('scope.json',{phase:2,realClaudeProcessesExecuted:0,realModelTurns:0,claudeLoginExecuted:false,claudeCredentialsCreated:false,realScenarios:'R01–R09 移到正式切换：用户真实使用验证',desktopGui:'未验证',desktopToast:'未验证',desktopExitCoupling:'未验证',productionWrites:false,privateRootRetained:true});
const files=[];function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory())walk(f);else if(e.name!=='manifest.json'){const b=fs.readFileSync(f),s=b.toString('utf8');if(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|sk-ant-[a-zA-Z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|"(?:access_token|refresh_token|authorization|keyPem|certPem|caPem)"\s*:/i.test(s))throw Error('PUBLIC_SECRET_PATTERN_'+f);files.push({file:path.relative(out,f).replaceAll('\\','/'),sha256:sha(b),bytes:b.length});}}}walk(out);write('manifest.json',{files:files.sort((a,b)=>a.file.localeCompare(b.file)),excluded:'No raw backup objects, private store, daemon auth/config/status, credential files, or process command lines.'});
console.log(JSON.stringify({out,files:files.length,secretPatternMatches:0}));

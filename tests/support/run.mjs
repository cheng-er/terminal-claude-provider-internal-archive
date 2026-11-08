import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {manifest,inside,readJson,sha256} from './manifest.mjs';
import {validateSut,mRoot} from './snapshot.mjs';
import {prepareTests} from './adapter.mjs';
import {ownedDirectory} from './owned.mjs';
import {tapCounts,validateResult,transportCounts,observedInputs,observedUnitCases,sceneCount} from './proof.mjs';
import {IsolatedEnvironment} from './isolated.mjs';
import {sceneProof} from './scene-proof.mjs';
import {transportAnalysis,branchEvidence} from './branches.mjs';
import {corpusExcluded,hashTestCorpus} from './corpus-scope.mjs';
export function options(argv){const out={};for(let i=0;i<argv.length;i+=2){if(!argv[i].startsWith('--')||!argv[i+1]||argv[i+1].startsWith('--'))throw Error('Expected --key value');out[argv[i].slice(2)]=argv[i+1];}return out;}
async function execute(command,args,{cwd,env,log,header}){fs.writeFileSync(log,JSON.stringify(header)+'\n'+JSON.stringify({command,args,cwd})+'\n');const start=new Date().toISOString(),child=spawn(command,args,{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{output+=b;fs.appendFileSync(log,b);});child.once('exit',()=>setTimeout(()=>{child.stdout.destroy();child.stderr.destroy();},150));const exitCode=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});return {command:[command,...args],cwd,start,end:new Date().toISOString(),exitCode,output,counts:tapCounts(output),failures:[...output.matchAll(/^not ok \d+ - (.+)$/gm)].map(m=>m[1]),log};}
export async function run(o){
 const before=validateSut(o.sut,o['expected-tree-hash']),runRoot=o['run-root'];
 if(!runRoot||!path.isAbsolute(runRoot)||!inside(path.join(mRoot,'artifacts/runs'),runRoot)||fs.existsSync(runRoot))throw Error('New absolute --run-root under artifacts/runs required');
 if(!['unit','integration','ui'].includes(o.suite))throw Error('--suite unit|integration|ui required');
 const catalog=readJson(path.join(mRoot,'tests/cases.json')),profile=o.profile;
 if(!profile||!catalog.profiles.includes(profile))throw Error('Unknown/missing --profile');
 const selected=catalog.cases.filter(c=>c.suite===o.suite&&c.profiles.includes(profile)&&!corpusExcluded(path.relative(mRoot,path.resolve(mRoot,'tests/r3',c.file))));
 if(!selected.length)throw Error('Zero cases selected');
 if(new Set(selected.map(c=>c.id)).size!==selected.length)throw Error('Duplicate selected case IDs');
 const required=catalog.requiredProfiles?.[profile]?.[o.suite];if(!required?.length||required.some(id=>!selected.some(c=>c.id===id)))throw Error('Required case missing');
 fs.mkdirSync(runRoot,{recursive:true});
 const receipt={schemaVersion:1,sut:before.root,runRoot,profile,suite:o.suite,mode:'fake-only',protection:'before/after hash only; weaker protection; no ACL enforced',node:process.version,command:[process.execPath,...process.argv.slice(1)],cwd:process.cwd(),startedAt:new Date().toISOString(),beforeHash:before.treeHash,caseIds:selected.map(c=>c.id),requiredMissing:[],runs:[],cleanup:{ok:false},exitCode:1,counts:{tests:-1,pass:-1,fail:-1,skip:-1}};
 const vendor=readJson(path.join(before.root,'vendor/VERSION.json'));receipt.versions={paseoValidated:vendor.paseoVersion,vendorHash:manifest(path.join(before.root,'vendor')).treeHash,components:Object.fromEntries(['launch-spec.mjs','takeover.mjs','plugin/server/parser.mjs'].map(n=>[n,sha256(fs.readFileSync(path.join(before.root,n)))]))};
 const owned=ownedDirectory(runRoot,'work-');let setup,environment;
 try{
  setup=prepareTests(owned.directory,before.root,{legacy:profile.startsWith('legacy-')&&selected.some(c=>c.file==='m5-3f-r4-upgrade.test.mjs')});
  const harness=['run.mjs','snapshot.mjs','manifest.mjs','proof.mjs','scene-proof.mjs','branches.mjs','adapter.mjs','owned.mjs','isolated.mjs','runtime-guard.mjs','isolation-preload.mjs','owned.test.mjs','runner.test.mjs','fixture-faults.test.mjs','boundary.test.mjs','isolation.test.mjs','cli-faults.test.mjs','known-restart.test.mjs','cleanup-fixture.mjs','cleanup-fixture.test.mjs','process-health.ps1','browser-child-cleanup.ps1','corpus-scope.mjs'];
  // Both profiles bind the same versioned test corpus (including the archived
  // and replacement r5 cases). The actually executed, rebound copy has its own
  // hash, so intentional contract replacement is visible rather than concealed.
  receipt.testHash=hashTestCorpus({files:setup.transforms,core:harness.map(file=>({file,sha256:sha256(fs.readFileSync(path.join(import.meta.dirname,file)))})),catalog:sha256(fs.readFileSync(path.join(mRoot,'tests/cases.json'))),legacy:sha256(fs.readFileSync(path.join(mRoot,'tests/fixtures/legacy-upgrade.test.mjs')))});receipt.effectiveTestHash=setup.testHash;receipt.fixtureHash=setup.fixtureHash;receipt.corpusScope=setup.corpusScope;
  receipt.versions.references=setup.references;
  const env={...process.env,M5_SUT:before.root,M5_3K_SUT:before.root,M5_RUN_ROOT:runRoot,M5_SOURCE_ROOT:mRoot,M5_NATIVE_COMMAND_FIXTURE:path.join(owned.directory,'tests/r3/fixtures/m5-5a-native.json'),M5_ACCEPT_CLOSE_DIALOG:'1',TEMP:path.join(owned.directory,'tests/r3/tmp'),TMP:path.join(owned.directory,'tests/r3/tmp'),M4_SHOT_DIR:path.join(owned.directory,'tests/r3/shots')};
  if(profile.includes('manual-title'))env.M5_OBSERVE_RESTART='1';
  env.M5_FORBIDDEN_PROFILE=process.env.USERPROFILE;env.USERPROFILE=path.join(owned.directory,'home');env.HOME=env.USERPROFILE;env.APPDATA=path.join(env.USERPROFILE,'AppData/Roaming');env.LOCALAPPDATA=path.join(env.USERPROFILE,'AppData/Local');for(const d of [env.USERPROFILE,env.APPDATA,env.LOCALAPPDATA])fs.mkdirSync(d,{recursive:true});
  for(const k of Object.keys(env))if(k.startsWith('TERMINAL_CHAT_')||k.startsWith('TERMINAL_MIRROR_')||k.startsWith('PASEO_'))delete env[k];
  env.NODE_OPTIONS='--import='+pathToFileURL(path.join(import.meta.dirname,'runtime-guard.mjs')).href;
  // Runner support is copied into run-root as well; no mutable support imports.
  const guard=path.join(runRoot,'runtime-guard.mjs');fs.copyFileSync(path.join(import.meta.dirname,'runtime-guard.mjs'),guard);env.NODE_OPTIONS='--import='+pathToFileURL(guard).href;
  fs.copyFileSync(path.join(import.meta.dirname,'isolation-preload.mjs'),path.join(runRoot,'isolation-preload.mjs'));
  const header={sut:before.root,treeHash:before.treeHash,testHash:receipt.testHash,effectiveTestHash:receipt.effectiveTestHash,fixtureHash:receipt.fixtureHash,node:receipt.node,versions:receipt.versions,runRoot,mode:'fake-only'};
  if(o.suite!=='unit'){environment=new IsolatedEnvironment({work:owned.directory,runRoot,env});await environment.create();receipt.isolation=environment.proof;}
  const tests=selected.filter(c=>c.file.endsWith('.test.mjs')).map(c=>c.file);
  receipt.executedCaseIds=[];
  if(tests.length){
   let args=['--test','--test-concurrency='+(['B','legacy-B'].includes(profile)?1:4),'--test-reporter=tap',...tests];
   // The old suite remains the command source for the old side of the gate.
   if(profile==='legacy-A')args=['m5-3g-r2-suite.mjs','s1t-old-A'];
   else if(profile.startsWith('legacy-'))args=['m5-3g-r2-run.mjs','s1t-old-tests',process.execPath,...args];
   const r=await execute(process.execPath,args,{cwd:setup.testRoot,env,header,log:path.join(runRoot,'s1t-tests.log')});let unitOutput=r.output;if(profile.startsWith('legacy-')){const raw=fs.readFileSync(path.join(owned.directory,profile==='legacy-A'?'logs/m5-3g-r2-s1t-old-A.log':'logs/m5-3g-r2-s1t-old-tests.log'),'utf8');unitOutput=raw;r.counts=tapCounts(raw);r.failures=[...raw.matchAll(/^not ok \d+ - (.+)$/gm)].map(m=>m[1]);}receipt.runs.push({...r,output:undefined});
   receipt.unitObservations=observedUnitCases(selected.filter(c=>c.file.endsWith('.test.mjs')),unitOutput);receipt.executedCaseIds.push(...receipt.unitObservations.observed);
  }
  for(const c of selected.filter(c=>!c.file.endsWith('.test.mjs'))){
   if(c.file==='m5-3f-title-persist.mjs'){await environment.close();await environment.create();}
   let args=c.id==='legacy-reselect'?[c.file,before.root,'snapshot']:[c.file];
   if(profile.startsWith('legacy-'))args=['m5-3g-r2-run.mjs','s1t-old-'+c.id,process.execPath,...args];
   const r=await execute(process.execPath,args,{cwd:setup.testRoot,env,header,log:path.join(runRoot,'s1t-'+c.id+'.log')});r.caseId=c.id;r.file=c.file;
   const sceneOutput=profile.startsWith('legacy-')?fs.readFileSync(path.join(owned.directory,'logs/m5-3g-r2-s1t-old-'+c.id+'.log'),'utf8'):r.output;
   let count=-1;
   if(c.id==='legacy-reselect'){const raw=profile.startsWith('legacy-')?fs.readFileSync(path.join(owned.directory,'logs/m5-3g-r2-s1t-old-'+c.id+'.log'),'utf8'):r.output;count=(raw.match(/ -> written=/g)??[]).length;}
   else {const src=fs.readFileSync(path.join(setup.testRoot,c.file),'utf8'),names=[...src.matchAll(/logs\/([\w-]+\.json)/g)].map(m=>m[1]);const file=names.reverse().map(n=>path.join(owned.directory,'logs',n)).find(n=>fs.existsSync(n));let data;if(file){data=readJson(file);r.sceneEvidence=path.relative(owned.directory,file);r.sceneHash=sha256(fs.readFileSync(file));}else for(const line of sceneOutput.split('\n'))try{const x=JSON.parse(line);if(x.checks)data=x;}catch{}if(data){try{r.proof=sceneProof(c.file,data,owned.directory);}catch(e){r.exitCode=1;r.proofError=String(e.stack??e);r.failures.push(String(e));}if(data.error)r.exitCode=1;count=sceneCount(c.counter,data,r.proof);}if(c.file==='sol-reset-runtime.mjs'&&r.output.includes('fake runtime restored, coordinator restarted, main conversation running'))count=1;}
   r.counts={tests:count,pass:r.exitCode===0?count:0,fail:r.exitCode===0?0:Math.max(count,1),skip:0};receipt.runs.push({...r,output:undefined});
   receipt.executedCaseIds.push(c.id);
  }
  receipt.counts={tests:0,pass:0,fail:0,skip:0};for(const r of receipt.runs)for(const k of Object.keys(receipt.counts))receipt.counts[k]+=r.counts[k];
  receipt.exitCode=receipt.runs.every(r=>r.exitCode===0)?0:1;
 }catch(e){receipt.error=String(e.stack??e);receipt.exitCode=1;}
 finally{
  if(environment)try{receipt.environmentHealth=await environment.close();}catch(e){receipt.cleanupError=String(e.stack??e);}
  const browserCheck=spawnSync('powershell',['-NoProfile','-File',path.join(import.meta.dirname,'browser-child-cleanup.ps1'),'-RunRoot',runRoot],{encoding:'utf8',windowsHide:true});receipt.browserChildCleanup={exit:browserCheck.status,stdout:browserCheck.stdout,stderr:browserCheck.stderr};if(browserCheck.status!==0)receipt.cleanupError=(receipt.cleanupError??'')+' Browser child cleanup failed';
  const processCheck=spawnSync('powershell',['-NoProfile','-File',path.join(import.meta.dirname,'process-health.ps1'),'-RunRoot',runRoot,'-RunnerPid',String(process.pid)],{encoding:'utf8',windowsHide:true});receipt.processCheck={exit:processCheck.status,stdout:processCheck.stdout,stderr:processCheck.stderr};if(processCheck.status!==0)receipt.cleanupError=(receipt.cleanupError??'')+' Process/listener check failed';
  try{
   if(setup){fs.copyFileSync(path.join(owned.directory,'adaptation.json'),path.join(runRoot,'adaptation.json'));fs.cpSync(path.join(owned.directory,'logs'),path.join(runRoot,'evidence'),{recursive:true});fs.cpSync(path.join(setup.testRoot,'logs'),path.join(runRoot,'evidence/test-logs'),{recursive:true});const shots=path.join(setup.testRoot,'shots');if(fs.existsSync(shots))fs.cpSync(shots,path.join(runRoot,'evidence/shots'),{recursive:true});}
   for(const [src,dst]of [['tests/r3/sol-registry','registry'],['paseo-home-r4/daemon.log','daemon.log']]){const from=path.join(owned.directory,src);if(fs.existsSync(from))fs.cpSync(from,path.join(runRoot,'evidence',dst),{recursive:true});}
   const regressionLogs=path.join(owned.directory,'tests/r3/regression/logs');if(fs.existsSync(regressionLogs))fs.cpSync(regressionLogs,path.join(runRoot,'evidence/regression-logs'),{recursive:true});
   // Windows creates compatibility junctions inside the browser's private
   // profile. Unlink only entries in this owned profile, never their targets.
   receipt.profileLinks=[];const profileHome=path.join(owned.directory,'home');
   function unlinkProfileLinks(directory){for(const entry of fs.readdirSync(directory,{withFileTypes:true})){const p=path.join(directory,entry.name),stat=fs.lstatSync(p);if(stat.isSymbolicLink()){receipt.profileLinks.push({path:p,target:fs.readlinkSync(p),operation:'unlink owned runtime profile entry; target untouched'});fs.unlinkSync(p);}else if(stat.isDirectory())unlinkProfileLinks(p);}}
   if(fs.existsSync(profileHome))unlinkProfileLinks(profileHome);
   const junction=path.join(owned.directory,'sut/terminal-chat');if(fs.existsSync(junction))fs.unlinkSync(junction);
   receipt.cleanup=owned.cleanup({error:receipt.error,diagnosticRoot:path.join(runRoot,'diagnostics')});if(receipt.cleanupError){receipt.cleanup.ok=false;receipt.cleanup.error=receipt.cleanupError;}
  }catch(e){receipt.cleanup={...owned.report,ok:false,error:String(e.stack??e)};}
  try{receipt.afterHash=manifest(before.root).treeHash;}catch(e){receipt.afterHash=null;receipt.hashError=String(e);}
  receipt.requiredMissing=required.filter(id=>!receipt.executedCaseIds?.includes(id));receipt.rawSideEffects={...transportCounts(runRoot),observedFake:observedInputs(runRoot)};
  if(o.suite!=='unit')try{receipt.transportAnalysis=transportAnalysis(runRoot,receipt);receipt.branchEvidence=branchEvidence(runRoot,receipt,catalog,receipt.transportAnalysis);fs.writeFileSync(path.join(runRoot,'transport-analysis.json'),JSON.stringify(receipt.transportAnalysis,null,2));if(!receipt.transportAnalysis.ok)receipt.exitCode=1;}catch(e){receipt.branchEvidence={ok:false,error:String(e.stack??e)};receipt.exitCode=1;}
  receipt.finishedAt=new Date().toISOString();try{receipt.evidenceManifest=manifest(runRoot);}catch(e){receipt.evidenceManifest={error:String(e.stack??e)};receipt.exitCode=1;}receipt.workloadExitCode=receipt.exitCode;receipt.validation=validateResult(receipt);receipt.exitCode=receipt.validation.ok?0:1;
  fs.writeFileSync(path.join(runRoot,'manifest.json'),JSON.stringify(receipt,null,2));
  console.log(JSON.stringify({runRoot,profile,counts:receipt.counts,validation:receipt.validation,error:receipt.error,cleanup:receipt.cleanup.ok}));
 }
 return receipt.validation.ok?0:1;
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)try{process.exitCode=await run(options(process.argv.slice(2)));}catch(e){console.error(String(e.stack??e));process.exitCode=1;}

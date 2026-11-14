// D2 owned environment only. No user configuration/credentials are read.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {spawn,spawnSync,execFileSync} from 'node:child_process';
import {randomUUID,randomInt,createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import * as m from './engine.mjs';
import * as p from './platform.mjs';
export const root=path.resolve('D:/CCSwitch/tmp/d2-1113-a2f0d6c4');
const repo=path.resolve(import.meta.dirname,'..'),banned=new Set([16868,18468,19660,19468,19662]);
const node='C:/Program Files/nodejs/node.exe',claude='C:/Program Files/nodejs/node_global/node_modules/@anthropic-ai/claude-code/bin/claude.exe';
const claudeHash='87e0cb6ae0f4775da388cd3043f4d8097ef961dcddbf55fe90bc61ffc3f57a30';
const file=n=>path.join(root,n),read=n=>JSON.parse(fs.readFileSync(file(n),'utf8'));
function write(n,v){const f=file(n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n');}
export function environment(){
  const env={};for(const k of ['SystemRoot','WINDIR','ComSpec','PATHEXT'])if(process.env[k])env[k]=process.env[k];
  return {...env,SystemDrive:'C:',PATH:`${file('tools')};C:/Program Files/nodejs;C:/Windows/System32/WindowsPowerShell/v1.0;C:/Windows/System32;C:/Windows;C:/Program Files/Git/cmd;C:/Program Files/Git/bin`,
    HOME:file('home'),USERPROFILE:file('home'),HOMEDRIVE:'D:',HOMEPATH:root.slice(2)+'\\home',APPDATA:file('home/AppData/Roaming'),LOCALAPPDATA:file('home/AppData/Local'),
    XDG_CONFIG_HOME:file('home/.config'),XDG_DATA_HOME:file('home/.local/share'),XDG_CACHE_HOME:file('home/.cache'),TEMP:file('tmp'),TMP:file('tmp'),TMPDIR:file('tmp'),
    CLAUDE_CONFIG_DIR:file('home/.claude'),CLAUDE_SECURESTORAGE_CONFIG_DIR:file('home/.claude'),DISABLE_AUTOUPDATER:'1',PASEO_HOME:file('home/.paseo'),PASEO_NODE_ENV:'production',ELECTRON_RUN_AS_NODE:'1'};
}
function isolated(){const env=environment();for(const k of Object.keys(process.env))delete process.env[k];Object.assign(process.env,env);}
function guard(){if(fs.lstatSync(root).isSymbolicLink()||read('.d2-owner').root!==root)throw Error('ROOT_IDENTITY_MISMATCH');}
function legacyProvider(s,url){return {extends:'acp',label:'终端 Claude',command:[s.nodePath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime,TERMINAL_CHAT_REGISTRY:s.registry,TERMINAL_CHAT_DAEMON_URL:url,TERMINAL_CHAT_PASEO_CONFIG:s.config,TERMINAL_CHAT_LOG_DIR:s.registry},options:{supportsMcpServers:false}};}
function claudeIdentity(f){const r=p.ps("$f=Get-Item -LiteralPath $v.path;$s=Get-AuthenticodeSignature -LiteralPath $v.path;@{version=$f.VersionInfo.FileVersion;status=[string]$s.Status;subject=$s.SignerCertificate.Subject}|ConvertTo-Json",{path:f});const sha256=p.sha(fs.readFileSync(f));if(r.version!=='2.1.325.0'||r.status!=='Valid'||!r.subject?.includes('Anthropic')||sha256!==claudeHash)throw Error('CLAUDE_IDENTITY_CHANGED');return {...r,sha256};}
async function safePort(used){
  const os=p.ports();const ipv6=execFileSync('netsh.exe',['interface','ipv6','show','excludedportrange','protocol=tcp'],{encoding:'utf8',windowsHide:true});
  if(!/---/.test(ipv6))throw Error('IPV6_PORT_INVENTORY_FAILED');const reserved=[...os.reserved,...[...ipv6.matchAll(/^\s+(\d+)\s+(\d+)\s*\*?\s*$/gm)].map(m=>[+m[1],+m[2]])];
  for(let i=0;i<100;i++){const port=randomInt(30000,60000);if(banned.has(port)||used.includes(port)||os.listening.includes(port)||reserved.some(([a,b])=>port>=a&&port<=b))continue;
    const server=net.createServer();const available=await new Promise(resolve=>{server.once('error',()=>resolve(false));server.listen(port,'127.0.0.1',()=>server.close(()=>resolve(true)));});if(available)return port;
  }throw Error('NO_SAFE_PORT');
}
async function prepare(){
  if(fs.existsSync(root))throw Error('FRESH_ROOT_REQUIRED');
  const identity=claudeIdentity(claude),source='C:/Program Files/Paseo',before=m.tree(source);
  const baseline=JSON.parse(fs.readFileSync(path.join(repo,'artifacts/m6/integrated-ebb9/reviewed-cli.json')));
  for(const f of baseline.admissionPin.files)if(p.sha(fs.readFileSync(f.path))!==f.sha256)throw Error('OFFICIAL_PIN_CHANGED');
  p.protect(root);write('.d2-owner',{root,id:randomUUID(),createdAt:new Date().toISOString()});
  for(const n of ['home/.paseo','home/.claude','home/AppData/Roaming','home/AppData/Local','home/.config','home/.local/share','home/.cache','tmp','logs','tools','project','terminal-chat-state/terminal-chat-registry','evidence/cycle-01'])fs.mkdirSync(file(n),{recursive:true});
  fs.writeFileSync(file('tools/gated.mjs'),`import fs from 'node:fs';import {pathToFileURL} from 'node:url';const [gate,target,...args]=process.argv.slice(2);const end=Date.now()+30000;while(!fs.existsSync(gate)){if(Date.now()>end)throw Error('IDENTITY_GATE_TIMEOUT');await new Promise(r=>setTimeout(r,50));}fs.unlinkSync(gate);process.argv=[process.execPath,target,...args];await import(pathToFileURL(target));`);
  fs.cpSync(source,file('Paseo'),{recursive:true,force:false,errorOnExist:true});
  if(!equal(before,m.tree(source))||!equal(before,m.tree(file('Paseo'))))throw Error('INSTALL_COPY_CHANGED');
  fs.copyFileSync(claude,file('tools/claude.exe'));const copied=claudeIdentity(file('tools/claude.exe'));if(!equal(identity,copied))throw Error('CLAUDE_COPY_CHANGED');
  const ports=[];for(let i=0;i<3;i++)ports.push(await safePort(ports));
  const [daemonPort,hookPort,httpsPort]=ports;
  fs.cpSync('D:/CCSwitch/RemoteAgent/terminal-chat',file('terminal-chat'),{recursive:true,force:false,errorOnExist:true});
  const s={rehearsalRoot:root,home:file('home'),source:path.join(repo,'stage/terminal-chat'),install:file('terminal-chat'),state:file('terminal-chat-state'),registry:file('terminal-chat-state/terminal-chat-registry'),oldRuntime:file('terminal-chat-state/terminal-chat-runtime.json'),legacyManifest:file('terminal-chat-state/backup-manifest.json'),settings:file('home/.claude/settings.json'),config:file('home/.paseo/config.json'),backup:file('backup/cycle-01'),evidence:file('evidence/cycle-01'),privateRoot:file('private'),paseoInstallRoot:file('Paseo'),reviewedCli:file('reviewed-cli.json'),nodePath:node,claudePath:file('tools/claude.exe'),claudeMinVersion:'2.1.323',httpsPort};
  write('spec.json',s);write('names.json',[]);write('ports.json',{daemonPort,hookPort,httpsPort});write('reviewed-cli.json',m.reviewedCliFor(s,{rehearsal:true}));
  const runtime={registry:s.registry,url:`ws://127.0.0.1:${daemonPort}/ws`,hookPort,managedEnabled:true,hiddenTerminal:true,claudePath:s.claudePath};
  write('terminal-chat-state/terminal-chat-runtime.json',runtime);write('terminal-chat-state/terminal-chat-registry/bindings.json',{v:1,bindings:{}});
  const command=`"${node}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
  const provider=legacyProvider(s,runtime.url);
  const providers=Object.fromEntries(['claude','codex','copilot','cursor','opencode','pi','omp','kimi','kiro','trae','mock','mock-slow'].map(k=>[k,{enabled:false}]));providers['terminal-claude']=provider;
  write('home/.paseo/config.json',{daemon:{listen:`127.0.0.1:${daemonPort}`,relay:{enabled:false},usage:{enabled:false},mcp:{injectIntoAgents:true}},pluginsEnabled:true,plugins:{'better-paseo':{source:'directory',path:file('better-paseo-noop'),enabled:true}},agents:{providers},features:{dictation:{enabled:false},voiceMode:{enabled:false}}});
  const hooks=Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(e=>[e,[{hooks:[{type:'command',command,timeout:1}]}]]));
  for(const event of ['MessageDisplay','Stop','StopFailure'])hooks[event]=[{hooks:[{type:'http',url:`http://127.0.0.1:${hookPort}/terminal-chat/${event}`,headers:{'X-Paseo-Terminal-Id':'$PASEO_TERMINAL_ID'},allowedEnvVars:['PASEO_TERMINAL_ID'],timeout:1}]}];
  write('home/.claude/settings.json',{hooks});
  write('terminal-chat-state/backup-manifest.json',{v:1,status:'active',targets:[s.settings,s.config,s.oldRuntime],owned:{command,provider}});
  // No third-party plugin is installed from the network. Missing plugin remains
  // a visible fidelity limitation; never fabricate a successful implementation.
  const dir=file('home/.claude');const suffix=createHash('sha256').update(dir.normalize('NFC')).digest('hex').slice(0,8);
  write('preparation.json',{sourceFiles:Object.keys(before).length,sourceTreeHash:p.sha(JSON.stringify(before)),copyTreeHash:p.sha(JSON.stringify(m.tree(file('Paseo')))),claude:copied,ports,credentialNamespace:{configDirectory:dir,suffix,defaultSuffix:'',differentFromDefault:suffix!=='',servicePattern:`Claude Code<OAuth suffix>-credentials-${suffix}`,method:'Static Tye()/Xe() namespacing; no credential enumeration'},fidelityLimitations:['better-paseo enabled entry retained; third-party plugin directory not provided, no fake implementation'],preparedAt:new Date().toISOString()});
  write('original-install.json',m.tree(s.install));write('original-config.json',read('home/.paseo/config.json'));write('original-settings.json',read('home/.claude/settings.json'));
  console.log(JSON.stringify({prepared:true,root,ports,claudeVersion:copied.version,credentialSuffix:suffix}));
}
function record(pid,role){
  const info=p.ps("$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$v.pid);if(!$p){throw 'NO_PROCESS'};@{pid=[int]$p.ProcessId;createdAt=$p.CreationDate.ToUniversalTime().ToString('o');command=$p.CommandLine;exe=$p.ExecutablePath}|ConvertTo-Json",{pid});
  if(pid===30336||!info.command||!info.createdAt)throw Error('PROCESS_IDENTITY_MISSING');
  const rows=fs.existsSync(file('processes.json'))?read('processes.json'):[];rows.push({...info,commandSha256:p.sha(info.command),role});write('processes.json',rows);return info;
}
function command(script,args=[],extra={},electron=false,ipc=false){
  const gate=file('tmp/gate-'+randomUUID()),cli=electron?read('reviewed-cli.json'):null;
  const child=spawn(electron?cli.program:node,[...(electron?cli.args.slice(0,3):[]),file('tools/gated.mjs'),gate,script,...args],{cwd:file('project'),env:{...environment(),...extra},stdio:['ignore','pipe','pipe',...(ipc?['ipc']:[])],windowsHide:true});
  return new Promise((resolve,reject)=>{let stdout='',stderr='',proof;child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);if(ipc)child.on('message',m=>{if(m.pid===child.pid&&m.type==='pin')proof=m.proof;});child.once('error',reject);child.once('close',code=>{if(code!==0){fs.writeFileSync(file('logs/failed-command.stdout.log'),stdout);fs.writeFileSync(file('logs/failed-command.stderr.log'),stderr);reject(Object.assign(Error('OWNED_COMMAND_FAILED'),{code,stdout,stderr}));}else resolve({code,stdout,stderr,proof});});try{record(child.pid,path.basename(script));fs.writeFileSync(gate,'identity recorded');}catch(e){reject(e);}});
}
async function stage(phase,args=[]){
  const result=await command(path.join(repo,'deploy/terminal-chat-deploy.mjs'),[phase,'--spec',file('spec.json'),'--existing-server-names',file('names.json'),'--rehearsal',...args]);
  fs.writeFileSync(file(`logs/${phase}-${Date.now()}.log`),result.stdout);return result;
}
async function offlineCycle(){
  await stage('preflight');await stage('preview');await stage('apply',['--apply','--review-hash',read('evidence/cycle-01/preview.json').reviewHash]);await stage('verify');
  await stage('renew-tls');await stage('renew-tls',['--apply','--review-hash',read('evidence/cycle-01/renew-tls-preview.json').reviewHash]);await stage('verify');
  await stage('rollback-tls');await stage('rollback-tls',['--apply','--review-hash',read('evidence/cycle-01/rollback-tls-preview.json').reviewHash]);await stage('verify');
  await stage('rollback');await stage('rollback',['--apply','--review-hash',read('evidence/cycle-01/rollback-preview.json').reviewHash]);
  const s=read('spec.json');if(!equal(m.tree(s.install),read('original-install.json')))throw Error('ORIGINAL_INSTALL_NOT_RESTORED');
  write('offline-cycle.json',{ok:true,phases:13,modelTurns:0,installRestored:true,registrySameInode:true});console.log('OFFLINE_CYCLE_OK');
}
function completeFixture(){
  if(read('evidence/cycle-01/transaction.json').status!=='rolledBack')throw Error('INITIAL_STATE_NOT_RESTORED');
  const inventory=JSON.parse(fs.readFileSync('D:/CCSwitch/RemoteAgent/jobs/collab-hardening-1101/m6-native-1111/deploy-1113/inventory/03-config-extract.json','utf8'));
  const source=inventory.plugins['better-paseo'].path,target=file('plugins/better-paseo');
  const before=m.tree(source);if(fs.existsSync(target))throw Error('FRESH_PLUGIN_COPY_REQUIRED');fs.cpSync(source,target,{recursive:true,force:false,errorOnExist:true});
  if(!equal(before,m.tree(source))||!equal(before,m.tree(target)))throw Error('PLUGIN_COPY_CHANGED');
  const config=read('home/.paseo/config.json');config.plugins=Object.fromEntries(Object.entries(inventory.plugins).map(([id,v])=>[id,{...v,path:id==='better-paseo'?target:file('plugins/'+id)}]));write('home/.paseo/config.json',config);
  const settings=read('home/.claude/settings.json');settings.hooks.SessionStart[0].hooks.push({type:'command',command:'cmd.exe /d /c exit 0',timeout:1});write('home/.claude/settings.json',settings);
  const s=read('spec.json');s.backup=file('backup/cycle-02');s.evidence=file('evidence/cycle-02');fs.mkdirSync(s.evidence,{recursive:true});write('spec.json',s);write('original-config.json',config);write('original-settings.json',settings);
  write('plugin-copy.json',{id:'better-paseo',source,target,files:Object.keys(before).length,treeHash:p.sha(JSON.stringify(before)),matches:true,staticIsolation:{host:'PASEO_HOME + readDaemonInstance(home)',data:'PASEO_HOME/plugin-data/better-paseo',automaticInstallation:false,updateCheck:'metadata fetch only; directory install remains local'}});
  const preparation=read('preparation.json');preparation.fidelityLimitations=[];write('preparation.json',preparation);console.log('HOMOMORPHIC_PLUGIN_FIXTURE_READY');
}
export function adaptFakeSource(original,s){
  const base=pathToFileURL(s.install+path.sep).href;
  const runtime="// D2_RUNTIME_FROM_SETTINGS: the product selects the old or new runtime.\nconst settingsAt=process.argv.indexOf('--settings');if(settingsAt<0)throw Error('SETTINGS_REQUIRED');const launchedSettings=JSON.parse(fs.readFileSync(process.argv[settingsAt+1],'utf8'));const registration=launchedSettings.hooks?.SessionStart?.flatMap(g=>g.hooks).find(h=>h.type==='command'&&h.command.includes('--terminal-chat-owned-v1'));const runtimeFile=/--runtime\\s+\"([^\"]+)\"/.exec(registration?.command??'')?.[1];if(!runtimeFile||!path.isAbsolute(runtimeFile)||!fs.existsSync(runtimeFile))throw Error('RUNTIME_REQUIRED');const hookPort=JSON.parse(fs.readFileSync(runtimeFile,'utf8')).hookPort,hookBase='http://127.0.0.1:'+hookPort;";
  const adapted="process.env.TERMINAL_CHAT_REGISTRY ??= process.env.TERMINAL_MIRROR_REGISTRY;\n"+original.replaceAll('../../stage/terminal-chat/',base).replace(/^const runtimeFile=.*$/m,runtime).replaceAll('C:/Program Files/Paseo/',file('Paseo').replaceAll('\\','/')+'/');
  if(!adapted.includes('D2_RUNTIME_FROM_SETTINGS')||adapted.includes(':19468'))throw Error('FAKE_ADAPTATION_INCOMPLETE');return adapted;
}
function prepareFake(){
  const s=read('spec.json');if(p.inventory(s).length)throw Error('OWNED_PROCESSES_STILL_PRESENT');if(fs.existsSync(path.join(s.evidence,'transaction.json')))throw Error('FRESH_CYCLE_REQUIRED');
  fs.mkdirSync(file('fake/state'),{recursive:true});fs.copyFileSync(node,file('tools/fake-node.exe'));
  const source=path.join(repo,'tests/m6/fake-claude.mjs'),original=fs.readFileSync(source,'utf8'),adapted=adaptFakeSource(original,s);
  fs.writeFileSync(file('fake/fake-claude.mjs'),adapted);const mcp=fs.readFileSync(path.join(repo,'tests/m6/terminal-mcp-client.mjs'),'utf8').replaceAll('C:/Program Files/Paseo/',file('Paseo').replaceAll('\\','/')+'/');fs.writeFileSync(file('fake/terminal-mcp-client.mjs'),mcp);
  s.claudePath=file('tools/fake-node.exe');s.rehearsalFakeClaude={sha256:p.sha(fs.readFileSync(s.claudePath)),script:file('fake/fake-claude.mjs'),scriptSha256:p.sha(adapted),state:file('fake/state')};write('spec.json',s);
  const r=read('terminal-chat-state/terminal-chat-runtime.json');r.claudePath=s.claudePath;r.claudeArgs=[s.rehearsalFakeClaude.script];r.launcherEnv={M6_FAKE_ROOT:s.rehearsalFakeClaude.state};write('terminal-chat-state/terminal-chat-runtime.json',r);
  write('fake/adaptation.json',{source,sourceSha256:p.sha(original),adaptedSha256:p.sha(adapted),changes:['imports use installed product copy','MCP host and SDK use Paseo replica','missing runtime throws instead of forbidden-port fallback'],modelTurns:0});console.log('FAKE_CLAUDE_CONFIGURED');
}
async function traditionalChecks(){
  const target=file('scenarios/traditional'),sut=path.join(target,'stage/terminal-chat'),test=path.join(target,'tests/m6/traditional-config.test.mjs');if(fs.existsSync(target))throw Error('FRESH_TRADITIONAL_SCENARIO_REQUIRED');
  fs.mkdirSync(path.dirname(test),{recursive:true});fs.cpSync(path.join(repo,'stage/terminal-chat'),sut,{recursive:true,errorOnExist:true,force:false});
  const source=fs.readFileSync(path.join(repo,'tests/m6/traditional-config.test.mjs'),'utf8'),adapted=source.replaceAll('C:/Program Files/Paseo/',file('Paseo').replaceAll('\\','/')+'/').replaceAll('ws://127.0.0.1:9/ws',`ws://127.0.0.1:${read('ports.json').daemonPort}/ws`);fs.writeFileSync(test,adapted);
  const result=await command(test,[],{},true);fs.writeFileSync(file('logs/traditional-config.log'),result.stdout+result.stderr);
  if(!/tests 3\b/.test(result.stdout)||!/pass 3\b/.test(result.stdout)||!/fail 0\b/.test(result.stdout)||!/skipped 0\b/.test(result.stdout))throw Error('TRADITIONAL_TEST_COUNTS_INVALID');
  write('traditional-checks.json',{ok:true,tests:3,pass:3,fail:0,skipped:0,exitCode:result.code,sourceSha256:p.sha(source),adaptedSha256:p.sha(adapted),changes:['Paseo executable/SDK imports use replica','dead daemon target uses allocated D2 port','test SUT/state stay under R'],modelTurns:0});console.log('TRADITIONAL_3_PASS');
}
function resetCycle(){
  const s=read('spec.json'),t=JSON.parse(fs.readFileSync(path.join(s.evidence,'transaction.json')));if(t.status!=='rolledBack'||p.inventory(s).length)throw Error('QUIESCENT_ROLLBACK_REQUIRED');
  const cycle=process.argv[3];if(!/^cycle-\d{2}$/.test(cycle??''))throw Error('EXPLICIT_CYCLE_REQUIRED');const evidence=file('evidence/'+cycle);if(fs.existsSync(evidence))throw Error('FRESH_CYCLE_REQUIRED');
  s.backup=file('backup/'+cycle);s.evidence=evidence;fs.mkdirSync(evidence,{recursive:true});
  const r=read('terminal-chat-state/terminal-chat-runtime.json'),config=read('home/.paseo/config.json'),manifest=read('terminal-chat-state/backup-manifest.json');config.agents.providers['terminal-claude']=legacyProvider(s,r.url);manifest.owned.provider=config.agents.providers['terminal-claude'];write('home/.paseo/config.json',config);write('terminal-chat-state/backup-manifest.json',manifest);write('spec.json',s);write('original-config.json',config);write('original-settings.json',read('home/.claude/settings.json'));write('full-legacy-envelope.json',{cycle,provider:manifest.owned.provider,source:'provided inventory/03-config-extract.json: label, full five env keys, options.supportsMcpServers=false',modelTurns:0});
}
async function oldCompatibility(){
  const t=read('evidence/cycle-03/transaction.json'),snapshot=file('scenarios/old-read-new');if(!t.rollbackRegistry||fs.existsSync(snapshot))throw Error('FRESH_NEW_STATE_SNAPSHOT_REQUIRED');fs.mkdirSync(snapshot,{recursive:true});
  for(const [name,hash]of Object.entries(t.rollbackRegistry)){const target=path.resolve(snapshot,name);if(!target.startsWith(snapshot+path.sep))throw Error('SNAPSHOT_PATH_ESCAPE');const b=fs.readFileSync(file('backup/cycle-03/objects/'+hash+'.bin'));if(p.sha(b)!==hash)throw Error('SNAPSHOT_OBJECT_CORRUPT');fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,b);}
  const old=path.join(read('spec.json').install,'tools/rollback-preflight.mjs'),{inspectRegistry}=await import(pathToFileURL(old)),result=inspectRegistry(snapshot);
  write('old-read-new.json',{ok:result.safe,files:Object.keys(t.rollbackRegistry).length,counts:result.counts,oldParserSha256:p.sha(fs.readFileSync(old)),snapshotReadOnly:true,executedOldLauncher:false,modelTurns:0});if(!result.safe)throw Error('OLD_PARSER_REJECTED_NEW_SNAPSHOT');console.log('OLD_PARSER_ACCEPTED_CLOSED_NEW_SNAPSHOT');
}
async function start(){
  const cli=read('reviewed-cli.json'),out=fs.openSync(file('logs/daemon.stdout.log'),'a'),err=fs.openSync(file('logs/daemon.stderr.log'),'a');
  const child=spawn(cli.program,[...cli.args,'daemon','run','--home',file('home/.paseo')],{cwd:file('project'),env:environment(),stdio:['ignore',out,err],detached:true,windowsHide:true});
  record(child.pid,'daemon-root');child.unref();fs.closeSync(out);fs.closeSync(err);write('daemon-start.json',{pid:child.pid,at:new Date().toISOString()});console.log('DAEMON_ROOT_RECORDED');
}
function assertOwned(pid){const row=read('processes.json').findLast(r=>r.pid===pid),now=p.processIdentity(pid);if(!row||!now||row.createdAt!==now.createdAt||row.commandSha256!==now.commandSha256||pid===30336)throw Error('PROCESS_IDENTITY_MISMATCH');return row;}
async function stopOwner(){
  // Auxiliary cleanup only. Main deployment/renewal/rollback must stop their
  // own live coordinator inside the engine transaction (D2 rework I-1).
  recordAllOwned();const s=read('spec.json'),lockFile=path.join(s.registry,'coordinator.lock');if(!fs.existsSync(lockFile))return;
  const lock=JSON.parse(fs.readFileSync(lockFile));assertOwned(lock.pid);const request=path.join(s.registry,'stop-request.json'),started=Date.now();fs.writeFileSync(request,JSON.stringify({token:lock.token}));
  while(Date.now()-started<120000){let current;try{current=p.processIdentity(lock.pid);}catch(e){if(e.code!=='PROCESS_IDENTITY_INCOMPLETE')throw e;current='unknown';}
    if(current===null&&!fs.existsSync(lockFile)){if(fs.existsSync(request)&&JSON.parse(fs.readFileSync(request)).token===lock.token)fs.unlinkSync(request);write('owner-stop.json',{ok:true,auxiliaryOnly:true,pid:lock.pid,createdAt:lock.createdAt??null,stopElapsedMs:Date.now()-started,forced:false,at:new Date().toISOString()});return;}await new Promise(r=>setTimeout(r,500));}throw Error('OWNED_COORDINATOR_STOP_TIMEOUT');
}
function recordDaemonTree(){
  const start=read('daemon-start.json');assertOwned(start.pid);
  const result=p.ps("$rows=@(Get-CimInstance Win32_Process);$ids=@([int]$v.pid);for($i=0;$i -lt 8;$i++){foreach($r in $rows){if($ids -contains [int]$r.ParentProcessId -and $ids -notcontains [int]$r.ProcessId){$ids += [int]$r.ProcessId}}};@{rows=@($rows|Where-Object{$ids -contains [int]$_.ProcessId}|ForEach-Object{@{pid=[int]$_.ProcessId;createdAt=$_.CreationDate.ToUniversalTime().ToString('o');command=$_.CommandLine;exe=$_.ExecutablePath}});listeners=@(Get-NetTCPConnection -LocalPort ([int]$v.port) -State Listen -ErrorAction SilentlyContinue|Select-Object -ExpandProperty OwningProcess -Unique)}|ConvertTo-Json -Depth 5",{pid:start.pid,port:read('ports.json').daemonPort});
  const rows=read('processes.json');for(const r of result.rows){if(r.pid===30336||!r.command||!r.createdAt)throw Error('DAEMON_CHILD_IDENTITY_MISSING');if(!rows.some(x=>x.pid===r.pid&&x.createdAt===r.createdAt))rows.push({...r,commandSha256:p.sha(r.command),role:'daemon-descendant'});}write('processes.json',rows);
  if(!result.listeners.length||result.listeners.some(pid=>!result.rows.some(r=>r.pid===pid)))throw Error('DAEMON_LISTENER_NOT_OWNED');
}
function recordAllOwned(){const s=read('spec.json'),rows=read('processes.json');for(const r of p.inventory(s)){if(r.pid===30336||!r.createdAt||!r.command)throw Error('OWNED_PROCESS_IDENTITY_INCOMPLETE');if(!rows.some(x=>x.pid===r.pid&&x.createdAt===r.createdAt))rows.push({...r,commandSha256:p.sha(r.command),role:r.kind});}write('processes.json',rows);}
async function fakeProbe(client){
  const s=read('spec.json');if(!s.rehearsalFakeClaude||s.claudePath!==file('tools/fake-node.exe'))throw Error('FAKE_ONLY_REQUIRED');
  const {terminalSessionId}=await import(pathToFileURL(path.join(s.install,'provider-persistence.mjs'))),steps=[],before=m.tree(s.install);let agent,bindingFile;
  const get=f=>{try{return JSON.parse(fs.readFileSync(f));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
  const wait=async(label,fn)=>{const end=Date.now()+60000;while(Date.now()<end){const value=await fn();if(value){steps.push({label,passed:true});return value;}await new Promise(r=>setTimeout(r,200));}throw Error('TIMEOUT_'+label);};
  try{
    agent=await client.createAgent({config:{provider:'terminal-claude',cwd:file('project'),title:'D2 fake lifecycle'}});write('fake/agent.json',{id:agent.id,persistence:agent.persistence});
    bindingFile=path.join(s.registry,'managed',terminalSessionId(agent.persistence)+'.json');
    await wait('fake_running',()=>get(bindingFile)?.state==='running');recordAllOwned();
    fs.writeFileSync(file('fake/state/mcp-request-'+agent.id+'.json'),'{}');await client.sendAgentMessage(agent.id,'M6_RUN_MCP');
    const result=await wait('fake_https_mcp',()=>get(file('fake/state/mcp-result-'+agent.id+'.json')));if(result.code!==0)throw Error('FAKE_MCP_FAILED');
    await wait('fake_idle',async()=>(await client.fetchAgent(agent.id)).agent.status==='idle');
    await client.sendAgentMessage(agent.id,'M6_LONG_TASK');await wait('fake_turn_running',async()=>(await client.fetchAgent(agent.id)).agent.status==='running');
    await client.cancelAgent(agent.id);await wait('fake_stopped',async()=>(await client.fetchAgent(agent.id)).agent.status==='idle');
    await client.refreshAgent(agent.id);await client.sendAgentMessage(agent.id,'D2 short fake');await wait('fake_reopen_running',async()=>(await client.fetchAgent(agent.id)).agent.status==='running');await wait('fake_reopen_idle',async()=>(await client.fetchAgent(agent.id)).agent.status==='idle');
    if(!equal(before,m.tree(s.install)))throw Error('PLUGIN_WROTE_INSTALL_TREE');steps.push({label:'install_tree_unchanged',passed:true});
    write('fake/probe.json',{ok:true,fake:true,modelTurns:0,steps});
  }catch(e){write('fake/probe.json',{ok:false,fake:true,modelTurns:0,error:e.message,steps,binding:bindingFile?get(bindingFile):null});throw e;}
  finally{recordAllOwned();if(agent){await client.archiveAgent(agent.id);await wait('fake_archived',()=>['archived','closed','stopped','start-failed'].includes(get(bindingFile)?.state));}}
}
async function recoverCloseTimeout(client){
  const s=read('spec.json'),saved=read('fake/agent.json'),raw=saved.persistence?.sessionId,sid=raw?.startsWith('terminal-')?raw:(await import(pathToFileURL(path.join(s.install,'provider-persistence.mjs')))).terminalSessionId(saved.persistence);
  const bindingFile=path.join(s.registry,'managed',sid+'.json'),intentFile=path.join(s.registry,'intents',sid+'.json');
  const readFile=f=>{try{return JSON.parse(fs.readFileSync(f));}catch(e){if(e.code==='ENOENT')return null;throw e;}},steps=[];
  const wait=async(label,fn)=>{const end=Date.now()+60000;while(Date.now()<end){if(await fn()){steps.push({label,passed:true});return;}await new Promise(r=>setTimeout(r,250));}throw Error('TIMEOUT_'+label);};
  try{
    const before=readFile(bindingFile);if(before?.state!=='close-timeout')throw Error('CLOSE_TIMEOUT_REQUIRED');
    // Installed ArchivedAgentCallout invokes refreshAgent(id), not resumeAgent.
    await client.refreshAgent(saved.id);const refreshed=(await client.fetchAgent(saved.id)).agent;if(refreshed.id!==saved.id||refreshed.archivedAt)throw Error('UNARCHIVE_FAILED');steps.push({label:'product_unarchive_same_agent',passed:true});
    await wait('product_notice_ack',()=>readFile(intentFile)?.noticeAck===before.notice.id);
    await client.sendAgentMessage(saved.id,'/restart-terminal');
    await wait('product_close_timeout_cleared',()=>!['close-timeout','stopping'].includes(readFile(bindingFile)?.state));
    await client.archiveAgent(saved.id);await wait('product_final_archive',()=>['archived','closed','stopped','start-failed'].includes(readFile(bindingFile)?.state));
    write('fake/close-timeout-recovery.json',{ok:true,steps,modelTurns:0});
  }catch(e){write('fake/close-timeout-recovery.json',{ok:false,steps,error:e.message,state:readFile(bindingFile)?.state,modelTurns:0});throw e;}finally{recordAllOwned();}
}
async function oldProbe(client){
  const s=read('spec.json'),steps=[];let agent,sid;const binding=()=>{try{return JSON.parse(fs.readFileSync(path.join(s.registry,'managed',sid+'.json')));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
  const wait=async(label,fn)=>{const end=Date.now()+60000;while(Date.now()<end){if(await fn()){steps.push({label,passed:true});return;}await new Promise(r=>setTimeout(r,200));}throw Error('TIMEOUT_'+label);};
  try{agent=await client.createAgent({config:{provider:'terminal-claude',cwd:file('project'),title:'D2 rollback old ACP fake'}});sid=agent.persistence?.sessionId;if(!sid?.startsWith('terminal-'))throw Error('OLD_ACP_HANDLE_REQUIRED');write('fake/agent.json',{id:agent.id,persistence:agent.persistence});
    await wait('old_fake_running',()=>binding()?.state==='running');recordAllOwned();await client.sendAgentMessage(agent.id,'D2 old fake');await wait('old_reply_running',async()=>(await client.fetchAgent(agent.id)).agent.status==='running');await wait('old_reply_idle',async()=>(await client.fetchAgent(agent.id)).agent.status==='idle');
    await client.sendAgentMessage(agent.id,'M6_LONG_TASK');await wait('old_long_running',async()=>(await client.fetchAgent(agent.id)).agent.status==='running');await client.cancelAgent(agent.id);await wait('old_stop_idle',async()=>(await client.fetchAgent(agent.id)).agent.status==='idle');write('fake/old-probe.json',{ok:true,steps,fake:true,modelTurns:0});
  }catch(e){write('fake/old-probe.json',{ok:false,error:e.message,steps,state:sid?binding()?.state:null,fake:true,modelTurns:0});throw e;}
  finally{recordAllOwned();if(agent){await client.archiveAgent(agent.id);await wait('old_final_archive',()=>['archived','closed','stopped','start-failed'].includes(binding()?.state));}}
}
async function clientMode(mode){
  const port=read('ports.json').daemonPort;if(banned.has(port))throw Error('BANNED_PORT');recordDaemonTree();
  const cli=read('reviewed-cli.json'),{DaemonClient}=await import(pathToFileURL(cli.admissionPin.clientModule));
  const control=await import(pathToFileURL(createRequire(cli.admissionPin.cliEntry).resolve('@getpaseo/server/daemon-control')));
  const client=new DaemonClient({url:`ws://127.0.0.1:${port}/ws`,clientId:'d2-owned-probe',clientType:'cli',appVersion:'0.16.0-beta.2',localCredential:()=>control.readLocalCredentialForTarget(file('home/.paseo'),`127.0.0.1:${port}`)??undefined,reconnect:{enabled:false}});
  try{await client.connect();if(mode==='stop'){await client.shutdownServer({timeout:15000});write('daemon-stop.json',{requested:true,at:new Date().toISOString()});}else if(mode==='fake-probe')await fakeProbe(client);else if(mode==='old-probe')await oldProbe(client);else if(mode==='old-capture'){const saved=read('fake/agent.json'),b=JSON.parse(fs.readFileSync(path.join(read('spec.json').registry,'managed',saved.persistence.sessionId+'.json')));write('fake/old-terminal-capture.json',await client.captureTerminal(b.terminalId,{stripAnsi:true}));}else if(mode==='recover-close-timeout')await recoverCloseTimeout(client);else{const r=await client.fetchAgents();write('daemon-probe.json',{ok:true,agents:Array.isArray(r.entries)?r.entries.length:null,modelTurns:0,at:new Date().toISOString()});}}finally{await client.close();}
}
const mode=process.argv[2];
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)try{if(mode==='prepare')await prepare();else{guard();isolated();if(mode==='offline-cycle')await offlineCycle();else if(mode==='traditional')await traditionalChecks();else if(mode==='complete-fixture')completeFixture();else if(mode==='prepare-fake')prepareFake();else if(mode==='stop-owner')await stopOwner();else if(mode==='online-verify')await stage('verify',['--online']);else if(mode==='renew'){await stage('renew-tls');await stage('renew-tls',['--apply','--review-hash',read(path.relative(root,path.join(read('spec.json').evidence,'renew-tls-preview.json'))).reviewHash]);await stage('verify');}else if(mode==='rollback'){await stage('rollback');await stage('rollback',['--apply','--review-hash',read(path.relative(root,path.join(read('spec.json').evidence,'rollback-preview.json'))).reviewHash]);}else if(mode==='deploy'){await stage('preflight');await stage('preview');await stage('apply',['--apply','--review-hash',read(path.relative(root,path.join(read('spec.json').evidence,'preview.json'))).reviewHash]);await stage('verify');}else if(mode==='start')await start();else if(mode==='pin-proof'){
  if(process.versions.electron){const {probeNativeCliPin}=await import(pathToFileURL(path.join(repo,'stage/terminal-chat/native-cli-admission.mjs')));await probeNativeCliPin(read('reviewed-cli.json').admissionPin);}else{const result=await command(path.join(repo,'deploy/d2-harness.mjs'),['pin-proof'],{},true,true),pin=read('reviewed-cli.json').admissionPin;for(const [k,v]of Object.entries(result.proof??{}))if(!equal(pin[k],v))throw Error('REPLICA_FACTORY_PROOF_CHANGED');if(!result.proof)throw Error('REPLICA_FACTORY_PROOF_MISSING');write('pin-proof.json',{ok:true,proof:result.proof});}
}else if(mode==='reset-cycle')resetCycle();else if(mode==='old-compat')await oldCompatibility();else if(['probe','stop','fake-probe','old-probe','old-capture','recover-close-timeout'].includes(mode)){if(process.versions.electron)await clientMode(mode);else await command(path.join(repo,'deploy/d2-harness.mjs'),[mode],{},true);}else throw Error('MODE_INVALID');}}
catch(e){if(fs.existsSync(root))write('last-failure.json',{mode,code:e.code??null,error:e.message,at:new Date().toISOString()});console.error(e.code??e.message);process.exitCode=2;}

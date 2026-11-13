import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(process.env.M6_HTTPS_ROOT??'');
if(!root||!fs.existsSync(path.join(root,'run.json')))throw Error('M6_HTTPS_ROOT required');
const run=JSON.parse(fs.readFileSync(path.join(root,'run.json'),'utf8')),registry=path.join(root,'registry'),fake=path.join(root,'fake'),results=[];
const runtime=JSON.parse(fs.readFileSync(path.join(registry,'terminal-chat-runtime.json'),'utf8'));
const observerFile=path.join(root,'logs','https-requests.ndjson'),evidence=path.join(root,'evidence');
const sha256=value=>createHash('sha256').update(value).digest('hex');
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const wait=async(label,read)=>{const end=Date.now()+60000;while(Date.now()<end){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);};
const observer=()=>fs.existsSync(observerFile)?fs.readFileSync(observerFile,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
const exitFile=process.env.M6_PROBE_EXIT_FILE;process.on('exit',code=>{try{if(exitFile)fs.writeFileSync(exitFile,String(code));}catch{}});
const start=read(path.join(root,'start.json')),rawClaudePath=start?.claudeRealPath,baselineSha256=process.env.M6_CLAUDE_BASELINE_SHA256,baselineVersion=process.env.M6_CLAUDE_BASELINE_VERSION,probeNonce=process.env.M6_PROBE_NONCE??null;
if(typeof rawClaudePath!=='string'||!path.isAbsolute(rawClaudePath))throw Object.assign(Error('M6_CLAUDE_PATH_REQUIRED'),{code:'M6_CLAUDE_PATH_REQUIRED'});
const hardlinkTarget=path.join(path.dirname(rawClaudePath),'..','node_modules','@anthropic-ai','claude-code-win32-x64','claude.exe'),claudePath=fs.existsSync(hardlinkTarget)?hardlinkTarget:rawClaudePath;
if(typeof baselineSha256!=='string'||!/^[a-f0-9]{64}$/.test(baselineSha256))throw Object.assign(Error('M6_CLAUDE_BASELINE_REQUIRED'),{code:'M6_CLAUDE_BASELINE_REQUIRED'});
if(typeof baselineVersion!=='string'||!baselineVersion)throw Object.assign(Error('M6_CLAUDE_VERSION_BASELINE_REQUIRED'),{code:'M6_CLAUDE_VERSION_BASELINE_REQUIRED'});
const claudeSha256=sha256(fs.readFileSync(claudePath)),shaMatches=claudeSha256===baselineSha256;
if(!shaMatches)throw Object.assign(Error('M6_CLAUDE_BASELINE_MISMATCH'),{code:'M6_CLAUDE_BASELINE_MISMATCH'});
const identityRoot=path.join(root,'m1','identity'),identityEnv=claudeEnv(identityRoot,path.join(identityRoot,'unused-ca.pem')).env;
let claudeVersion;try{claudeVersion=execFileSync(claudePath,['--version'],{encoding:'utf8',env:identityEnv,windowsHide:true,timeout:15000,stdio:['ignore','pipe','pipe']}).trim();}catch(error){throw Object.assign(Error('M6_CLAUDE_VERSION_FAILED'),{code:'M6_CLAUDE_VERSION_FAILED',cause:error});}
const versionMatches=claudeVersion===baselineVersion;if(!versionMatches)throw Object.assign(Error('M6_CLAUDE_VERSION_MISMATCH'),{code:'M6_CLAUDE_VERSION_MISMATCH'});
fs.mkdirSync(evidence,{recursive:true});fs.writeFileSync(path.join(evidence,'claude-identity.json'),JSON.stringify({rawPath:rawClaudePath,path:claudePath,version:claudeVersion,sha256:claudeSha256,baselineSha256,baselineVersion,shaMatches,versionMatches,probeNonce},null,2));
const client=new DaemonClient({url:run.daemonUrl,clientId:'m6-real-claude-handshake',clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
function claudeEnv(caseRoot,caFile){
 const home=path.join(caseRoot,'home'),config=path.join(home,'config'),cwd=path.join(home,'cwd'),tmp=path.join(home,'tmp');
 for(const dir of [config,cwd,tmp,path.join(home,'AppData','Roaming'),path.join(home,'AppData','Local')])fs.mkdirSync(dir,{recursive:true});
 return {home,config,cwd,env:{
  SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',SystemDrive:'C:',COMSPEC:'C:\\Windows\\System32\\cmd.exe',PATH:'C:\\Windows\\System32;C:\\Windows',OS:'Windows_NT',PROCESSOR_ARCHITECTURE:'AMD64',
  HOME:home,USERPROFILE:home,HOMEDRIVE:home.slice(0,2),HOMEPATH:home.slice(2),APPDATA:path.join(home,'AppData','Roaming'),LOCALAPPDATA:path.join(home,'AppData','Local'),
  CLAUDE_CONFIG_DIR:config,CLAUDE_SECURESTORAGE_CONFIG_DIR:config,CLAUDE_CODE_MANAGED_SETTINGS_PATH:config,XDG_CONFIG_HOME:path.join(home,'.config'),XDG_DATA_HOME:path.join(home,'.local','share'),XDG_CACHE_HOME:path.join(home,'.cache'),XDG_STATE_HOME:path.join(home,'.state'),
  TMP:tmp,TEMP:tmp,TMPDIR:tmp,CLAUDE_CODE_TMPDIR:tmp,GIT_CONFIG_GLOBAL:path.join(home,'.gitconfig'),GIT_CONFIG_NOSYSTEM:'1',AWS_SHARED_CREDENTIALS_FILE:path.join(home,'aws-credentials'),AWS_CONFIG_FILE:path.join(home,'aws-config'),CLOUDSDK_CONFIG:path.join(home,'gcloud'),AZURE_CONFIG_DIR:path.join(home,'azure'),
  ANTHROPIC_API_KEY:'P1-OFFLINE-NOT-A-CREDENTIAL',ANTHROPIC_BASE_URL:'http://127.0.0.1:9',NODE_EXTRA_CA_CERTS:caFile,CLAUDE_CODE_CERT_STORE:'bundled',
  CLAUDE_CODE_DISABLE_CLAUDE_MDS:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',DISABLE_AUTOUPDATER:'1',DISABLE_UPDATES:'1',ENABLE_CLAUDEAI_MCP_SERVERS:'false'
 }};
}
function writeClaudeHome(caseRoot,server){
 const {config}=claudeEnv(caseRoot,path.join(caseRoot,'unused-ca.pem'));
 const global={hasCompletedOnboarding:true,autoUpdates:false,cachedGrowthBookFeatures:{tengu_windows_credman:false},mcpServers:{paseo:server}};
 fs.writeFileSync(path.join(config,'.claude.json'),JSON.stringify(global));fs.writeFileSync(path.join(config,'.config.json'),JSON.stringify(global));fs.writeFileSync(path.join(config,'settings.json'),'{}');fs.writeFileSync(path.join(caseRoot,'home','.gitconfig'),'');
}
async function runClaude(caseRoot,caFile,server){
 writeClaudeHome(caseRoot,server);const {cwd,env}=claudeEnv(caseRoot,caFile),stdout=[],stderr=[];let timedOut=false;
 const answer=await new Promise((resolve,reject)=>{const child=spawn(claudePath,['mcp','list'],{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},25000);child.stdout.on('data',chunk=>stdout.push(chunk));child.stderr.on('data',chunk=>stderr.push(chunk));child.on('error',reject);child.once('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal,timedOut,stdout:Buffer.concat(stdout).toString(),stderr:Buffer.concat(stderr).toString()});});});
 return answer;
}
let parent;
try{
 await client.connect();const cwd=path.join(root,'m1-project');fs.mkdirSync(cwd,{recursive:true});
 parent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 real Claude handshake'}});
 const sid=terminalSessionId(parent.persistence),binding=()=>read(path.join(registry,'managed',sid+'.json'));
 const first=await wait('managed binding carries an HTTPS launch context',()=>{const b=binding();return b?.state==='running'&&b.nativeMcpLaunchContext?b:null;});
 await wait('isolated HTTPS listener available',()=>{const status=read(path.join(registry,'native-mcp-status.json'));return status?.state==='available'?status:null;});
 await wait('synthetic terminal one physical start',()=>fs.existsSync(path.join(fake,'process.ndjson'))&&fs.readFileSync(path.join(fake,'process.ndjson'),'utf8').includes('"runId":"'+first.runId+'"'));
 const ref=first.nativeMcpLaunchContext.runConfig,configPath=path.join(runtime.nativeMcpPrivateRoot,ref.id,'config.json'),config=JSON.parse(fs.readFileSync(configPath,'utf8')),server=config.mcpServers.paseo,caPath=path.join(path.dirname(configPath),'ca.pem');
 const url=new URL(server.url);assert.equal(url.origin,'https://127.0.0.1:'+runtime.nativeMcpHttpsPort);assert.equal(url.protocol,'https:');const bearer=server.headers.Authorization,bearerSha256=sha256(bearer);
 const wrongCaFile=path.join(evidence,'wrong-ca.pem');assert.equal(fs.existsSync(wrongCaFile),true,'start-https.ps1 -WrongCa is required');
 const normalCursor=observer().length;const normal=await runClaude(path.join(root,'m1','normal'),caPath,server);await new Promise(resolve=>setTimeout(resolve,1500));
 const normalRows=observer().slice(normalCursor).filter(row=>row.event==='request'&&row.authorizationSha256===bearerSha256);
 const normalCriteria={discover:normalRows.some(row=>row.rpcMethod==='server/discover'&&row.responseStatus===200),initialize:normalRows.some(row=>row.rpcMethod==='initialize'&&row.responseStatus===200),toolsList:normalRows.some(row=>row.rpcMethod==='tools/list'&&row.responseStatus===200),connected:normal.stdout.includes('Connected'),toolsComplete:!normal.stdout.includes('tools fetch failed'),bearer:normalRows.length>0&&normalRows.every(row=>row.authorizationPresent),identity:shaMatches&&versionMatches};
 results.push({label:'real Claude mcp list observes discover/initialize/tools with the run bearer',passed:normalCriteria.discover&&normalCriteria.initialize&&normalCriteria.toolsList&&normalCriteria.connected&&normalCriteria.toolsComplete&&normalCriteria.bearer&&normalCriteria.identity,claudeCode:normal.code,requestCount:normalRows.length,claudeVersion});
 const wrongCursor=observer().length;const wrong=await runClaude(path.join(root,'m1','wrong'),wrongCaFile,server);await new Promise(resolve=>setTimeout(resolve,1500));
 const wrongRows=observer().slice(wrongCursor).filter(row=>row.event==='request'&&row.authorizationSha256===bearerSha256),wrongConnected=wrong.stdout.includes('Connected');
 const wrongPeriod=observer().slice(wrongCursor).filter(row=>row.event==='request');
 results.push({label:'wrong CA sends no HTTP request and no run bearer',passed:wrongPeriod.length===0&&wrongRows.length===0&&!wrongConnected,claudeCode:wrong.code,periodRequestCount:wrongPeriod.length,requestCount:wrongRows.length,connected:wrongConnected});
 const output={version:1,probeNonce,claude:{rawPath:rawClaudePath,path:claudePath,version:claudeVersion,baselineSha256,baselineVersion,actualSha256:claudeSha256,shaMatches,versionMatches},run:{agentId:parent.id,sessionId:sid,runId:first.runId,origin:url.origin,routePath:url.pathname,bearerSha256,caSha256:sha256(fs.readFileSync(caPath)),wrongCaSha256:sha256(fs.readFileSync(wrongCaFile))},normal:{code:normal.code,signal:normal.signal,timedOut:normal.timedOut,stdout:normal.stdout,stderr:normal.stderr,criteria:normalCriteria,requests:normalRows.map(row=>({rpcMethod:row.rpcMethod,method:row.method,responseStatus:row.responseStatus,authorizationPresent:row.authorizationPresent}))},wrong:{code:wrong.code,signal:wrong.signal,timedOut:wrong.timedOut,stdout:wrong.stdout,stderr:wrong.stderr,periodRequestCount:wrongPeriod.length,requestCount:wrongRows.length,connected:wrongConnected},passed:normalCriteria.discover&&normalCriteria.initialize&&normalCriteria.toolsList&&normalCriteria.connected&&normalCriteria.toolsComplete&&normalCriteria.bearer&&normalCriteria.identity&&wrongPeriod.length===0&&wrongRows.length===0&&!wrongConnected};
 fs.writeFileSync(path.join(evidence,'m1-handshake.json'),JSON.stringify(output,null,2));
 console.log(JSON.stringify({results,passed:output.passed,claudeCode:normal.code,normalRequests:normalRows.length,wrongRequests:wrongRows.length},null,2));
 if(!output.passed)process.exitCode=1;
}finally{fs.writeFileSync(path.join(evidence,'m1-results.json'),JSON.stringify({results,parentId:parent?.id},null,2));await client.close();}

import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {evaluateShutdownTarget,checkListener} from './https-shutdown-target.mjs';

function fail(reason,code=2){
 console.error(reason);
 process.exit(code);
}

function readListener(port){
 const root=path.resolve(process.env.M6_HTTPS_ROOT??'');
 const startFile=path.join(root,'start.json');
 const moduleFile=path.join(import.meta.dirname,'https-process-identity.ps1');
 const quote=value=>String(value).replace(/'/g,"''");
 const script=`$ErrorActionPreference='Stop'
. '${quote(moduleFile)}'
$port=${port}
$connections=@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
$pids=@($connections|ForEach-Object{[int]$_.OwningProcess}|Sort-Object -Unique)
$verdict=$null
if($pids.Count -eq 1){$verdict=Test-M6ListenerChain -StartFile '${quote(startFile)}' -ListenerPid $pids[0] -MaxHops 4}
$result=[pscustomobject]@{listenerCount=$connections.Count;pids=$pids;verdict=$verdict}
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($result|ConvertTo-Json -Compress -Depth 8)))`;
 const encoded=Buffer.from(script,'utf16le').toString('base64');
 const output=execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{encoding:'utf8',windowsHide:true,timeout:20000}).trim();
 return JSON.parse(Buffer.from(output,'base64').toString('utf8'));
}

if(!process.env.M6_HTTPS_ROOT)fail('SHUTDOWN_TARGET_REJECTED:ROOT_MISSING');
const root=path.resolve(process.env.M6_HTTPS_ROOT);
const target=evaluateShutdownTarget({root});
if(!target.ok)fail(target.reason);
let listener;
try{listener=readListener(target.target.port);}catch{fail('SHUTDOWN_TARGET_REJECTED:LISTENER_QUERY_FAILED');}
const verified=checkListener(target.target,listener);
if(!verified.ok)fail(verified.reason);
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const client=new DaemonClient({url:target.target.url,clientId:'m6-official-daemon-stop',clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
try{
 await client.connect();
 const result=await client.shutdownServer({timeout:15000});
 console.log(JSON.stringify({ok:true,result}));
}catch(error){
 console.error('SHUTDOWN_FAILED:'+(error?.message??String(error)));
 process.exitCode=1;
}finally{
 try{await client.close();}catch{}
}

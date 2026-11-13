import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {evaluateShutdownTarget,checkListener} from './https-shutdown-target.mjs';

function fail(reason,code=2){
 console.error(reason);
 process.exit(code);
}

function readListener(port){
 const script=`$ErrorActionPreference='Stop'
$port=${port}
$connections=@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
$pids=@($connections|ForEach-Object{[int]$_.OwningProcess}|Sort-Object -Unique)
function Read-Identity([int]$processId){
 $process=Get-CimInstance Win32_Process -Filter "ProcessId=$processId" -ErrorAction SilentlyContinue
 if(-not $process){return $null}
 $created=if($process.CreationDate -is [datetime]){$process.CreationDate.ToUniversalTime().ToString('o')}else{[string]$process.CreationDate}
 return [pscustomobject]@{ProcessId=[int]$process.ProcessId;ParentProcessId=[int]$process.ParentProcessId;Name=[string]$process.Name;CreationDate=$created;CommandLine=[string]$process.CommandLine}
}
$rows=@();foreach($processId in $pids){$row=Read-Identity $processId;if($row){$rows+=$row}}
$ancestors=@()
if($pids.Count -eq 1){
 $processId=$pids[0];$seen=@{}
 for($i=0;$i -lt 32;$i++){
  if($processId -le 0 -or $seen.ContainsKey($processId)){break}
  $row=Read-Identity $processId
  if(-not $row){break}
  $ancestors+=$row;$seen[$processId]=$true;$processId=$row.ParentProcessId
 }
}
$result=[pscustomobject]@{listenerCount=$connections.Count;pids=$pids;processes=$rows;ancestors=$ancestors}
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($result|ConvertTo-Json -Compress -Depth 6)))`;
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

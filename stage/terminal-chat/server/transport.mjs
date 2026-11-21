import {execFile, spawn} from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import {emitDiagnostic} from './diagnostic-outlet.ts';
import {CLOSE_FORCE_MS} from '../shared/close-budgets.mjs';

const windowsGuardProgram=String.raw`
$ErrorActionPreference='Stop'
$roots=@{}
function Children($parent,$parentBorn) {
 $valid=$true
 $rows=Get-CimInstance Win32_Process -Filter ("ParentProcessId="+$parent.Id) -Property ProcessId,CreationDate,CommandLine,ExecutablePath
 foreach($row in $rows) {
  if(!$row.CommandLine -or !$row.ExecutablePath){$valid=$false;continue}
  if($row.CommandLine -match '(?i)(?:^|[\\/\s"])coordinator\.mjs(?:$|[\s"])'){continue}
  $child=$null
  try {
   $child=[Diagnostics.Process]::GetProcessById($row.ProcessId)
   $null=$child.Handle
   $born=$child.StartTime.ToUniversalTime()
   if($born -lt $parentBorn -or
      [Math]::Abs($born.Ticks-$row.CreationDate.ToUniversalTime().Ticks) -ge 10 -or
      $child.MainModule.FileName -ne $row.ExecutablePath){$valid=$false;continue}
   $child.Kill()
   if(!$child.WaitForExit(500)){$valid=$false;continue}
   if(!(Children $child $born)){$valid=$false}
  }catch [ArgumentException]{$valid=$false}
  catch{$valid=$false}
  finally{if($child){$child.Dispose()}}
 }
 return $valid
}
while($line=[Console]::ReadLine()){
 try{
  $op=$line | ConvertFrom-Json
  $key=[string]$op.pid
  switch($op.action){
   'hold' {
    $p=[Diagnostics.Process]::GetProcessById($op.pid)
    $null=$p.Handle
    $row=Get-CimInstance Win32_Process -Filter ("ProcessId="+$op.pid) -Property ParentProcessId
    if($row.ParentProcessId -ne $op.parent){$p.Dispose();throw 'identity'}
    $roots[$key]=@{process=$p;born=$p.StartTime.ToUniversalTime()}
   }
   'sweep' {if(!$roots.ContainsKey($key) -or !(Children $roots[$key].process $roots[$key].born)){throw 'identity'}}
   'release' {if($roots.ContainsKey($key)){$roots[$key].process.Dispose();$roots.Remove($key)}}
  }
  [Console]::WriteLine('ok')
 }catch{[Console]::WriteLine('unverified')}
}
`;

let windowsGuard;
function windowsRoot(){
  const root=process.env.SystemRoot||process.env.windir;
  if(!root||!path.isAbsolute(root))throw Object.assign(Error('DIRECT_MCP_BRIDGE_CLOSE_FAILED'),{code:'DIRECT_MCP_BRIDGE_CLOSE_FAILED'});
  return root;
}
function pinWindowsBridge(child){
  if(!windowsGuard){
    const root=windowsRoot();
    const monitor=spawn(path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(windowsGuardProgram,'utf16le').toString('base64')],
      {stdio:['pipe','pipe','ignore'],env:{...process.env,SystemRoot:root},windowsHide:true});
    const pending=[];
    const guard={users:0,closed:false,monitor,command(action,pid){
      if(guard.closed)return Promise.resolve(false);
      return new Promise(resolve=>{
        pending.push(resolve);
        monitor.stdin.write(JSON.stringify({action,pid,parent:process.pid})+'\n');
      });
    }};
    const lost=()=>{
      guard.closed=true;
      if(windowsGuard===guard)windowsGuard=undefined;
      for(const resolve of pending.splice(0))resolve(false);
    };
    readline.createInterface({input:monitor.stdout}).on('line',line=>pending.shift()?.(line==='ok'));
    monitor.once('error',lost);monitor.once('exit',lost);monitor.stdin.on('error',lost);
    windowsGuard=guard;
  }
  const guard=windowsGuard;
  guard.users++;
  const ready=guard.command('hold',child.pid);
  return {ready,sweep:()=>guard.command('sweep',child.pid),pinned:()=>!guard.closed,async release(){
    await guard.command('release',child.pid);
    if(--guard.users===0){
      if(windowsGuard===guard)windowsGuard=undefined;
      guard.monitor.stdin.end();
    }
  }};
}

async function unixProcessRows(args){
  const data=await new Promise((resolve,reject)=>execFile('ps',args,{timeout:CLOSE_FORCE_MS},
    (error,stdout)=>error?reject(error):resolve(stdout)));
  return data.trim().split('\n').map(row=>row.trim()).filter(Boolean);
}
async function stopUnixBridge(child){
  const fields='pid=,pgid=,lstart=,args=';
  let rows;
  try{rows=await unixProcessRows(['-A','-o',fields]);}
  catch{emitDiagnostic('PROBE_FAILED');child.kill('SIGKILL');return;}
  for(const row of rows){
    const match=/^(\d+)\s+(\d+)\s+(.+)$/.exec(row);
    if(!match||Number(match[2])!==child.pid||Number(match[1])===child.pid)continue;
    if(/(?:^|[\/\s"])coordinator[.]mjs(?:$|[\s"])/i.test(match[3]))continue;
    try{
      const [current]=await unixProcessRows(['-p',match[1],'-o',fields]);
      if(current===row)process.kill(Number(match[1]),'SIGKILL');
      else emitDiagnostic('PROBE_FAILED');
    }catch{emitDiagnostic('PROBE_FAILED');}
  }
  child.kill('SIGKILL');
}

export async function readProviderCatalog(launch) {
  const args = [...launch.args, '--terminal-chat-direct-mcp', '--terminal-chat-read-catalog'];
  const output = await new Promise((resolve, reject) => {
    execFile(launch.command, args, {env:launch.env, windowsHide:true, timeout:15000, maxBuffer:1024*1024},
      (error, stdout) => error ? reject(Error('Terminal catalog unavailable')) : resolve(stdout));
  });
  const reply = JSON.parse(output);
  if (reply.jsonrpc !== '2.0' || reply.id !== 'catalog' || !Array.isArray(reply.result?.modes) ||
      !Array.isArray(reply.result.models)) throw Error('Invalid terminal catalog');
  return reply.result;
}

export function bridgeConnector(launch, env, binding) {
  let stopped=false;
  let shutdown=async()=>{};
  let forceShutdown=async()=>{};
  let observed=Object.freeze({started:false});
  let completion=Promise.resolve(observed);
  const connect=async () => {
    if(stopped)throw Error('DIRECT_MCP_BRIDGE_CLOSE_FAILED');
    const child = spawn(launch.command, [...launch.args,'--terminal-chat-direct-mcp'], {env: {...launch.env, ...env, TERMINAL_CHAT_HOST_REPLY:'1'}, stdio: ['pipe', 'pipe', 'pipe', 'ipc'], windowsHide: true, detached:process.platform!=='win32'});
    const guard=process.platform==='win32' && child.pid ? pinWindowsBridge(child) : null;
    let forcing=false;
    let hostRejection;
    child.on('message',message=>{
      if(typeof message?.hostRejection!=='string')return;
      hostRejection=message.hostRejection;
      child.send({received:true},error=>{if(error)binding.close(error);});
    });
    observed=null;
    completion=new Promise(resolve=>child.once('close',(code,signal)=>{
      observed=Object.freeze({code,signal});
      if(!forcing)void guard?.release();
      resolve(observed);
    }));
    let reader, closing = false, stderr = '', settled;
    const lines = readline.createInterface({input: child.stdout});
    const explain = () => stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
    const close = () => {
      if (settled) return settled;
      closing = true;
      child.stdin.end();
      return settled=completion.then(({code})=>{if(code!==0)throw Error(code===73?'DIRECT_MCP_EXIT_UNCONFIRMED':'DIRECT_MCP_BRIDGE_CLOSE_FAILED');});
    };
    shutdown=close;
    forceShutdown=async()=>{
      const canSignal=!observed&&child.pid&&child.exitCode===null&&child.signalCode===null;
      if(canSignal){
        if(process.platform==='win32'){
          const root=windowsRoot();
          if(!guard?.pinned() || !await guard.ready){
            emitDiagnostic('PROBE_FAILED');
            child.kill('SIGKILL');
          }else{
            forcing=true;
            try{
              await new Promise((resolve,reject)=>execFile(path.join(root,'System32','taskkill.exe'),
                ['/pid',String(child.pid),'/f'],{env:{...process.env,SystemRoot:root},windowsHide:true,timeout:CLOSE_FORCE_MS},error=>error?reject(error):resolve()));
              if(!await guard.sweep())emitDiagnostic('PROBE_FAILED');
            }finally{
              forcing=false;
              if(observed)await guard.release();
            }
          }
        }else{
          await stopUnixBridge(child);
        }
      }
      const {code}=await completion;
      if(code===73)throw Error('DIRECT_MCP_EXIT_UNCONFIRMED');
      if(!canSignal&&code!==0)throw Error('DIRECT_MCP_BRIDGE_CLOSE_FAILED');
    };
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-8000);
    });
    const fail = error => {
      const detail = explain();
      binding.close(detail ? Error(`${error.message}：${detail}`) : error);
      if (!closing) reader?.error(error);
      void close().catch(()=>{});
    };
    child.stdin.on('error', fail);
    child.on('error', fail);
    const stream={
      readable: new ReadableStream({
        start(controller) {
          reader = controller;
          lines.on('line', line => {
            if (closing) return;
            try {
              const message=JSON.parse(line);
              if(hostRejection && message.error?.data?.code==='DIRECT_MCP_COORDINATOR_NOT_READY'){
                message.error.message=hostRejection;
                hostRejection=undefined;
              }
              controller.enqueue(message);
            } catch (error) {controller.error(error); void close().catch(()=>{});}
          });
          child.on('close', () => {
            if (!closing) {
              const detail = explain();
              binding.close(detail ? Error(`终端 Claude 桥接进程退出：${detail}`) : Error('Bridge process exited'));
              closing = true;
              controller.close();
            }
          });
        },
        cancel: close,
      }),
      writable: new WritableStream({
        write(message) {
          const value = binding.serialize(message);
          return new Promise((resolve, reject) => child.stdin.write(JSON.stringify(value) + '\n', error => error ? reject(error) : resolve()));
        },
        close,
        abort: close,
      }),
    };
    if(guard)await guard.ready;
    return stream;
  };
  return Object.assign(connect,{
    shutdown(){stopped=true;return shutdown();},
    forceShutdown(){stopped=true;return forceShutdown();},
    exitStatus:()=>observed,
    waitForExit:()=>completion,
  });
}

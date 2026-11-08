param([int]$TargetPid,[string]$Queue,[string]$MessageId,[string]$Ready,[string]$Receipt)
$ErrorActionPreference='Stop'
$record=Get-CimInstance Win32_Process -Filter "ProcessId=$TargetPid"
if(-not $record.CommandLine.Replace('\','/').Contains($PSScriptRoot.Replace('\','/')+'/../../stage/terminal-chat/bridge.mjs')){throw 'Not staged bridge'}
if(-not [IO.Path]::GetFullPath($Queue).StartsWith((Join-Path $PSScriptRoot 'fixture/registry/delivery').Replace('/','\'))){throw 'Queue outside fixture'}
$owned=Get-Process -Id $TargetPid;$created=$owned.StartTime;$pinnedHandle=$owned.Handle
[IO.File]::WriteAllText($Ready,'ready')
$deadline=[DateTime]::UtcNow.AddSeconds(20)
while([DateTime]::UtcNow -lt $deadline){
 try{$q=Get-Content -LiteralPath $Queue -Raw -Encoding UTF8 | ConvertFrom-Json;$entry=$q.entries | Where-Object id -eq $MessageId}catch{$entry=$null}
 if($entry.state -eq 'writing'){
  if($owned.HasExited -or $owned.StartTime -ne $created){throw 'Pinned process identity changed'}
  $owned.Kill()
  @{pid=$TargetPid;creation=$created.ToUniversalTime().ToString('o');observedState=$entry.state;messageId=$MessageId;at=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath $Receipt -Encoding UTF8
  exit 0
 }
 Start-Sleep -Milliseconds 5
}
throw 'Did not observe writing'

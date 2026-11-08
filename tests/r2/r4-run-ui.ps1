$ErrorActionPreference='Stop'
$m4=$PSScriptRoot
$node='C:\Program Files\nodejs\node.exe'
$hash=Get-Content -LiteralPath (Join-Path $m4 'logs/r4-code-hash-at-run.txt') -Encoding UTF8 -Raw
$results=@()
function Finish-Log($file,$name,$code){
 $body=[IO.File]::ReadAllText($file,[Text.Encoding]::UTF8)
 [IO.File]::WriteAllText($file,$hash+"script=$name`nexit=$code`n"+$body,[Text.UTF8Encoding]::new($false))
}
function Invoke-Captured($file,$arguments,$timeout,$out,$err){
 $psi=New-Object System.Diagnostics.ProcessStartInfo
 $psi.FileName=$file;$psi.Arguments=$arguments;$psi.WorkingDirectory=$m4
 $psi.UseShellExecute=$false;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
 $p=New-Object System.Diagnostics.Process;$p.StartInfo=$psi;[void]$p.Start()
 $so=$p.StandardOutput.ReadToEndAsync();$se=$p.StandardError.ReadToEndAsync()
 if(-not $p.WaitForExit($timeout)){try{$p.Kill()}catch{};throw 'timeout'}
 [IO.File]::WriteAllText($out,$so.Result,[Text.UTF8Encoding]::new($false))
 [IO.File]::WriteAllText($err,$se.Result,[Text.UTF8Encoding]::new($false))
 return $p.ExitCode
}
function Quote-Arg($v){if($v -match '\s'){return '"'+$v+'"'}return $v}
function Run-Node($name,$argv,$timeout=300000){
 $out=Join-Path $m4 "logs/r4-$name.log";$err=Join-Path $m4 "logs/r4-$name.err.log"
 $code=Invoke-Captured $node (($argv|ForEach-Object{Quote-Arg $_}) -join ' ') $timeout $out $err
 Finish-Log $out $name $code
 $script:results+=@{name=$name;exit=$code;at=(Get-Date).ToString('o')}
 Write-Output "$name exit=$code"
}
function Start-PS($name,$script,$argv=@()){
 $out=Join-Path $m4 "logs/r4-$name.log";$err=Join-Path $m4 "logs/r4-$name.err.log"
 $all=@('-NoProfile','-ExecutionPolicy','Bypass','-File',(Join-Path $m4 $script))+$argv
 return Start-Process -FilePath 'powershell.exe' -ArgumentList $all -WorkingDirectory $m4 -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
}
function Wait-Port($port,$ms=30000){
 $end=(Get-Date).AddMilliseconds($ms)
 while((Get-Date) -lt $end){if(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue){return $true};Start-Sleep -Milliseconds 250}
 return $false
}
function Run-PS($name,$script,$argv=@()){
 $out=Join-Path $m4 "logs/r4-$name.log";$err=Join-Path $m4 "logs/r4-$name.err.log"
 $argstr='-NoProfile -ExecutionPolicy Bypass -File "'+(Join-Path $m4 $script)+'"'
 if($argv.Count){$argstr+=' '+($argv|ForEach-Object{Quote-Arg $_} -join ' ')}
 $code=Invoke-Captured 'powershell.exe' $argstr 180000 $out $err
 Finish-Log $out $name $code
 $script:results+=@{name=$name;exit=$code;at=(Get-Date).ToString('o')}
 if($code -ne 0){throw "$name failed: $( [IO.File]::ReadAllText($err,[Text.Encoding]::UTF8) )"}
 Write-Output "$name exit=$code"
}
function Run-Background-PS($name,$script,$port){
 $p=Start-PS $name $script
 if(-not (Wait-Port $port 30000)){throw "$name did not open port $port"}
 $script:results+=@{name=$name;exit=$null;at=(Get-Date).ToString('o');port=$port}
 Write-Output "$name listening=$port"
}
try{
 Run-PS 'pre-stop-web' 'stop-test-web.ps1'
 Run-Background-PS 'start-daemon' 'start.ps1' 6960
 Start-Sleep -Seconds 3
 Run-Node 'setup-alpha-beta' @('setup.mjs')
 Run-Node 'setup-native' @('native-setup.mjs')
 Run-Node 'setup-r1' @('r1-setup.mjs')
 Run-Node 'setup-r1-more' @('r1-more-setup.mjs')
 Run-Node 'setup-r1-resource' @('r1-resource-setup.mjs')
 Run-Background-PS 'start-hooks-1' 'start-hooks.ps1' 18460
 Run-Node 'mcp-config' @('r1-mcp-config.mjs')
 Run-Node 'mcp-enable' @('r1-enable-test-mcp.mjs')
 Run-Node 'reload-bound' @('reload-bound.mjs','--registry',(Join-Path $m4 'fixture/registry'),'--url','ws://127.0.0.1:6960/ws','--apply')
 foreach($s in @('r1-native-ui.mjs','r1-stream-ui.mjs','r1-sources-ui.mjs','r1-source-replay-check.mjs','r1-crash-ui.mjs','r1-extra-ui.mjs','r1-final-ui.mjs','r1-fast-five-ui.mjs','r2-reload-no-esc.mjs','r3-card-window-ui.mjs','r4-card-window-ui.mjs')){
  Run-Node ([IO.Path]::GetFileNameWithoutExtension($s)) @($s)
 }
 Run-Node 'http-failure-ui' @('r1-http-failure-ui.mjs')
 Run-PS 'stop-test-web' 'stop-test-web.ps1'
 Run-Node 'combined-upgrade' @('r1-combined-upgrade.mjs')
 Run-Background-PS 'start-hooks-2' 'start-hooks.ps1' 18460
 Run-Node 'daemon-ui' @('r1-daemon-ui.mjs')
}catch{
 $results+=@{name='suite-error';error=$_.Exception.Message;at=(Get-Date).ToString('o')}
 $script:failed=$true
}finally{
 [IO.File]::WriteAllText((Join-Path $m4 'logs/r4-ui-results.json'),($results|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
 if($script:failed){exit 1}
}

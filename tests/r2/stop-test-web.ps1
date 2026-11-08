$ErrorActionPreference='Stop'
$m4=[IO.Path]::GetFullPath($PSScriptRoot)
for($i=0;$i -lt 20;$i++){
 $listener=Get-NetTCPConnection -LocalPort 18460 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
 if(-not $listener){exit 0}
 $p=Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
 if(-not $p -or -not $p.CommandLine -or -not $p.CommandLine.Contains($m4)){throw '18460 listener is not an owned test server'}
 $verified=Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ProcessId)"
 if(-not $verified -or $verified.CreationDate -ne $p.CreationDate){throw 'PID changed'}
 Stop-Process -Id $p.ProcessId -Force
 Start-Sleep -Milliseconds 100
}
if(Get-NetTCPConnection -LocalPort 18460 -State Listen -ErrorAction SilentlyContinue){throw '18460 still occupied'}

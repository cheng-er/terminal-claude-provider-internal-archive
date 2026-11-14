# Operates only a newly created, hidden, private console owned by this case.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$v = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class D2Console {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct SI {
  public int cb; public string reserved, desktop, title; public int x,y,xSize,ySize,xChars,yChars,fill,flags;
  public short show,reservedSize; public IntPtr reservedPtr,input,output,error;
 }
 [StructLayout(LayoutKind.Sequential)] public struct PI {public IntPtr process,thread; public int pid,tid;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,int flags,IntPtr env,string cwd,ref SI si,out PI pi);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool AttachConsole(int pid);
 [DllImport("kernel32.dll")] public static extern bool FreeConsole();
 [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
 [DllImport("kernel32.dll",SetLastError=true)] public static extern uint GetConsoleProcessList([Out] uint[] ids,uint count);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool SetConsoleCtrlHandler(IntPtr handler,bool add);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool GenerateConsoleCtrlEvent(uint kind,uint group);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool TerminateProcess(IntPtr process,uint exitCode);
 [DllImport("kernel32.dll")] public static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
 [DllImport("kernel32.dll")] public static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
 [DllImport("user32.dll",SetLastError=true)] public static extern bool PostMessage(IntPtr hwnd,uint message,IntPtr w,IntPtr l);
}
'@
function Save-Case($name,$value) {
 [IO.File]::WriteAllText((Join-Path $v.caseRoot $name),($value|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
}
$block = (($v.env.PSObject.Properties | Sort-Object Name | ForEach-Object { $_.Name+'='+[string]$_.Value }) -join "`0")+"`0`0"
$environmentPtr = [Runtime.InteropServices.Marshal]::StringToHGlobalUni($block)
$si = [D2Console+SI]::new(); $si.cb=[Runtime.InteropServices.Marshal]::SizeOf($si); $si.flags=1; $si.show=0; $si.title='D2 isolated fault worker'
$pi = [D2Console+PI]::new()
$command = '"'+$v.node+'" "'+$v.worker+'" "'+$v.spec+'" "'+$v.reviewHash+'" "'+$v.phase+'"'
$meta = @{phase=$v.phase;tactic=$v.tactic;complete=$false}
try {
 # The API host may ignore Ctrl+C. Do not pass that inheritable flag to the
 # newly created worker; this changes only this controller's process flag.
 if (![D2Console]::SetConsoleCtrlHandler([IntPtr]::Zero,$false)) { throw 'ENABLE_CHILD_CTRL_C_FAILED' }
 if (![D2Console]::CreateProcess($v.node,[Text.StringBuilder]::new($command),[IntPtr]::Zero,[IntPtr]::Zero,$false,1040,$environmentPtr,$v.caseRoot,[ref]$si,[ref]$pi)) { throw 'CREATE_PRIVATE_CONSOLE_FAILED' }
 if ($pi.pid -eq 30336) { throw 'FORBIDDEN_PID' }
 $owned = Get-CimInstance Win32_Process -Filter ('ProcessId='+$pi.pid)
 if (!$owned -or !$owned.CommandLine -or $owned.CommandLine -cne $command) { throw 'WORKER_IDENTITY_NOT_EXACT' }
 $creation = $owned.CreationDate.ToUniversalTime().ToString('o')
 $meta.pid=$pi.pid; $meta.createdAt=$creation; $meta.command=$owned.CommandLine
 Save-Case 'controller-owner.json' $meta
 [IO.File]::WriteAllText((Join-Path $v.caseRoot 'start.gate'),'identity recorded')
 $deadline=[DateTime]::UtcNow.AddSeconds(90)
 while (!(Test-Path -LiteralPath (Join-Path $v.caseRoot 'phase.ready'))) {
  if ([D2Console]::WaitForSingleObject($pi.process,0) -eq 0) { throw 'WORKER_EXITED_BEFORE_PHASE' }
  if ([DateTime]::UtcNow -gt $deadline) { throw 'PHASE_DEADLINE' }
  Start-Sleep -Milliseconds 50
 }
 $ready = Get-Content -LiteralPath (Join-Path $v.caseRoot 'phase.ready') -Raw | ConvertFrom-Json
 if ($ready.pid -ne $pi.pid -or $ready.phase -ne $v.phase) { throw 'PHASE_MARKER_MISMATCH' }
 $current=Get-CimInstance Win32_Process -Filter ('ProcessId='+$pi.pid)
 if (!$current -or $current.CreationDate.ToUniversalTime().ToString('o') -ne $creation -or $current.CommandLine -cne $command) { throw 'WORKER_IDENTITY_CHANGED' }
 if ($v.tactic -eq 'kill') {
  if (![D2Console]::TerminateProcess($pi.process,91)) { throw 'OWNED_HANDLE_TERMINATE_FAILED' }
 } else {
  [void][D2Console]::FreeConsole()
  if (![D2Console]::AttachConsole($pi.pid)) { throw 'ATTACH_PRIVATE_CONSOLE_FAILED' }
  $ids=[uint32[]]::new(16); $count=[D2Console]::GetConsoleProcessList($ids,16)
  if ($count -lt 1 -or $count -gt 16) { throw 'CONSOLE_MEMBERS_UNKNOWN' }
  $members=@($ids[0..($count-1)]); $meta.consoleMembers=$members
  if (@($members|Where-Object{$_ -ne $pi.pid -and $_ -ne $PID}).Count -gt 0 -or $members -notcontains $pi.pid) { throw 'CONSOLE_HAS_FOREIGN_MEMBER' }
  if ($v.tactic -eq 'ctrl-c') {
   if (![D2Console]::SetConsoleCtrlHandler([IntPtr]::Zero,$true)) { throw 'CONTROLLER_IGNORE_CTRL_FAILED' }
   if (![D2Console]::GenerateConsoleCtrlEvent(0,0)) { throw 'PRIVATE_CTRL_C_FAILED' }
   [void][D2Console]::FreeConsole()
  } elseif ($v.tactic -eq 'close') {
   $window=[D2Console]::GetConsoleWindow(); if ($window -eq [IntPtr]::Zero) { throw 'PRIVATE_CONSOLE_WINDOW_MISSING' }
   [void][D2Console]::FreeConsole()
   if (![D2Console]::PostMessage($window,16,[IntPtr]::Zero,[IntPtr]::Zero)) { throw 'PRIVATE_CONSOLE_CLOSE_FAILED' }
  } else { throw 'TACTIC_INVALID' }
 }
 if ([D2Console]::WaitForSingleObject($pi.process,30000) -ne 0) { throw 'WORKER_DID_NOT_EXIT' }
 $code=[uint32]0; [void][D2Console]::GetExitCodeProcess($pi.process,[ref]$code)
 $meta.exitCode=$code; $meta.complete=$true; Save-Case 'controller-result.json' $meta
} catch {
 $meta.error=$_.Exception.Message
 if ($meta.createdAt -and $pi.pid -ne 30336 -and [D2Console]::WaitForSingleObject($pi.process,0) -ne 0) {
  $cleanupOwner=Get-CimInstance Win32_Process -Filter ('ProcessId='+$pi.pid)
  if ($cleanupOwner -and $cleanupOwner.CreationDate.ToUniversalTime().ToString('o') -eq $meta.createdAt -and $cleanupOwner.CommandLine -ceq $meta.command) {
   $meta.failureCleanupTerminated=[D2Console]::TerminateProcess($pi.process,92)
   [void][D2Console]::WaitForSingleObject($pi.process,10000)
  }
 }
 Save-Case 'controller-result.json' $meta; throw
} finally {
 [void][D2Console]::FreeConsole()
 if ($pi.thread -ne [IntPtr]::Zero) { [void][D2Console]::CloseHandle($pi.thread) }
 if ($pi.process -ne [IntPtr]::Zero) { [void][D2Console]::CloseHandle($pi.process) }
 [Runtime.InteropServices.Marshal]::FreeHGlobal($environmentPtr)
}

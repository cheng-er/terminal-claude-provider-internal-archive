# Seed an owned log before the unmodified coordinator executes any JavaScript.
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
$v=[Console]::In.ReadToEnd()|ConvertFrom-Json
Add-Type @'
using System;using System.Text;using System.Runtime.InteropServices;
public static class D2Suspended {
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]public struct SI{public int cb;public string reserved,desktop,title;public int x,y,xSize,ySize,xChars,yChars,fill,flags;public short show,reservedSize;public IntPtr reservedPtr,input,output,error;}
 [StructLayout(LayoutKind.Sequential)]public struct PI{public IntPtr process,thread;public int pid,tid;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]public static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,int flags,IntPtr env,string cwd,ref SI si,out PI pi);
 [DllImport("kernel32.dll",SetLastError=true)]public static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll")]public static extern bool CloseHandle(IntPtr handle);
}
'@
function Save($name,$value){[IO.File]::WriteAllText((Join-Path $v.base $name),($value|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))}
$parts=@($v.node)+@($v.args)
if(@($parts|Where-Object{$_ -match '"'}).Count){throw 'QUOTE_IN_OWN_ARGUMENT'}
$command=($parts|ForEach-Object{'"'+$_+'"'})-join ' '
$block=(($v.env.PSObject.Properties|Sort-Object Name|ForEach-Object{$_.Name+'='+[string]$_.Value})-join "`0")+"`0`0"
$envPtr=[Runtime.InteropServices.Marshal]::StringToHGlobalUni($block)
$si=[D2Suspended+SI]::new();$si.cb=[Runtime.InteropServices.Marshal]::SizeOf($si);$si.flags=1;$si.show=0
$pi=[D2Suspended+PI]::new();$meta=@{resumed=$false}
try{
 if(![D2Suspended]::CreateProcess($v.node,[Text.StringBuilder]::new($command),[IntPtr]::Zero,[IntPtr]::Zero,$false,134218756,$envPtr,$v.base,[ref]$si,[ref]$pi)){throw 'CREATE_SUSPENDED_FAILED'}
 if($pi.pid -eq 30336){throw 'FORBIDDEN_PID'}
 $owner=Get-CimInstance Win32_Process -Filter ('ProcessId='+$pi.pid)
 if(!$owner -or $owner.CommandLine -cne $command){throw 'EXACT_IDENTITY_REQUIRED'}
 $meta.pid=$pi.pid;$meta.createdAt=$owner.CreationDate.ToUniversalTime().ToString('o');$meta.command=$owner.CommandLine
 Save 'suspended-owner.json' $meta
 $deadline=[DateTime]::UtcNow.AddSeconds(30)
 while(!(Test-Path -LiteralPath (Join-Path $v.base 'resume.gate'))){if([DateTime]::UtcNow -gt $deadline){throw 'SEED_GATE_TIMEOUT'};Start-Sleep -Milliseconds 30}
 $now=Get-CimInstance Win32_Process -Filter ('ProcessId='+$pi.pid)
 if(!$now -or $now.CreationDate.ToUniversalTime().ToString('o') -cne $meta.createdAt -or $now.CommandLine -cne $meta.command){throw 'OWNER_CHANGED'}
 if([D2Suspended]::ResumeThread($pi.thread) -eq [uint32]::MaxValue){throw 'RESUME_FAILED'}
 $meta.resumed=$true;Save 'suspended-result.json' $meta
}catch{
 $meta.error=$_.Exception.Message
 # No product kill path. If seeding failed, resume only the exact captured
 # process so an ordinary stop-request can later release its resources.
 if($meta.createdAt -and !$meta.resumed -and $pi.pid -ne 30336){$current=Get-CimInstance Win32_Process -Filter ('ProcessId='+$pi.pid);if($current -and $current.CreationDate.ToUniversalTime().ToString('o') -ceq $meta.createdAt -and $current.CommandLine -ceq $meta.command){[void][D2Suspended]::ResumeThread($pi.thread);$meta.resumed=$true}}
 Save 'suspended-result.json' $meta;throw
}finally{if($pi.thread -ne [IntPtr]::Zero){[void][D2Suspended]::CloseHandle($pi.thread)};if($pi.process -ne [IntPtr]::Zero){[void][D2Suspended]::CloseHandle($pi.process)};[Runtime.InteropServices.Marshal]::FreeHGlobal($envPtr)}

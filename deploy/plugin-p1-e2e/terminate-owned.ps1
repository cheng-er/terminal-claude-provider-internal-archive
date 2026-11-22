param([Parameter(Mandatory=$true)][string]$IdentityJson)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class E2EProcess {
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll")]
    private static extern uint WaitForSingleObject(IntPtr process, uint ms);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr process);

    public static string Terminate(int pid, string expected) {
        IntPtr handle = OpenProcess(0x101001, false, pid);
        if (handle == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            if (error == 87 || error == 1168) return "gone";
            throw new Win32Exception(error);
        }
        try {
            long created, exited, kernel, user;
            if (!GetProcessTimes(handle, out created, out exited, out kernel, out user)) throw new Win32Exception();
            DateTime actual = DateTime.FromFileTimeUtc(created - created % 10);
            if (actual.ToString("o") != expected) throw new InvalidOperationException("Creation time changed: " + actual.ToString("o"));
            if (WaitForSingleObject(handle, 0) == 0) return "gone";
            if (!TerminateProcess(handle, 1)) {
                if (WaitForSingleObject(handle, 0) == 0) return "gone";
                throw new Win32Exception();
            }
            if (WaitForSingleObject(handle, 5000) != 0) throw new InvalidOperationException("Process did not exit");
            return "terminated";
        } finally {
            CloseHandle(handle);
        }
    }
}
'@
$inputRows = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($IdentityJson)) | ConvertFrom-Json
$outputRows = @(foreach ($row in $inputRows) {
  try { @{ pid = $row.pid; createdAt = $row.createdAt; result = [E2EProcess]::Terminate($row.pid, $row.createdAt) } }
  catch { @{ pid = $row.pid; createdAt = $row.createdAt; result = 'BLOCKED'; message = $_.Exception.Message } }
})
ConvertTo-Json -Compress -InputObject $outputRows

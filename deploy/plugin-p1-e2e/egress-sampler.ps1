param([Parameter(Mandatory=$true)][string]$StopFile, [Parameter(Mandatory=$true)][string]$RunCreatedAt)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Diagnostics.Process]::GetCurrentProcess().PriorityClass = [Diagnostics.ProcessPriorityClass]::AboveNormal
Add-Type -AssemblyName System.Web.Extensions
Add-Type -ReferencedAssemblies 'System.dll','System.Web.Extensions.dll' -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

public static class E2ETcp {
    [DllImport("iphlpapi.dll")]
    private static extern uint GetExtendedTcpTable(IntPtr buffer, ref int size, bool sort, int family, int table, uint reserved);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode, ExactSpelling=true)]
    private static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode, ExactSpelling=true)]
    private static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode, ExactSpelling=true)]
    private static extern bool QueryFullProcessImageNameW(IntPtr process, int flags, StringBuilder image, ref int length);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    private struct Entry {
        public uint size, usage, pid;
        public UIntPtr heap;
        public uint module, threads, parent;
        public int priority;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)]
        public string name;
    }

    public sealed class ProcessRow {
        public uint pid, parent;
        public string createdAt, executable, failedQuery, snapshotName;
        public int? nativeError;
    }

    private static ProcessRow Unreadable(Entry entry, string query, int error, string createdAt = null) {
        return new ProcessRow { pid = entry.pid, parent = entry.parent, createdAt = createdAt,
            failedQuery = query, nativeError = error, snapshotName = entry.name };
    }

    public sealed class Sample {
        public long startedAt, at;
        public ProcessRow[] processes, cim;
        public Row[] tcp;

        public uint[] CimCandidates(string minimum) {
            var parents = new HashSet<uint>();
            foreach (var row in processes) {
                if (row.createdAt != null && String.CompareOrdinal(row.createdAt, minimum) >= 0) parents.Add(row.pid);
            }
            var candidates = new List<uint>();
            foreach (var row in processes) {
                if ((row.createdAt == null || row.executable == null) && row.nativeError != 87 && row.nativeError != 1168 && parents.Contains(row.parent)) {
                    candidates.Add(row.pid);
                }
            }
            return candidates.ToArray();
        }

        public string ToJson() {
            at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            return new JavaScriptSerializer().Serialize(this);
        }
    }

    public static Sample Capture() {
        var sample = new Sample { startedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
        sample.processes = Processes();
        var rows = new List<Row>(Snapshot(2));
        rows.AddRange(Snapshot(23));
        sample.tcp = rows.ToArray();
        return sample;
    }

    public static ProcessRow[] Processes() {
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) throw new InvalidOperationException("Process snapshot failed: " + Marshal.GetLastWin32Error());
        try {
            var entry = new Entry { size = (uint)Marshal.SizeOf(typeof(Entry)) };
            if (!Process32FirstW(snapshot, ref entry)) throw new InvalidOperationException("Process enumeration failed: " + Marshal.GetLastWin32Error());
            var rows = new List<ProcessRow>();
            var image = new StringBuilder(4096);
            do {
                IntPtr handle = OpenProcess(0x1000, false, entry.pid);
                if (handle == IntPtr.Zero) {
                    rows.Add(Unreadable(entry, "OpenProcess", Marshal.GetLastWin32Error()));
                    continue;
                }
                try {
                    long created, exited, kernel, user;
                    if (!GetProcessTimes(handle, out created, out exited, out kernel, out user)) {
                        rows.Add(Unreadable(entry, "GetProcessTimes", Marshal.GetLastWin32Error()));
                        continue;
                    }
                    if (exited != 0) continue;
                    int length = image.Capacity;
                    image.Clear();
                    string createdAt = DateTime.FromFileTimeUtc(created - created % 10).ToString("o");
                    if (!QueryFullProcessImageNameW(handle, 0, image, ref length)) {
                        rows.Add(Unreadable(entry, "QueryFullProcessImageNameW", Marshal.GetLastWin32Error(), createdAt));
                        continue;
                    }
                    rows.Add(new ProcessRow {
                        pid = entry.pid, parent = entry.parent,
                        createdAt = createdAt, executable = image.ToString(),
                    });
                } finally {
                    CloseHandle(handle);
                }
            } while (Process32NextW(snapshot, ref entry));
            if (Marshal.GetLastWin32Error() != 18) throw new InvalidOperationException("Process enumeration incomplete: " + Marshal.GetLastWin32Error());
            return rows.ToArray();
        } finally {
            CloseHandle(snapshot);
        }
    }

    public sealed class Row {
        public int pid, localPort, remotePort, state;
        public string localAddress, remoteAddress;
    }

    public static Row[] Snapshot(int family) {
        int size = 0;
        uint result = GetExtendedTcpTable(IntPtr.Zero, ref size, false, family, 5, 0);
        if (result != 122 || size < 4) throw new InvalidOperationException("TCP table sizing failed: " + result);
        for (int attempt = 0; attempt < 5; attempt++) {
            IntPtr table = Marshal.AllocHGlobal(size);
            try {
                result = GetExtendedTcpTable(table, ref size, false, family, 5, 0);
                if (result == 122) continue;
                if (result != 0) throw new InvalidOperationException("TCP table capture failed: " + result);
                bool ipv6 = family == 23;
                int rowSize = ipv6 ? 56 : 24;
                int count = Marshal.ReadInt32(table);
                if (count < 0 || count > (size - 4) / rowSize) throw new InvalidOperationException("Invalid TCP row count");
                var rows = new List<Row>(count);
                for (int index = 0; index < count; index++) {
                    IntPtr entry = IntPtr.Add(table, 4 + index * rowSize);
                    int state = Marshal.ReadInt32(entry, ipv6 ? 48 : 0);
                    int remotePort = Port(entry, ipv6 ? 44 : 16);
                    rows.Add(new Row {
                        pid = Marshal.ReadInt32(entry, ipv6 ? 52 : 20),
                        state = state,
                        localAddress = Address(entry, ipv6 ? 0 : 4, ipv6),
                        localPort = Port(entry, ipv6 ? 20 : 8),
                        remoteAddress = state == 2 || remotePort == 0 ? null : Address(entry, ipv6 ? 24 : 12, ipv6),
                        remotePort = remotePort
                    });
                }
                return rows.ToArray();
            } finally {
                Marshal.FreeHGlobal(table);
            }
        }
        throw new InvalidOperationException("TCP table changed during capture");
    }

    private static string Address(IntPtr entry, int offset, bool ipv6) {
        byte[] bytes = new byte[ipv6 ? 16 : 4];
        Marshal.Copy(IntPtr.Add(entry, offset), bytes, 0, bytes.Length);
        return (ipv6 ? new IPAddress(bytes, (uint)Marshal.ReadInt32(entry, offset + 16)) : new IPAddress(bytes)).ToString();
    }

    private static int Port(IntPtr entry, int offset) {
        return Marshal.ReadByte(entry, offset) * 256 + Marshal.ReadByte(entry, offset + 1);
    }
}
'@

function Write-Sample {
  $sample = [E2ETcp]::Capture()
  $candidates = $sample.CimCandidates($RunCreatedAt)
  if ($candidates.Length) {
    $filter = ($candidates | ForEach-Object { 'ProcessId = ' + $_ }) -join ' OR '
    try {
      $sample.cim = @(Get-CimInstance Win32_Process -Filter $filter -Property ProcessId,Name,CreationDate -OperationTimeoutSec 2 | ForEach-Object {
        $row = [E2ETcp+ProcessRow]::new()
        $row.pid = $_.ProcessId
        $row.snapshotName = $_.Name
        if ($_.CreationDate) { $row.createdAt = $_.CreationDate.ToUniversalTime().ToString('o') }
        $row
      })
    } catch {
      $sample.cim = @()
    }
  }
  [Console]::WriteLine($sample.ToJson())
}

while (-not (Test-Path -LiteralPath $StopFile)) {
  Write-Sample
  Start-Sleep -Milliseconds 60
}
Write-Sample

param([Parameter(Mandatory=$true)][string]$StopFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Net;
using System.Runtime.InteropServices;

public static class E2ETcp {
    [DllImport("iphlpapi.dll")]
    private static extern uint GetExtendedTcpTable(IntPtr buffer, ref int size, bool sort, int family, int table, uint reserved);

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

while (-not (Test-Path -LiteralPath $StopFile)) {
  $startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $processes = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath | ForEach-Object {
    if ($_.CreationDate) {
      @{ pid = $_.ProcessId; parent = $_.ParentProcessId; createdAt = $_.CreationDate.ToUniversalTime().ToString('o'); executable = $_.ExecutablePath }
    }
  })
  $tcp = @([E2ETcp]::Snapshot(2)) + @([E2ETcp]::Snapshot(23))
  [Console]::WriteLine((ConvertTo-Json -Compress -Depth 4 @{ startedAt = $startedAt; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); processes = $processes; tcp = $tcp }))
  Start-Sleep -Milliseconds 125
}

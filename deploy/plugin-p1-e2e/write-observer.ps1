param([Parameter(Mandatory = $true)][string]$Root)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$watch = New-Object System.IO.FileSystemWatcher($Root)
$watch.IncludeSubdirectories = $true
$watch.InternalBufferSize = 262144
$watch.NotifyFilter = [IO.NotifyFilters]'FileName, DirectoryName, LastWrite, Size'
try {
  foreach ($name in 'Created', 'Changed', 'Deleted', 'Renamed', 'Error') {
    Register-ObjectEvent -InputObject $watch -EventName $name -SourceIdentifier $name | Out-Null
  }
  $watch.EnableRaisingEvents = $true
  [Console]::WriteLine('{"ready":true}')
  if ([Console]::ReadLine() -cne 'finish') { throw 'Write observer closed before collection' }
  Start-Sleep -Milliseconds 75
  $watch.EnableRaisingEvents = $false
  $changes = foreach ($event in @(Get-Event)) {
    $data = $event.SourceEventArgs
    if ($event.SourceIdentifier -eq 'Error') { throw $data.GetException() }
    if (!$data.Name) { throw 'Write notification missing a path' }
    @{kind = $event.SourceIdentifier; path = $data.Name}
    if ($event.SourceIdentifier -eq 'Renamed') {
      if (!$data.OldName) { throw 'Rename notification missing its old path' }
      @{kind = 'Renamed'; path = $data.OldName}
    }
  }
  [Console]::WriteLine((ConvertTo-Json -InputObject @{changes = @($changes)} -Compress))
} finally {
  $watch.Dispose()
}

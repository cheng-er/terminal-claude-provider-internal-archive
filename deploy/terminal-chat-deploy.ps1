param(
    [ValidateSet('preflight','preview','apply','verify','rollback','resolve-close-timeout','rollback-close-timeout')][string]$Phase = 'preview',
    [Parameter(Mandatory=$true)][string]$Spec,
    [string]$ExistingServerNames,
    [Parameter(Mandatory=$true)][string]$Node,
    [string]$ReviewHash,
    [switch]$Rehearsal,
    [switch]$Apply,
    [switch]$Preview,
    [switch]$Online
)
$ErrorActionPreference = 'Stop'
if (![IO.Path]::IsPathRooted($Node)) { throw 'Node must be an absolute executable path' }
$arguments = @((Join-Path $PSScriptRoot 'terminal-chat-deploy.mjs'), $Phase, '--spec', $Spec)
if ($PSBoundParameters.ContainsKey('ExistingServerNames')) { $arguments += @('--existing-server-names', $ExistingServerNames) }
if ($ReviewHash) { $arguments += @('--review-hash', $ReviewHash) }
if ($Rehearsal) { $arguments += '--rehearsal' }
if ($Apply) { $arguments += '--apply' }
if ($Preview) { $arguments += '--preview' }
if ($Online) { $arguments += '--online' }
& $Node @arguments
exit $LASTEXITCODE

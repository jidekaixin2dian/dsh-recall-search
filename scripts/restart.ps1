[CmdletBinding()]
param(
  [ValidateRange(1024, 65535)]
  [int]$Port = 5499,
  [switch]$Fresh,
  [switch]$Native,
  [switch]$Stop,
  [switch]$Verify
)

$ErrorActionPreference = 'Stop'
if ($Stop -and $Verify) { throw 'Choose either Stop or Verify.' }
if ($Verify) {
  $recallScript = Join-Path $PSScriptRoot 'e2e.mjs'
  $recallArguments = @('--self-contained', "$Port")
  if ($Native) { $recallArguments += '--native' }
  & node $recallScript @recallArguments
  exit $LASTEXITCODE
}
$recallScript = Join-Path $PSScriptRoot 'dev-sync.mjs'
$recallArguments = if ($Stop) { @('--stop', "$Port") } else { @('--launch', "$Port") }
if ($Fresh -and -not $Stop) { $recallArguments += '--fresh' }
if ($Native -and -not $Stop) { $recallArguments += '--native' }
& node $recallScript @recallArguments
exit $LASTEXITCODE

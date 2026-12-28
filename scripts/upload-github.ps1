param([switch]$Check)
$ErrorActionPreference = "Stop"
$scriptPath = Join-Path $PSScriptRoot "upload-github.cjs"
if ($Check) { & node $scriptPath --check } else { & node $scriptPath }
exit $LASTEXITCODE

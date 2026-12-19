param(
  [string]$Output = "dist\ds-jieti-0.4.0.zip"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$extension = Join-Path $root "extension"
$outPath = Join-Path $root $Output
$outDir = Split-Path -Parent $outPath

if (-not (Test-Path $extension)) {
  throw "extension directory not found: $extension"
}
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
if (Test-Path $outPath) {
  Remove-Item -LiteralPath $outPath -Force
}
Compress-Archive -Path (Join-Path $extension "*") -DestinationPath $outPath -CompressionLevel Optimal

$item = Get-Item -LiteralPath $outPath
Write-Output ("Packaged: {0} ({1:N1} KB)" -f $item.FullName, ($item.Length / 1KB))

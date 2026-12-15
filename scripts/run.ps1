# Ejecuta la API de Adria en primer plano con logs en .\logs\
param(
  [int]$Port = 4141
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$logs = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null

$env:ADRIA_PORT = $Port
Write-Host "Adria en http://127.0.0.1:$Port (Ctrl+C para detener)" -ForegroundColor Magenta

node "$root\src\index.js" serve 2>&1 | Tee-Object -FilePath (Join-Path $logs "adria.log") -Append

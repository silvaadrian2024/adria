# Registra Adria como tarea programada al iniciar sesión (Windows).
# Uso:
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-task.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-task.ps1 -Uninstall
param(
  [string]$TaskName = "Adria-Agent",
  [int]$Port = 4141,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source
if (-not $node) { throw "Node.js no está en el PATH." }

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Tarea '$TaskName' eliminada." -ForegroundColor Yellow
  return
}

$logs = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null

$action = New-ScheduledTaskAction `
  -Execute $node `
  -Argument "`"$root\src\index.js`" serve" `
  -WorkingDirectory $root

$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Days 0)

$env:ADRIA_PORT = $Port
Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description "Adria — agente de IA local (API en 127.0.0.1:$Port)" `
  -Force | Out-Null

Write-Host "Tarea '$TaskName' registrada." -ForegroundColor Green
Write-Host "  Inicia al entrar sesión: $node $root\src\index.js serve" -ForegroundColor Gray
Write-Host "  Detener:   Stop-ScheduledTask -TaskName $TaskName" -ForegroundColor Gray
Write-Host "  Eliminar:  .\scripts\install-task.ps1 -Uninstall" -ForegroundColor Gray
Write-Host "  Nota: ADRIA_PORT se toma de adria.config.json o .env; exporta $Port ahí si lo cambias." -ForegroundColor Gray

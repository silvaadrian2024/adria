# Crea accesos directos en el escritorio:
#   Adria.lnk           -> abre la app (ventana tipo OpenBot)
#   Adria Terminal.lnk  -> abre una terminal con el agente Adria interactivo
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath("Desktop")
$wscript = Join-Path $env:SystemRoot "System32\wscript.exe"
$cmd = Join-Path $env:SystemRoot "System32\cmd.exe"
$icon = Join-Path $root "public\icon.ico"
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = "node" }

$shell = New-Object -ComObject WScript.Shell

# 1) App de escritorio
$appLnk = Join-Path $desktop "Adria.lnk"
$app = $shell.CreateShortcut($appLnk)
$app.TargetPath = $wscript
$app.Arguments = '"' + (Join-Path $root "scripts\adria-app.vbs") + '"'
$app.WorkingDirectory = $root
$app.IconLocation = "$icon,0"
$app.Description = "Adria - agente de IA local (app)"
$app.WindowStyle = 7
$app.Save()

# 2) Terminal de Adria
$termLnk = Join-Path $desktop "Adria Terminal.lnk"
$term = $shell.CreateShortcut($termLnk)
$term.TargetPath = Join-Path $root "scripts\adria-terminal.cmd"
$term.WorkingDirectory = $root
$term.IconLocation = "$icon,0"
$term.Description = "Adria - agente de IA local (terminal)"
$term.Save()

Write-Host "Accesos directos creados en: $desktop" -ForegroundColor Green
Write-Host "  - Adria.lnk (app)"
Write-Host "  - Adria Terminal.lnk (consola interactiva)"

# Detiene el servidor de Adria (por defecto, puerto 4141).
param([int]$Port = 4141)

$connections = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $connections) {
  Write-Host "Adria no está corriendo en el puerto $Port." -ForegroundColor Yellow
  return
}
foreach ($connection in $connections) {
  Stop-Process -Id $connection.OwningProcess -Force -ErrorAction SilentlyContinue
  Write-Host "Detenido proceso $($connection.OwningProcess) (puerto $Port)." -ForegroundColor Green
}

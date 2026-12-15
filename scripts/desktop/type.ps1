param([Parameter(Mandatory=$true)][string]$TextB64, [switch]$Enter)
Add-Type -AssemblyName System.Windows.Forms
$text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($TextB64))
Set-Clipboard -Value $text
Start-Sleep -Milliseconds 90
[System.Windows.Forms.SendKeys]::SendWait("^v")
Start-Sleep -Milliseconds 140
if ($Enter) {
  Start-Sleep -Milliseconds 80
  [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
}
Write-Output "ok"

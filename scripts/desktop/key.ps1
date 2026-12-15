param([Parameter(Mandatory=$true)][string]$KeysB64)
Add-Type -AssemblyName System.Windows.Forms
$keys = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($KeysB64))
[System.Windows.Forms.SendKeys]::SendWait($keys)
Write-Output "ok"

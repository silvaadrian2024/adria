param([int]$X, [int]$Y, [string]$Button = "left", [switch]$Double)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class AdriaMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
"@
[AdriaMouse]::SetCursorPos($X, $Y) | Out-Null
Start-Sleep -Milliseconds 60
if ($Button -eq "right") { $down = 0x0008; $up = 0x0010 } else { $down = 0x0002; $up = 0x0004 }
$times = 1
if ($Double) { $times = 2 }
for ($i = 0; $i -lt $times; $i++) {
  [AdriaMouse]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
  [AdriaMouse]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 70
}
Write-Output "ok"

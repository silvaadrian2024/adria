param([int]$Delta)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class AdriaWheel {
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
}
"@
[AdriaWheel]::mouse_event(0x0800, 0, 0, $Delta, [UIntPtr]::Zero)
Write-Output "ok"

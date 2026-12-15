Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "D:\ADRIA"
sh.Run "node ""D:\ADRIA\src\index.js"" app", 0, False

' Abre Oído sin mostrar ninguna consola.
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
result = CreateObject("WScript.Shell").Run("powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\start.ps1""", 0, True)
If result <> 0 Then MsgBox "Oído no pudo iniciarse. Comprueba que el puerto 8765 está libre y consulta data\server.log.err.", 48, "Oído"

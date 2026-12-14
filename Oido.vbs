' Abre la app sin mostrar ninguna consola.
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
result = CreateObject("WScript.Shell").Run("powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\start.ps1""", 0, True)
If result <> 0 Then
  appName = "O" & ChrW(237) & "do"
  MsgBox "No se pudo abrir " & appName & " desde " & dir & "." & vbCrLf & vbCrLf & _
         "Si ya hay otra copia abierta, guarda el trabajo pendiente y cierra sus ventanas antes de reintentar." & vbCrLf & _
         "Comprueba Node.js y el puerto 8765. Si se ha creado un registro, consulta data\server.log.err.", 48, appName
End If

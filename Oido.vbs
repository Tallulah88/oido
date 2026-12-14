' Abre la app sin mostrar ninguna consola.
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
command = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\start.ps1"""
If WScript.Arguments.Count > 0 Then
  If WScript.Arguments.Count <> 1 Then WScript.Quit 2
  If LCase(WScript.Arguments(0)) <> "/comprobar" Then WScript.Quit 2
  WScript.Quit CreateObject("WScript.Shell").Run(command & " -Comprobar", 0, True)
End If
result = CreateObject("WScript.Shell").Run(command, 0, True)
If result <> 0 Then
  appName = "O" & ChrW(237) & "do"
  MsgBox "No se pudo abrir " & appName & " desde " & dir & "." & vbCrLf & vbCrLf & _
         "Si ya hay otra copia abierta, guarda el trabajo pendiente y cierra sus ventanas antes de reintentar." & vbCrLf & _
         "Comprueba Node.js y el puerto 8765. Si se ha creado un registro, consulta data\server.log.err.", 48, appName
End If

WScript.Quit result

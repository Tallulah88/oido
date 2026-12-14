# Comprobación local del lanzador. Solo se ejecuta con -Comprobar.
param([string]$Node, [string]$Root)
$ErrorActionPreference = 'Stop'
$base = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$dir = Join-Path $base ('oido-check-' + [guid]::NewGuid().ToString('N'))
$log = Join-Path $dir 'check.log'
$data = Join-Path $dir 'data'
$server = $null
New-Item -ItemType Directory -Path $dir | Out-Null
try {
  $probe = & $Node (Join-Path $Root 'tools\instance-id.mjs') $data
  if ($LASTEXITCODE -ne 0 -or -not $probe) { throw 'Error de identificación de la copia.' }
  $expected = $probe | ConvertFrom-Json
  $options = 'server.mjs','--port','0','--no-pianoteq','--auto-exit','--data-dir',('"'+$data+'"'),'--assets-dir',('"'+$dir+'"')
  $server = Start-Process -FilePath $Node -ArgumentList $options -WorkingDirectory $Root -WindowStyle Hidden `
    -RedirectStandardOutput $log -RedirectStandardError "$log.err" -PassThru
  # Windows PowerShell 5.1 needs the handle before exit to retain ExitCode.
  $null = $server.Handle
  $endpoint = $null
  for ($i = 0; $i -lt 100 -and -not $server.HasExited; $i++) {
    Start-Sleep -Milliseconds 100
    if ((Get-Content -LiteralPath $log -Raw) -match 'http://localhost:(\d+)') {
      $endpoint = 'http://127.0.0.1:' + $Matches[1]
      break
    }
  }
  if (-not $endpoint -or -not (Test-OidoEndpoint -Expected $expected -Endpoint $endpoint)) {
    throw 'No se identificó el servidor de prueba.'
  }
  $key = $expected.version,$expected.copy,$expected.data,$expected.build -join '.'
  $request = @{UseBasicParsing=$true; TimeoutSec=5; MaximumRedirection=0; Headers=@{'X-Oido-Instance'=$key}}
  $page = Invoke-WebRequest @request -Uri "$endpoint/"
  if (-not $page.Content.Contains('content="' + $key + '"')) { throw 'La página pertenece a otra instancia.' }
  $script = Invoke-WebRequest @request -Uri "$endpoint/js/app.js"
  $local = [IO.File]::ReadAllBytes((Join-Path $Root 'public\js\app.js'))
  if (-not [Linq.Enumerable]::SequenceEqual($script.RawContentStream.ToArray(), $local)) {
    throw 'El servidor no entregó el módulo de esta copia.'
  }
  Invoke-WebRequest @request -Uri "$endpoint/api/shutdown" -Method Post | Out-Null
  if (-not $server.WaitForExit(8000) -or $server.ExitCode -ne 0) { throw 'No se confirmó el cierre de la prueba.' }
  $id = if ($expected.revision) { $expected.revision } else { $expected.build.Substring(0,12) }
  Write-Output "Oído OK ($id). Edge localizado. Servidor, página, módulo y cierre verificados."
} finally {
  if ($server) {
    if (-not $server.HasExited) { $server.Kill() }
    $server.WaitForExit()
    $server.Dispose()
  }
  $resolved = (Resolve-Path -LiteralPath $dir).ProviderPath
  if ($resolved -eq $dir -and $resolved.StartsWith($base) -and
      -not ((Get-Item -LiteralPath $resolved -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -and
      -not (Get-ChildItem -LiteralPath $resolved -Recurse -Force -Attributes ReparsePoint)) {
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}

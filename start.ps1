# Lanzador de Oído: arranca el servidor (y Pianoteq en segundo plano) si no está ya activo y abre la app en Edge.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$url = 'http://localhost:8765'
$profileDir = Join-Path $env:LOCALAPPDATA 'Oido\edge-profile'
$log = Join-Path $root 'data\server.log'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }

function Test-Server {
  try {
    $response = Invoke-WebRequest 'http://127.0.0.1:8765/api/heartbeat' -UseBasicParsing -TimeoutSec 2
  } catch {
    if ($_.Exception.Response) { throw 'El puerto 8765 está ocupado por otro programa. No se abrirá una página ajena.' }
    return $false
  }
  $identity = $response.Content | ConvertFrom-Json
  if ($identity.app -ne 'oido') { throw 'El puerto 8765 no pertenece a Oído.' }
  return $true
}

$mutex = New-Object System.Threading.Mutex($false, 'Local\OidoStartup')
try {
if (-not $mutex.WaitOne(15000)) { throw 'Otro arranque de Oído sigue en curso.' }
if (-not (Test-Server)) {
  New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
  Start-Process -FilePath $node -ArgumentList 'server.mjs', '--auto-exit' -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput $log -RedirectStandardError "$log.err"
  for ($i = 0; $i -lt 50 -and -not (Test-Server); $i++) { Start-Sleep -Milliseconds 200 }
  if (-not (Test-Server)) { throw 'El servidor de Oído no pudo arrancar. Consulta data\server.log y data\server.log.err.' }
}

# Dedicated Edge profile (keeps the user's own profile untouched) with this app's permissions pre-granted, so there are no prompts
$prefs = Join-Path $profileDir 'Default\Preferences'
$profileOpen = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like "*$profileDir*" } | Select-Object -First 1
if (-not $profileOpen) { & $node (Join-Path $root 'tools\grant-permissions.mjs') $prefs | Out-Null }

$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if ($edge) {
  Start-Process $edge -ArgumentList "--app=$url", "--user-data-dir=`"$profileDir`"", '--autoplay-policy=no-user-gesture-required',
    '--window-size=1280,860', '--no-first-run', '--no-default-browser-check'
} else { Start-Process $url }
} finally { try { $mutex.ReleaseMutex() } catch {}; $mutex.Dispose() }

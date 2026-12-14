# Shared by the Windows launcher and the isolated identity tests. No processes started here.
function Test-OidoEndpoint {
  param(
    [Parameter(Mandatory=$true)] $Expected,
    [Parameter(Mandatory=$true)] [string] $Endpoint
  )
  try {
    $response = Invoke-WebRequest -Uri "$Endpoint/api/heartbeat" -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 3 -ErrorAction Stop
  } catch {
    if ($_.Exception.Response) { throw 'El puerto de Oído está ocupado por otro programa. No se abrirá una página ajena.' }
    return $false
  }
  try { $identity = $response.Content | ConvertFrom-Json -ErrorAction Stop }
  catch { throw 'El programa que utiliza este puerto no es Oído.' }
  if ($identity.app -cne 'oido') { throw 'El programa que utiliza este puerto no es Oído.' }
  if ($identity.version -ne $Expected.version -or $identity.boot -cnotmatch '^[a-f0-9-]{36}$') {
    throw 'La versión del servidor no es compatible. Guarda lo pendiente y cierra la copia anterior antes de abrir esta versión.'
  }
  if ($identity.copy -cne $Expected.copy -or $identity.data -cne $Expected.data) {
    throw 'Otra instalación o carpeta de datos de Oído utiliza este puerto. Se mantiene abierta. No se han cambiado sus permisos.'
  }
  if ($identity.build -cne $Expected.build -or $identity.stale -isnot [bool] -or $identity.stale) {
    throw 'El código de Oído ha cambiado. Exporta cualquier trabajo pendiente, cierra las ventanas de esta copia y espera a que se detenga su servidor antes de reabrirla.'
  }
  return $true
}

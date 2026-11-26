param(
  [Parameter(Mandatory=$true)][string]$Destination,
  [string]$Source = ''
)
$ErrorActionPreference = 'Stop'
try {
  if (-not $Source) {
    # Newest installed Pianoteq version (e.g. Pianoteq93.prefs); override with -Source.
    $Source = Get-ChildItem (Join-Path $env:APPDATA 'Modartt') -Filter 'Pianoteq*.prefs' -ErrorAction Stop |
      Where-Object Name -match '^Pianoteq(\d+)\.prefs$' |
      Sort-Object { [int]($_.Name -replace '\D', '') } -Descending | Select-Object -First 1 -ExpandProperty FullName
    if (-not $Source) { throw 'Sin preferencias' }
  }
  $xml = New-Object System.Xml.XmlDocument
  $xml.PreserveWhitespace = $true
  $xml.Load($Source)
  $setup = $xml.SelectSingleNode('//*[@name="midi-setup"]/midi-setup')
  if (-not $setup) { throw 'Falta midi-setup' }
  $setup.RemoveAll()
  $setup.SetAttribute('listen-all', '0')
  New-Item -ItemType Directory -Force (Split-Path $Destination) | Out-Null
  $xml.Save("$Destination.tmp")
  Move-Item -LiteralPath "$Destination.tmp" -Destination $Destination -Force
} catch {
  # Never include preference XML or licence values in logs.
  [Console]::Error.WriteLine('No se pudieron preparar las preferencias privadas de Pianoteq.')
  exit 1
}

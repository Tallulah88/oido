param(
  [Parameter(Mandatory=$true)][string]$Destination,
  [string]$Source = (Join-Path $env:APPDATA 'Modartt\Pianoteq93.prefs')
)
$ErrorActionPreference = 'Stop'
try {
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

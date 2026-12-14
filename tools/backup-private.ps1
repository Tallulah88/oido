# Copia privada. -Verify admite -ExtractTo solo para un directorio nuevo.
[CmdletBinding(DefaultParameterSetName='Create')]
param(
  [Parameter(Mandatory=$true,ParameterSetName='Create')][string]$Destination,
  [Parameter(ParameterSetName='Create')][switch]$IncludeLicensed,
  [Parameter(Mandatory=$true,ParameterSetName='Verify')][string]$Verify,
  [Parameter(ParameterSetName='Verify')][string]$ExtractTo
)
$ErrorActionPreference = 'Stop'
$program = Join-Path $PSScriptRoot 'private-backup.mjs'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
if ($PSCmdlet.ParameterSetName -eq 'Create') {
  Write-Warning 'Solo se copian los archivos guardados en disco. Revisa antes los borradores del navegador. Guarda el ZIP en un destino privado.'
  $arguments = @('create',[IO.Path]::GetFullPath($Destination))
  if ($IncludeLicensed) {
    Write-Warning 'Puede incluir licencias de Pianoteq. No compartas la copia.'
    $arguments += '--include-licensed'
  }
} else {
  $arguments = @('verify',[IO.Path]::GetFullPath($Verify))
  if ($ExtractTo) { $arguments += [IO.Path]::GetFullPath($ExtractTo) }
}
$previousEncoding = [Console]::OutputEncoding
try {
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  $reply = & $node $program @arguments
  if ($LASTEXITCODE -ne 0) { throw 'La operación no terminó correctamente. Conserva los originales.' }
  $result = $reply | ConvertFrom-Json
} finally { [Console]::OutputEncoding = $previousEncoding }
if ($result.legacy) {
  Write-Warning 'Copia sin manifiesto. El inventario actual no acredita su integridad original.'
  $result.inventory | Format-Table path,bytes
} else {
  Write-Output "Verificación SHA-256 completada. $($result.files) archivos, $($result.bytes) bytes."
  if ($result.archive) { Write-Output "Copia creada en $($result.archive)" }
  if ($result.extracted) { Write-Output "Archivos recuperados en $($result.extracted)" }
  if ($result.compatible -eq $false -or $result.progressVersion -eq 'unknown') {
    Write-Warning 'No se ha podido confirmar la compatibilidad del historial. No lo instales sobre tus datos.'
  }
}

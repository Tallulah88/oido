# Copia privada de lo que Git no contiene: progreso, IR, muestras renderizadas y,
# opcionalmente, el estado Warm de Pianoteq (puede contener datos de licencia).
# Uso: powershell -ExecutionPolicy Bypass -File tools\backup-private.ps1 -Destination D:\Copias [-IncludeLicensed]
# Guarda el ZIP fuera del repositorio y, preferiblemente, en otro disco o servicio privado. No lo subas a GitHub.
param(
  [Parameter(Mandatory = $true)][string]$Destination,
  [switch]$IncludeLicensed
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path -Parent $PSScriptRoot
$dest = [IO.Path]::GetFullPath($Destination)
if ($dest.StartsWith([IO.Path]::GetFullPath($root), [StringComparison]::OrdinalIgnoreCase)) {
  throw 'El destino debe estar fuera del repositorio para no versionar datos privados.'
}
New-Item -ItemType Directory -Force $dest | Out-Null
$stage = Join-Path ([IO.Path]::GetTempPath()) ("oido-backup-" + [guid]::NewGuid())
$items = @(
  @{ From = Join-Path $root 'data'; To = 'data' },
  @{ From = Join-Path $root 'public\ir'; To = 'public\ir' },
  @{ From = Join-Path $root 'public\samples'; To = 'public\samples' }
)
if ($IncludeLicensed) { $items += @{ From = Join-Path $env:LOCALAPPDATA 'Oido\runtime\live-warm'; To = 'localappdata\Oido\runtime\live-warm' } }
try {
  $copied = @()
  foreach ($item in $items) {
    if (-not (Test-Path $item.From)) { Write-Warning "No existe: $($item.From)"; continue }
    $target = Join-Path $stage $item.To
    New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
    # Shared read: Oído may be running; the server writes progress by atomic rename.
    Copy-Item $item.From $target -Recurse
    $copied += $item.To
  }
  if (-not $copied) { throw 'No había nada que copiar.' }
  $zip = Join-Path $dest ("oido-private-{0:yyyyMMdd-HHmmss}.zip" -f (Get-Date))
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip
  $check = [IO.Compression.ZipFile]::OpenRead($zip)
  try { $count = $check.Entries.Count } finally { $check.Dispose() }
  $files = (Get-ChildItem $stage -Recurse -File).Count
  if ($count -lt $files) { throw "El ZIP contiene $count entradas; se esperaban $files." }
  Write-Output "Copia creada: $zip ($files archivos: $($copied -join ', '))"
} finally {
  Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
}

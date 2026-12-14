# Internal ZIP codec for private-backup.mjs. Inputs for packing and extraction come
# exclusively from the inventory prepared and validated by the Node coordinator.
param(
  [Parameter(Mandatory=$true)][ValidateSet('pack','scan','extract')][string]$Operation,
  [Parameter(Mandatory=$true)][string]$Archive,
  [string]$Inventory,
  [string]$Destination
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$project = Split-Path -Parent $PSScriptRoot
$manifest = 'oido-private-v1.json'
function Get-OidoEntryPath {
  param([string]$Base,[string]$Name)
  $prefix = [IO.Path]::GetFullPath($Base).TrimEnd('\') + '\'
  $full = [IO.Path]::GetFullPath([IO.Path]::Combine($prefix,$Name.Replace('/','\')))
  if (-not $full.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { throw 'El destino sale de la carpeta de recuperación.' }
  return $full
}
function Add-OidoEntry {
  param($Zip,[string]$Name,[string]$File)
  if (([IO.File]::GetAttributes($File) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'No se admiten enlaces en la copia.' }
  $inputFile = [IO.File]::OpenRead($File)
  try {
    $entry = $Zip.CreateEntry($Name,[IO.Compression.CompressionLevel]::Fastest)
    $stream = $entry.Open()
    try { $inputFile.CopyTo($stream) } finally { $stream.Dispose() }
  } finally { $inputFile.Dispose() }
}
if ($Operation -ne 'scan') {
  $doc = [IO.File]::ReadAllText($Inventory,[Text.Encoding]::UTF8) | ConvertFrom-Json
}
if ($Operation -eq 'pack') {
  $zip = [IO.Compression.ZipFile]::Open($Archive,[IO.Compression.ZipArchiveMode]::Create)
  try {
    foreach ($row in $doc.files) {
      $name = [string]$row.path
      if ($name.StartsWith('localappdata/Oido/runtime/live-warm/')) {
        $full = Get-OidoEntryPath $env:LOCALAPPDATA ($name.Substring('localappdata/'.Length))
      } else {
        $full = Get-OidoEntryPath $project $name
      }
      Add-OidoEntry $zip $name $full
    }
    Add-OidoEntry $zip $manifest $Inventory
  } finally { $zip.Dispose() }
}
$zip = [IO.Compression.ZipFile]::OpenRead($Archive)
try {
  if ($zip.Entries.Count -gt 100001) { throw 'Demasiadas entradas en el archivo.' }
  if ($Operation -eq 'extract') {
    foreach ($row in $doc.files) {
      $entry = $zip.GetEntry([string]$row.path)
      if (-not $entry -or $entry.Length -ne $row.bytes) { throw 'Ha cambiado la copia durante la recuperación.' }
      $full = Get-OidoEntryPath $Destination $row.path
      [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($full))
      $stream = $entry.Open()
      try {
        $target = [IO.File]::Open($full,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try {
          $buffer = New-Object byte[] 65536
          [long]$length = 0
          while (($read = $stream.Read($buffer,0,$buffer.Length)) -ne 0) {
            $length += $read
            if ($length -gt $row.bytes) { throw 'Tamaño de entrada no admisible.' }
            $target.Write($buffer,0,$read)
          }
          if ($length -ne $row.bytes) { throw 'Entrada truncada.' }
        } finally { $target.Dispose() }
      } finally { $stream.Dispose() }
    }
    return
  }
  $rows = [Collections.Generic.List[object]]::new()
  $encoded = $null
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    foreach ($entry in $zip.Entries) {
      $name = $entry.FullName.Replace('\','/')
      if ($name.EndsWith('/') -and $entry.Length -eq 0) { continue }
      $stream = $entry.Open()
      try {
        if ($name -ceq $manifest) {
          if ($null -ne $encoded -or $entry.Length -gt 16777216) { throw 'Manifiesto duplicado o demasiado grande.' }
          $bytes = New-Object byte[] ([int]$entry.Length)
          $offset = 0
          while ($offset -lt $bytes.Length) {
            $count = $stream.Read($bytes,$offset,$bytes.Length-$offset)
            if ($count -eq 0) { throw 'Manifiesto truncado.' }
            $offset += $count
          }
          if ($stream.ReadByte() -ne -1) { throw 'Tamaño de manifiesto incorrecto.' }
          $encoded = [Convert]::ToBase64String($bytes)
        } else {
          $digest = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant()
          $rows.Add([pscustomobject]@{path=$name;bytes=[long]$entry.Length;sha256=$digest})
        }
      } finally { $stream.Dispose() }
    }
  } finally { $sha.Dispose() }
  [pscustomobject]@{manifest=$encoded;files=$rows.ToArray()} | ConvertTo-Json -Compress -Depth 5
} finally { $zip.Dispose() }

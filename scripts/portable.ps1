# Package a verified Windows Node 24 runtime alongside the signed-source build.
param(
  [string]$Node=(Get-Command node.exe -CommandType Application | Select-Object -First 1 -ExpandProperty Source),
  [string]$License='dist/Node-LICENSE.txt'
)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$version=(Get-Content -LiteralPath 'package.json' -Raw -Encoding UTF8|ConvertFrom-Json).version
if((Get-Item -LiteralPath 'dist/LAN-Agent.exe').VersionInfo.FileVersion -ne "$version.0"){throw 'Build version mismatch'}
# From nodejs.org/dist/v24.15.0/SHASUMS256.txt (win-x64/node.exe).
if((Get-FileHash -LiteralPath $Node).Hash -ne '3331E1FFE19874215472217C5E94F5A0C6D8E18C4AC7111D3937AA0AD5E9B4A5'){throw 'Use the official Node 24.15.0 x64 binary'}
# Raw https://raw.githubusercontent.com/nodejs/node/v24.15.0/LICENSE
if((Get-FileHash -LiteralPath $License).Hash -ne '4573185D56580DA2B890BA34A85A409257640F1C5632EADE4300137266194D18'){throw 'Node license mismatch'}
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$items=[ordered]@{
  'LAN-Agent.exe'='dist/LAN-Agent.exe'
  'QUICKSTART.txt'='QUICKSTART.md'
  'README.md'='README.md'
  'INSTALL.md'='INSTALL.md'
  'runtime/node24/node.exe'=$Node
  'runtime/node24/LICENSE'=$License
}
$output=Join-Path $PWD "dist/LAN-Agent-$version-Windows-x64.zip"
$stream=[IO.File]::Open($output,[IO.FileMode]::Create)
$archive=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create)
try {
  foreach($name in $items.Keys){
    $file=(Get-Item -LiteralPath $items[$name]).FullName
    $null=[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,$file,$name)
  }
}finally{$archive.Dispose();$stream.Dispose()}
$temp=Join-Path ([IO.Path]::GetTempPath()) ('LAN-Agent-verify-'+[guid]::NewGuid())
[IO.Compression.ZipFile]::ExtractToDirectory($output,$temp)
foreach($name in $items.Keys){
  if((Get-FileHash -LiteralPath $items[$name]).Hash -ne (Get-FileHash -LiteralPath (Join-Path $temp $name)).Hash){throw "Unexpected archive entry $name"}
}
Get-Item -LiteralPath $output|Select-Object Name,Length

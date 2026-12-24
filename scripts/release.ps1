# Maintainer only. The private key stays in the current user's Windows key store.
param([switch]$Initialize)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$pub=Join-Path $PWD 'desktop/publisher.xml'
$utf8=[Text.UTF8Encoding]::new($false)
$p=[Security.Cryptography.CspParameters]::new(24)
$p.KeyContainerName='LANAgent.Release.LemonPenis.v1'
if($Initialize){
  if(Test-Path -LiteralPath $pub){throw 'Publisher already set'}
  $p.Flags=[Security.Cryptography.CspProviderFlags]::UseNonExportableKey
}else{
  $p.Flags=[Security.Cryptography.CspProviderFlags]::UseExistingKey
}
$rsa=[Security.Cryptography.RSACryptoServiceProvider]::new(3072,$p)
try{
  $rsa.PersistKeyInCsp=$true
  if($Initialize){
    [IO.File]::WriteAllText($pub,$rsa.ToXmlString($false)+[char]10,$utf8)
    Write-Output 'Publisher initialized'
    return
  }
  if([IO.File]::ReadAllText($pub).Trim() -cne $rsa.ToXmlString($false)){throw 'Publisher mismatch'}
  $tree=git write-tree
  if($LASTEXITCODE -ne 0){throw 'Unable to read index'}
  $null=New-Item -ItemType Directory -Path dist,updates -Force
  $file=Join-Path $PWD 'dist/signing.zip'
  git -c core.autocrlf=false archive --format=zip "--output=$file" $tree
  if($LASTEXITCODE -ne 0){throw 'Unable to export index'}
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  Add-Type -AssemblyName System.IO.Compression
  $archive=[IO.Compression.ZipFile]::OpenRead($file)
  $hash=[Security.Cryptography.SHA256]::Create()
  try{
    $package=[IO.StreamReader]::new($archive.GetEntry('package.json').Open())
    try{$version=($package.ReadToEnd()|ConvertFrom-Json).version}finally{$package.Dispose()}
    if($version -notmatch '^\d+\.\d+\.\d+$'){throw 'Invalid version'}
    $lines=@("LAN-Agent-Source-v1 $version")
    foreach($entry in $archive.Entries){
      $name=$entry.FullName
      if($name.EndsWith('/') -or $name -in 'updates/release.sig','updates/release.txt'){continue}
      if($name -cnotmatch '^[A-Za-z0-9._/-]+$'){throw "Unexpected file $name"}
      $stream=$entry.Open()
      try{$sha=[BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','').ToLowerInvariant()}finally{$stream.Dispose()}
      $lines+="$sha  $name"
    }
  }finally{$hash.Dispose();$archive.Dispose()}
  # Only use the clean index export. Never sign the currently installed exe,
  # a prior preview build, or any files from the maintainer's user profile.
  $snapshot=Join-Path $PWD ('dist/release-'+[guid]::NewGuid().ToString('N'))
  [IO.Compression.ZipFile]::ExtractToDirectory($file,$snapshot)
  if([IO.File]::ReadAllText((Join-Path $snapshot 'desktop/publisher.xml')).Trim() -cne $rsa.ToXmlString($false)){throw 'Staged publisher mismatch'}
  Push-Location -LiteralPath $snapshot
  try{
    & .\scripts\build.ps1
    if($LASTEXITCODE -ne 0){throw 'Release build failed'}
  }finally{Pop-Location}
  $exe=Join-Path $snapshot 'dist/LAN-Agent.exe'
  $assembly=[Reflection.AssemblyName]::GetAssemblyName($exe)
  # PowerShell Core returns None for AssemblyName.ProcessorArchitecture.
  $bytes=[IO.File]::ReadAllBytes($exe)
  $machine=[BitConverter]::ToUInt16($bytes,([BitConverter]::ToInt32($bytes,60)+4))
  if($assembly.Name -cne 'LAN-Agent' -or $assembly.Version.ToString() -ne "$version.0" -or $machine -ne 0x8664){throw 'Windows build mismatch'}
  $size=(Get-Item -LiteralPath $exe).Length
  if($size -gt 12MB){throw 'Windows build too large'}
  $exeHash=(Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
  $data=$utf8.GetBytes(($lines -join [char]10)+[char]10)
  $sig=$rsa.SignData($data,'SHA256')
  $hash=[Security.Cryptography.SHA256]::Create()
  try{$sourceHash=[BitConverter]::ToString($hash.ComputeHash($data)).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
  $manifest=$utf8.GetBytes((@("LAN-Agent-Windows-x64-v1 $version","$exeHash  $size  LAN-Agent.exe","$sourceHash  updates/release.txt") -join [char]10)+[char]10)
  $signature=$rsa.SignData($manifest,'SHA256')
  $out=Join-Path $PWD 'dist/windows-x64'
  $null=New-Item -ItemType Directory -Path $out -Force
  [IO.File]::Copy($exe,(Join-Path $out 'LAN-Agent.exe'),$true)
  [IO.File]::WriteAllBytes((Join-Path $out 'windows.txt'),$manifest)
  [IO.File]::WriteAllText((Join-Path $out 'windows.sig'),[Convert]::ToBase64String($signature)+[char]10,$utf8)
  $stream=[IO.File]::Create((Join-Path $PWD 'dist/windows-x64.zip'))
  $zip=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create)
  try{
    foreach($name in 'LAN-Agent.exe','windows.txt','windows.sig'){
      $null=[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $out $name),"lan-agent-windows-x64/$name")
    }
  }finally{$zip.Dispose();$stream.Dispose()}
  [IO.File]::WriteAllBytes((Join-Path $PWD 'updates/release.txt'),$data)
  [IO.File]::WriteAllText((Join-Path $PWD 'updates/release.sig'),[Convert]::ToBase64String($sig)+[char]10,$utf8)
  Write-Output "Signed source and Windows x64 $version from staged files ($tree)"
  Write-Output "Windows SHA256 $exeHash"
}finally{$rsa.Dispose()}

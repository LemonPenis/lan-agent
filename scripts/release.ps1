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
  $data=$utf8.GetBytes(($lines -join [char]10)+[char]10)
  $sig=$rsa.SignData($data,'SHA256')
  [IO.File]::WriteAllBytes((Join-Path $PWD 'updates/release.txt'),$data)
  [IO.File]::WriteAllText((Join-Path $PWD 'updates/release.sig'),[Convert]::ToBase64String($sig)+[char]10,$utf8)
  Write-Output "Signed $version from staged files ($tree)"
}finally{$rsa.Dispose()}

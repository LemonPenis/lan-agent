param([switch]$Preview)
$ErrorActionPreference = 'Stop'
$root=Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$work=Join-Path $root 'dist/build'
$null=New-Item -ItemType Directory -Path $work -Force
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipPath=Join-Path $work 'payload.zip'
$file=[IO.File]::Open($zipPath,[IO.FileMode]::Create)
$zip=[IO.Compression.ZipArchive]::new($file,[IO.Compression.ZipArchiveMode]::Create)
try{
  $items=Get-ChildItem -LiteralPath 'src','plugin' -Recurse -Force -File
  $items+=Get-Item -LiteralPath 'scripts/install.mjs'
  $items+=Get-ChildItem -LiteralPath 'deepseek' -File -Force -Recurse
  foreach($item in $items){
    $rel=$item.FullName.Substring($root.Length+1).Replace('\','/')
    $null=[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$item.FullName,$rel)
  }
} finally {$zip.Dispose();$file.Dispose()}
$fw=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319'
$compiler=Join-Path $fw 'csc.exe'
Add-Type -AssemblyName System.Drawing
$iconPath=Join-Path $work 'LAN-Agent.ico'
$stream=[IO.BinaryWriter]::new([IO.File]::Create($iconPath))
$sizes=@(16,24,32,48,64,128,256)
$stream.Write([uint16]0);$stream.Write([uint16]1);$stream.Write([uint16]$sizes.Count)
$start=6+16*$sizes.Count
$images=[Collections.Generic.List[byte[]]]::new()
foreach($size in $sizes) {
  $bmp=[Drawing.Bitmap]::new($size,$size)
  $gfx=[Drawing.Graphics]::FromImage($bmp)
  $gfx.SmoothingMode=[Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $gfx.ScaleTransform($size/64.0,$size/64.0)
  $rect=[Drawing.Drawing2D.GraphicsPath]::new()
  $rect.AddArc(1,1,30,30,180,90);$rect.AddArc(33,1,30,30,270,90)
  $rect.AddArc(33,33,30,30,0,90);$rect.AddArc(1,33,30,30,90,90);$rect.CloseFigure()
  $brush=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(8,117,104))
  $gfx.FillPath($brush,$rect)
  $pen=[Drawing.Pen]::new([Drawing.Color]::White,3.8)
  $pen.LineJoin=[Drawing.Drawing2D.LineJoin]::Round
  $gfx.DrawLines($pen,[Drawing.Point[]]@([Drawing.Point]::new(18,36),[Drawing.Point]::new(12,36),[Drawing.Point]::new(12,15),[Drawing.Point]::new(38,15),[Drawing.Point]::new(38,22)))
  $gfx.DrawRectangle($pen,26,27,26,21)
  $gfx.DrawLines($pen,[Drawing.Point[]]@([Drawing.Point]::new(12,45),[Drawing.Point]::new(19,45),[Drawing.Point]::new(19,27),[Drawing.Point]::new(26,27)))
  $buf=[IO.MemoryStream]::new()
  $bmp.Save($buf,[Drawing.Imaging.ImageFormat]::Png)
  $images.Add($buf.ToArray())
  $stream.Write([byte]($size%256));$stream.Write([byte]($size%256))
  $stream.Write([uint16]0);$stream.Write([uint16]1);$stream.Write([uint16]32)
  $stream.Write([int]$buf.Length);$stream.Write([int]$start)
  $start+=$buf.Length
  foreach($resource in @($buf,$pen,$brush,$rect,$gfx,$bmp)){$resource.Dispose()}
}
foreach($bytes in $images){$stream.Write($bytes)}
$stream.Dispose()
$flags=@('/nologo','/codepage:65001','/optimize+','/platform:x64','/r:System.Web.Extensions.dll','/r:System.IO.Compression.dll','/r:System.Windows.Forms.dll','/r:System.Xaml.dll','/r:Microsoft.CSharp.dll','/r:System.Core.dll','/r:System.Drawing.dll',"/r:$fw\WPF\WindowsBase.dll","/r:$fw\WPF\PresentationCore.dll","/r:$fw\WPF\PresentationFramework.dll",'/resource:desktop/publisher.xml,publisher.xml','/resource:desktop/Main.xaml,Main.xaml',"/resource:$zipPath,payload.zip")
$files=Get-ChildItem desktop -Filter '*.cs' -File | Select-Object -ExpandProperty FullName
if($Preview) {
  & $compiler @flags '/define:PREVIEW' '/target:exe' "/out:$work\Preview.exe" @files
  if($LASTEXITCODE -ne 0){throw 'Preview build failed'}
  & "$work\Preview.exe" "$work\preview"
  if($LASTEXITCODE -ne 0){throw 'Preview failed'}
}
& $compiler @flags '/target:winexe' "/win32icon:$iconPath" '/out:dist\LAN-Agent.exe' @files
if($LASTEXITCODE -ne 0){throw 'Desktop build failed'}
Get-Item dist/LAN-Agent.exe | Select-Object Name,Length

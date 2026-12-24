# 构建「自动发布器」：把 src 拷进 app、编译 WinForms 宿主 exe、生成多尺寸图标
# 用法（必须 pwsh 7）：pwsh -NoProfile -File build.ps1
$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot                     # D:\自动发布器\source
$root = Split-Path $src -Parent           # D:\自动发布器
$appDir = Join-Path $root 'app'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'

# ---------- 1. 前端资源 ----------
$assets = Join-Path $appDir 'assets'
if (Test-Path (Join-Path $appDir 'assets')) { Remove-Item (Join-Path $appDir 'assets') -Recurse -Force }
New-Item -ItemType Directory -Force -Path $assets | Out-Null
Copy-Item "$src\src\index.html" (Join-Path $appDir 'index.html') -Force
Copy-Item "$src\src\assets\app.js"    "$assets\app.js"    -Force
Copy-Item "$src\src\assets\style.css" "$assets\style.css" -Force

# ---------- 2. 图标：多尺寸 ico ----------
Add-Type -AssemblyName System.Drawing
$png = Join-Path $src 'desktop\icon512.png'
if (Test-Path $png) {
  $sizes = @(16, 24, 32, 48, 64, 128, 256)
  $frames = @()
  $img = [System.Drawing.Image]::FromFile($png)
  foreach ($s in $sizes) {
    $bmp = New-Object System.Drawing.Bitmap($s, $s)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = 'HighQualityBicubic'
    $g.SmoothingMode = 'HighQuality'
    $g.PixelOffsetMode = 'HighQuality'
    $g.DrawImage($img, 0, 0, $s, $s)
    $g.Dispose()
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $frames += , @{ size = $s; bytes = $ms.ToArray() }
    $ms.Dispose(); $bmp.Dispose()
  }
  $img.Dispose()

  $ico = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ico)
  $bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]$frames.Count)
  $offset = 6 + 16 * $frames.Count
  foreach ($f in $frames) {
    $s = $f.size
    $bw.Write([Byte]$(if ($s -ge 256) { 0 } else { $s }))
    $bw.Write([Byte]$(if ($s -ge 256) { 0 } else { $s }))
    $bw.Write([Byte]0); $bw.Write([Byte]0)
    $bw.Write([UInt16]1); $bw.Write([UInt16]32)
    $bw.Write([UInt32]$f.bytes.Length)
    $bw.Write([UInt32]$offset)
    $offset += $f.bytes.Length
  }
  foreach ($f in $frames) { $bw.Write($f.bytes) }
  $bw.Flush()
  $icoBytes = $ico.ToArray()
  [System.IO.File]::WriteAllBytes((Join-Path $src 'desktop\icon.ico'), $icoBytes)
  [System.IO.File]::WriteAllBytes((Join-Path $root 'icon.ico'), $icoBytes)
  Copy-Item $png (Join-Path $root 'icon256.png') -Force
  Write-Host "图标已生成（$($frames.Count) 个尺寸）"
  $bw.Dispose(); $ico.Dispose()
}

# ---------- 3. 编译宿主 exe ----------
Push-Location (Join-Path $src 'desktop')
& $csc /nologo /target:winexe /platform:x64 /optimize+ `
  /out:"$root\AutoPublisher.exe" /win32manifest:"app.manifest" /win32icon:"icon.ico" `
  /r:"lib\Microsoft.Web.WebView2.Core.dll" /r:"lib\Microsoft.Web.WebView2.WinForms.dll" `
  /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Net.Http.dll `
  Host.cs
$code = $LASTEXITCODE
Pop-Location
if ($code -ne 0) { throw "编译失败，退出码 $code" }

Write-Host "构建完成：$root\AutoPublisher.exe"
Get-ChildItem $root -File | Select-Object Name, Length | Format-Table -AutoSize
Get-ChildItem $appDir -Recurse -File | Select-Object FullName, Length | Format-Table -AutoSize

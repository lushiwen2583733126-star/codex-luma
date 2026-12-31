param(
  [Parameter(Mandatory=$true)][string]$Source,
  [Parameter(Mandatory=$true)][string]$Destination,
  # Optional focal point; default is the centre of the selected image.
  [int]$FaceX = -1, [int]$FaceY = -1, [int]$FaceSize = 420
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
$img = [System.Drawing.Image]::FromFile((Resolve-Path -LiteralPath $Source).Path)
try {
  # Banner: at most 1200 px wide, JPEG quality 82.
  $w = [Math]::Min(1200, $img.Width); $h = [int][Math]::Round($img.Height * $w / $img.Width)
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.DrawImage($img, 0, 0, $w, $h)
  $jpeg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $params = New-Object System.Drawing.Imaging.EncoderParameters 1
  $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]82)
  $bmp.Save((Join-Path $Destination 'hero.jpg'), $jpeg, $params)
  $g.Dispose(); $bmp.Dispose()

  # Avatar: 128 px square around the face.
  $size = [Math]::Min($FaceSize, [Math]::Min($img.Width, $img.Height))
  if ($FaceX -lt 0) { $FaceX = [int]($img.Width / 2) }; if ($FaceY -lt 0) { $FaceY = [int]($img.Height / 2) }
  $x = [Math]::Max(0, [Math]::Min($img.Width - $size, $FaceX - [int]($size / 2)))
  $y = [Math]::Max(0, [Math]::Min($img.Height - $size, $FaceY - [int]($size / 2)))
  $av = New-Object System.Drawing.Bitmap 128, 128
  $g = [System.Drawing.Graphics]::FromImage($av)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($img, (New-Object System.Drawing.Rectangle 0, 0, 128, 128), (New-Object System.Drawing.Rectangle $x, $y, $size, $size), [System.Drawing.GraphicsUnit]::Pixel)
  $av.Save((Join-Path $Destination 'avatar.png'), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $av.Dispose()
} finally { $img.Dispose() }
Get-ChildItem -LiteralPath $Destination -Include hero.jpg, avatar.png -File -Recurse | ForEach-Object { '{0} {1} KB' -f $_.Name, [Math]::Round($_.Length / 1KB) }

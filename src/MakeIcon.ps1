# Rebuild the application icon with Windows PowerShell 5.1 and WPF.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore, WindowsBase

function New-NaiIconFrame([int]$size) {
    # All paths use a 40-unit square. At small sizes give the frame more weight.
    $visual = [Windows.Media.DrawingVisual]::new()
    $context = $visual.RenderOpen()
    $scale = 4.0 * $size / 40
    $context.PushTransform([Windows.Media.ScaleTransform]::new($scale, $scale))
    $bg = [Windows.Media.LinearGradientBrush]::new()
    $bg.StartPoint = [Windows.Point]::new(0.15, 0)
    $bg.EndPoint = [Windows.Point]::new(0.85, 1)
    $bg.GradientStops.Add([Windows.Media.GradientStop]::new('#0BA388', 0))
    $bg.GradientStops.Add([Windows.Media.GradientStop]::new('#007D6F', 0.52))
    $bg.GradientStops.Add([Windows.Media.GradientStop]::new('#00535A', 1))
    $context.DrawRoundedRectangle($bg, $null, [Windows.Rect]::new(0, 0, 40, 40), 10, 10)

    $width = if ($size -le 20) { 3.5 } elseif ($size -le 32) { 3.15 } else { 2.85 }
    $line = [Windows.Media.Pen]::new([Windows.Media.Brushes]::White, $width)
    $line.StartLineCap = $line.EndLineCap = 'Round'
    $line.LineJoin = 'Round'
    $mountains = 'M17.5 10 H10.5 Q7.5 10 7.5 13 V29 Q7.5 32 10.5 32 H27.5 Q30.5 32 30.5 29 V20 M7.5 25 L16 16.5 23.5 24 26.5 21 30.5 25'
    if ($size -le 20) {
        $mountains = 'M16.5 9 H10 Q6.5 9 6.5 12.5 V29.5 Q6.5 33 10 33 H27.5 Q31 33 31 29.5 V21 M6.5 25 L15 16.5 23 24.5 26.5 21.5 31 26'
    }
    $context.DrawGeometry($null, $line, [Windows.Media.Geometry]::Parse($mountains))
    $star = 'M28 3 Q29.5 9.25 35.75 10.75 Q29.5 12.25 28 18.5 Q26.5 12.25 20.25 10.75 Q26.5 9.25 28 3Z'
    $context.DrawGeometry([Windows.Media.SolidColorBrush]::new('#ADFFDC'), $null, [Windows.Media.Geometry]::Parse($star))
    $context.Pop()
    $context.Close()

    $bitmap = [Windows.Media.Imaging.RenderTargetBitmap]::new(4*$size, 4*$size, 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
    $bitmap.Render($visual)
    $small = [Windows.Media.Imaging.TransformedBitmap]::new($bitmap, [Windows.Media.ScaleTransform]::new(0.25, 0.25))
    $image = [Windows.Media.Imaging.FormatConvertedBitmap]::new($small, [Windows.Media.PixelFormats]::Bgra32, $null, 0)
    $stream = [IO.MemoryStream]::new()
    if ($size -ge 128) {
        $encoder = [Windows.Media.Imaging.PngBitmapEncoder]::new()
        $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($image))
        $encoder.Save($stream)
    } else {
        # Store small frames as bottom-up 32-bit DIBs with DWORD-aligned AND masks.
        $stride = $size * 4
        $maskStride = [int][Math]::Ceiling($size / 32.0) * 4
        $pixels = [byte[]]::new($stride * $size)
        $mask = [byte[]]::new($maskStride * $size)
        $image.CopyPixels($pixels, $stride, 0)
        $writer = [IO.BinaryWriter]::new($stream)
        $writer.Write(40)
        $writer.Write($size)
        $writer.Write(2 * $size)
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write(0)
        $writer.Write($pixels.Length)
        $writer.Write([byte[]]::new(16))
        for ($row = 0; $row -lt $size; $row++) {
            $offset = ($size - 1 - $row) * $stride
            $writer.Write($pixels, $offset, $stride)
            for ($x = 0; $x -lt $size; $x++) {
                if ($pixels[$offset + 4*$x + 3] -eq 0) {
                    $i = $row * $maskStride + ($x -shr 3)
                    $mask[$i] = $mask[$i] -bor (128 -shr ($x % 8))
                }
            }
        }
        $writer.Write($mask)
        $writer.Dispose()
    }
    $bytes = $stream.ToArray()
    $stream.Dispose()
    return ,$bytes
}

$sizes = @(16, 20, 24, 32, 40, 48, 64, 128, 256)
$frames = foreach ($size in $sizes) { New-NaiIconFrame $size }
$icon = [IO.MemoryStream]::new()
$writer = [IO.BinaryWriter]::new($icon)
$writer.Write([uint16]0)
$writer.Write([uint16]1)
$writer.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $edge = [byte]($sizes[$i] % 256)
    $writer.Write([byte[]]@($edge, $edge, 0, 0))
    $writer.Write([uint16]1)
    $writer.Write([uint16]32)
    $writer.Write($frames[$i].Length)
    $writer.Write($offset)
    $offset += $frames[$i].Length
}
foreach ($frame in $frames) { $writer.Write($frame) }
$writer.Flush()
$icon.Position = 0
$decoder = [Windows.Media.Imaging.IconBitmapDecoder]::new($icon, 'PreservePixelFormat', 'OnLoad')
$decoded = @($decoder.Frames | Sort-Object PixelWidth)
if ($decoded.Count -ne $sizes.Count) { throw 'Incomplete icon directory' }
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $frame = $decoded[$i]
    if ($frame.PixelWidth -ne $sizes[$i] -or $frame.PixelHeight -ne $sizes[$i]) { throw 'Invalid icon frame' }
    $pixels = [byte[]]::new($sizes[$i]*$sizes[$i]*4)
    $frame.CopyPixels($pixels, $sizes[$i]*4, 0)
    $center = ($sizes[$i]*$sizes[$i] + $sizes[$i])*2
    if ($pixels[3] -ne 0 -or $pixels[$center+3] -ne 255) { throw 'Invalid opacity' }
}
[IO.File]::WriteAllBytes((Join-Path $PSScriptRoot 'NaiClear.ico'), $icon.ToArray())
$writer.Dispose()

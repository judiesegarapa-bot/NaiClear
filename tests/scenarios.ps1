# Windows PowerShell 5.1: .\tests\scenarios.ps1 -Exe .\YourTool.exe
param([Parameter(Mandatory = $true)][string]$Exe)
$ErrorActionPreference = 'Stop'
$exePath = (Get-Item -LiteralPath $Exe).FullName

if (-not ('SyntheticPng' -as [type])) {
    Add-Type -AssemblyName PresentationCore, WindowsBase
    $refs = @([System.Windows.Media.PixelFormats].Assembly.Location, [System.Windows.Int32Rect].Assembly.Location, 'System.Xaml.dll', 'System.dll')
    Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Windows.Media;
using System.Windows.Media.Imaging;

public static class SyntheticPng {
    const int W = 53, H = 47; // Distinct dimensions exercise both scan axes.

    static void Write32(Stream s, uint n) {
        for (int shift = 24; shift >= 0; shift -= 8) s.WriteByte((byte)(n >> shift));
    }

    static void Chunk(Stream s, string type, params byte[] data) {
        Write32(s, (uint)data.Length);
        uint crc = 0xffffffff;
        foreach (byte[] piece in new[] { Encoding.ASCII.GetBytes(type), data }) {
            s.Write(piece, 0, piece.Length);
            foreach (byte value in piece) {
                crc ^= value;
                for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ ((crc & 1) != 0 ? 0xedb88320u : 0);
            }
        }
        Write32(s, ~crc);
    }

    // Supply a known 72 DPI pHYs independently of the encoder's default DPI.
    static void Save(Stream file, byte[] png, string kind) {
        file.Write(png, 0, 33);
        Chunk(file, "pHYs", 0,0,11,19, 0,0,11,19, 1); // 2835 pixels/metre
        if (kind == "properties" || kind == "alpha-normal") {
            Chunk(file, "gAMA", 0,0,177,143);
            Chunk(file, "sBIT", 8,8,8,8);
            Chunk(file, "bKGD", 0,35,0,16,0,253);
            Chunk(file, "oFFs", 0,0,0,1,0,0,0,2,0);
            Chunk(file, "sCAL", 1,49,0,49);
        }
        bool interlaced = kind == "interlaced";
        if ((png[28] == 1) != interlaced || (png[24] == 16) != (kind == "gray16"))
            throw new InvalidDataException("Unexpected fixture IHDR: " + kind);
        bool palette = false, trans = false;
        for (int i = 33; i < png.Length; ) {
            int n = png[i] << 24 | png[i+1] << 16 | png[i+2] << 8 | png[i+3];
            string name = Encoding.ASCII.GetString(png, i + 4, 4);
            if (name != "pHYs") file.Write(png, i, n + 12);
            if (name == "PLTE") {
                palette = true;
                Chunk(file, "hIST", new byte[2 * n / 3]);
            }
            if (name == "tRNS") trans = true;
            i += n + 12;
        }
        if (kind == "indexed" && (!palette || !trans)) throw new InvalidDataException("Missing palette or tRNS");
    }

    static byte[] Packet(bool rgb) {
        byte[] body = Encoding.UTF8.GetBytes("{\"Description\":\"secret-alpha-3098\",\"Comment\":\"{\\\"seed\\\":57291033}\"}");
        if (!rgb) {
            using (var stream = new MemoryStream()) {
                using (var gzip = new GZipStream(stream, CompressionMode.Compress, true))
                    gzip.Write(body, 0, body.Length);
                body = stream.ToArray();
            }
        }
        byte[] packet = new byte[19 + body.Length];
        Encoding.ASCII.GetBytes(rgb ? "stealth_rgbinfo" : "stealth_pngcomp").CopyTo(packet, 0);
        for (int k = 0; k < 4; k++) packet[18 - k] = (byte)((body.Length * 8) >> (k * 8));
        body.CopyTo(packet, 19);
        return packet;
    }

    public static void Make(string path, string kind) {
        bool rgb = kind == "rgb", rotate = kind == "alpha-rotated";
        bool alpha = kind.StartsWith("alpha-");
        int w = rotate ? H : W, h = rotate ? W : H;
        var pixels = new byte[w * h * 4];
        for (int i = 0; i < w * h; i++) {
            pixels[i*4] = (byte)(i * 61);
            pixels[i*4 + 1] = (byte)(i * 29);
            pixels[i*4 + 2] = (byte)(i * 31);
            pixels[i*4 + 3] = (byte)(kind == "transparent" ? i % 256 : kind == "all254" ? 254 :
                kind == "near-opaque" || kind == "alpha-normal" ? 254 + (i & 1) : 255);
        }
        if (alpha || rgb) {
            byte[] packet = Packet(rgb);
            if (kind == "alpha-recovery") {
                int start = packet.Length;
                Array.Resize(ref packet, start + 7);
                new byte[] {0, 0, 0, 24, 9, 7, 22}.CopyTo(packet, start);
            }
            for (int bit = 0; bit < packet.Length * 8; bit++) {
                int pixel = rgb ? bit / 3 : bit;
                int x = pixel / H, y = pixel % H;
                if (kind == "alpha-flipped") x = W - 1 - x;
                int pos = rotate ? x * H + H - 1 - y : y * W + x;
                int channel = pos * 4 + (rgb ? 2 - bit % 3 : 3);
                int value = (packet[bit / 8] >> (7 - bit % 8)) & 1;
                pixels[channel] = (byte)((pixels[channel] & 254) | value);
            }
        }
        BitmapSource bitmap = BitmapSource.Create(w, h, 72, 72, PixelFormats.Bgra32, null, pixels, w * 4);
        if (kind == "opaque" || rgb) bitmap = new FormatConvertedBitmap(bitmap, PixelFormats.Bgr24, null, 0);
        if (kind == "indexed") {
            var palette = new BitmapPalette(new[] { Colors.Black, Colors.White, Colors.Transparent, Colors.Blue });
            byte[] indices = new byte[w*h];
            for (int i = 0; i < indices.Length; i++) indices[i] = (byte)(i % 4);
            bitmap = BitmapSource.Create(w, h, 72, 72, PixelFormats.Indexed8, palette, indices, w);
        }
        if (kind == "gray16")
            bitmap = BitmapSource.Create(w, h, 72, 72, PixelFormats.Gray16, null, pixels, 2*w);
        var encoder = new PngBitmapEncoder();
        if (kind == "interlaced") encoder.Interlace = PngInterlaceOption.On;
        var metadata = new BitmapMetadata("png");
        metadata.SetQuery("/tEXt/{str=Description}", "secret-text-6451");
        encoder.Frames.Add(BitmapFrame.Create(bitmap, null, metadata, null));
        using (var png = new MemoryStream())
        using (var file = File.Create(path)) {
            encoder.Save(png);
            Save(file, png.ToArray(), kind);
        }
    }

    static byte[] Read(string path, string kind) {
        bool rotate = kind == "alpha-rotated";
        int w = rotate ? H : W, h = rotate ? W : H;
        using (var file = File.OpenRead(path)) {
            BitmapSource frame = new PngBitmapDecoder(file, BitmapCreateOptions.IgnoreColorProfile |
                BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad).Frames[0];
            if (frame.PixelWidth != w || frame.PixelHeight != h) throw new InvalidDataException("Size changed: " + kind);
            if (frame.Format != PixelFormats.Bgra32) frame = new FormatConvertedBitmap(frame, PixelFormats.Bgra32, null, 0);
            var pixels = new byte[w * h * 4];
            frame.CopyPixels(pixels, w * 4, 0);
            return pixels;
        }
    }

    // Reconstruct just the signature from each corner, across both axes and channels.
    static bool HasSignature(byte[] pixels, int w, int h) {
        for (int order = 0; order < 8; order++)
        foreach (int channels in new int[] { 1, 3 }) {
            var bytes = new byte[15];
            for (int bit = 0; bit < 120; bit++) {
                int pos = bit / channels;
                int x = order < 4 ? pos / h : pos % w;
                int y = order < 4 ? pos % h : pos / w;
                if ((order & 1) != 0) x = w - 1 - x;
                if ((order & 2) != 0) y = h - 1 - y;
                int index = (y * w + x) * 4 + (channels == 1 ? 3 : 2 - bit % 3);
                bytes[bit / 8] |= (byte)((pixels[index] & 1) << (7 - bit % 8));
            }
            string prefix = Encoding.ASCII.GetString(bytes);
            if (prefix.StartsWith("stealth_png") || prefix.StartsWith("stealth_rgb")) return true;
        }
        return false;
    }

    public static void Check(string input, string output, string kind) {
        byte[] a = Read(input, kind), b = Read(output, kind);
        bool rotate = kind == "alpha-rotated";
        int w = rotate ? H : W, h = rotate ? W : H;
        if (HasSignature(a, w, h) != (kind.StartsWith("alpha-") || kind == "rgb"))
            throw new InvalidDataException("Invalid fixture signature: " + kind);
        if (HasSignature(b, w, h)) throw new InvalidDataException("Hidden signature remains: " + kind);
        if (!Encoding.ASCII.GetString(File.ReadAllBytes(input)).Contains("secret-text-6451") ||
            Encoding.ASCII.GetString(File.ReadAllBytes(output)).Contains("secret-text-6451"))
            throw new InvalidDataException("PNG text removal failed: " + kind);
        if (kind == "gray16") return; // Byte-for-byte IDAT comparison in verify.ps1.
        if (!kind.StartsWith("alpha-") && kind != "rgb")
            for (int i = 0; i < a.Length; i++)
                if (a[i] != b[i]) throw new InvalidDataException("Unexpected pixel change: " + kind);
    }
}
'@
}

function Invoke-PngTool([string]$Arguments, [switch]$ExpectFailure, [switch]$ExpectSkipped) {
    # Redirect output explicitly because Windows GUI executables return immediately in some shells.
    $proc = New-Object System.Diagnostics.Process
    try {
        $proc.StartInfo.FileName = $exePath
        $proc.StartInfo.WorkingDirectory = $work
        $proc.StartInfo.Arguments = $Arguments
        $proc.StartInfo.UseShellExecute = $false
        $proc.StartInfo.CreateNoWindow = $true
        $proc.StartInfo.RedirectStandardOutput = $true
        $proc.StartInfo.RedirectStandardError = $true
        $proc.StartInfo.StandardOutputEncoding = [Text.Encoding]::UTF8
        $proc.StartInfo.StandardErrorEncoding = [Text.Encoding]::UTF8
        $null = $proc.Start()
        $stdout = $proc.StandardOutput.ReadToEndAsync()
        $stderr = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(30000)) {
            $proc.Kill()
            throw "Timeout: $Arguments"
        }
        $combined = $stdout.Result + $stderr.Result
        if ($combined -match 'secret-alpha-3098|secret-text-6451|57291033|stealth_|prompt|description|comment|parameters|seed|pngText') {
            throw 'CLI disclosed image metadata.'
        }
        if (($ExpectSkipped -and $proc.ExitCode -ne 1) -or
            (!$ExpectSkipped -and (($proc.ExitCode -ne 0) -ne [bool]$ExpectFailure))) {
            throw "Unexpected exit $($proc.ExitCode): $Arguments"
        }
        if ($combined -match '"(?!file"|saved"|error")[^"\\]*"\s*:') {
            throw 'Unexpected JSON key in tool output.'
        }
        if ($Arguments -notlike '--clean *' -and $combined -match '\.png|"(file|saved)"\s*:') {
            throw 'Unsupported command disclosed a file result.'
        }
        return $stdout.Result
    } finally {
        $proc.Dispose()
    }
}

$marked = 'alpha-normal', 'alpha-flipped', 'alpha-rotated', 'alpha-recovery', 'rgb'
$cases = $marked + @('transparent', 'opaque', 'all254', 'all255', 'near-opaque', 'indexed', 'interlaced', 'gray16', 'properties')
function Assert-CleanReport([string]$json, [string[]]$Kinds = $cases, [switch]$Exact) {
    if (!$json.TrimStart().StartsWith('[')) { throw 'Expected a JSON array.' }
    $items = @(ConvertFrom-Json -InputObject $json | ForEach-Object { $_ })
    if ($items.Count -ne $Kinds.Count) { throw 'Wrong number of cleaning results.' }
    foreach ($kind in $Kinds) {
        $match = @($items | Where-Object { $_.file -eq "$kind.png" })
        if ($match.Count -ne 1 -or
            (($match[0].PSObject.Properties.Name | Sort-Object) -join ',') -cne 'error,file,saved') {
            throw "Unexpected cleaning report for $kind"
        }
        if ($Exact -and $kind -in $marked) {
            if ($null -ne $match[0].saved -or [string]::IsNullOrWhiteSpace($match[0].error)) {
                throw "Missing skip in exact report for $kind"
            }
        } elseif ($match[0].saved -cne "$kind.png" -or $null -ne $match[0].error) {
            throw "Unexpected cleaning error for $kind"
        }
    }
}

$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$leaf = 'png-scenarios-' + [Guid]::NewGuid().ToString('N')
$work = Join-Path $tempRoot $leaf
$null = New-Item -ItemType Directory -Path $work
try {
    $source = Join-Path $work 'source files'
    $dest = Join-Path $work 'clean files'
    $null = New-Item -ItemType Directory -Path $source
    $snapshots = @{}
    foreach ($kind in $cases) {
        $path = Join-Path $source "$kind.png"
        [SyntheticPng]::Make($path, $kind)
        $snapshots[$kind] = [Convert]::ToBase64String([IO.File]::ReadAllBytes($path))
    }

    # Model an external editor replacing a file between import and save.
    # Deliberately preserve path, file length and modification time.
    $png = [Reflection.Assembly]::LoadFrom($exePath).GetType('NaiClear.Png', $true)
    $bufferType = $png.GetNestedType('Buffers', [Reflection.BindingFlags]::NonPublic)
    $pool = [Activator]::CreateInstance($bufferType, $true)
    $load = $png.GetMethod('Load')
    $testFile = [IO.Path]::Combine($work, 'replace.png')
    $a = [Convert]::FromBase64String($snapshots['opaque'])
    $b = [Convert]::FromBase64String($snapshots['alpha-normal'])
    $length = [Math]::Max($a.Length, $b.Length)
    [array]::Resize([ref]$a, $length)
    [array]::Resize([ref]$b, $length)
    [IO.File]::WriteAllBytes($testFile, $a)
    $when = [IO.File]::GetLastWriteTimeUtc($testFile)
    $scan = $load.Invoke($null, @($testFile, $pool, $true, $false, $null)).Snapshot
    if (!$scan) { throw 'Missing import scan.' }
    $same = $load.Invoke($null, @($testFile, $pool, $false, $false, $scan))
    if ($null -ne $same.Pixels -or $same.Markers.Alpha) { throw 'Unchanged file decoded twice.' }
    [IO.File]::WriteAllBytes($testFile, $b)
    [IO.File]::SetLastWriteTimeUtc($testFile, $when)
    $changed = $load.Invoke($null, @($testFile, $pool, $false, $false, $scan))
    if (!$changed.Markers.Alpha) { throw 'Stale scan reused for different PNG content.' }
    [IO.File]::Delete($testFile)
    $blocked = Join-Path $work 'blocked'
    foreach ($command in @(('--scan "{0}"' -f $source), ('--export "{0}" "{1}"' -f $source, $blocked))) {
        $null = Invoke-PngTool $command -ExpectFailure
        if ([IO.Directory]::GetFileSystemEntries($work).Length -ne 1 -or
            [IO.Directory]::GetFileSystemEntries($source).Length -ne $cases.Count) {
            throw 'Unsupported command created output.'
        }
    }
    $cleanArgs = '--clean "{0}" "{1}"' -f $source, $dest
    Assert-CleanReport (Invoke-PngTool $cleanArgs)
    if ([IO.Directory]::GetFileSystemEntries($dest).Length -ne $cases.Count) { throw 'Unexpected output files.' }
    & (Join-Path $PSScriptRoot 'verify.ps1') -Original $source -Clean $dest
    $exact = Join-Path $work 'exact files'
    $exactArgs = '--clean "{0}" "{1}" --exact' -f $source, $exact
    Assert-CleanReport (Invoke-PngTool $exactArgs -ExpectSkipped) -Exact
    if ([IO.Directory]::GetFileSystemEntries($exact).Length -ne ($cases.Count - $marked.Count)) {
        throw 'Exact mode did not skip only marked images.'
    }
    $single = Join-Path $work 'single exact'
    foreach ($kind in 'alpha-normal', 'near-opaque') {
        $argsSingle = '--clean "{0}" "{1}" --exact' -f (Join-Path $source "$kind.png"), $single
        $skip = $kind -in $marked
        Assert-CleanReport (Invoke-PngTool $argsSingle -ExpectSkipped:$skip) -Exact -Kinds @($kind)
        if ($skip -and (Test-Path -LiteralPath (Join-Path $single "$kind.png"))) { throw 'Marker saved in exact mode.' }
    }
    foreach ($kind in $cases) {
        $path = Join-Path $source "$kind.png"
        [SyntheticPng]::Check($path, (Join-Path $dest "$kind.png"), $kind)
        $exactFile = Join-Path $exact "$kind.png"
        if ($kind -in $marked) {
            if (Test-Path -LiteralPath $exactFile) { throw "Exact mode wrote $kind" }
        } else {
            [SyntheticPng]::Check($path, $exactFile, $kind)
            if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($exactFile)) -cne
                [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $dest "$kind.png")))) {
                throw "Exact mode changed an unmarked PNG: $kind"
            }
        }
        if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($path)) -cne $snapshots[$kind]) { throw "Source modified: $kind" }
    }

    $protected = Join-Path $dest 'opaque.png'
    [IO.File]::WriteAllText($protected, 'sentinel')
    $null = Invoke-PngTool $cleanArgs -ExpectFailure
    if ([IO.File]::ReadAllText($protected) -ne 'sentinel') { throw 'Existing output overwritten.' }

    $bad = Join-Path $work 'invalid'
    $badOut = Join-Path $work 'rejected'
    $null = New-Item -ItemType Directory -Path $bad
    [IO.File]::WriteAllBytes((Join-Path $bad 'broken.png'), [byte[]](137,80,78,71,13,10,26,10,0))
    $null = Invoke-PngTool ('--clean "{0}" "{1}"' -f $bad, $badOut) -ExpectFailure
    if (Test-Path -LiteralPath (Join-Path $badOut 'broken.png')) { throw 'Broken PNG published.' }
    Write-Output "PASS: $($cases.Count) cleaning cases, exact mode, private reports, blocked scan/export, source preservation, no overwrite, broken PNG rejection."
} finally {
    $resolved = (Resolve-Path -LiteralPath $work).ProviderPath
    if ($resolved -eq [IO.Path]::GetFullPath((Join-Path $tempRoot $leaf))) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}

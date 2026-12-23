# Run with Windows PowerShell 5.1. Both folders should have matching PNG names.
param(
    [Parameter(Mandatory = $true)][string]$Original,
    [Parameter(Mandatory = $true)][string]$Clean
)
$ErrorActionPreference = 'Stop'

if (-not ('PngBatchCheck' -as [type])) {
    Add-Type -AssemblyName PresentationCore, WindowsBase
    $refs = @([System.Windows.Media.PixelFormats].Assembly.Location, [System.Windows.Int32Rect].Assembly.Location, 'System.Xaml.dll')
    Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Windows.Media;
using System.Windows.Media.Imaging;

public static class PngBatchCheck {
    static readonly uint[] table = MakeTable();
    static uint[] MakeTable() {
        uint[] t = new uint[256];
        for (uint n = 0; n < t.Length; n++) {
            uint c = n;
            for (int k = 0; k < 8; k++) c = (c >> 1) ^ ((c & 1) == 0 ? 0 : 0xedb88320u);
            t[n] = c;
        }
        return t;
    }

    static uint Read32(byte[] b, int i) {
        return (uint)(b[i] << 24 | b[i+1] << 16 | b[i+2] << 8 | b[i+3]);
    }

    sealed class Layout {
        public readonly MemoryStream Properties = new MemoryStream(), Idat = new MemoryStream();
        public byte[] Density;
        public bool Exif, Unwanted;
    }

    // Compare retained records byte for byte, including the full IHDR. Treat
    // adjacent IDATs as one stream, so a change of chunk boundaries is harmless.
    static Layout Parse(byte[] b, bool cleaned) {
        var layout = new Layout();
        if (b.Length < 33 || Read32(b, 0) != 0x89504e47 || Read32(b, 4) != 0x0d0a1a0a) return null;
        bool data = false;
        for (int i = 8; i <= b.Length - 12; ) {
            int n = checked((int)Read32(b, i));
            if (n > b.Length - 12 - i) return null;
            string type = Encoding.ASCII.GetString(b, i + 4, 4);
            uint crc = 0xffffffff;
            for (int k = i + 4; k < i + 8 + n; k++) crc = table[(crc ^ b[k]) & 255] ^ (crc >> 8);
            if (~crc != Read32(b, i + 8 + n)) return null;
            if (i == 8 && type != "IHDR") return null;
            switch (type) {
                case "IHDR":
                    if (i != 8 || n != 13) return null;
                    layout.Properties.Write(b, i, n + 12);
                    break;
                case "PLTE": case "tRNS": case "sRGB": case "gAMA": case "cHRM": case "iCCP":
                case "sBIT": case "bKGD": case "cICP": case "mDCV": case "cLLI": case "sTER":
                case "pCAL": case "sCAL": case "oFFs": case "hIST":
                    layout.Properties.Write(b, i, n + 12);
                    break;
                case "pHYs":
                    if (layout.Density != null || n != 9 || data) return null;
                    layout.Density = new byte[9];
                    Buffer.BlockCopy(b, i + 8, layout.Density, 0, 9);
                    break;
                case "IDAT":
                    layout.Idat.Write(b, i + 8, n);
                    data = true;
                    break;
                case "IEND": return data && n == 0 && (!cleaned || i + 12 == b.Length) ? layout : null;
                default:
                    if (cleaned) layout.Unwanted = true;
                    if (type == "eXIf") layout.Exif = true;
                    break;
            }
            i += 12 + n;
        }
        return null;
    }

    // For 16-bit images require verbatim IDAT data. Do not downsample 16-bit
    // channels to detect markers or claim that their low bits were preserved.
    static byte[] Decode(byte[] b, out int w, out int h) {
        using (MemoryStream s = new MemoryStream(b, false)) {
            BitmapSource frame = new PngBitmapDecoder(s,
                BitmapCreateOptions.PreservePixelFormat | BitmapCreateOptions.IgnoreColorProfile,
                BitmapCacheOption.OnLoad).Frames[0];
            w = frame.PixelWidth;
            h = frame.PixelHeight;
            if (b[24] == 16) return null;
            if (frame.Format != PixelFormats.Bgra32)
                frame = new FormatConvertedBitmap(frame, PixelFormats.Bgra32, null, 0);
            byte[] pixels = new byte[checked(w * h * 4)];
            frame.CopyPixels(pixels, w * 4, 0);
            return pixels;
        }
    }

    static int Sample(int bit, int channels, int w, int h, int orientation) {
        bool column = (orientation & 1) != 0;
        int pixel = bit / channels;
        int x = column ? pixel / h : pixel % w;
        int y = column ? pixel % h : pixel / w;
        if ((orientation & 2) != 0) x = w - 1 - x;
        if ((orientation & 4) != 0) y = h - 1 - y;
        return (y * w + x) * 4 + (channels == 1 ? 3 : 2 - bit % 3);
    }

    // Apply the expected changes to a private decoded copy of the input only.
    // A changed channel outside these exact bit ranges is a test failure.
    static bool Hidden(byte[] p, int w, int h, byte[] expected) {
        if (p == null) return false;
        bool found = false;
        // The reference set includes a horizontally mirrored payload. Check all
        // axis orders and directions, including flips and quarter-turns.
        for (int orientation = 0; orientation < 8; orientation++)
        foreach (int channels in new int[] { 1, 3 }) {
            int capacity = checked(w * h * channels);
            byte[] head = new byte[22];
            for (int bit = 0; bit < head.Length * 8 && bit < capacity; bit++) {
                int index = Sample(bit, channels, w, h, orientation);
                head[bit / 8] |= (byte)((p[index] & 1) << (7 - bit % 8));
            }
            string signature = Encoding.ASCII.GetString(head, 0, 15);
            string prefix = channels == 1 ? "stealth_png" : "stealth_rgb";
            uint bits = Read32(head, 15);
            bool valid = (bits & 7) == 0 && bits > 0 && bits + 152L <= capacity;
            bool gzip = valid && bits >= 144 && head[19] == 0x1f && head[20] == 0x8b && head[21] == 8;
            if (signature != prefix + "comp" && signature != prefix + "info" && !gzip) continue;
            if (expected == null) return true;
            if (!valid) throw new InvalidDataException("Cannot establish marker bounds.");
            found = true;
            int end = 152 + (int)bits;
            if (channels == 1 && signature != "stealth_pnginfo" && end + 32 <= capacity) {
                uint fec = 0;
                for (int n = 0; n < 32; n++)
                    fec = (fec << 1) | (uint)(p[Sample(end + n, 1, w, h, orientation)] & 1);
                if (fec > 0 && (fec & 7) == 0 && fec <= capacity - end - 32) {
                    int limit = end + 32 + (int)fec;
                    bool padded = true;
                    for (int n = 0; n < capacity; n++) {
                        byte alpha = p[Sample(n, 1, w, h, orientation)];
                        if (alpha < (n < limit ? 254 : 255)) { padded = false; break; }
                    }
                    if (padded) end = limit;
                }
            }
            for (int bit = 0; bit < end; bit++) {
                int index = Sample(bit, channels, w, h, orientation);
                expected[index] = (byte)((p[index] & 254) | (p[index] >> 7));
            }
        }
        return found;
    }

    public static bool Verify(string original, string clean) {
        string[] files = Directory.GetFiles(original, "*.png");
        int outputs = Directory.GetFiles(clean, "*.png").Length;
        int missing = 0, errors = 0, structure = 0, dimensions = 0, compared = 0, before = 0, after = 0;
        long rgbChanges = 0, alphaChanges = 0, alphaErrors = 0;
        int changedProperties = 0, changedIdat = 0, idatChecks = 0;
        long wrongSamples = 0;
        foreach (string file in files) {
            string target = Path.Combine(clean, Path.GetFileName(file));
            if (!File.Exists(target)) { missing++; continue; }
            try {
                byte[] input = File.ReadAllBytes(file), output = File.ReadAllBytes(target);
                Layout src = Parse(input, false), dst = Parse(output, true);
                if (src == null || dst == null) { structure++; continue; }
                if (dst.Unwanted) structure++;
                bool densityOK = src.Density != null ? dst.Density != null && src.Density.SequenceEqual(dst.Density)
                    : dst.Density == null || src.Exif;
                if (!densityOK || !src.Properties.ToArray().SequenceEqual(dst.Properties.ToArray())) changedProperties++;
                int w, h, w2, h2;
                byte[] a = Decode(input, out w, out h);
                byte[] b = Decode(output, out w2, out h2);
                byte[] expected = a == null ? null : (byte[])a.Clone();
                if (Hidden(a, w, h, expected)) before++;
                else {
                    idatChecks++;
                    if (!src.Idat.ToArray().SequenceEqual(dst.Idat.ToArray())) changedIdat++;
                }
                if (Hidden(b, w2, h2, null)) after++;
                if (w != w2 || h != h2) { dimensions++; continue; }
                if (a != null && b != null) for (int i = 0; i < a.Length; i += 4) {
                    if (a[i] != b[i] || a[i+1] != b[i+1] || a[i+2] != b[i+2]) rgbChanges++;
                    for (int c = 0; c < 4; c++) if (b[i+c] != expected[i+c]) wrongSamples++;
                    int delta = Math.Abs(a[i+3] - b[i+3]);
                    if (delta == 1) alphaChanges++;
                    if (delta > 1) alphaErrors++;
                }
                compared++;
            }
            catch (Exception) { errors++; }
        }
        Console.WriteLine("Originals={0} Outputs={1} Compared={2} Missing={3} Errors={4}",
            files.Length, outputs, compared, missing, errors);
        Console.WriteLine("StructureFailures={0} DimensionMismatch={1} HiddenBefore={2} HiddenAfter={3}",
            structure, dimensions, before, after);
        Console.WriteLine("RGBChangedPixels={0} AlphaDelta1Pixels={1} AlphaDeltaOver1Pixels={2}",
            rgbChanges, alphaChanges, alphaErrors);
        Console.WriteLine("ChangedProperties={0} IDATChecks={1} ChangedIDAT={2} UnexpectedSamples={3}",
            changedProperties, idatChecks, changedIdat, wrongSamples);
        return compared > 0 && files.Length == compared && outputs == compared &&
            structure == 0 && after == 0 && changedProperties == 0 && changedIdat == 0 && wrongSamples == 0;
    }
}
'@
}
$source = (Get-Item -LiteralPath $Original).FullName
$outputFolder = (Get-Item -LiteralPath $Clean).FullName
if (-not [PngBatchCheck]::Verify($source, $outputFolder)) {
    throw 'PNG verification failed.'
}

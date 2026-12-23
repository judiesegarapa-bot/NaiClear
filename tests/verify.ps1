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

    static bool CleanStructure(byte[] b) {
        if (b.Length < 33 || Read32(b, 0) != 0x89504e47 || Read32(b, 4) != 0x0d0a1a0a) return false;
        bool data = false;
        for (int i = 8; i <= b.Length - 12; ) {
            int n = checked((int)Read32(b, i));
            if (n > b.Length - 12 - i) return false;
            string type = Encoding.ASCII.GetString(b, i + 4, 4);
            uint crc = 0xffffffff;
            for (int k = i + 4; k < i + 8 + n; k++) crc = table[(crc ^ b[k]) & 255] ^ (crc >> 8);
            if (~crc != Read32(b, i + 8 + n)) return false;
            if (i == 8 && type != "IHDR") return false;
            switch (type) {
                case "IHDR": if (i != 8 || n != 13) return false; break;
                case "PLTE": case "sRGB": case "gAMA": case "cHRM": case "iCCP": case "tRNS": break;
                case "IDAT": data = true; break;
                case "IEND": return data && n == 0 && i + 12 == b.Length;
                default: return false;
            }
            i += 12 + n;
        }
        return false;
    }

    // WIC decodes to straight BGRA without display color correction. Reject 16-bit
    // inputs rather than treating a downconverted 8-bit comparison as conclusive.
    static byte[] Decode(byte[] b, out int w, out int h) {
        if (b[24] > 8) throw new InvalidDataException();
        using (MemoryStream s = new MemoryStream(b, false)) {
            BitmapSource frame = new PngBitmapDecoder(s,
                BitmapCreateOptions.PreservePixelFormat | BitmapCreateOptions.IgnoreColorProfile,
                BitmapCacheOption.OnLoad).Frames[0];
            w = frame.PixelWidth;
            h = frame.PixelHeight;
            if (frame.Format != PixelFormats.Bgra32)
                frame = new FormatConvertedBitmap(frame, PixelFormats.Bgra32, null, 0);
            byte[] pixels = new byte[checked(w * h * 4)];
            frame.CopyPixels(pixels, w * 4, 0);
            return pixels;
        }
    }

    static bool Hidden(byte[] p, int w, int h) {
        // The reference set includes a horizontally mirrored payload. Check all
        // axis orders and directions, including flips and quarter-turns.
        for (int orientation = 0; orientation < 8; orientation++)
        foreach (int channels in new int[] { 1, 3 }) {
            bool column = (orientation & 1) != 0;
            byte[] head = new byte[22];
            for (int bit = 0; bit < head.Length * 8 && bit / channels < w * h; bit++) {
                int pixel = bit / channels;
                int x = column ? pixel / h : pixel % w;
                int y = column ? pixel % h : pixel / w;
                if ((orientation & 2) != 0) x = w - 1 - x;
                if ((orientation & 4) != 0) y = h - 1 - y;
                int index = (y * w + x) * 4 + (channels == 1 ? 3 : 2 - bit % 3);
                head[bit / 8] |= (byte)((p[index] & 1) << (7 - bit % 8));
            }
            string prefix = Encoding.ASCII.GetString(head, 0, 15);
            if (prefix.StartsWith("stealth_png", StringComparison.OrdinalIgnoreCase) ||
                prefix.StartsWith("stealth_rgb", StringComparison.OrdinalIgnoreCase)) return true;
            // Detect a gzip payload behind a scrubbed 15-byte signature and 4-byte size.
            if (head[19] == 0x1f && head[20] == 0x8b && head[21] == 8) return true;
        }
        return false;
    }

    public static bool Verify(string original, string clean) {
        string[] files = Directory.GetFiles(original, "*.png");
        int outputs = Directory.GetFiles(clean, "*.png").Length;
        int missing = 0, errors = 0, structure = 0, dimensions = 0, compared = 0, before = 0, after = 0;
        long rgbChanges = 0, alphaChanges = 0, alphaErrors = 0;
        int residualAlpha = 0;
        foreach (string file in files) {
            string target = Path.Combine(clean, Path.GetFileName(file));
            if (!File.Exists(target)) { missing++; continue; }
            try {
                byte[] output = File.ReadAllBytes(target);
                if (!CleanStructure(output)) structure++;
                int w, h, w2, h2;
                byte[] a = Decode(File.ReadAllBytes(file), out w, out h);
                byte[] b = Decode(output, out w2, out h2);
                if (Hidden(a, w, h)) before++;
                if (Hidden(b, w2, h2)) after++;
                if (w != w2 || h != h2) { dimensions++; continue; }
                bool nearOpaque = true, cleanOpaque = true;
                for (int i = 0; i < a.Length; i += 4) {
                    if (a[i] != b[i] || a[i+1] != b[i+1] || a[i+2] != b[i+2]) rgbChanges++;
                    if (a[i+3] < 254) nearOpaque = false;
                    if (b[i+3] != 255) cleanOpaque = false;
                    int delta = Math.Abs(a[i+3] - b[i+3]);
                    if (delta == 1) alphaChanges++;
                    if (delta > 1) alphaErrors++;
                }
                if (nearOpaque && !cleanOpaque) residualAlpha++;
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
        Console.WriteLine("ResidualAlphaFiles={0}", residualAlpha);
        return compared > 0 && files.Length == compared && outputs == compared &&
            structure == 0 && after == 0 && rgbChanges == 0 && alphaErrors == 0 && residualAlpha == 0;
    }
}
'@
}
$source = (Get-Item -LiteralPath $Original).FullName
$outputFolder = (Get-Item -LiteralPath $Clean).FullName
if (-not [PngBatchCheck]::Verify($source, $outputFolder)) {
    throw 'PNG verification failed.'
}

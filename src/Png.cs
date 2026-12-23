using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace NaiClear
{
    // Work with straight BGRA. Premultiplied pixels would silently change RGB at alpha=254.
    internal sealed class Png
    {
        public int Width, Height;
        public byte[] Pixels;
        public int MinAlpha = 255;
        public bool HasExtra, HasProperties;
        static readonly byte[] Signature = { 137, 80, 78, 71, 13, 10, 26, 10 };
        static readonly uint[] CrcTable = CrcInit();

        static uint[] CrcInit()
        {
            var table = new uint[256];
            for (uint i = 0; i < table.Length; i++)
            {
                uint c = i;
                for (int j = 0; j < 8; j++) c = (c & 1) == 0 ? c >> 1 : 0xedb88320 ^ (c >> 1);
                table[i] = c;
            }
            return table;
        }

        internal static uint Big(byte[] a, int p)
        {
            return ((uint)a[p] << 24) | ((uint)a[p+1] << 16) | ((uint)a[p+2] << 8) | a[p+3];
        }

        // Remove ancillary blocks in place before sending anything to the image decoder.
        // Indexed color and transparency data are required for correct input pixels.
        int Filter(byte[] a, bool input)
        {
            if (a.Length < 45 || !Signature.SequenceEqual(a.Take(8))) throw new InvalidDataException("不是有效的 PNG");
            int write=8;
            bool idat = false;
            int chunks = 0;
            for (int i = 8; i <= a.Length-12; )
            {
                if (++chunks > 100000) throw new InvalidDataException("PNG 数据块过多");
                uint size = Big(a,i);
                if (size > a.Length-i-12) throw new InvalidDataException("PNG 数据不完整");
                int end = i+8+(int)size;
                string type = Encoding.ASCII.GetString(a,i+4,4);
                if (i == 8 && type != "IHDR") throw new InvalidDataException("缺少 PNG 文件头");
                uint crc = uint.MaxValue;
                for (int j = i+4; j < end; j++) crc = CrcTable[(crc ^ a[j]) & 255] ^ (crc >> 8);
                if (~crc != Big(a,end)) throw new InvalidDataException(type + " 校验失败，文件可能损坏");
                bool keep = type == "IHDR" || type == "IDAT" || type == "IEND";
                if (type == "IHDR")
                {
                    if (i != 8 || size != 13) throw new InvalidDataException("PNG 文件头异常");
                    Width = (int)Big(a,i+8);
                    Height = (int)Big(a,i+12);
                    if (Width < 1 || Height < 1 || (long)Width * Height > 40000000)
                        throw new InvalidDataException("尺寸超出范围，最多支持 4000 万像素");
                    if (a[i+16] > 8) throw new InvalidDataException("跳过高位深 PNG，以免降低精度");
                }
                else if (type == "IDAT") idat = true;
                else if (type == "acTL" || type == "fcTL" || type == "fdAT")
                    throw new InvalidDataException("不支持 APNG 动画");
                else if (!keep && type != "PLTE" && (a[i+4] & 32) == 0)
                    throw new InvalidDataException("无法识别的关键数据块");
                if (keep || (input && (type=="PLTE" || type=="tRNS")))
                {
                    int length=end+4-i;
                    if (write!=i) Buffer.BlockCopy(a,i,a,write,length);
                    write+=length;
                }
                else if (input)
                {
                    // Only classify the chunk name. Never retain or decode its contents.
                    switch (type)
                    {
                        case "pHYs": case "gAMA": case "cHRM": case "iCCP": case "sRGB":
                        case "sBIT": case "bKGD": case "cICP": case "mDCV": case "cLLI":
                            HasProperties=true;
                            break;
                        default:
                            HasExtra=true;
                            break;
                    }
                }
                i = end+4;
                if (type == "IEND")
                {
                    if (!idat || size != 0) throw new InvalidDataException("PNG 数据不完整");
                    if (input && i!=a.Length) HasExtra=true;
                    return write;
                }
            }
            throw new InvalidDataException("PNG 缺少结束标记");
        }

        public static Png Load(string path, bool verify=false)
        {
            byte[] a;
            using (var stream = File.OpenRead(path))
            {
                if (stream.Length > 256 * 1024 * 1024) throw new InvalidDataException("文件过大，最大 256 MB");
                using (var br = new BinaryReader(stream)) a = br.ReadBytes((int)stream.Length);
            }
            var img = new Png();
            int length = img.Filter(a,!verify);
            if (verify && length!=a.Length) throw new InvalidDataException("复查发现额外数据");
            using (var stream = new MemoryStream(a, 0,length,false))
            {
                BitmapSource f = new PngBitmapDecoder(stream, BitmapCreateOptions.IgnoreColorProfile |
                    BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad).Frames[0];
                if (f.PixelWidth != img.Width || f.PixelHeight != img.Height) throw new InvalidDataException("尺寸不符");
                if (f.Format != PixelFormats.Bgra32) f = new FormatConvertedBitmap(f,PixelFormats.Bgra32,null,0);
                var pixels = new byte[img.Width*img.Height*4];
                f.CopyPixels(pixels,img.Width*4,0);
                for (int i=3; i<pixels.Length; i+=4) if (pixels[i] < img.MinAlpha) img.MinAlpha = pixels[i];
                img.Pixels = pixels;
            }
            return img;
        }

        public byte[] Encode()
        {
            BitmapSource frame = BitmapSource.Create(Width, Height, 96, 96, PixelFormats.Bgra32, null, Pixels, Width*4);
            if (MinAlpha == 255) frame = new FormatConvertedBitmap(frame, PixelFormats.Bgr24, null, 0);
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(frame));
            using (var raw = new MemoryStream())
            {
                encoder.Save(raw);
                byte[] bytes=raw.ToArray();
                int length=new Png().Filter(bytes,false);
                if (length!=bytes.Length) Array.Resize(ref bytes,length);
                return bytes;
            }
        }
    }
}

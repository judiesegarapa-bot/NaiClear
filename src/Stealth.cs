using System;
using System.Text;

namespace NaiClear
{
    internal static class Stealth
    {
        // Inspect a fixed-size signature only. Never reconstruct or decompress the payload.
        static byte[] Header(Png img, bool rgb, int order, int count)
        {
            int w = img.Width, h = img.Height;
            int sx = (order & 1) == 0 ? 1 : -1, sy = (order & 2) == 0 ? 1 : -1;
            bool row = order >= 4;
            int start = ((sx < 0 ? w-1 : 0) + (sy < 0 ? (h-1)*w : 0))*4;
            int span = row ? w : h, step = 4*(row ? sx : sy*w), next = 4*(row ? sy*w : sx);
            var a = new byte[count];
            var pixels = img.Pixels;
            int i = 0, lastBit = count*8;
            for (int line = start; i < lastBit; line += next)
            {
                int p = line;
                for (int t=0; t<span && i<lastBit; t++,p+=step)
                {
                    for (int ch = rgb ? 2 : 3; ch >= (rgb ? 0 : 3) && i < lastBit; ch--)
                    {
                        a[i >> 3] |= (byte)((pixels[p+ch] & 1) << (7-(i&7)));
                        i++;
                    }
                }
            }
            return a;
        }

        internal static bool HasMarker(Png img, bool rgb)
        {
            if (!rgb && img.MinAlpha==255) return false;
            int capacity=img.Width*img.Height*(rgb ? 3 : 1)/8;
            if (capacity<15) return false;
            string prefix=rgb ? "stealth_rgb" : "stealth_png";
            for (int order=0; order<8; order++)
            {
                var h=Header(img,rgb,order,Math.Min(22,capacity));
                var marker=Encoding.ASCII.GetString(h,0,15);
                if (marker==prefix+"comp" || marker==prefix+"info") return true;
                // Some tools erase the marker but leave a bit length and gzip signature.
                if (h.Length==22 && h[19]==31 && h[20]==139 && h[21]==8)
                {
                    uint bits=Png.Big(h,15);
                    if ((bits&7)==0 && bits>=144 && bits/8<=capacity-19) return true;
                }
            }
            return false;
        }

        // Set the low bit from the other bits only. This removes the payload and any
        // trailing recovery data, keeps 0 and 255 exact and changes a value by at most 1.
        static byte Normalize(byte value)
        {
            return (byte)((value & 254) | (value >> 7));
        }

        internal static void Clear(Png image, bool alpha, bool rgb)
        {
            var a = image.Pixels;
            bool normalizeAlpha = image.MinAlpha >= 254 || alpha;
            if (!normalizeAlpha && !rgb) return;
            for (int i=0; i<a.Length; i+=4)
            {
                if (normalizeAlpha) a[i+3] = Normalize(a[i+3]);
                if (rgb)
                {
                    a[i] = Normalize(a[i]);
                    a[i+1] = Normalize(a[i+1]);
                    a[i+2] = Normalize(a[i+2]);
                }
            }
            if (normalizeAlpha) image.MinAlpha = Normalize((byte)image.MinAlpha);
        }
    }
}

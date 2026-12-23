using System;
using System.Collections.Generic;
using System.Text;
using System.IO;

namespace NaiClear
{
    // Track only the locations and lengths of known packets. Never read their contents.
    internal sealed class Stealth
    {
        sealed class Range
        {
            public int Order, Bits;
            public bool RGB;
        }
        readonly List<Range> packets=new List<Range>();
        public bool Alpha, RGB;
        public string Reason;

        static int Offset(Png image,int order,bool rgb,int bit)
        {
            int n=rgb ? bit/3 : bit;
            int x=order<4 ? n/image.Height : n%image.Width;
            int y=order<4 ? n%image.Height : n/image.Width;
            if ((order&1)!=0) x=image.Width-1-x;
            if ((order&2)!=0) y=image.Height-1-y;
            return (y*image.Width+x)*4+(rgb ? 2-bit%3 : 3);
        }

        static uint Length(Png image,byte[] bytes,int order,bool rgb,int start)
        {
            uint length=0;
            for (int i=start;i<start+32;i++) length=(length<<1)|(uint)(bytes[Offset(image,order,rgb,i)]&1);
            return length;
        }

        static int IncludeRecovery(Png image,byte[] bytes,int order,int bits,int capacity)
        {
            if (image.MinAlpha<254 || bits+32>capacity) return bits;
            uint len=Length(image,bytes,order,false,bits);
            if (len==0 || (len&7)!=0 || len>capacity-bits-32) return bits;
            int end=bits+32+(int)len;
            for (int i=end;i<capacity;i++) if (bytes[Offset(image,order,false,i)]!=255) return bits;
            return end;
        }

        void Scan(Png img,byte[] bytes,bool rgb)
        {
            int capacity=img.Width*img.Height*(rgb ? 3 : 1);
            if (capacity<120 || (!rgb && bytes==img.Pixels && img.MinAlpha==255)) return;
            string prefix=rgb ? "stealth_rgb" : "stealth_png";
            for (int order=0;order<8;order++)
            {
                var head=new byte[15];
                for (int i=0;i<120;i++)
                    head[i>>3]|=(byte)((bytes[Offset(img,order,rgb,i)]&1)<<(7-(i&7)));
                string marker=Encoding.ASCII.GetString(head);
                bool compressed=marker==prefix+"comp";
                uint len=capacity>=152 ? Length(img,bytes,order,rgb,120) : 0;
                bool valid=len>0 && (len&7)==0 && len<=capacity-152;
                if (!compressed && marker!=prefix+"info")
                {
                    if (!valid || len<144 || (Length(img,bytes,order,rgb,152)>>8)!=0x1f8b08) continue;
                    compressed=true;
                }
                if (rgb) RGB=true; else Alpha=true;
                if (!valid)
                {
                    Reason="隐写长度异常，无法确定范围，已跳过以保护原图";
                    continue;
                }
                if (img.Depth!=8 || (rgb ? img.Color!=6 && (img.Color!=2 || img.ColorKey) : img.Color!=6 && img.Color!=4))
                {
                    Reason="此格式无法在保留原始位深和透明度的同时清除隐写，已跳过";
                    continue;
                }
                int bits=152+(int)len;
                if (!rgb && compressed) bits=IncludeRecovery(img,bytes,order,bits,capacity);
                packets.Add(new Range{Order=order,RGB=rgb,Bits=bits});
            }
        }

        public static Stealth Detect(Png img)
        {
            var info=new Stealth();
            info.Scan(img,img.Pixels,false);
            info.Scan(img,img.Pixels,true);
            if (img.LowBytes!=null)
            {
                info.Scan(img,img.LowBytes,false);
                info.Scan(img,img.LowBytes,true);
            }
            return info;
        }

        public void Clear(Png image,bool exact)
        {
            if (exact && (Alpha || RGB)) throw new InvalidDataException("像素完全不变模式已跳过含隐写的图片");
            if (Reason!=null) throw new InvalidDataException(Reason);
            foreach (var range in packets)
            for (int i=0;i<range.Bits;i++)
            {
                int index=Offset(image,range.Order,range.RGB,i);
                byte value=image.Pixels[index];
                image.Pixels[index]=(byte)((value&254)|(value>>7));
            }
        }
    }
}

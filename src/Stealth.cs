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

        static int Pixel(Png image,int order,int n)
        {
            int x=order<4 ? n/image.Height : n%image.Width;
            int y=order<4 ? n%image.Height : n/image.Width;
            if ((order&1)!=0) x=image.Width-1-x;
            if ((order&2)!=0) y=image.Height-1-y;
            return y*image.Width+x;
        }

        static int Offset(Png image,int order,bool rgb,int bit)
        {
            int n=rgb ? bit/3 : bit;
            int pos=image.Edges ? order*Png.PrefixPixels+n : Pixel(image,order,n);
            return pos*4+(rgb ? 2-bit%3 : 3);
        }

        static int PacketPosition(Png image,int order,int pixel)
        {
            int x=pixel%image.Width,y=pixel/image.Width;
            if ((order&1)!=0) x=image.Width-1-x;
            if ((order&2)!=0) y=image.Height-1-y;
            return order<4 ? x*image.Height+y : y*image.Width+x;
        }

        static uint ReadBits(Png image,byte[] bytes,int order,bool rgb,int start,int count=32)
        {
            uint length=0;
            for (int i=start;i<start+count;i++) length=(length<<1)|(uint)(bytes[Offset(image,order,rgb,i)]&1);
            return length;
        }

        static int IncludeRecovery(Png image,byte[] bytes,int order,int bits,int capacity)
        {
            if (bits+32>capacity) return bits;
            uint len=0;
            if (image.Edges)
            {
                if (image.AlphaMask==null) return bits;
                for (int i=bits;i<bits+32;i++)
                {
                    int p=Pixel(image,order,i);
                    len=(len<<1)|(uint)(1-((image.AlphaMask[p>>3]>>(p&7))&1));
                }
            }
            else len=ReadBits(image,bytes,order,false,bits);
            if (len==0 || (len&7)!=0 || len>capacity-bits-32) return bits;
            int end=bits+32+(int)len;
            if (image.Edges)
            {
                // The mask has one bit per pixel. Check its nonzero bytes in
                // row order even for a packet written vertically or mirrored.
                for (int j=0;j<(capacity+7)/8;j++)
                for (int mask=image.AlphaMask[j],p=j*8;mask!=0;mask>>=1,p++)
                {
                    if ((mask&1)==0) continue;
                    if (PacketPosition(image,order,p)>=end) return bits;
                }
                return end;
            }
            // Traverse contiguous memory regardless of the embedding order.
            for (int p=0;p<capacity;p++)
            {
                byte a=bytes[p*4+3];
                if (a==255) continue;
                if (a<254 || PacketPosition(image,order,p)>=end) return bits;
            }
            return end;
        }

        void Scan(Png img,byte[] bytes,bool rgb)
        {
            int capacity=img.Width*img.Height*(rgb ? 3 : 1);
            if (capacity<120 || (!rgb && bytes==img.Pixels && !img.CheckAlpha)) return;
            string prefix=rgb ? "stealth_rgb" : "stealth_png";
            for (int order=0;order<8;order++)
            {
                var head=new byte[15];
                for (int i=0;i<120;i++)
                    head[i>>3]|=(byte)((bytes[Offset(img,order,rgb,i)]&1)<<(7-(i&7)));
                string marker=Encoding.ASCII.GetString(head);
                bool compressed=marker==prefix+"comp";
                uint len=capacity>=152 ? ReadBits(img,bytes,order,rgb,120) : 0;
                bool valid=len>0 && (len&7)==0 && len<=capacity-152;
                if (!compressed && marker!=prefix+"info")
                {
                    if (!valid || len<144 || ReadBits(img,bytes,order,rgb,152,24)!=0x1f8b08) continue;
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

        // Intersect a prefix in any of the eight scan orders with the current
        // row. RGB packets may finish part way through their last pixel.
        public void ClearRows(Png image,byte[] data,int offset,int first,int count)
        {
            int w=image.Width,h=image.Height;
            foreach (var r in packets)
            {
                int channels=r.RGB ? 3 : 1;
                bool column=r.Order<4,reverse=(r.Order&1)!=0;
                int step=column ? h : 1;
                for (int y=first;y<first+count;y++)
                {
                    int row=(r.Order&2)!=0 ? h-1-y : y;
                    int bits=r.Bits-(column ? row : row*w)*channels;
                    if (bits<=0) continue;
                    int pixels=Math.Min(w,(bits-1)/(step*channels)+1);
                    int p=offset+((y-first)*w+(reverse ? w-1 : 0))*4;
                    for (int x=0;x<pixels;x++,p+=reverse ? -4 : 4,bits-=step*channels)
                    for (int c=0;c<channels && c<bits;c++)
                    {
                        int index=p+(r.RGB ? 2-c : 3);
                        byte value=data[index];
                        data[index]=(byte)((value&254)|(value>>7));
                    }
                }
            }
        }

        public void Clear(Png image,bool exact)
        {
            if (exact && (Alpha || RGB)) throw new InvalidDataException("像素完全不变模式已跳过含隐写的图片");
            if (Reason!=null) throw new InvalidDataException(Reason);
            if (!image.Edges) ClearRows(image,image.Pixels,0,0,image.Height);
        }
    }
}

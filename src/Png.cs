using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Collections.Generic;
using System.IO.Compression;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace NaiClear
{
    internal sealed class Png
    {
        public int Width, Height, Depth, Color;
        public byte[] Pixels, LowBytes;
        public int MinAlpha=255;
        public bool HasExtra, HasProperties, ColorKey;
        bool interlaced;
        byte[] file;
        readonly List<ArraySegment<byte>> kept = new List<ArraySegment<byte>>();
        static readonly byte[] Signature = {137,80,78,71,13,10,26,10};
        static readonly uint[] CrcTable = CrcInit();

        static uint[] CrcInit()
        {
            var table = new uint[256];
            for (uint i=0; i<table.Length; i++)
            {
                uint c=i;
                for (int j=0; j<8; j++) c=(c&1)==0 ? c>>1 : 0xedb88320 ^ (c>>1);
                table[i]=c;
            }
            return table;
        }

        internal static uint Big(byte[] a,int p)
        {
            return ((uint)a[p]<<24) | ((uint)a[p+1]<<16) | ((uint)a[p+2]<<8) | a[p+3];
        }

        static void Put(byte[] a,int i,uint value)
        {
            for (int k=3;k>=0;k--,value>>=8) a[i+k]=(byte)value;
        }

        static uint Crc(byte[] a,int from,int end)
        {
            uint c=uint.MaxValue;
            for (int i=from;i<end;i++) c=CrcTable[(c^a[i])&255] ^ (c>>8);
            return ~c;
        }

        static byte[] Chunk(string kind,byte[] body)
        {
            var chunk=new byte[body.Length+12];
            Put(chunk,0,(uint)body.Length);
            Encoding.ASCII.GetBytes(kind,0,4,chunk,4);
            Buffer.BlockCopy(body,0,chunk,8,body.Length);
            Put(chunk,chunk.Length-4,Crc(chunk,4,chunk.Length-4));
            return chunk;
        }

        // Keep exact chunk bytes, including profiles and physical units. Do not pass
        // ancillary data to WIC, which could change the samples or infer a new DPI.
        void Parse(MemoryStream raster)
        {
            byte[] a=file;
            if (a.Length<45 || !Signature.SequenceEqual(a.Take(8))) throw new InvalidDataException("不是有效的 PNG");
            raster.Write(Signature,0,8);
            bool idat=false, phys=false, endData=false;
            int chunks=0, firstData=0;
            byte[] density=null;
            for (int i=8;i<=a.Length-12;)
            {
                if (++chunks>100000) throw new InvalidDataException("PNG 数据块过多");
                uint size=Big(a,i);
                if (size>a.Length-i-12) throw new InvalidDataException("PNG 数据不完整");
                int end=i+8+(int)size, length=end+4-i;
                string type=Encoding.ASCII.GetString(a,i+4,4);
                if (i==8 && type!="IHDR") throw new InvalidDataException("缺少 PNG 文件头");
                if (Crc(a,i+4,end)!=Big(a,end)) throw new InvalidDataException("PNG 校验失败，文件可能损坏");
                if (idat && type!="IDAT") endData=true;
                bool pixels=true, keep=true;
                switch (type)
                {
                    case "IHDR":
                        if (i!=8 || size!=13) throw new InvalidDataException("PNG 文件头异常");
                        Width=(int)Big(a,i+8);
                        Height=(int)Big(a,i+12);
                        if (Width<1 || Height<1 || (long)Width*Height>40000000)
                            throw new InvalidDataException("尺寸超出范围，最多支持 4000 万像素");
                        Depth=a[i+16]; Color=a[i+17]; interlaced=a[i+20]==1;
                        if (a[i+18]!=0 || a[i+19]!=0 || a[i+20]>1) throw new InvalidDataException("PNG 编码格式异常");
                        break;
                    case "IDAT":
                        if (endData) throw new InvalidDataException("PNG 数据块不连续");
                        if (!idat) firstData=kept.Count;
                        idat=true;
                        break;
                    case "IEND":
                        if (!idat || size!=0) throw new InvalidDataException("PNG 数据不完整");
                        break;
                    case "PLTE": break;
                    case "tRNS": ColorKey=true; break;
                    case "acTL": case "fcTL": case "fdAT":
                        throw new InvalidDataException("不支持 APNG 动画");
                    case "pHYs": case "gAMA": case "cHRM": case "iCCP": case "sRGB":
                    case "sBIT": case "bKGD": case "cICP": case "mDCV": case "cLLI":
                    case "sTER": case "pCAL": case "sCAL": case "oFFs": case "hIST":
                        if (type=="pHYs") phys=true;
                        HasProperties=true;
                        pixels=false;
                        break;
                    default:
                        if ((a[i+4]&32)==0) throw new InvalidDataException("无法识别的关键数据块");
                        if (type=="eXIf" && !phys && density==null)
                            density=Resolution.ExifDensity(a,i+8,(int)size);
                        HasExtra=true;
                        keep=pixels=false;
                        break;
                }
                if (pixels) raster.Write(a,i,length);
                if (keep) kept.Add(new ArraySegment<byte>(a,i,length));
                i=end+4;
                if (type=="IEND")
                {
                    if (i!=a.Length) HasExtra=true;
                    if (!phys && density!=null)
                        kept.Insert(firstData,new ArraySegment<byte>(Chunk("pHYs",density)));
                    return;
                }
            }
            throw new InvalidDataException("PNG 缺少结束标记");
        }

        public static Png Load(string path,bool verify=false)
        {
            var img=new Png();
            using (var stream=File.OpenRead(path))
            {
                if (stream.Length>256*1024*1024) throw new InvalidDataException("文件过大，最大 256 MB");
                using (var br=new BinaryReader(stream)) img.file=br.ReadBytes((int)stream.Length);
            }
            using (var raster=new MemoryStream(img.file.Length))
            {
                img.Parse(raster);
                if (verify && img.HasExtra) throw new InvalidDataException("复查发现额外数据");
                raster.Position=0;
                BitmapSource frame=new PngBitmapDecoder(raster,BitmapCreateOptions.IgnoreColorProfile |
                    BitmapCreateOptions.PreservePixelFormat,BitmapCacheOption.OnLoad).Frames[0];
                if (frame.PixelWidth!=img.Width || frame.PixelHeight!=img.Height) throw new InvalidDataException("尺寸不符");
                img.ReadPixels(frame);
            }
            return img;
        }

        void ReadPixels(BitmapSource frame)
        {
            Pixels=new byte[Width*Height*4];
            if (Depth==16)
            {
                // Separate both byte planes for signature checks only. Unmarked files
                // retain their original compressed data, including all 16 bits.
                LowBytes=new byte[Pixels.Length];
                if (frame.Format!=PixelFormats.Rgba64) frame=new FormatConvertedBitmap(frame,PixelFormats.Rgba64,null,0);
                int lines=Math.Min(Height,Math.Max(1,1048576/(Width*8)));
                var buffer=new byte[Width*lines*8];
                for (int y=0;y<Height;y+=lines)
                {
                    int n=Math.Min(lines,Height-y);
                    frame.CopyPixels(new System.Windows.Int32Rect(0,y,Width,n),buffer,Width*8,0);
                    for (int j=0;j<n*Width*4;j++)
                    {
                        int pos=(y*Width*4)+j;
                        int sample=(j&3)==3 ? j : (j&~3)+2-(j&3);
                        Pixels[pos]=buffer[sample*2+1];
                        LowBytes[pos]=buffer[sample*2];
                    }
                }
            }
            else
            {
                if (frame.Format!=PixelFormats.Bgra32) frame=new FormatConvertedBitmap(frame,PixelFormats.Bgra32,null,0);
                frame.CopyPixels(Pixels,Width*4,0);
            }
            for (int i=3;i<Pixels.Length;i+=4) if (Pixels[i]<MinAlpha) MinAlpha=Pixels[i];
        }

        static bool IsData(ArraySegment<byte> block)
        {
            return Big(block.Array,block.Offset+4)==0x49444154; // IDAT
        }

        public void CompareStructure(Png copy,bool modified)
        {
            // This checks original IHDR, PLTE, tRNS, all display chunks, order, and
            // (when no steganography was present) every original IDAT byte.
            var actual=copy.kept.Where(b=>!modified || !IsData(b)).ToArray();
            int j=0;
            foreach (var b in kept)
            {
                if (modified && IsData(b)) continue;
                if (j>=actual.Length || actual[j].Count!=b.Count) throw new InvalidDataException("PNG 结构复查失败");
                var other=actual[j++];
                for (int k=0;k<b.Count;k++) if (b.Array[b.Offset+k]!=other.Array[other.Offset+k])
                    throw new InvalidDataException("图片属性复查失败");
            }
            if (j!=actual.Length) throw new InvalidDataException("图片属性数量不符");
        }

        public byte[] Encode(bool modified)
        {
            using (var output=new MemoryStream(file.Length))
            {
                output.Write(Signature,0,8);
                bool replaced=false;
                foreach (var block in kept)
                {
                    if (modified && IsData(block))
                    {
                        if (replaced) continue;
                        byte[] data=Chunk("IDAT",CompressPixels());
                        output.Write(data,0,data.Length);
                        replaced=true;
                    }
                    else output.Write(block.Array,block.Offset,block.Count);
                }
                return output.ToArray();
            }
        }

        static readonly int[,] Adam7 = { {0,0,8,8},{4,0,8,8},{0,4,4,8},{2,0,4,4},{0,2,2,4},{1,0,2,2},{0,1,1,2} };
        static readonly int[,] Single = { {0,0,1,1} };
        static int Paeth(int l,int u,int c)
        {
            int dl=Math.Abs(u-c), du=Math.Abs(l-c), dc=Math.Abs(l+u-2*c);
            return dl<=du && dl<=dc ? l : du<=dc ? u : c;
        }

        // WIC may drop alpha or change PNG color type when encoding. Rebuild only
        // the IDAT stream for a supported marked layout, retaining original IHDR.
        byte[] CompressPixels()
        {
            int[] offsets=Color==6 ? new[]{2,1,0,3} : Color==2 ? new[]{2,1,0} : new[]{2,3};
            var passes=interlaced ? Adam7 : Single;
            using (var output=new MemoryStream())
            {
                output.WriteByte(0x78); output.WriteByte(0x9c);
                uint a=1,b=0;
                using (var z=new DeflateStream(output,CompressionMode.Compress,true))
                {
                    for (int s=0;s<passes.GetLength(0);s++)
                    {
                        int x0=passes[s,0],y0=passes[s,1],dx=passes[s,2],dy=passes[s,3];
                        if (x0>=Width || y0>=Height) continue;
                        var line=new byte[1+((Width-x0+dx-1)/dx)*offsets.Length];
                        for (int y=y0;y<Height;y+=dy)
                        {
                            int j=0;
                            line[j++]=(byte)(y==y0 ? 1 : 4);
                            for (int x=x0;x<Width;x+=dx)
                            foreach (int ch in offsets)
                            {
                                int i=(y*Width+x)*4+ch;
                                int left=x==x0 ? 0 : Pixels[i-4*dx];
                                int up=i-4*Width*dy;
                                int prediction=y==y0 ? left : Paeth(left,Pixels[up],x==x0 ? 0 : Pixels[up-4*dx]);
                                line[j++]=unchecked((byte)(Pixels[i]-prediction));
                            }
                            for (int k=0;k<line.Length;k++)
                            {
                                a+=line[k]; if (a>=65521) a-=65521;
                                b+=a; if (b>=65521) b-=65521;
                            }
                            z.Write(line,0,line.Length);
                        }
                    }
                }
                var checksum=new byte[4];
                Put(checksum,0,(b<<16)|a);
                output.Write(checksum,0,4);
                return output.ToArray();
            }
        }
    }
}

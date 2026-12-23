using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Collections.Generic;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace NaiClear
{
    internal sealed class Png
    {
        public int Width, Height, Depth, Color;
        public byte[] Pixels, LowBytes, AlphaMask;
        public bool CheckAlpha;
        public bool HasExtra, HasProperties, ColorKey;
        public const int PrefixPixels=176; // tag, length, and 3 gzip header bytes
        public bool Edges;
        public Png Miniature;
        bool interlaced;
        Buffers buffers;
        public Stealth Markers;
        public Scan Snapshot;
        // A saved scan has no references to the image, its pixels or its file.
        // Never trust a name, timestamp or PNG CRC as an identity check.
        internal sealed class Scan
        {
            internal byte[] Digest;
            internal Stealth Markers;
        }
        // Keep only a typical working set for the current batch. An occasional
        // unusually large image must not raise the pool size for every file.
        internal sealed class Buffers
        {
            internal static readonly int Limit=Engine.LowMemory ? 3*1024*1024 : 8*1024*1024;
            internal byte[] File, Pixels, LowBytes, Strip, SourceStrip, Alpha;
            internal LiteralDeflate Encoder;
            internal readonly byte[] Block=new byte[65536+12];
            internal static byte[] Get(ref byte[] pool,int size)
            {
                if (size>Limit) return new byte[size];
                // Avoid a new large-object allocation for every slightly
                // bigger PNG in a folder of similar illustrations.
                if (pool==null || pool.Length<size)
                {
                    int unit=size>=1048576 ? 1048576 : 65536;
                    pool=new byte[(size+unit-1)&-unit];
                }
                return pool;
            }
        }
        readonly List<ArraySegment<byte>> kept = new List<ArraySegment<byte>>();
        static readonly byte[] Signature = {137,80,78,71,13,10,26,10};
        static readonly uint[] CrcTable = CrcInit();

        static uint[] CrcInit()
        {
            var table = new uint[2048];
            for (uint i=0;i<256;i++)
            {
                uint c=i;
                for (int k=0;k<8;k++)
                {
                    for (int j=0; j<8; j++) c=(c&1)==0 ? c>>1 : 0xedb88320 ^ (c>>1);
                    table[k*256+i]=c;
                }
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
            var t=CrcTable;
            uint c=uint.MaxValue;
            int i=from;
            for (;i<=end-8;i+=8)
            {
                c=t[1792+((c^a[i])&255)] ^ t[1536+(((c>>8)^a[i+1])&255)] ^
                  t[1280+(((c>>16)^a[i+2])&255)] ^ t[1024+((c>>24)^a[i+3])] ^
                  t[768+a[i+4]] ^ t[512+a[i+5]] ^ t[256+a[i+6]] ^ t[a[i+7]];
            }
            for (;i<end;i++) c=t[(c^a[i])&255] ^ (c>>8);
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
        void Parse(byte[] a,int fileSize,RasterStream raster)
        {
            if (fileSize<45 || !Signature.SequenceEqual(a.Take(8))) throw new InvalidDataException("不是有效的 PNG");
            raster.Include(0,8);
            bool idat=false, phys=false, endData=false;
            int chunks=0, firstData=0;
            byte[] density=null;
            for (int i=8;i<=fileSize-12;)
            {
                if (++chunks>100000) throw new InvalidDataException("PNG 数据块过多");
                uint size=Big(a,i);
                if (size>fileSize-i-12) throw new InvalidDataException("PNG 数据不完整");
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
                if (pixels) raster.Include(i,length);
                if (keep) kept.Add(new ArraySegment<byte>(a,i,length));
                i=end+4;
                if (type=="IEND")
                {
                    if (i!=fileSize) HasExtra=true;
                    if (!phys && density!=null)
                        kept.Insert(firstData,new ArraySegment<byte>(Chunk("pHYs",density)));
                    return;
                }
            }
            throw new InvalidDataException("PNG 缺少结束标记");
        }

        static void ReadExactly(Stream stream,byte[] bytes,int offset,int count)
        {
            while (count>0)
            {
                int n=stream.Read(bytes,offset,count);
                if (n<=0) throw new InvalidDataException("PNG 数据不完整");
                offset+=n;
                count-=n;
            }
        }

        // A seekable view for WIC. The common case is two contiguous ranges
        // (header and pixels). Even with a large profile, no second file-sized
        // byte array is allocated. Drop the backing buffer on preview disposal.
        sealed class RasterStream : Stream
        {
            byte[] bytes;
            readonly List<ArraySegment<byte>> parts=new List<ArraySegment<byte>>();
            int size,position,index,start;

            public RasterStream(byte[] file) { bytes=file; }
            internal byte[] Digest()
            {
                using (var hash=new SHA256Cng())
                    return hash.ComputeHash(bytes,0,FileLength);
            }
            internal int FileLength;
            public void Include(int offset,int length)
            {
                size+=length;
                if (parts.Count!=0)
                {
                    int i=parts.Count-1;
                    var last=parts[i];
                    if (last.Offset+last.Count==offset)
                    {
                        parts[i]=new ArraySegment<byte>(bytes,last.Offset,last.Count+length);
                        return;
                    }
                }
                parts.Add(new ArraySegment<byte>(bytes,offset,length));
            }
            public override int Read(byte[] data,int offset,int count)
            {
                int from=position;
                if (position<start) { start=0; index=0; }
                while (count>0 && position<size)
                {
                    var part=parts[index];
                    if (position>=start+part.Count) { start+=part.Count; index++; continue; }
                    int n=Math.Min(count,start+part.Count-position);
                    Buffer.BlockCopy(bytes,part.Offset+position-start,data,offset,n);
                    position+=n;
                    offset+=n;
                    count-=n;
                }
                return position-from;
            }
            public override long Seek(long offset,SeekOrigin origin)
            {
                Position=checked(offset+(origin==SeekOrigin.Begin ? 0 : origin==SeekOrigin.Current ? position : size));
                return position;
            }
            public override long Position
            {
                get { return position; }
                set
                {
                    if (value<0 || value>Int32.MaxValue) throw new IOException("PNG 读取位置异常");
                    position=(int)value;
                }
            }
            protected override void Dispose(bool disposing)
            {
                bytes=null;
                parts.Clear();
                base.Dispose(disposing);
            }
            public override long Length { get { return size; } }
            public override bool CanRead { get { return bytes!=null; } }
            public override bool CanSeek { get { return bytes!=null; } }
            public override bool CanWrite { get { return false; } }
            public override void Flush() { }
            public override void SetLength(long length) { throw new NotSupportedException(); }
            public override void Write(byte[] data,int offset,int count) { throw new NotSupportedException(); }
        }

        RasterStream OpenRaster(string path)
        {
            byte[] file;
            int length;
            using (var stream=File.OpenRead(path))
            {
                if (stream.Length>256*1024*1024) throw new InvalidDataException("文件过大，最大 256 MB");
                length=(int)stream.Length;
                file=Buffers.Get(ref buffers.File,length);
                ReadExactly(stream,file,0,length);
            }
            var raster=new RasterStream(file){FileLength=length};
            Parse(file,length,raster);
            return raster;
        }

        public static Png Load(string path,Buffers buffers,bool remember,bool preview,Scan prior)
        {
            var img=new Png{buffers=buffers};
            using (var raster=img.OpenRaster(path))
            {
                int bytes=img.Width*img.Height*(img.Depth==16 ? 8 : 4);
                // Import only needs the packet starts and a thumbnail.
                // During save use a full raster for small marked images to
                // keep the fast path and avoid a second decode to verify.
                bool strips=img.Width>=PrefixPixels && img.Height>=PrefixPixels && !img.interlaced;
                bool large=strips && bytes>Buffers.Limit;
                img.Edges=large || (remember && strips && bytes>1048576);
                if (prior!=null && prior.Digest.SequenceEqual(raster.Digest()))
                {
                    img.Markers=prior.Markers;
                    img.Snapshot=prior;
                    return img;
                }
                if (img.Edges) img.ReadEdges(img.Frame(raster),preview,null);
                else img.ReadPixels(img.Frame(raster));
                img.Markers=Stealth.Detect(img);
                img.AlphaMask=null;
                // Small marked images need the raster again for editing anyway.
                if (remember && (large || !(img.Markers.Alpha || img.Markers.RGB)))
                    img.Snapshot=new Scan{Digest=raster.Digest(),Markers=img.Markers};
            }
            return img;
        }

        void CopyEdge(byte[] src,int pos,int order,int i)
        {
            int dest=(order*PrefixPixels+i)*4;
            if (Depth==16)
            {
                for (int c=0;c<4;c++)
                {
                    int sample=pos+2*(c==3 ? 3 : 2-c);
                    Pixels[dest+c]=src[sample+1];
                    LowBytes[dest+c]=src[sample];
                }
            }
            else Buffer.BlockCopy(src,pos,Pixels,dest,4);
        }

        // Decode the entire source for validation but keep only the eight
        // starting sequences and a small optional thumbnail. In particular a
        // 16-bit input never needs two full-size byte planes on this path.
        void ReadEdges(BitmapSource frame,bool preview,BitmapSource original)
        {
            Edges=true;
            bool mask=original==null && Depth==8 && (Color==6 || Color==4);
            CheckAlpha=!mask;
            Pixels=new byte[PrefixPixels*8*4];
            if (Depth==16) LowBytes=new byte[Pixels.Length];
            var format=Depth==16 ? PixelFormats.Rgba64 : PixelFormats.Bgra32;
            if (frame.Format!=format) frame=new FormatConvertedBitmap(frame,format,null,0);
            int step=Depth==16 ? 8 : 4,stride=Width*step;
            int rows=Math.Min(Height,Math.Max(1,262144/stride));
            byte[] lines=Buffers.Get(ref buffers.Strip,rows*stride);
            byte[] expected=original==null ? null : Buffers.Get(ref buffers.SourceStrip,rows*stride);
            if (preview)
            {
                double scale=144.0/Math.Max(Width,Height);
                Miniature=new Png{Width=Math.Max(1,(int)(Width*scale)),Height=Math.Max(1,(int)(Height*scale))};
                Miniature.Pixels=new byte[Miniature.Width*Miniature.Height*4];
            }
            int ty=0;
            for (int y0=0;y0<Height;y0+=rows)
            {
                int n=Math.Min(Height-y0,rows);
                frame.CopyPixels(new System.Windows.Int32Rect(0,y0,Width,n),lines,stride,0);
                if (original!=null)
                {
                    original.CopyPixels(new System.Windows.Int32Rect(0,y0,Width,n),expected,stride,0);
                    Markers.ClearRows(this,expected,0,y0,n);
                    for (int i=0;i<n*stride;i++)
                        if (lines[i]!=expected[i]) throw new InvalidDataException("像素复查未通过");
                }
                // Only opaque/near-opaque images can contain the optional
                // recovery block. Its length field can be anywhere in the file.
                if (mask)
                for (int i=3;i<n*stride;i+=4)
                {
                    if (lines[i]==255) continue;
                    CheckAlpha=true;
                    if (lines[i]<254) { mask=false; AlphaMask=null; break; }
                    if (AlphaMask==null)
                    {
                        int length=(Width*Height+7)/8;
                        AlphaMask=Buffers.Get(ref buffers.Alpha,length);
                        Array.Clear(AlphaMask,0,length);
                    }
                    int p=y0*Width+(i>>2);
                    AlphaMask[p>>3]|=(byte)(1<<(p&7));
                }
                for (int row=0;row<n;row++)
                {
                    int y=y0+row,bottom=Height-y-1,left=row*stride,right=left+stride-step;
                    if (y<PrefixPixels) { CopyEdge(lines,left,0,y); CopyEdge(lines,right,1,y); }
                    if (bottom<PrefixPixels) { CopyEdge(lines,left,2,bottom); CopyEdge(lines,right,3,bottom); }
                    if (y==0 || bottom==0)
                    for (int x=0;x<PrefixPixels;x++)
                    {
                        CopyEdge(lines,left+step*x,y==0 ? 4 : 6,x);
                        CopyEdge(lines,right-step*x,y==0 ? 5 : 7,x);
                    }
                    if (preview && ty<Miniature.Height && y==(2*ty+1)*Height/(2*Miniature.Height))
                    {
                        for (int x=0;x<Miniature.Width;x++)
                        {
                            int src=left+((2*x+1)*Width/(2*Miniature.Width))*step;
                            int dst=(ty*Miniature.Width+x)*4;
                            for (int c=0;c<4;c++)
                                Miniature.Pixels[dst+c]=lines[src+(step==4 ? c : 2*(c==3 ? 3 : 2-c)+1)];
                        }
                        ty++;
                    }
                }
            }
        }

        public static BitmapSource Preview(string path,int edge)
        {
            var img=new Png{buffers=new Buffers()};
            using (var raster=img.OpenRaster(path))
            {
                var preview=new BitmapImage();
                preview.BeginInit();
                preview.CreateOptions=BitmapCreateOptions.IgnoreColorProfile;
                preview.CacheOption=BitmapCacheOption.OnLoad;
                if (img.Width>=img.Height) preview.DecodePixelWidth=Math.Min(img.Width,edge);
                else preview.DecodePixelHeight=Math.Min(img.Height,edge);
                preview.StreamSource=raster;
                preview.EndInit();
                preview.Freeze();
                return preview;
            }
        }

        BitmapSource Frame(Stream stream)
        {
            BitmapSource frame=new PngBitmapDecoder(stream,BitmapCreateOptions.IgnoreColorProfile |
                BitmapCreateOptions.PreservePixelFormat,BitmapCacheOption.None).Frames[0];
            if (frame.PixelWidth!=Width || frame.PixelHeight!=Height) throw new InvalidDataException("尺寸不符");
            return frame;
        }

        void ReadPixels(BitmapSource frame)
        {
            int size=Width*Height*4;
            Pixels=Buffers.Get(ref buffers.Pixels,size);
            if (Depth==16)
            {
                // Separate both byte planes for signature checks only. Unmarked files
                // retain their original compressed data, including all 16 bits.
                LowBytes=Buffers.Get(ref buffers.LowBytes,size);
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
            // First test the signature. Only a plausible recovery field
            // requires validating the alpha of the entire frame.
            CheckAlpha=Color==4 || Color==6 || ColorKey;
        }

        static bool IsData(ArraySegment<byte> block)
        {
            return Big(block.Array,block.Offset+4)==0x49444154; // IDAT
        }

        // Reopen a view on the already validated bytes. The disk file can
        // change after loading without changing the bytes we encode or verify.
        RasterStream Original()
        {
            var source=new RasterStream(kept[0].Array);
            source.Include(0,8);
            foreach (var part in kept)
            {
                uint type=Big(part.Array,part.Offset+4);
                if (type==0x49484452 || type==0x504c5445 || type==0x74524e53 ||
                    type==0x49444154 || type==0x49454e44)
                    source.Include(part.Offset,part.Count);
            }
            return source;
        }

        BitmapSource Bgra(Stream stream)
        {
            var frame=Frame(stream);
            return frame.Format==PixelFormats.Bgra32 ? frame :
                new FormatConvertedBitmap(frame,PixelFormats.Bgra32,null,0);
        }

        // For unchanged images this byte comparison covers the complete raster,
        // including the IDAT boundaries and all colour/alpha information.
        void Match(Stream stream,byte[] expected,int offset,int count)
        {
            byte[] block=buffers.Block;
            while (count>0)
            {
                int n=Math.Min(count,block.Length);
                ReadExactly(stream,block,0,n);
                for (int i=0;i<n;i++) if (block[i]!=expected[offset+i]) throw new InvalidDataException("PNG 数据复查失败");
                offset+=n;
                count-=n;
            }
        }

        int writtenChunks;
        public void Verify(Stream stream,bool modified)
        {
            if (stream.Length>256*1024*1024) throw new InvalidDataException("清理结果超出大小限制");
            Match(stream,Signature,0,Signature.Length);
            int chunks=writtenChunks;
            foreach (var part in kept)
            {
                if (!modified || !IsData(part)) Match(stream,part.Array,part.Offset,part.Count);
                else while (chunks>0)
                {
                    var bytes=buffers.Block;
                    ReadExactly(stream,bytes,0,8);
                    uint size=Big(bytes,0);
                    if (size>65536 || Big(bytes,4)!=0x49444154) throw new InvalidDataException("PNG 结构复查失败");
                    int end=8+(int)size;
                    ReadExactly(stream,bytes,8,end-4);
                    if (Big(bytes,end)!=Crc(bytes,4,end)) throw new InvalidDataException("PNG 校验失败");
                    chunks--;
                }
            }
            if (stream.Position!=stream.Length || chunks!=0) throw new InvalidDataException("PNG 结构复查失败");
            if (!modified) return;

            // Compare decoded output in strips. No second full frame or encoded file.
            stream.Position=0;
            var frame=Bgra(stream);
            if (Edges)
            {
                using (var source=Original()) ReadEdges(frame,false,Bgra(source));
            }
            else
            {
                int stride=Width*4, rows=Math.Min(Height,Math.Max(1,262144/stride));
                byte[] samples=Buffers.Get(ref buffers.Strip,rows*stride);
                for (int y=0;y<Height;y+=rows)
                {
                    int n=Math.Min(Height-y,rows);
                    frame.CopyPixels(new System.Windows.Int32Rect(0,y,Width,n),samples,stride,0);
                    int pos=y*stride;
                    for (int i=0;i<n*stride;i++) if (samples[i]!=Pixels[pos+i]) throw new InvalidDataException("像素复查未通过");
                }
            }
            var remaining=Stealth.Detect(this);
            if (remaining.Alpha || remaining.RGB) throw new InvalidDataException("隐写复查未通过");
        }

        // Frame the compressed stream as bounded IDAT chunks. The temporary
        // output is verified in place before it is moved to its final name.
        sealed class IdatStream : Stream
        {
            readonly Stream output;
            readonly byte[] block;
            int used;
            public int Count;
            public IdatStream(Stream output,byte[] block)
            {
                this.output=output;
                this.block=block;
                Put(block,4,0x49444154);
            }
            public override void Write(byte[] src,int offset,int count)
            {
                while (count>0)
                {
                    int n=Math.Min(count,65536-used);
                    Buffer.BlockCopy(src,offset,block,used+8,n);
                    used+=n;
                    offset+=n;
                    count-=n;
                    if (used==65536) Flush();
                }
            }
            public override void Flush()
            {
                if (used==0) return;
                Put(block,0,(uint)used);
                Put(block,8+used,Crc(block,4,8+used));
                output.Write(block,0,12+used);
                used=0;
                Count++;
            }
            public override bool CanRead { get { return false; } }
            public override bool CanSeek { get { return false; } }
            public override bool CanWrite { get { return true; } }
            public override long Position { get { throw new NotSupportedException(); } set { throw new NotSupportedException(); } }
            public override long Length { get { throw new NotSupportedException(); } }
            public override void SetLength(long length) { throw new NotSupportedException(); }
            public override long Seek(long offset,SeekOrigin origin) { throw new NotSupportedException(); }
            public override int Read(byte[] data,int offset,int count) { throw new NotSupportedException(); }
        }

        public void Write(Stream output,bool modified)
        {
            output.Write(Signature,0,8);
            writtenChunks=0;
            foreach (var block in kept)
            {
                if (modified && IsData(block))
                {
                    if (writtenChunks!=0) continue;
                    var start=output.Position;
                    var stream=new IdatStream(output,buffers.Block);
                    int original=kept.Where(IsData).Sum(b=>b.Count-12);
                    int raw=Width*Height*(Color==6 ? 4 : Color==2 ? 3 : 2);
                    bool fast=raw>=65536 && original>=raw/5;
                    if (!CompressPixels(stream,fast ? original+original/10+2048 : 0))
                    {
                        output.Position=start;
                        output.SetLength(start);
                        stream=new IdatStream(output,buffers.Block);
                        CompressPixels(stream,0);
                    }
                    stream.Flush();
                    writtenChunks=stream.Count;
                }
                else output.Write(block.Array,block.Offset,block.Count);
            }
        }

        static readonly int[,] Adam7 = { {0,0,8,8},{4,0,8,8},{0,4,4,8},{2,0,4,4},{0,2,2,4},{1,0,2,2},{0,1,1,2} };
        static readonly int[,] Single = { {0,0,1,1} };
        static int Paeth(int l,int u,int c)
        {
            if (u==c) return l;
            if (l==c) return u;
            int dl=Math.Abs(u-c), du=Math.Abs(l-c), dc=Math.Abs(l+u-2*c);
            return dl<=du && dl<=dc ? l : du<=dc ? u : c;
        }

        static bool SameRow(byte[] pixels,int start,int stride)
        {
            for (int i=start;i<start+stride;i++)
                if (pixels[i]!=pixels[i-stride]) return false;
            return true;
        }

        // WIC may drop alpha or change PNG color type when encoding. Rebuild only
        // the IDAT stream for a supported marked layout, retaining original IHDR.
        bool CompressPixels(Stream output,int limit)
        {
            using (var source=Edges ? Original() : null)
                return CompressRows(output,limit,source==null ? null : Bgra(source));
        }

        bool CompressRows(Stream output,int limit,BitmapSource source)
        {
            int stride=Width*4, rows=Math.Min(Height,Math.Max(1,262144/stride));
            byte[] pixels=source==null ? Pixels : Buffers.Get(ref buffers.Strip,(rows+1)*stride);
            int[] offsets=Color==6 ? new[]{2,1,0,3} : Color==2 ? new[]{2,1,0} : new[]{2,3};
            var passes=interlaced ? Adam7 : Single;
            output.WriteByte(0x78); output.WriteByte(0x01);
            uint a=1,b=0;
            int leftPixels=Width*Height;
            if (limit!=0)
            {
                if (buffers.Encoder==null) buffers.Encoder=new LiteralDeflate();
                buffers.Encoder.Begin(limit,Width*Height*offsets.Length);
            }
            using (var z=limit==0 ? new DeflateStream(output,CompressionLevel.Fastest,true) : null)
            {
                for (int s=0;s<passes.GetLength(0);s++)
                {
                    int x0=passes[s,0],y0=passes[s,1],dx=passes[s,2],dy=passes[s,3];
                    if (x0>=Width || y0>=Height) continue;
                    int cols=(Width-x0+dx-1)/dx;
                    var line=new byte[1+cols*offsets.Length];
                    for (int y=y0;y<Height;y+=dy)
                    {
                        int start=y*stride;
                        if (source!=null)
                        {
                            // Preserve one predictor row across strip boundaries.
                            int local=y%rows;
                            if (local==0)
                            {
                                if (y!=0) Buffer.BlockCopy(pixels,rows*stride,pixels,0,stride);
                                int count=Math.Min(rows,Height-y);
                                source.CopyPixels(new System.Windows.Int32Rect(0,y,Width,count),pixels,stride,stride);
                                Markers.ClearRows(this,pixels,stride,y,count);
                            }
                            start=(local+1)*stride;
                        }
                        int j=0;
                        line[j++]=(byte)(y==y0 ? 1 : 4);
                        // When the row repeats, Paeth predicts every component
                        // exactly and the entire residual is zero.
                        if (!interlaced && y!=0 && SameRow(pixels,start,stride))
                            Array.Clear(line,1,line.Length-1);
                        else
                        {
                            for (int x=x0;x<Width;x+=dx)
                            foreach (int ch in offsets)
                            {
                                int i=start+x*4+ch;
                                int left=x==x0 ? 0 : pixels[i-4*dx];
                                int up=i-stride*dy;
                                int prediction=y==y0 ? left : Paeth(left,pixels[up],x==x0 ? 0 : pixels[up-4*dx]);
                                line[j++]=unchecked((byte)(pixels[i]-prediction));
                            }
                        }
                        for (int k=0;k<line.Length;)
                        {
                            int end=Math.Min(k+5552,line.Length);
                            while (k<end) { a+=line[k++]; b+=a; }
                            a%=65521;
                            b%=65521;
                        }
                        leftPixels-=cols;
                        if (limit==0) z.Write(line,0,line.Length);
                        else if (!buffers.Encoder.Write(output,line,leftPixels==0)) return false;
                    }
                }
            }
            var checksum=new byte[4];
            Put(checksum,0,(b<<16)|a);
            output.Write(checksum,0,4);
            return true;
        }
    }
}

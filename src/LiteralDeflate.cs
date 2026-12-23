using System;
using System.IO;

namespace NaiClear
{
    // Short DEFLATE blocks for filtered 8-bit illustrations. The only match
    // allowed is a full run of zero residuals, at distance one. The caller retries
    // with DeflateStream if these blocks would expand the image too much.
    internal sealed class LiteralDeflate
    {
        readonly byte[] block=new byte[65536], packed=new byte[65536];
        // Index 257 represents symbol 285 (length 258). Skip the unused
        // length codes 257..284 when constructing the canonical tree.
        const int Symbols=258, Root=2*Symbols-2;
        readonly int[] hist=new int[Symbols], weights=new int[Root+1], parent=new int[Root+1];
        readonly int[] lengths=new int[Root+1], leaves=new int[Symbols], keys=new int[Symbols], starts=new int[13];
        readonly uint[] words=new uint[Symbols];
        readonly int[] runs=new int[65536/258+1];
        int used, pos, bits, remaining, raw, budget;
        uint pending;

        static uint Reverse(int code,int count)
        {
            uint n=0;
            for (;count>0;count--,code>>=1) n=(n<<1)|(uint)(code&1);
            return n;
        }

        int Take(ref int head,ref int node,int next)
        {
            return head<Symbols && (node==next || weights[leaves[head]]<=weights[node]) ? leaves[head++] : node++;
        }

        int Codes()
        {
            for (int i=0;i<Symbols;i++) { leaves[i]=i; keys[i]=hist[i]; }
            Array.Sort(keys,leaves);
            // Merge two sorted queues. A small frequency floor keeps the
            // longest codes within twelve bits, including rare literals.
            for (int shift=0;;shift++)
            {
                for (int i=0;i<Symbols;i++) weights[i]=Math.Max(1,hist[i]>>shift);
                int head=0,node=Symbols;
                for (int next=Symbols;next<=Root;next++)
                {
                    int left=Take(ref head,ref node,next),right=Take(ref head,ref node,next);
                    weights[next]=weights[left]+weights[right];
                    parent[left]=parent[right]=next;
                }
                for (int i=Root-1;i>=0;i--) lengths[i]=lengths[parent[i]]+1;
                if (lengths[leaves[0]]<=12) break;
            }
            Array.Clear(starts,0,starts.Length);
            int size=0;
            for (int i=0;i<Symbols;i++)
            {
                starts[lengths[i]]++;
                size+=hist[i]*lengths[i];
            }
            for (int i=1,first=0;i<=12;i++)
            {
                int count=starts[i];
                starts[i]=first;
                first=(first+count)<<1;
            }
            for (int i=0;i<Symbols;i++) words[i]=Reverse(starts[lengths[i]]++,lengths[i]);
            return size;
        }

        void Put(uint value,int length)
        {
            pending|=value<<bits;
            bits+=length;
            while (bits>=8)
            {
                packed[pos++]=(byte)pending;
                pending>>=8;
                bits-=8;
            }
        }

        public void Begin(int limit,int size)
        {
            used=bits=0;
            pending=0;
            remaining=budget=limit;
            raw=size;
        }

        // Include the last row in the final block even for exact multiples
        // of 64 KiB. There are no empty extra blocks at chunk boundaries.
        public bool Write(Stream output,byte[] line,bool final)
        {
            int at=0;
            while (at<line.Length)
            {
                int n=Math.Min(line.Length-at,block.Length-used);
                Buffer.BlockCopy(line,at,block,used,n);
                used+=n;
                at+=n;
                if ((used==block.Length || final) && !Emit(output,final && at==line.Length)) return false;
            }
            return true;
        }

        bool Emit(Stream output,bool last)
        {
            pos=0;
            Array.Clear(hist,0,hist.Length);
            int zeros=0, count=0;
            for (int i=0;i<used;i++)
            {
                byte value=block[i];
                hist[value]++;
                zeros=value==0 ? zeros+1 : 0;
                if (zeros==259)
                {
                    runs[count++]=i-257;
                    hist[0]-=258;
                    zeros=1;
                }
            }
            runs[count]=used;
            hist[257]=count;
            hist[256]=1;
            int size=Codes()+count; // one zero distance bit per match
            int bytes=(size+1222+bits+7)/8;
            if (bytes>Math.Min(remaining,packed.Length)) return false;
            // Avoid encoding a whole image twice when the first block alone
            // strongly suggests that sliding-window matches will be needed.
            if (!last && remaining==budget && (long)bytes*raw*4>(long)budget*used*5) return false;
            Put(last ? 5u : 4u,3);
            Put(29,10); // HLIT=286, HDIST=1
            Put(15,4);
            Put(0,9); // no repeats, then 16 four-bit code lengths
            for (int i=0;i<16;i++) Put(4,3);
            for (int i=0;i<257;i++) Put(Reverse(lengths[i],4),4);
            for (int i=0;i<28;i++) Put(0,4);
            Put(Reverse(lengths[257],4),4);
            Put(8,4);
            int at=0;
            for (int run=0;run<=count;run++)
            {
                int stop=runs[run];
                while (at<stop)
                {
                    int value=block[at++];
                    pending|=words[value]<<bits;
                    bits+=lengths[value];
                    if (bits>=8)
                    {
                        packed[pos++]=(byte)pending;
                        pending>>=8;
                        bits-=8;
                        if (bits>=8)
                        {
                            packed[pos++]=(byte)pending;
                            pending>>=8;
                            bits-=8;
                        }
                    }
                }
                if (run<count) { Put(words[257],lengths[257]+1); at+=258; }
            }
            Put(words[256],lengths[256]);
            if (last && bits!=0) packed[pos++]=(byte)pending;
            output.Write(packed,0,pos);
            remaining-=pos;
            used=0;
            return true;
        }
    }
}

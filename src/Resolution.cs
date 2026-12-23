namespace NaiClear
{
    // Only read resolution fields in IFD0. Keep all TIFF offsets inside this eXIf chunk.
    internal static class Resolution
    {
        static int Short(byte[] bytes, int i, bool little)
        {
            return little ? bytes[i] | (bytes[i+1] << 8) : (bytes[i] << 8) | bytes[i+1];
        }

        static uint Long(byte[] bytes, int i, bool little)
        {
            uint a = (uint)Short(bytes,i,little), b = (uint)Short(bytes,i+2,little);
            return little ? a | (b << 16) : (a << 16) | b;
        }

        static uint PixelsPerMeter(byte[] bytes, int i, bool little, int unit)
        {
            // Exactly 5000/127 inches or 100 centimetres per metre. Round half up.
            ulong n = Long(bytes,i,little) * (unit == 2 ? 5000UL : 100UL);
            ulong d = Long(bytes,i+4,little) * (unit == 2 ? 127UL : 1UL);
            if (d == 0) return 0;
            ulong value = (2*n + d) / (2*d);
            return value > uint.MaxValue ? 0 : (uint)value;
        }

        public static byte[] ExifDensity(byte[] png, int start, int count)
        {
            if (png == null || start < 0 || count < 8 || start > png.Length - count) return null;
            if (png[start] == 'E' && png[start+1] == 'x' && png[start+2] == 'i' &&
                png[start+3] == 'f' && png[start+4] == 0 && png[start+5] == 0)
            {
                start += 6;
                count -= 6;
                if (count < 8) return null;
            }
            int order = Short(png,start,false);
            bool little = order == 0x4949;
            if ((!little && order != 0x4d4d) || Short(png,start+2,little) != 42) return null;
            uint first = Long(png,start+4,little);
            if (first < 8 || first > count-2) return null;
            int entries = Short(png,start+(int)first,little);
            int length = 2 + 12*entries + 4;
            if (entries < 3 || first > count-length) return null;
            int end = (int)first + length;
            int x = 0, y = 0, unit = 0;
            for (int i = start+(int)first+2; i < start+end-4; i += 12)
            {
                int tag = Short(png,i,little);
                if (tag != 0x11a && tag != 0x11b && tag != 0x128) continue;
                if (Long(png,i+4,little) != 1) return null;
                if (tag == 0x128)
                {
                    if (unit != 0 || Short(png,i+2,little) != 3) return null;
                    unit = Short(png,i+8,little);
                    if (unit != 2 && unit != 3) return null;
                }
                else
                {
                    if (Short(png,i+2,little) != 5 || (tag == 0x11a ? x : y) != 0) return null;
                    uint offset = Long(png,i+8,little);
                    if (offset < 8 || offset > count-8 || (offset < end && offset+8 > first)) return null;
                    if (tag == 0x11a) x = start+(int)offset;
                    else y = start+(int)offset;
                }
            }
            if (x == 0 || y == 0 || unit == 0) return null;
            uint horizontal = PixelsPerMeter(png,x,little,unit), vertical = PixelsPerMeter(png,y,little,unit);
            if (horizontal == 0 || vertical == 0) return null;
            var result = new byte[9];
            for (int i = 0; i < 4; i++)
            {
                result[3-i] = (byte)(horizontal >> (8*i));
                result[7-i] = (byte)(vertical >> (8*i));
            }
            result[8] = 1;
            return result;
        }
    }
}

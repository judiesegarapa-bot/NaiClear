using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
using System.Threading;
using System.Runtime.InteropServices;

namespace NaiClear
{
    internal sealed class Finding
    {
        public string Path, Error, Saved, SaveError;
        public int Width, Height, Depth, Color;
        public string Reason;
        public bool AlphaMarker, RgbMarker, Extra, Properties;
        internal Png.Scan Snapshot;
        public bool Hidden { get { return AlphaMarker || RgbMarker; } }
        public bool HasMetadata { get { return Hidden || Extra; } }
        public string Name { get { return System.IO.Path.GetFileName(Path); } }
        public string Label { get { return (Error??SaveError)!=null ? "处理失败" : Saved!=null ? "已清理并复查" : "待清理"; } }
    }

    internal static class Engine
    {
        public static List<string> Files(IEnumerable<string> paths)
        {
            var result = new List<string>();
            foreach (string item in paths)
            {
                string p = Path.GetFullPath(item);
                if (Directory.Exists(p))
                    result.AddRange(Directory.GetFiles(p,"*",SearchOption.TopDirectoryOnly)
                        .Where(x=>String.Equals(Path.GetExtension(x),".png",StringComparison.OrdinalIgnoreCase))
                        .OrderBy(x=>x, StringComparer.OrdinalIgnoreCase));
                else if (String.Equals(Path.GetExtension(p),".png",StringComparison.OrdinalIgnoreCase)) result.Add(p);
            }
            return result.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }

        static Finding Run(string path,string output,Action<Finding,Png> preview,bool exact,Png.Buffers buffers,Png.Scan prior)
        {
            var result = new Finding { Path=path };
            try
            {
                var image=Png.Load(path,buffers,output==null,preview!=null,prior);
                result.Snapshot=image.Snapshot;
                result.Width = image.Width;
                result.Height = image.Height;
                result.Depth=image.Depth;
                result.Color=image.Color;
                var markers=image.Markers;
                result.AlphaMarker=markers.Alpha;
                result.RgbMarker=markers.RGB;
                result.Reason=markers.Reason;
                result.Extra=image.HasExtra;
                result.Properties=image.HasProperties;
                if (preview!=null) preview(result,image);
                if (output != null)
                {
                    try
                    {
                        if (File.Exists(output)) throw new IOException("已存在同名文件，未覆盖");
                        markers.Clear(image,exact);
                        WriteNew(output,image,result.Hidden);
                        result.Saved = output;
                    }
                    catch (Exception e) { result.SaveError = e.Message; }
                }
            }
            catch (Exception e) { result.Error = e.Message; }
            return result;
        }

        static void WriteNew(string path,Png image,bool modified)
        {
            string dir = Path.GetDirectoryName(path);
            Directory.CreateDirectory(dir);
            string tmp = Path.Combine(dir,".nc-"+Guid.NewGuid().ToString("N")+".tmp");
            try
            {
                using (var stream = new FileStream(tmp,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None,65536))
                {
                    image.Write(stream,modified);
                    stream.Flush();
                    stream.Position=0;
                    image.Verify(stream,modified);
                }
                File.Move(tmp,path);
            }
            finally { if (File.Exists(tmp)) File.Delete(tmp); }
        }

        // Sample counters between images. No polling timer stays active while idle.
        [DllImport("kernel32.dll")]
        static extern bool GetSystemTimes(out long idle,out long kernel,out long user);

        [DllImport("kernel32.dll")]
        static extern bool GetPhysicallyInstalledSystemMemory(out ulong kib);

        [StructLayout(LayoutKind.Sequential)]
        struct Power
        {
            internal byte LineStatus, BatteryFlag, Percent, PowerSaving;
            internal uint SecondsLeft, FullSeconds;
        }

        [DllImport("kernel32.dll")]
        static extern bool GetSystemPowerStatus(out Power status);

        // Keep the strip policy stable across import and save. Low-memory
        // systems use smaller caches even when the processor has many cores.
        static bool SmallMemory()
        {
            ulong kib;
            return GetPhysicallyInstalledSystemMemory(out kib) && kib>0 && kib<=4*1024*1024;
        }
        internal static readonly bool LowMemory=SmallMemory();

        sealed class Pacer
        {
            readonly System.Diagnostics.Stopwatch watch=System.Diagnostics.Stopwatch.StartNew();
            readonly bool small=Environment.ProcessorCount<=4 || LowMemory;
            long lastBreak, lastPoll, idle, total;
            bool battery, busy;

            public Pacer() { Sample(); }
            void Sample()
            {
                long i,k,u;
                if (GetSystemTimes(out i,out k,out u))
                {
                    long elapsed=k+u-total;
                    if (total!=0 && elapsed>0) busy=(i-idle)*100 < elapsed*20;
                    idle=i;
                    total=k+u;
                }
                Power power;
                battery=GetSystemPowerStatus(out power) && (power.LineStatus==0 || power.PowerSaving==1);
                lastPoll=watch.ElapsedMilliseconds;
            }

            public void YieldIfNeeded()
            {
                long now=watch.ElapsedMilliseconds;
                if (now-lastPoll>=1000) Sample();
                if (now-lastBreak<75 || !(battery || busy || small)) return;
                Thread.Sleep(busy ? 40 : 25);
                lastBreak=watch.ElapsedMilliseconds;
            }
        }

        public static Finding[] Batch(IList<string> paths, string directory, bool rename, Action<int> progress,
            Action<Finding,Png> preview=null,bool exact=false,IDictionary<string,Png.Scan> scans=null,int previewLimit=Int32.MaxValue)
        {
            var jobs = new Finding[paths.Count];
            var dest = new string[paths.Count];
            if (directory != null)
            {
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                for (int i=0; i<paths.Count; i++)
                {
                    string name = Path.GetFileName(paths[i]);
                    string target = Path.Combine(directory,name);
                    if (rename)
                    {
                        int n=2;
                        while (File.Exists(target) || !seen.Add(target))
                            target=Path.Combine(directory,Path.GetFileNameWithoutExtension(name)+" ("+(n++)+").png");
                    }
                    dest[i]=target;
                }
            }
            // One background job owns all large buffers. Never keep a decoded
            // image alive because another file in the batch is still running.
            var buffers=new Png.Buffers();
            var thread=Thread.CurrentThread;
            var priority=thread.Priority;
            var pacer=new Pacer();
            try
            {
                thread.Priority=ThreadPriority.BelowNormal;
                for (int i=0;i<paths.Count;i++)
                {
                    Png.Scan prior=null;
                    if (scans!=null) scans.TryGetValue(paths[i],out prior);
                    jobs[i]=Run(paths[i],dest[i],i<previewLimit ? preview : null,exact,buffers,prior);
                    if (progress!=null) progress(i+1);
                    if (i+1<paths.Count) pacer.YieldIfNeeded();
                }
            }
            finally { thread.Priority=priority; }
            return jobs;
        }

        public static int Command(string[] args)
        {
            using (var writer = new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)))
            {
                var json=new JavaScriptSerializer { MaxJsonLength=67108864 };
                try
                {
                    bool exact=args.Length==4 && args[3]=="--exact";
                    if ((args.Length!=3 && !exact) || args[0]!="--clean")
                        throw new ArgumentException("NaiClear.exe --clean INPUT OUTPUT_DIR [--exact]");
                    var files=Files(new[]{args[1]});
                    if (files.Count == 0) throw new ArgumentException("没有可处理的 PNG");
                    var results=Batch(files,Path.GetFullPath(args[2]),false,null,null,exact);
                    writer.WriteLine(json.Serialize(results.Select(x=>new {
                        file=x.Name, saved=Path.GetFileName(x.Saved), error=x.Error??x.SaveError
                    }).ToArray()));
                    return results.Any(x=>x.Error!=null || x.SaveError!=null) ? 1 : 0;
                }
                catch (Exception ex)
                {
                    writer.WriteLine(json.Serialize(new {error=ex.Message}));
                    return 2;
                }
            }
        }
    }
}

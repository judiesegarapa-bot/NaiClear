using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
using System.Threading.Tasks;

namespace NaiClear
{
    internal sealed class Finding
    {
        public string Path, Error, Saved, SaveError;
        public int Width, Height, Depth, Color;
        public string Reason;
        public bool AlphaMarker, RgbMarker, Extra, Properties;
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

        public static Finding Run(string path, string output, Action<Finding,Png> preview=null,bool exact=false)
        {
            var result = new Finding { Path=path };
            try
            {
                var image = Png.Load(path);
                result.Width = image.Width;
                result.Height = image.Height;
                result.Depth=image.Depth;
                result.Color=image.Color;
                var markers=Stealth.Detect(image);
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
                        byte[] encoded = image.Encode(result.Hidden);
                        WriteNew(output, encoded, delegate(string tmp) {
                            var check = Png.Load(tmp,true);
                            image.CompareStructure(check,result.Hidden);
                            var remaining=Stealth.Detect(check);
                            if (remaining.Alpha || remaining.RGB) throw new InvalidDataException("隐写复查未通过");
                            for (int i=0; i<image.Pixels.Length; i++)
                                if (check.Pixels[i] != image.Pixels[i]) throw new InvalidDataException("像素复查未通过");
                        });
                        result.Saved = output;
                    }
                    catch (Exception e) { result.SaveError = e.Message; }
                }
            }
            catch (Exception e) { result.Error = e.Message; }
            return result;
        }

        public static void WriteNew(string path, byte[] bytes, Action<string> check)
        {
            string dir = Path.GetDirectoryName(path);
            Directory.CreateDirectory(dir);
            string tmp = Path.Combine(dir,".nc-"+Guid.NewGuid().ToString("N")+".tmp");
            try
            {
                using (var stream = new FileStream(tmp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                    stream.Write(bytes,0,bytes.Length);
                if (check != null) check(tmp);
                File.Move(tmp,path);
            }
            finally { if (File.Exists(tmp)) File.Delete(tmp); }
        }

        public static Finding[] Batch(IList<string> paths, string directory, bool rename, Action<int> progress, Action<Finding,Png> preview=null,bool exact=false)
        {
            int done = 0;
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
            Parallel.For(0, paths.Count, new ParallelOptions { MaxDegreeOfParallelism=2 }, i => {
                jobs[i]=Run(paths[i],dest[i],preview,exact);
                if (progress!=null) lock(jobs) progress(++done);
            });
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

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Microsoft.Win32;

namespace NaiClear
{
    internal sealed class Desktop
    {
        sealed class Row : INotifyPropertyChanged
        {
            internal Finding Item;
            internal Action Changed;
            internal bool Checked;
            public string Name { get { return Item.Name; } }
            public string Hint { get { return Item.Path; } }
            public bool Valid { get { return Item.Error==null; } }
            public string Status { get { return Item.Saved!=null ? (Item.Hidden ? "仅清理隐写位" : "像素完全一致") :
                SkipReason!=null ? "将跳过" : Item.Label; } }
            public string SkipReason { get; private set; }
            public bool Eligible { get { return Valid && SkipReason==null; } }
            internal void SetMode(bool exact)
            {
                SkipReason=Item.Reason ?? (exact && Item.Hidden ? "像素完全不变模式会跳过含隐写的图片" : null);
                if (PropertyChanged!=null) PropertyChanged(this,new PropertyChangedEventArgs(null));
            }
            public string MetadataStatus
            {
                get
                {
                    if (!Valid) return "无法判断";
                    if (Item.Hidden) return "有隐藏信息";
                    if (Item.Extra) return "有附加信息";
                    return Item.Properties ? "仅图片属性" : "未检出";
                }
            }
            public string MetadataColor { get { return !Valid ? "#A03424" : Item.Hidden ? "#9B460D" :
                Item.Extra ? "#315F9C" : Item.Properties ? "#586675" : "#007361"; } }
            public string MetadataBackground { get { return !Valid ? "#FFE3DE" : Item.Hidden ? "#FFEBD5" :
                Item.Extra ? "#E5EFFF" : Item.Properties ? "#ECF0F4" : "#DCF5EB"; } }
            public string MetadataHint
            {
                get
                {
                    if (!Valid) return "图片无法打开，不能判断";
                    var kinds=new List<string>();
                    if (Item.AlphaMarker) kinds.Add("透明通道隐写");
                    if (Item.RgbMarker) kinds.Add("RGB 隐写");
                    if (Item.Extra) kinds.Add("文件附加信息");
                    if (Item.Properties) kinds.Add("图片属性");
                    return kinds.Count==0 ? "原图未检出已知元数据" : "原图含"+String.Join("、",kinds);
                }
            }
            public string Color { get { return !Valid || Item.SaveError!=null ? "#B73D2D" :
                Item.Saved!=null ? "#007665" : "#617580"; } }
            public BitmapSource Preview { get; set; }
            internal void SetPreview(BitmapSource source)
            {
                Preview=source;
                if (PropertyChanged!=null) PropertyChanged(this,new PropertyChangedEventArgs("Preview"));
            }
            public event PropertyChangedEventHandler PropertyChanged;
            public bool Marked
            {
                get { return Eligible && Checked; }
                set
                {
                    if (value==Checked || !Eligible) return;
                    Checked=value;
                    if (PropertyChanged!=null) PropertyChanged(this,new PropertyChangedEventArgs("Marked"));
                    Changed();
                }
            }
        }

        public readonly Window Window;
        readonly ListBox list;
        readonly Button action;
        readonly DispatcherTimer toastTimer = new DispatcherTimer { Interval=TimeSpan.FromMilliseconds(1600) };
        Row[] rows;
        bool busy, finished, marking;
        string dest;
        const int InitialThumbs=24;
        int previewId, previewEdge, thumbId, firstVisible, visibleRows=12;
        readonly Dictionary<int,Row> cached=new Dictionary<int,Row>();
        readonly DispatcherTimer thumbTimer=new DispatcherTimer {Interval=TimeSpan.FromMilliseconds(90)};
        readonly System.Threading.SemaphoreSlim previewSlot=new System.Threading.SemaphoreSlim(1,1);
        Finding previewItem;
        T Get<T>(string key) where T:FrameworkElement { return (T)Window.FindName(key); }
        Button Btn(string key) { return Get<Button>(key); }
        TextBlock Label(string key) { return Get<TextBlock>(key); }
        void Show(string key, bool yes) { Get<FrameworkElement>(key).Visibility=yes ? Visibility.Visible : Visibility.Collapsed; }
        Finding Current { get { return list.SelectedItem==null ? null : ((Row)list.SelectedItem).Item; } }
        IEnumerable<Finding> Marked { get { return rows.Where(r=>r.Marked).Select(r=>r.Item); } }
        bool Exact { get { return Get<CheckBox>("Exact").IsChecked==true; } }
        IEnumerable<Finding> Pending { get { return Marked.Where(i=>!SavedHere(i)); } }
        bool Large { get { return Get<Border>("PreviewOverlay").Visibility==Visibility.Visible; } }

        public Desktop(string[] paths)
        {
            using (var xaml=Assembly.GetExecutingAssembly().GetManifestResourceStream("Window.xaml"))
                Window=(Window)XamlReader.Load(xaml);
            using (var icon=Assembly.GetExecutingAssembly().GetManifestResourceStream("NaiClear.ico"))
            {
                var frames=new IconBitmapDecoder(icon,BitmapCreateOptions.PreservePixelFormat,BitmapCacheOption.OnLoad).Frames;
                Window.Icon=frames.OrderBy(f=>Math.Abs(f.PixelWidth-32)).First();
                Get<Image>("Logo").Source=frames.OrderByDescending(f=>f.PixelWidth).First();
            }
            Window.Width=Math.Min(SystemParameters.WorkArea.Width,Window.Width);
            Window.Height=Math.Min(SystemParameters.WorkArea.Height,Window.Height);
            list=Get<ListBox>("Files");
            list.AddHandler(ScrollViewer.ScrollChangedEvent,new ScrollChangedEventHandler((sender,e)=>{
                firstVisible=Math.Max(0,(int)e.VerticalOffset);
                visibleRows=Math.Max(1,(int)Math.Ceiling(e.ViewportHeight)+1);
                QueueThumbnails();
            }));
            thumbTimer.Tick+=delegate { thumbTimer.Stop(); RefreshThumbnails(); };
            action=Btn("Clean");
            Get<Border>("DropSurface").MouseLeftButtonUp+=delegate { Pick(); };
            Btn("Home").Click+=delegate {
                list.ItemsSource=null;
                rows=null;
                cached.Clear();
                QueueThumbnails();
                Get<Image>("Thumb").Source=null;
                previewItem=null;
                previewId++;
                Show("Toast",false);
                Show("Welcome",true);
                Show("Work",false);
                Show("Offline",true);
                Show("Actions",false);
            };
            Get<CheckBox>("All").Click+=delegate {
                bool mark=rows.Any(r=>r.Eligible && !r.Marked);
                MarkWhere(f=>mark);
            };
            Btn("WithMetadata").Click+=delegate { MarkWhere(f=>f.HasMetadata); };
            Btn("WithHidden").Click+=delegate { MarkWhere(f=>f.Hidden); };
            Get<CheckBox>("Exact").Click+=delegate { UpdateMode(); ResetOutput(); Select(); };
            Btn("Locate").Click+=delegate { if (Current!=null && Current.Saved!=null) OpenPath(Current.Saved,true); };
            Btn("Open").Click+=delegate { OpenPath(dest,false); };
            Get<Border>("ViewImage").MouseLeftButtonUp+=delegate { Preview(true); };
            Get<Border>("PreviewOverlay").MouseLeftButtonUp+=delegate { Preview(false); };
            Btn("ClosePreview").Click+=delegate { Preview(false); };
            foreach (var id in new[] {"Pick","StartPick"}) Btn(id).Click += delegate { Pick(); };
            foreach (var id in new[] {"Folder","StartFolder"}) Btn(id).Click += delegate {
                string folder=ChooseFolder("选择包含 PNG 的文件夹，仅处理当前层。",null);
                if (folder!=null) Start(new[] {folder});
            };
            Btn("Change").Click += delegate {
                string folder=ChooseFolder("选择清理副本的保存目录。重名文件将自动编号。",
                    Directory.Exists(dest) ? dest : Path.GetDirectoryName(dest));
                if (folder!=null) { dest=folder; ResetOutput(); Select(); }
            };
            toastTimer.Tick += delegate { toastTimer.Stop(); Show("Toast",false); };
            action.Click += delegate {
                if (finished) OpenPath(dest,false); else Start(null);
            };
            list.SelectionChanged += delegate { Select(); };
            Window.PreviewDragOver += (s,e) => {
                bool yes=!busy && !Large && e.Data.GetDataPresent(DataFormats.FileDrop);
                e.Effects=yes ? DragDropEffects.Copy : DragDropEffects.None;
                Show("DropHint",yes);
                e.Handled=true;
            };
            Window.PreviewDragLeave += delegate { Show("DropHint",false); };
            Window.PreviewDrop += (s,e) => {
                Show("DropHint",false);
                e.Effects=DragDropEffects.None;
                if (!busy && !Large && e.Data.GetDataPresent(DataFormats.FileDrop))
                {
                    string[] dropped=e.Data.GetData(DataFormats.FileDrop) as string[];
                    if (dropped!=null && dropped.Length>0)
                    {
                        e.Effects=DragDropEffects.Copy;
                        Start(dropped);
                    }
                }
                e.Handled=true;
            };
            Window.PreviewKeyDown += (s,e) => {
                if (busy) return;
                if (!Large && rows!=null && (e.Key==Key.Left || e.Key==Key.Right))
                {
                    int n=list.SelectedIndex+(e.Key==Key.Left ? -1 : 1);
                    if (n>=0 && n<rows.Length) {list.SelectedIndex=n; list.ScrollIntoView(list.SelectedItem);}
                    e.Handled=true;
                    return;
                }
                if (Large)
                {
                    if (e.Key==Key.Escape) Preview(false);
                    if (e.Key==Key.Left || e.Key==Key.Right)
                    {
                        int next=list.SelectedIndex+(e.Key==Key.Left ? -1 : 1);
                        if (next>=0 && next<rows.Length && rows[next].Valid)
                        {
                            list.SelectedIndex=next;
                            list.ScrollIntoView(list.SelectedItem);
                            Preview(true);
                        }
                    }
                    e.Handled=true;
                    return;
                }
                if (Keyboard.Modifiers!=ModifierKeys.Control) return;
                if (e.Key==Key.O) { Pick(); e.Handled=true; }
                if (e.Key==Key.V)
                {
                    e.Handled=true;
                    try
                    {
                        if (Clipboard.ContainsFileDropList()) Start(Clipboard.GetFileDropList().Cast<string>().ToArray());
                        else Toast("请先在资源管理器中复制 PNG 文件或文件夹");
                    }
                    catch (Exception) { Toast("无法读取剪贴板，请直接拖入文件"); }
                }
                if (e.Key==Key.Enter && rows!=null && action.IsEnabled && !finished)
                {
                    e.Handled=true;
                    Start(null);
                }
            };
            Window.Closing += (s,e) => { if (busy) e.Cancel=true; };
            Window.Closed += delegate { thumbTimer.Stop(); thumbId++; previewId++; };
            if (paths.Length!=0) Window.Loaded += delegate { Start(paths); };
        }

        void OpenPath(string path,bool select)
        {
            try
            {
                if (select ? !File.Exists(path) : !Directory.Exists(path)) { Warn("文件或目录已被移动，请重新选择。"); return; }
                Process.Start(new ProcessStartInfo("explorer.exe",(select ? "/select," : "")+"\""+path+"\"") {UseShellExecute=true});
            }
            catch (Exception ex) { Warn(ex.Message); }
        }

        void Toast(string text)
        {
            Label("Message").Text=text;
            Show("Toast",true);
            toastTimer.Stop();
            toastTimer.Start();
        }

        void Preview(bool open)
        {
            var image=Get<Image>("LargeImage");
            if (open && Current!=null && Current.Error==null)
            {
                image.Source=Get<Image>("Thumb").Source;
                Label("PreviewName").Text="原图   "+(list.SelectedIndex+1)+" / "+rows.Length+"      ←  →  切换      "+Current.Name;
                Show("PreviewOverlay",true);
                Select();
                return;
            }
            Show("PreviewOverlay",false);
            image.Source=null;
        }

        void Warn(string message)
        {
            MessageBox.Show(Window,message,Window.Title,MessageBoxButton.OK,MessageBoxImage.Information);
        }

        void Pick()
        {
            var d=new OpenFileDialog { Title="选择一张或多张 PNG", Filter="PNG 图片|*.png", Multiselect=true };
            if (d.ShowDialog(Window)==true) Start(d.FileNames);
        }

        string ChooseFolder(string description,string initial)
        {
            try { return FolderPicker.Choose(Window,description,initial); }
            catch (Exception e) { Warn(e.Message); return null; }
        }

        static BitmapSource Thumbnail(Png image)
        {
            if (image.Miniature!=null) image=image.Miniature;
            // Downsample while the straight pixels are still in memory. Keep only the small copy.
            double scale=Math.Min(1,72.0/Math.Max(image.Width,image.Height));
            int w=Math.Max(1,(int)Math.Round(image.Width*scale));
            int h=Math.Max(1,(int)Math.Round(image.Height*scale));
            var thumb=new byte[w*h*4];
            for (int y=0;y<h;y++)
            for (int x=0;x<w;x++)
            {
                int r=0,g=0,b=0,a=0;
                for (int dy=0;dy<2;dy++)
                for (int dx=0;dx<2;dx++)
                {
                    int sx=(int)(((4*x+dx*2+1)*(long)image.Width)/(4*w));
                    int sy=(int)(((4*y+dy*2+1)*(long)image.Height)/(4*h));
                    int pos=(sy*image.Width+sx)*4, alpha=image.Pixels[pos+3];
                    a+=alpha;
                    b+=image.Pixels[pos]*alpha;
                    g+=image.Pixels[pos+1]*alpha;
                    r+=image.Pixels[pos+2]*alpha;
                }
                int offset=(y*w+x)*4;
                thumb[offset]=(byte)(b/(255*4));
                thumb[offset+1]=(byte)(g/(255*4));
                thumb[offset+2]=(byte)(r/(255*4));
                thumb[offset+3]=(byte)(a/4);
            }
            var source=BitmapSource.Create(w,h,96,96,PixelFormats.Pbgra32,null,thumb,4*w);
            source.Freeze();
            return source;
        }

        void QueueThumbnails()
        {
            thumbId++;
            thumbTimer.Stop();
            if (!busy && rows!=null && rows.Length>InitialThumbs) thumbTimer.Start();
        }

        // Keep just the visible rows and a small scroll margin. Fetch missing
        // previews only after the list has stopped moving, one decoder at a time.
        async void RefreshThumbnails()
        {
            if (busy || rows==null) return;
            int token=thumbId,first=Math.Max(0,firstVisible-6);
            int end=Math.Min(rows.Length,firstVisible+visibleRows+6);
            foreach (int i in cached.Keys.Where(k=>k<first || k>=end).ToArray())
            {
                cached[i].SetPreview(null);
                cached.Remove(i);
            }
            for (int i=first;i<end;i++)
            {
                if (token!=thumbId) return;
                var row=rows[i];
                if (!row.Valid || row.Preview!=null) continue;
                await previewSlot.WaitAsync();
                try
                {
                    if (token!=thumbId) return;
                    string path=row.Item.Path;
                    var small=await Task.Run(()=>Png.Preview(path,72));
                    if (token!=thumbId) return;
                    cached[i]=row;
                    row.SetPreview(small);
                }
                catch (Exception) { /* A moved source must not block the other rows. */ }
                finally { previewSlot.Release(); }
            }
        }

        bool SavedHere(Finding f)
        {
            return f.Saved!=null && String.Equals(Path.GetDirectoryName(f.Saved),dest,StringComparison.OrdinalIgnoreCase);
        }

        void UpdateMode()
        {
            bool exact=Exact;
            Label("Mode").Text=exact ? "严格保留像素，跳过有隐写的图片" : "推荐清理 · 无隐写保留全部像素，有隐写仅改承载数据的最低位";
            foreach (var row in rows) row.SetMode(exact);
            Btn("WithMetadata").IsEnabled=rows.Any(r=>r.Eligible && r.Item.HasMetadata);
            Btn("WithHidden").IsEnabled=rows.Any(r=>r.Eligible && r.Item.Hidden);
        }

        void MarkWhere(Func<Finding,bool> predicate)
        {
            marking=true;
            foreach (var r in rows) r.Marked=predicate(r.Item);
            marking=false;
            ResetOutput();
            if (list.SelectedItem==null || !((Row)list.SelectedItem).Marked)
            {
                var first=rows.FirstOrDefault(r=>r.Marked);
                if (first!=null) { list.SelectedItem=first; list.ScrollIntoView(first); }
            }
        }

        async void Start(string[] paths)
        {
            if (busy) return;
            bool save=paths==null;
            try
            {
                bool exact=Exact;
                List<string> files=save ? Pending.Select(i=>i.Path).ToList() : Engine.Files(paths);
                if (save && files.Count==0) return;
                if (files.Count==0) { Warn("没有找到 PNG 图片。文件夹只检查当前层。"); return; }
                busy=true;
                QueueThumbnails();
                previewId++;
                previewItem=null;
                Get<Image>("Thumb").Source=null;
                Show("Toast",false);
                Show("Busy",true);
                Get<StackPanel>("Actions").IsEnabled=false;
                Get<Grid>("Work").IsEnabled=false;
                var progress=Get<ProgressBar>("Progress");
                var status=Label("ProgressText");
                string task=save ? "正在清理和复查" : "正在检查元数据标记";
                status.Text=task+"   0 / "+files.Count;
                progress.Maximum=files.Count;
                progress.Value=0;
                int selected=save ? list.SelectedIndex : 0;
                var previews=new Dictionary<string,BitmapSource>(StringComparer.OrdinalIgnoreCase);
                var updates=Stopwatch.StartNew();
                Action<Finding,Png> makeThumb=null;
                if (!save) makeThumb=(f,image)=>previews[f.Path]=Thumbnail(image);
                var scans=save ? rows.Where(r=>r.Item.Snapshot!=null)
                    .ToDictionary(r=>r.Item.Path,r=>r.Item.Snapshot,StringComparer.OrdinalIgnoreCase) : null;
                var results=await Task.Run(()=>Engine.Batch(files,save ? dest : null,true,n=>{
                    if (n!=files.Count && updates.ElapsedMilliseconds<80) return;
                    updates.Restart();
                    Window.Dispatcher.BeginInvoke(new Action(()=>{
                        progress.Value=n;
                        status.Text=task+"   "+n+" / "+files.Count;
                    }));
                },makeThumb,exact,scans,InitialThumbs));
                if (!save)
                {
                    dest=Path.Combine(Path.GetDirectoryName(files[0]),"已清理");
                    selected=Math.Max(0,Array.FindIndex(results,i=>i.Error==null));
                    rows=results.Select(item=>new Row{ Item=item, Checked=item.Error==null, Changed=ResetOutput }).ToArray();
                    cached.Clear();
                    firstVisible=0;
                }
                else
                {
                    var changed=results.ToDictionary(f=>f.Path,StringComparer.OrdinalIgnoreCase);
                    foreach (var row in rows)
                    {
                        Finding result;
                        if (changed.TryGetValue(row.Item.Path,out result)) row.Item=result;
                    }
                    var firstFailure=Array.FindIndex(rows,r=>changed.ContainsKey(r.Item.Path) && r.Item.Saved==null);
                    if (firstFailure>=0) selected=firstFailure;
                    else if (selected<0 || !rows[selected].Marked) selected=Array.FindIndex(rows,r=>r.Marked);
                }
                if (!save) for (int i=0;i<Math.Min(rows.Length,InitialThumbs);i++)
                {
                    var row=rows[i];
                    BitmapSource thumb;
                    if (previews.TryGetValue(row.Item.Path,out thumb)) { row.Preview=thumb; cached[i]=row; }
                }
                Show("Welcome",false);
                Show("Offline",false);
                Show("Actions",true);
                Show("Work",true);
                Label("Count").Text="原图  "+rows.Length+" 张";
                int valid=rows.Count(r=>r.Valid);
                int present=rows.Count(r=>r.Valid && r.Item.HasMetadata);
                int hidden=rows.Count(r=>r.Valid && r.Item.Hidden);
                int props=rows.Count(r=>r.Valid && !r.Item.HasMetadata && r.Item.Properties);
                Label("Stats").Text="有元数据 "+present+"（含隐藏 "+hidden+"） · 仅属性 "+props+" · 未检出 "+(valid-present-props)+
                    (valid<rows.Length ? "   ·   无法判断 "+(rows.Length-valid)+" 张" : "");
                UpdateMode();
                list.ItemsSource=null;
                list.ItemsSource=rows;
                list.SelectedIndex=selected;
                list.ScrollIntoView(list.SelectedItem);
                ResetOutput();
                if (save)
                {
                    int count=results.Count(i=>i.Saved!=null);
                    Toast("本次已保存并复查 "+count+" 张"+(count<results.Length ? "，失败 "+(results.Length-count)+" 张" : ""));
                }
            }
            catch (Exception e) { Warn(e.GetBaseException().Message); }
            finally
            {
                busy=false;
                QueueThumbnails();
                Show("Busy",false);
                Get<StackPanel>("Actions").IsEnabled=true;
                Get<Grid>("Work").IsEnabled=true;
            }
        }

        void ResetOutput()
        {
            if (marking || rows==null) return;
            int count=Marked.Count(), saved=Marked.Count(SavedHere), todo=count-saved;
            int skipped=rows.Count(r=>r.Valid && !r.Eligible), eligible=rows.Count(r=>r.Eligible);
            int failed=rows.Count(r=>!r.Valid || r.Item.SaveError!=null);
            Get<CheckBox>("All").IsChecked=count==0 ? false : count==eligible ? true : (bool?)null;
            Get<CheckBox>("All").IsEnabled=eligible>0;
            finished=saved>0 && todo==0;
            action.IsEnabled=finished || todo>0;
            action.Content=finished ? "打开结果文件夹" : todo==0 ? "清理并另存" : "清理并另存 "+todo+" 张";
            action.Tag=finished ? "\uED25" : "\uE74E";
            action.ToolTip=finished ? "查看已通过复查的副本" : "仅处理已勾选且尚未保存的图片  Ctrl+Enter";
            Show("Open",!finished && rows.Any(r=>SavedHere(r.Item)));
            Label("Summary").Text=(eligible==0 ? "没有可处理的图片" : count==0 ? "请勾选要处理的图片" : finished ? "已保存并复查 "+saved+" 张，原图已保留" :
                "已选 "+count+" 张"+(saved>0 ? "，其中 "+saved+" 张已保存" : skipped==0 ? "，保留原图并自动复查副本" : ""))+
                (skipped==0 ? "" : "，跳过 "+skipped+" 张")+
                (failed==0 ? "" : "   ·   "+failed+" 张失败");
            Label("Summary").ToolTip=Label("Summary").Text;
            Label("Dest").Text="保存到   "+dest;
            Label("Dest").ToolTip=dest;
        }

        async void Select()
        {
            int token=++previewId;
            var item=Current;
            if (item==null) return;
            Label("FileName").Text=item.Name;
            Label("FileName").ToolTip=item.Path;
            string format=item.Color==6 ? "RGBA" : item.Color==2 ? "RGB" : item.Color==4 ? "灰度 + Alpha" : item.Color==3 ? "索引色" : "灰度";
            int channels=item.Color==6 ? 4 : item.Color==2 ? 3 : item.Color==4 ? 2 : 1;
            Label("Info").Text=item.Error!=null ? "无法打开图片" : "原图预览   ·   "+item.Width+" × "+item.Height+"   ·   "+(item.Depth*channels)+" 位 "+format;
            var row=(Row)list.SelectedItem;
            Label("Source").Text=(item.Saved==null ? "" : "副本已复查 · ")+row.Status;
            Label("MetadataInfo").Text=((Row)list.SelectedItem).MetadataHint;
            Label("Notice").Text=item.Error ?? item.SaveError ?? (SavedHere(item) ? null : row.SkipReason);
            Show("Notice",!String.IsNullOrEmpty(Label("Notice").Text));
            Show("Locate",item.Saved!=null);
            Btn("Locate").ToolTip=item.Saved;
            var thumb=Get<Image>("Thumb");
            int edge=Large ? 2400 : 960;
            if (previewItem==item && thumb.Source!=null && previewEdge>=edge) return;
            if (previewItem!=item) thumb.Source=row.Preview;
            previewItem=null;
            if (item.Error!=null) return;
            try
            {
                // A fast sequence of arrow keys should decode only the final
                // selection. Do not hold a full source raster behind the preview.
                await Task.Delay(120);
                if (token!=previewId) return;
                await previewSlot.WaitAsync();
                BitmapSource source;
                try
                {
                    if (token!=previewId) return;
                    source=await Task.Run(()=>Png.Preview(item.Path,edge));
                }
                finally { previewSlot.Release(); }
                if (token!=previewId) return;
                previewItem=item;
                previewEdge=edge;
                thumb.Source=source;
                if (Large) Get<Image>("LargeImage").Source=source;
            }
            catch (Exception) { if (token==previewId) Toast("大图加载失败，请确认原图仍在原位置"); }
        }

    }
}

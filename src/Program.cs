using System;
using System.Windows;
using System.Reflection;

[assembly: AssemblyTitle("NaiClear")]
[assembly: AssemblyDescription("NovelAI PNG 元数据清理")]
[assembly: AssemblyVersion("1.4.0.0")]
[assembly: AssemblyFileVersion("1.4.0.0")]

namespace NaiClear
{
    internal static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            if (args.Length != 0 && args[0].StartsWith("--")) return Engine.Command(args);
#if DESKTOP
            try
            {
                var app = new Application();
                var ui = new Desktop(args);
                return app.Run(ui.Window);
            }
            catch (Exception e)
            {
                MessageBox.Show(e.GetBaseException().Message,"NAI 清理助手",MessageBoxButton.OK, MessageBoxImage.Error);
                return 1;
            }
#else
            return 2;
#endif
        }
    }
}

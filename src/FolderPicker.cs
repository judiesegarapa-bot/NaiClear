using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using Forms = System.Windows.Forms;

namespace NaiClear
{
    internal static class FolderPicker
    {
        const uint PickFolders = 0x20, ForceFileSystem = 0x40, PathMustExist = 0x800;
        const uint FileSystemPath = 0x80058000;
        const int Cancelled = unchecked((int)0x800704C7);

        public static string Choose(Window owner, string title, string initialDirectory)
        {
            IntPtr hwnd = new WindowInteropHelper(owner).EnsureHandle();
            string folder = Directory.Exists(initialDirectory) ? initialDirectory : null;
            try { return ShowModern(hwnd, title, folder); }
            catch (COMException) { }
            catch (InvalidCastException) { }
            catch (EntryPointNotFoundException) { }
            catch (DllNotFoundException) { }

            using (var dialog = new Forms.FolderBrowserDialog())
            {
                dialog.Description = title;
                dialog.ShowNewFolderButton = true;
                if (folder != null) dialog.SelectedPath = folder;
                var parent = new Forms.NativeWindow();
                parent.AssignHandle(hwnd);
                try
                {
                    return dialog.ShowDialog(parent) == Forms.DialogResult.OK &&
                        Directory.Exists(dialog.SelectedPath) ? dialog.SelectedPath : null;
                }
                finally { parent.ReleaseHandle(); }
            }
        }

        static string ShowModern(IntPtr owner, string title, string folder)
        {
            var dialog = (IFileDialog)new FileOpenDialog();
            IShellItem start = null, result = null;
            try
            {
                uint options;
                dialog.GetOptions(out options);
                dialog.SetOptions(options | PickFolders | ForceFileSystem | PathMustExist);
                dialog.SetTitle(title);
                if (folder != null)
                {
                    Guid iid = typeof(IShellItem).GUID;
                    SHCreateItemFromParsingName(Path.GetFullPath(folder), IntPtr.Zero, ref iid, out start);
                    dialog.SetFolder(start);
                }

                int hr = dialog.Show(owner);
                if (hr == Cancelled) return null;
                Marshal.ThrowExceptionForHR(hr);
                dialog.GetResult(out result);
                string selected;
                result.GetDisplayName(FileSystemPath, out selected);
                return Directory.Exists(selected) ? selected : null;
            }
            finally
            {
                if (result != null) Marshal.ReleaseComObject(result);
                if (start != null) Marshal.ReleaseComObject(start);
                Marshal.ReleaseComObject(dialog);
            }
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, PreserveSig = false)]
        static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);

        [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
        class FileOpenDialog { }

        // FileOpenDialog exposes IFileDialog. Keep native vtable order through GetResult.
        [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileDialog
        {
            [PreserveSig] int Show(IntPtr owner);
            void SetFileTypes(uint count, IntPtr filters);
            void SetFileTypeIndex(uint index);
            void GetFileTypeIndex(out uint index);
            void Advise(IntPtr events, out uint cookie);
            void Unadvise(uint cookie);
            void SetOptions(uint options);
            void GetOptions(out uint options);
            void SetDefaultFolder(IShellItem folder);
            void SetFolder(IShellItem folder);
            void GetFolder(out IShellItem folder);
            void GetCurrentSelection(out IShellItem item);
            void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
            void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void GetResult(out IShellItem result);
        }

        [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem
        {
            void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
            void GetParent(out IShellItem parent);
            void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name);
        }
    }
}

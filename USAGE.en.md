# NaiClear user guide

[简体中文](使用说明.md) · **English**

[Open the web app](https://judiesegarapa-bot.github.io/NaiClear/) · [Download NaiClear.exe](https://github.com/judiesegarapa-bot/NaiClear/releases/latest/download/NaiClear.exe) · [Project overview](README.en.md)

Both versions process PNGs locally and leave your originals untouched. NaiClear checks for metadata markers without unpacking hidden prompts. It never uploads images.

## Choose what to clean

1. Drag PNGs and folders into the window together, or click **选择图片** (Choose images) or **选择文件夹** (Choose folder). Each import replaces the list. Only files directly inside each folder are included. You can also press **Ctrl+O** to open files or **Ctrl+V** to paste copied files. Support for pasting files and dropping folders varies by browser.
2. Click a row to preview the original. Click the preview to enlarge it, use the arrow keys to browse, and press **Esc** to close it.
3. All readable images start checked. Adjust individual checkboxes or use **只选有元数据的** (Select images with metadata) for the first three categories below. **只选有隐藏的** (Select images with hidden data) picks only the first category.

| Original image label | Meaning |
| --- | --- |
| 有隐藏信息 | Known hidden data marker in the alpha or RGB channels |
| 有附加信息 | Extra data such as text, EXIF, provenance records or trailing bytes |
| 仅图片属性 | Image properties only, such as resolution or a color profile |
| 未检出 | No supported markers or extra information found |
| 无法判断 | Cannot check this file. Click the row for the reason. |

## Save verified copies

Press **Ctrl+Enter** or use the button below. NaiClear reopens each copy to check its dimensions, expected pixel values, PNG structure and hidden markers. Only copies that pass are saved. The list labels still describe the originals.

- **Web** — Click **清理并下载 PNG** or **清理并下载 ZIP** (Clean and download). One verified copy downloads as `name-clean.png`. Multiple copies download in a single ZIP with duplicate names numbered. Use a current browser and split large batches if memory runs low or the ZIP approaches 4 GB.
- **Windows** — Run `NaiClear.exe` on 64-bit Windows with .NET Framework 4.8. Click **清理并另存** (Clean and save copies). The default folder is **已清理** beside the first original. Use **更改目录** (Change folder) to choose another location. The app numbers duplicate names. Click **打开结果文件夹** (Open results) or **定位副本** (Locate copy).

**Check filenames before sharing.** Copies can retain prompts or personal details from the original names.

## Windows command line

Use `NaiClear.exe --clean INPUT OUTPUT_DIR` with one PNG or a folder. For example, run this in PowerShell from the folder containing the executable.

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
.\NaiClear.exe --clean ".\originals" ".\cleaned" | Out-Host
```

The command prints UTF-8 JSON with `file`, `saved` and `error` for each image. Existing destination files are skipped and reported as errors. Exit codes are `0` for success, `1` for any file failure and `2` for a command or input error.

## Limits and image changes

- Static PNG only, up to 8 bits per channel, 40 million pixels and 256 MB per file.
- Copies keep only `IHDR`, `IDAT` and `IEND`. Removing ICC color profiles can change how colors appear.
- If every alpha value is 254 or 255, the copy becomes fully opaque. Other images retain transparency. Cleaning a marked channel changes each value by at most 1. RGB values stay identical unless an RGB marker is present.
- NaiClear checks for `stealth_pngcomp`, `stealth_pnginfo`, `stealth_rgbcomp`, and `stealth_rgbinfo` in eight orientations, including rotations and mirror images. Unknown hiding methods and visible watermarks may remain.

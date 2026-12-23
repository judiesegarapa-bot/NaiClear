# NaiClear user guide

[简体中文](使用说明.md) · **English**

[Open the web app](https://judiesegarapa-bot.github.io/NaiClear/) · [Download NaiClear.exe](https://github.com/judiesegarapa-bot/NaiClear/releases/latest/download/NaiClear.exe) · [Project overview](README.en.md)

Both versions process PNGs locally and leave your originals untouched. NaiClear checks for metadata markers without unpacking hidden prompts. It never uploads images. To work offline, open the standalone `NaiClear.html` file in your browser and follow the web instructions.

## Web app

1. Drop PNGs and folders into the window, or click **选择图片** (Choose images) or **选择文件夹** (Choose folder). Only the top level of each folder is included. Files with identical names and contents count once. Some browsers support pasting files with **Ctrl+V**.
2. Check the file count and total size, then click **清理并下载** (Clean and download) or press **Ctrl+Enter**. The web app uses default cleaning only. Import shows no metadata scan, file list, labels, previews, checkboxes or mode selector.
3. One verified copy downloads as `name-clean.png`. Multiple copies download in one ZIP with duplicate names numbered. Click **重新下载** (Download again) to retry. Once the download finishes, click **重新选择** (Choose again) to release the result and start a new batch.

**Large batches** — Keep each ZIP under 4 GB. The app streams the ZIP into private browser storage when possible. If the browser restricts storage for offline HTML files, the app uses a download stream where supported. Click **重新选择** (Choose again) after downloading to release the result. Split batches if disk space or memory runs low. After an unexpected closure, the app attempts to reclaim abandoned temporary archives on your next visit.

## Windows app

1. Run `NaiClear.exe` on 64-bit Windows with .NET Framework 4.8. Drop PNGs or folders, press **Ctrl+O** to open files or **Ctrl+V** to paste copied files. Each import replaces the list, includes only the top level of each folder and removes duplicate paths.
2. Click a row to preview the original. Click the preview to enlarge it, use the arrow keys to browse, and press **Esc** to close it.
3. All readable images start checked. Adjust individual checkboxes or use **只选有元数据的** (Select images with metadata) for the first two categories below. **只选有隐藏的** (Select images with hidden data) picks only the first category.
4. Choose a mode, then click **清理并另存** (Clean and save copies) or press **Ctrl+Enter**. The default folder is **已清理** beside the first original. Use **更改目录** (Change folder) to choose another location. The app numbers duplicate names. Click **打开结果文件夹** (Open results) or **定位副本** (Locate copy).

| Original image label | Meaning |
| --- | --- |
| 有隐藏信息 | Known hidden data marker in the alpha or RGB channels |
| 有附加信息 | Extra data such as text, EXIF, provenance records or trailing bytes |
| 仅图片属性 | Image properties only, such as resolution or a color profile |
| 未检出 | No supported markers or extra information found |
| 无法判断 | Cannot check this file. Click the row for the reason. |

The removable metadata count excludes images with only image properties.

## Pixel preservation

- **推荐清理** (Recommended, always on web and the Windows default) clears known hidden data from the low bits of the alpha or RGB channels. Edits cover only the marker, length field, declared payload and recognized recovery data. The aim is a visually lossless result. Each affected channel value can change by 1, so pixel comparisons may show differences.
- **像素完全不变** (Exact pixels, Windows only) preserves every pixel value in each saved copy. Since hidden data is part of the pixels, this mode skips marked images entirely and continues cleaning other files.

When no known marker is found, both modes copy the original compressed pixel data (`IDAT`) byte for byte. Alpha values of 254 and 255 remain intact, even if they are the only values in the entire image. Removing metadata can still change file size.

Both versions verify dimensions, image properties, pixel data and PNG structure, and check for remaining markers after editing pixels. Only copies that pass are saved.

**Check filenames before sharing.** Copies can retain prompts or personal details from the original names.

## Windows command line

Use `NaiClear.exe --clean INPUT OUTPUT_DIR [--exact]` with one PNG or a folder. The two PowerShell examples show Recommended mode and Exact pixels mode, respectively.

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
.\NaiClear.exe --clean ".\originals" ".\cleaned" | Out-Host
.\NaiClear.exe --clean ".\originals" ".\exact-copies" --exact | Out-Host
```

The command prints UTF-8 JSON with `file`, `saved` and `error` for each image. It skips existing destination files and any marked files in `--exact` mode, reports the reason and continues the batch. Exit codes are `0` for success, `1` for any skip or file failure and `2` for a command or input error.

## Limits and image changes

- Static PNG only, up to 40 million pixels and 256 MB per file. Unmarked 16-bit, indexed and interlaced images retain their original pixel data. Animations, damaged files and files with invalid or unsupported hidden data ranges are skipped.
- Both modes remove text, EXIF, provenance records, unrecognized ancillary chunks and trailing data. The pixels keep their original orientation. Viewers that relied on EXIF orientation may display the image differently.
- Copies retain the original `IHDR` (dimensions, color type, bit depth and interlacing), palette, transparency and color chunks including `iCCP`, `gAMA`, `cHRM` and `sRGB`. An intact ICC profile may carry author or vendor credits.
- Existing `pHYs` data takes priority. If absent, NaiClear converts valid horizontal and vertical resolutions in EXIF IFD0, in inches or centimeters, to the nearest whole pixels per meter. The displayed DPI can differ slightly due to rounding. With neither source available, density stays unspecified.
- NaiClear checks for `stealth_pngcomp`, `stealth_pnginfo`, `stealth_rgbcomp`, and `stealth_rgbinfo` in eight orientations, including rotations and mirror images. Unknown hiding methods and visible watermarks may remain.

<p align="center"><img src="docs/logo.svg" width="68" height="68" alt="NaiClear"></p>

# NaiClear · NovelAI PNG metadata cleaner

[简体中文](README.md) · **English**

**NaiClear removes metadata from PNG images generated with NovelAI.** It checks whether metadata is present without decoding, displaying, or exporting prompts. It has no image generation or editing tools.

[Open the web app](https://judiesegarapa-bot.github.io/NaiClear/) · [Download for Windows](https://github.com/judiesegarapa-bot/NaiClear/releases/latest/download/NaiClear.exe) · [English user guide](USAGE.en.md)

Both versions process images on your device and leave the originals untouched. The web app has no analytics or third-party scripts. The interface is in Simplified Chinese. The [user guide](USAGE.en.md) pairs the on-screen labels with English instructions.

## Quick start

Drop PNGs, folders or both into the window. Only the top level of each folder is included. Both versions verify cleaned copies automatically.

**Web** — Check the file count and click **清理并下载** (Clean and download). One verified copy downloads as a PNG. Multiple copies download as a ZIP with duplicate names numbered. Click **重新下载** to download again. The web app uses the default cleaning method only. Import shows the count without a metadata scan, file list, labels, previews, checkboxes or mode selector.

Keep each ZIP under 4 GB. The app streams the archive into private browser storage when available. Its fallback uses browser-managed blobs and may need more memory. Once the download finishes, click **重新选择** (Choose again) to release the result. On the next visit the app attempts to reclaim temporary archives left after an unexpected closure.

**Windows** — Run `NaiClear.exe` to preview originals and adjust which files to clean. All readable files start checked. Choose **只选有元数据的** for hidden or extra information, or **只选有隐藏的** for known hidden markers alone. Click **清理并另存** or press **Ctrl + Enter** to save copies in the `已清理` folder or a folder of your choice.

## Can pixels change?

| Mode | When a known marker appears in alpha or RGB |
| --- | --- |
| **推荐清理** (Recommended, always on web and the Windows default) | Targets a visually lossless result. Only the low bits covering the marker, length field, declared payload and recognized recovery data can change. Each affected channel value may change by 1. |
| **像素完全不变** (Exact pixels, Windows only) | Skips the marked file entirely and continues with other files. Every saved copy has exactly the original pixel values. |

Both modes remove text, EXIF, provenance records, unrecognized ancillary chunks and trailing data. **When no known marker is detected, the compressed pixel data (`IDAT`) stays byte-for-byte identical**, including alpha values of 254. Removing metadata can still change the file size.

## Original image labels on Windows

| Label on the original | Meaning |
| --- | --- |
| 有隐藏信息 | A known marker is present in the alpha or RGB channels, including in rotated or mirrored images. |
| 有附加信息 | The file has extra data such as text, EXIF, or provenance records. No known channel marker was found. |
| 仅图片属性 | Only image properties such as physical resolution or a color profile were found. |
| 未检出 | No supported marker or extra data was detected. |
| 无法判断 | The file is unreadable, unsupported, or over the limit. NaiClear skips it. |

The removable metadata count excludes images labeled **仅图片属性**. Neither version decompresses hidden payloads or displays or exports prompts. Both skip files with malformed or unsupported hidden data ranges.

## What stays in the image

- Copies retain the original `IHDR` (dimensions, color type, bit depth and interlacing), palette, transparency and color chunks such as `iCCP`, `gAMA`, `cHRM` and `sRGB`. An intact ICC profile can include author or vendor credits.
- NaiClear preserves `pHYs` when present. Otherwise it converts valid horizontal and vertical resolutions in EXIF IFD0, in inches or centimeters, to the nearest whole pixels per meter. If neither source is available, the density stays unspecified. Removing EXIF orientation can affect how a viewer displays the image. NaiClear never rotates the pixels.

NaiClear supports static PNGs up to 40 million pixels and 256 MB per image, including unmarked 16-bit and indexed PNGs. Unknown steganography and visible watermarks may remain. **Check file names before sharing** in case they contain prompts or personal information.

## Prompt for a coding agent

This is a simple tool. DeepSeek can build one too. To make your own version, send this prompt to DeepSeek or another coding agent.

```text
Build a fully open-source cleaner for NovelAI PNG metadata. Keep it focused on cleaning. Do not add prompt viewing, extraction, or export.

Build two Simplified Chinese versions. Support dropping PNGs and folders together, processing only the top level of each folder. Process images locally. Never upload or log image contents or add analytics.

Provide a static web app for GitHub Pages. Show only the file count on import. Omit preliminary inspection, lists, labels, previews, checkboxes and mode controls. Clean on click with default settings and download a PNG or a ZIP under 4 GB with UTF-8 names. Support downloading again and choosing a new batch. Stream ZIPs to private browser storage where possible, falling back to blobs. Release results when resetting and reclaim abandoned temporary archives on the next visit.

Provide a standalone Windows executable with previews, batch selection and a choice of output folder. Label originals as hidden data, extra information, image properties only, nothing detected or unable to check. Count only the first two categories as removable metadata. Provide shortcuts for those two categories together and for hidden data alone. Windows alone offers Exact pixels (像素完全不变), which skips marked files. Support NaiClear.exe --clean INPUT OUTPUT_DIR [--exact].

During cleaning, check ancillary PNG chunks and trailing data. Check the least significant bits of straight alpha and RGB samples for stealth_pngcomp, stealth_pnginfo, stealth_rgbcomp, and stealth_rgbinfo. Scan by rows and columns from all four corners. Do not decompress hidden payloads.

Remove text, EXIF, provenance, unknown ancillary chunks and trailing data. Preserve IHDR, PLTE, tRNS and image properties including iCCP, gAMA, cHRM, sRGB and pHYs verbatim. If pHYs is absent, convert valid EXIF IFD0 density in inches or centimeters to the nearest whole pixels per meter. Leave unspecified density absent. Explain that ICC profiles may contain credits and removing EXIF orientation can affect viewing.

Copy unmarked IDAT data verbatim, including 16-bit and indexed files and alpha values of 254. Default cleaning may edit only the low bits covering a known marker, length, declared payload and recognized recovery data. Limit changes to 1 per affected value. Distinguish visually lossless results from exact pixels. Avoid premultiplied Canvas pixels when generating output.

Check each copy for matching dimensions, image properties, expected pixels, extra chunks, trailing bytes and known markers. Skip damaged, unsupported or oversized images and uncertain hidden data ranges. Preserve originals and avoid name collisions.

Include the complete source, icons, README, 0BSD license, and tests for both modes, reflections, rotations, nearly opaque pixels, 16-bit, indexed, interlaced, density, duplicate names and damaged files. Run the tests and report the results.
```

## Source and tests

The entire project is open source. See [web app](docs/), [Windows source and icon generator](src/), and [tests](tests/). Neither version requires third-party runtime packages.

**Web app** — Publish the `/docs` folder from the `main` branch on GitHub Pages, or serve that folder locally over HTTP. No build step is required. Run these tests with Node.js 24 or later.

```sh
node tests/web-core.mjs
node --test tests/zip.mjs
```

For an optional browser test, install Chrome and `playwright-core`. Run `node tests/browser-batch.mjs` to generate 220 synthetic images, verify the download, and record timings and memory metrics. Add `--count 5` for a quick run.

**Windows** — On 64-bit Windows with .NET Framework 4.8 and Windows PowerShell 5.1, run these commands from the repository root.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\scenarios.ps1 -Exe .\NaiClear.exe
node tests/web-core.mjs --exe .\NaiClear.exe  # Optional pixel comparison between both versions
```

## License

The [BSD Zero Clause License (0BSD)](LICENSE) allows you to use, copy, modify, sell, and redistribute this software without attribution. The software is provided as is, without warranty.

NaiClear is an independent project with no affiliation to NovelAI.

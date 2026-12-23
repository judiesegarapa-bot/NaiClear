<p align="center"><img src="docs/logo.svg" width="68" height="68" alt="NaiClear"></p>

# NaiClear · NovelAI PNG metadata cleaner

[简体中文](README.md) · **English**

**NaiClear only removes metadata from PNG images generated with NovelAI.** It processes files on your device, keeps the originals and never uploads images or displays or exports prompts.

[Open the web app](https://judiesegarapa-bot.github.io/NaiClear/) · [Download for Windows](https://github.com/judiesegarapa-bot/NaiClear/releases/latest/download/NaiClear.exe) · [Releases](https://github.com/judiesegarapa-bot/NaiClear/releases/latest) · [English user guide](USAGE.en.md)

## Choose a version

| Use case | How to start | Output |
| --- | --- | --- |
| Quick cleanup | Open the web app and click **清理并下载** (Clean and download) | One PNG or a ZIP of multiple images |
| Offline cleanup | Open the standalone `NaiClear.html` file in your browser | Same as the web app |
| Preview, filter by metadata, or choose a destination | Run `NaiClear.exe` on 64-bit Windows | Verified PNG copies in the `已清理` folder or a folder of your choice |

Drop PNGs, folders or both into the window. Only the top level of each folder is included. Both interfaces verify copies and number duplicate names. The [English guide](USAGE.en.md) explains the Simplified Chinese labels.

**Web and offline HTML** — Import shows the file count and total size. Cleaning starts on click. The app has no per-image labels, previews, mode selector, analytics or third-party scripts. Keep each ZIP under 4 GB. After downloading, click **重新下载** to download again or **重新选择** to release the result.

**Windows** — All eligible files start checked. Choose **只选有元数据的** for hidden or extra information, or **只选有隐藏的** for known hidden markers alone. Click **清理并另存** or press **Ctrl + Enter** to save. Requires .NET Framework 4.8.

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

Provide a static web app for GitHub Pages and a standalone HTML build for offline use. Show only the file count and total size on import. Omit preliminary inspection, lists, labels, previews, checkboxes and mode controls. Clean on click with default settings and download a PNG or a ZIP under 4 GB with UTF-8 names. Support downloading again and choosing a new batch. Stream ZIPs to private browser storage where possible, falling back to browser-managed download streams. Release results when resetting and reclaim abandoned temporary archives on the next visit.

Provide a standalone Windows executable with previews, batch selection and a choice of output folder. Label originals as hidden data, extra information, image properties only, nothing detected or unable to check. Count only the first two categories as removable metadata. Provide shortcuts for those two categories together and for hidden data alone. Windows alone offers Exact pixels (像素完全不变), which skips marked files. Support NaiClear.exe --clean INPUT OUTPUT_DIR [--exact].

During cleaning, check ancillary PNG chunks and trailing data. Check the least significant bits of straight alpha and RGB samples for stealth_pngcomp, stealth_pnginfo, stealth_rgbcomp, and stealth_rgbinfo. Scan by rows and columns from all four corners. Do not decompress hidden payloads.

Remove text, EXIF, provenance, unknown ancillary chunks and trailing data. Preserve IHDR, PLTE, tRNS and image properties including iCCP, gAMA, cHRM, sRGB and pHYs verbatim. If pHYs is absent, convert valid EXIF IFD0 density in inches or centimeters to the nearest whole pixels per meter. Leave unspecified density absent. Explain that ICC profiles may contain credits and removing EXIF orientation can affect viewing.

Copy unmarked IDAT data verbatim, including 16-bit and indexed files and alpha values of 254. Default cleaning may edit only the low bits covering a known marker, length, declared payload and recognized recovery data. Limit changes to 1 per affected value. Distinguish visually lossless results from exact pixels. Avoid premultiplied Canvas pixels when generating output.

Check each copy for matching dimensions, image properties, expected pixels, extra chunks, trailing bytes and known markers. Skip damaged, unsupported or oversized images and uncertain hidden data ranges. Preserve originals and avoid name collisions.

Include the complete source, icons, README, 0BSD license, and tests for both modes, reflections, rotations, nearly opaque pixels, 16-bit, indexed, interlaced, density, duplicate names and damaged files. Run the tests and report the results.
```

## Batch processing

Both versions process one image at a time. For common non-interlaced large images, detection, editing, and verification use strips of rows. Interlaced images and unusually narrow layouts may still need a full pixel buffer. Devices reporting less memory switch to strips sooner.

The web app streams ZIPs into private browser storage when available. Browsers may limit storage for local HTML files. In that case the app uses a download stream where supported. Peak memory depends on image size and browser behavior.

Windows loads thumbnails around the visible rows and checks a SHA-256 digest before reusing eligible scan results. A file that changes after import is scanned again. On battery power, under high system load, or on smaller processors, the app pauses briefly between images.

## Source and tests

The entire project is open source. See [web app](docs/), [Windows source and icon generator](src/), and [tests](tests/). Neither version requires third-party runtime packages.

**Web app** — Publish the `/docs` folder from the `main` branch on GitHub Pages, or serve that folder locally over HTTP. No build step is required. Run these tests with Node.js 24 or later.

```sh
node tests/web-core.mjs
node --test tests/zip.mjs
```

Run `node build-web.mjs` to package the offline app as a single `NaiClear.html` file. Open it in a current browser. The script accepts an alternative output name and leaves existing files untouched.

For an optional browser test, install Chrome and `playwright-core`. Run `node tests/browser-batch.mjs` to generate 220 synthetic images, verify the download, and record timings and page heap size. The page heap excludes workers, browser processes and temporary files. Add `--count 5` for a quick run. Use `node tests/browser-batch.mjs --html NaiClear.html --count 500` to test the standalone file in a disconnected browser.

**Windows** — On 64-bit Windows with .NET Framework 4.8 and Windows PowerShell 5.1, run these commands from the repository root.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\scenarios.ps1 -Exe .\NaiClear.exe
node tests/web-core.mjs --exe .\NaiClear.exe  # Optional pixel comparison between both versions
node tests/low-memory.mjs .\NaiClear.exe  # Large images, orientations, compression and pixel checks
```

## License

The [BSD Zero Clause License (0BSD)](LICENSE) allows you to use, copy, modify, sell, and redistribute this software without attribution. The software is provided as is, without warranty.

NaiClear is an independent project with no affiliation to NovelAI.

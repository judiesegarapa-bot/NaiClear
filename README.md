<p align="center"><img src="docs/logo.svg" width="68" height="68" alt="NaiClear"></p>

# NaiClear · NovelAI 元数据清理

**简体中文** · [English](README.en.md)

**这个项目只做一件事，清理 NovelAI 生成的 PNG 图片中的元数据。** 不提供提示词查看、参数提取、图片生成或其他工具。

[打开网页版](https://judiesegarapa-bot.github.io/NaiClear/) · [下载 Windows 版](https://github.com/judiesegarapa-bot/NaiClear/releases/latest/download/NaiClear.exe) · [使用说明](使用说明.md)

网页版和 Windows 版都在本机处理图片，不上传原图，也不修改原文件。网页不接入分析脚本或第三方服务。

## 怎么用

1. 拖入一张或多张 PNG，也可以把文件夹和图片一起拖入。文件夹只处理第一层。
2. 看每张原图的标识。默认全选，也可以点「只选有元数据的」或「只选有隐藏的」。
3. 点清理。程序会重新检查副本，通过后才交付。

| 版本 | 单张 | 多张 |
| --- | --- | --- |
| 网页版 | 下载清理后的 PNG | 下载一个 ZIP，重名文件自动编号 |
| Windows 版 | 另存为 PNG | 批量另存到「已清理」或指定目录 |

Windows 版只需下载一个 `NaiClear.exe`。网页版建议使用支持本地压缩的新版浏览器。大批量处理受设备内存限制，请按需分批。

## 哪些信息会被清除

| 原图标识 | 含义 |
| --- | --- |
| 有隐藏信息 | 透明通道或 RGB 中存在已知隐写标记，包括旋转、镜像后的标记 |
| 有附加信息 | 有文本、EXIF、来源记录等附加数据，未检出已知通道隐写 |
| 仅图片属性 | 只检测到物理分辨率、色彩配置等属性 |
| 未检出 | 没有发现以上标记或附加信息 |
| 无法判断 | 图片损坏、格式不支持或超过限制，跳过处理 |

程序只判断信息是否存在，不解压隐藏内容，不显示或导出提示词。输出 PNG 仅保留 `IHDR`、`IDAT` 和 `IEND`。透明度全为 254 或 255 时输出不透明 RGB 图片。清理已知通道隐写时，对应的通道数值最多变化 1。移除 ICC 配置可能影响显示颜色。

支持静态 PNG，位深不超过 8 位，每张最多 4000 万像素、256 MB。无法保证清除未知隐写或画面里的水印。**分享前请检查文件名**，特别是原文件名里写有提示词时。

## 【提示词】

这个工具很简单，DeepSeek 也能做。如果你想自己开发类似工具，把下面的提示词发给 DeepSeek 或其他编程 Agent 即可。

```text
请做一个完全开源的 NovelAI PNG 元数据清理工具。只做清理，不提供提示词查看、提取或导出。

做两个版本，一个是可部署到 GitHub Pages 的纯静态网页，一个是可双击运行的 Windows 程序。中文界面，支持多图、文件夹混合拖入，批量勾选，原图预览，以及只选有元数据或有隐藏信息的图片。全程在本机处理，禁止上传图片、记录图片内容或引入统计脚本。

每张图只显示有隐藏信息、有附加信息、仅图片属性、未检出或无法判断。检查 PNG 附加块和文件尾数据。对未预乘的原始像素按行、按列，从四个角检查透明通道和 RGB 最低位的 stealth_pngcomp、stealth_pnginfo、stealth_rgbcomp、stealth_rgbinfo 标记。不要解压隐写内容。

重建静态 PNG，只保留 IHDR、IDAT、IEND。不能只删除标头，要清理命中通道中的隐藏数据。透明度全为 254 或 255 时转为完全不透明。保留真实透明背景，未命中 RGB 隐写时 RGB 必须逐像素相同。命中隐写的通道最多改变 1。不要用 Canvas 预乘后的颜色做输出。

重新解码副本，复查尺寸、预期像素、附加块、文件尾和隐写标记。跳过损坏、不支持或超限文件并明确原因。保留原图，避免重名覆盖。网页单图下载 PNG，多图下载一个支持中文文件名的 ZIP。Windows 版批量另存指定目录。

提供完整源码、图标、README、0BSD 许可，以及覆盖普通、镜像、旋转、透明、调色板、重名和损坏图片的测试。运行测试并报告结果。
```

## 源码和验证

项目完全开源。网页源码在 [docs](docs/)，Windows 源码和图标生成脚本在 [src](src/)，测试在 [tests](tests/)。两个版本均无第三方运行时包。

**网页**直接将 `main` 分支的 `/docs` 目录发布到 GitHub Pages，无需构建。也可以在本地用静态 HTTP 服务器打开该目录。用 Node.js 24 或更新版本运行测试。

```sh
node tests/web-core.mjs
node --test tests/zip.mjs
```

**Windows** 在 64 位 Windows 上使用 .NET Framework 4.8 和 Windows PowerShell 5.1。在项目根目录执行以下命令。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\scenarios.ps1 -Exe .\NaiClear.exe
```

## 许可

采用 [0BSD 零条款许可证](LICENSE)。可以自由使用、复制、修改、商用和再发布，无需署名。软件按现状提供，不作担保。

本项目是独立工具，与 NovelAI 官方无隶属关系。

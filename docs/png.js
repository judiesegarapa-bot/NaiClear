// Work directly on unfiltered PNG samples. Canvas premultiplication can change
// RGB even at alpha 254. Do not reconstruct text or hidden payloads.
import { exifDensity } from './resolution.js?v=1.1.0';

const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const maxBytes = 256 * 1024 * 1024;
const properties = new Set(['pHYs', 'gAMA', 'cHRM', 'iCCP', 'sRGB', 'sBIT', 'bKGD', 'cICP', 'mDCV', 'cLLI',
  'sTER', 'pCAL', 'sCAL', 'oFFs', 'hIST']);
const adam7 = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]
];
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; ++k) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});

function crc(bytes, from, end) {
  let n = 0xffffffff;
  for (let i = from; i < end; ++i) n = crcTable[(n ^ bytes[i]) & 255] ^ (n >>> 8);
  return ~n >>> 0;
}

function requirePng(ok, message = 'PNG 数据不完整或格式有误') {
  if (!ok) throw new Error(message);
}

function parse(bytes) {
  requirePng(bytes instanceof Uint8Array && bytes.length >= 45 &&
    signature.every((v, i) => bytes[i] === v), '不是有效的 PNG');
  requirePng(bytes.length <= maxBytes, '文件过大，最大 256 MB');
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const info = { extra: false, properties: false, parts: [], before: [], after: [], idats: [] };
  let density = false, exif = null;
  let chunks = 0, endedData = false;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    requirePng(++chunks <= 100000, 'PNG 数据块过多');
    const size = data.getUint32(pos), start = pos + 8, end = start + size;
    requirePng(end + 4 <= bytes.length);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, start));
    requirePng(/^[A-Za-z]{4}$/.test(type), 'PNG 数据块名称异常');
    requirePng(crc(bytes, pos + 4, end) === data.getUint32(end), 'PNG 校验失败，文件可能损坏');
    requirePng(pos !== 8 || type === 'IHDR', '缺少 PNG 文件头');
    const chunk = bytes.subarray(pos, end + 4);
    if (info.parts.length && type !== 'IDAT') endedData = true;
    if (type === 'IHDR') {
      requirePng(pos === 8 && size === 13, 'PNG 文件头异常');
      info.width = data.getUint32(start);
      info.height = data.getUint32(start + 4);
      const [depth, color, compression, filter, interlace] = bytes.subarray(start + 8, end);
      requirePng(info.width && info.height && info.width * info.height <= 40000000,
        '尺寸超出范围，最多支持 4000 万像素');
      const channels = [1, 0, 3, 1, 2, 0, 4][color];
      requirePng(channels && (depth === 8 || (depth === 16 && color !== 3) ||
        ([0, 3].includes(color) && [1, 2, 4].includes(depth))) &&
        !compression && !filter && interlace <= 1, 'PNG 像素格式异常');
      Object.assign(info, { depth, color, interlace, channels });
    } else if (type === 'PLTE') {
      requirePng(!info.palette && !info.trans && !info.parts.length && ![0, 4].includes(info.color) &&
        size && !(size % 3) && size <= (info.color === 3 ? 3 << info.depth : 768), 'PNG 调色板异常');
      info.palette = bytes.subarray(start, end);
    } else if (type === 'tRNS') {
      requirePng(!info.trans && !info.parts.length && (
        (info.color === 3 && info.palette && size && size <= info.palette.length / 3) ||
        (info.color === 0 && size === 2 && data.getUint16(start) < (1 << info.depth)) ||
        (info.color === 2 && size === 6 && (info.depth === 16 || !(bytes[start] | bytes[start + 2] | bytes[start + 4])))
      ), 'PNG 透明度信息异常');
      info.trans = bytes.subarray(start, end);
    } else if (type === 'IDAT') {
      requirePng(!endedData && (info.color !== 3 || info.palette));
      info.parts.push(bytes.subarray(start, end));
      info.idats.push(chunk);
    } else if (type === 'IEND') {
      requirePng(!size && info.parts.length);
      if (end + 4 !== bytes.length) info.extra = true;
      if (!density && exif) {
        const fallback = exifDensity(exif);
        if (fallback) info.before.push(makeChunk('pHYs', [fallback], fallback.length));
      }
      info.after.push(chunk);
      return info;
    } else {
      requirePng(!['acTL', 'fcTL', 'fdAT'].includes(type), '不支持 APNG 动画');
      requirePng(bytes[pos + 4] & 32, '无法识别的关键数据块');
      if (properties.has(type)) {
        info.properties = true;
        if (type === 'pHYs') density = true;
      } else {
        info.extra = true;
        if (type === 'eXIf' && !exif) exif = bytes.subarray(start, end);
        pos = end + 4;
        continue;
      }
    }
    if (type !== 'IDAT') (info.parts.length ? info.after : info.before).push(chunk);
    pos = end + 4;
  }
  throw new Error('PNG 缺少结束标记');
}

// Limit the amount fed to the zlib transform at once. Stop as soon as the
// decompressor exceeds the exact number of bytes allowed by the PNG header.
async function transform(parts, inflate, limit) {
  const Codec = inflate ? globalThis.DecompressionStream : globalThis.CompressionStream;
  requirePng(Codec && globalThis.ReadableStream, '浏览器不支持本地压缩，请使用新版浏览器');
  let part = 0, offset = 0;
  const source = new ReadableStream({
    pull(controller) {
      while (part < parts.length && offset >= parts[part].length) { ++part; offset = 0; }
      if (part === parts.length) return controller.close();
      const next = parts[part].subarray(offset, offset + 65536);
      offset += next.length;
      controller.enqueue(next);
    }
  });
  const chunks = [], buffer = inflate ? new Uint8Array(limit) : null;
  let size = 0;
  try {
    const stream = source.pipeThrough(new Codec('deflate'));
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > limit) {
        await reader.cancel();
        throw new Error();
      }
      if (inflate) buffer.set(value, size);
      else chunks.push(value);
      size += value.length;
    }
  } catch {
    throw new Error(inflate ? 'PNG 像素解压失败或数据超出尺寸' : 'PNG 压缩失败');
  }
  if (!inflate) return { chunks, size };
  requirePng(size === limit, 'PNG 像素数据不完整');
  return buffer;
}

function paeth(left, above, corner) {
  const a = Math.abs(above - corner), b = Math.abs(left - corner);
  const c = Math.abs(left + above - 2 * corner);
  return a <= b && a <= c ? left : b <= c ? above : corner;
}

function unfilter(raw, pos, length, step, first) {
  const filter = raw[pos - 1];
  if (!filter) return;
  requirePng(filter <= 4, 'PNG 行滤镜无效');
  for (let i = pos; i < pos + length; ++i) {
    const left = i - pos >= step ? raw[i - step] : 0;
    const above = first ? 0 : raw[i - length - 1];
    const corner = first || i - pos < step ? 0 : raw[i - length - 1 - step];
    raw[i] += filter === 1 ? left : filter === 2 ? above :
      filter === 3 ? (left + above) >> 1 : paeth(left, above, corner);
  }
}

// Keep each Adam7 pass at its original precision and in its original order.
// The low three bits of x,y select the pass for any pixel in the image.
async function decode(bytes) {
  const info = parse(bytes);
  const { width, height, channels, depth, interlace, color, palette } = info;
  const passes = [], lookup = new Array(64);
  const bits = depth * channels, step = Math.ceil(bits / 8);
  let size = 0;
  for (const [x, y, dx, dy] of interlace ? adam7 : [[0, 0, 1, 1]]) {
    if (x >= width || y >= height) continue;
    const cols = Math.ceil((width - x) / dx);
    const length = Math.ceil(cols * bits / 8);
    const pass = { x, y, dx, dy, cols, length, start: size };
    passes.push(pass);
    size += (length + 1) * Math.ceil((height - y) / dy);
    for (let j = y; j < 8; j += dy) {
      for (let i = x; i < 8; i += dx) lookup[j * 8 + i] = pass;
    }
  }
  const raw = await transform(info.parts, true, size);
  for (const { y, dy, cols, length, start } of passes) {
    let pos = start + 1;
    for (let row = y; row < height; row += dy, pos += length + 1) {
      unfilter(raw, pos, length, step, row === y);
      if (color === 3 && palette.length < (3 << depth)) {
        for (let i = 0; i < cols * bits; i += bits) {
          const index = (raw[pos + (i >> 3)] >> (8 - depth - (i & 7))) & ((1 << depth) - 1);
          requirePng(index * 3 < palette.length, 'PNG 调色板索引异常');
        }
      }
    }
  }
  return Object.assign(info, { passes, lookup, raw, bits, step });
}

function coordinates(image, order, pixel) {
  const { width, height } = image;
  let x = order < 4 ? Math.floor(pixel / height) : pixel % width;
  let y = order < 4 ? pixel % height : Math.floor(pixel / width);
  if (order & 1) x = width - 1 - x;
  if (order & 2) y = height - 1 - y;
  const pass = image.lookup[(y & 7) * 8 + (x & 7)];
  const col = (x - pass.x) / pass.dx;
  const row = (y - pass.y) / pass.dy;
  const pos = pass.start + 1 + row * (pass.length + 1);
  return pos * 8 + col * image.bits;
}

// Sample a single component, including palette and transparency-key expansion
// for detection only. The two byte planes of 16-bit samples stay independent.
function sample(image, order, rgb, bit, plane = 0) {
  const { color, depth, channels, palette, trans, raw } = image;
  const start = coordinates(image, order, rgb ? Math.floor(bit / 3) : bit);
  const pos = Math.floor(start / 8);
  const channel = rgb ? bit % 3 : 3;
  const size = depth === 16 ? 2 : 1;
  if (color === 6 || (!rgb && color === 4)) {
    return raw[pos + (rgb ? channel : channels - 1) * size + plane];
  }
  const mask = (1 << depth) - 1;
  const value = depth < 8 ? (raw[pos] >> (8 - depth - (start & 7))) & mask : raw[pos];
  if (color === 3) return rgb ? palette[3 * value + channel] : (trans?.[value] ?? 255);
  if (rgb) {
    if (depth < 8) return value * 255 / mask;
    return raw[pos + (color === 2 ? channel * size : 0) + plane];
  }
  if (!trans) return 255;
  if (depth < 8) return value === trans[1] ? 0 : 255;
  for (let c = 0; c < channels; ++c) {
    const at = pos + c * size;
    const v = size === 2 ? raw[at] * 256 + raw[at + 1] : raw[at];
    if (v !== trans[c * 2] * 256 + trans[c * 2 + 1]) return 255;
  }
  return 0;
}

function readBits(image, order, rgb, plane, from, count) {
  let value = 0;
  for (let i = from; i < from + count; ++i) {
    value = value * 2 + (sample(image, order, rgb, i, plane) & 1);
  }
  return value;
}

// NovelAI stores optional recovery data after stealth_pngcomp. Only extend the
// range for an in-bounds length and the writer's opaque padding. Never decode it.
function withRecovery(image, order, end, capacity) {
  if (end + 32 > capacity) return end;
  const bits = readBits(image, order, false, 0, end, 32);
  const limit = end + 32 + bits;
  if (!bits || bits % 8 || limit > capacity) return end;
  for (let i = 0; i < limit; ++i) {
    if (sample(image, order, false, i) < 254) return end;
  }
  for (let i = limit; i < capacity; ++i) {
    if (sample(image, order, false, i) !== 255) return end;
  }
  return limit;
}

function markers(image) {
  const { width, height, depth, color, trans } = image;
  const found = [];
  for (const rgb of [false, true]) {
    const capacity = width * height * (rgb ? 3 : 1);
    if (capacity < 120 || (!rgb && color !== 4 && color !== 6 && !trans)) continue;
    const prefix = rgb ? 'stealth_rgb' : 'stealth_png';
    for (let plane = 0; plane < (depth === 16 ? 2 : 1); ++plane) {
      for (let order = 0; order < 8; ++order) {
        let marker = '';
        for (let bit = 0; bit < 120; bit += 8) {
          marker += String.fromCharCode(readBits(image, order, rgb, plane, bit, 8));
        }
        const bits = capacity >= 152 ? readBits(image, order, rgb, plane, 120, 32) : 0;
        let end = 152 + bits;
        const valid = bits > 0 && bits % 8 === 0 && end <= capacity;
        const known = marker === prefix + 'comp' || marker === prefix + 'info';
        if (!known && !(valid && bits >= 144 &&
            readBits(image, order, rgb, plane, 152, 24) === 0x1f8b08)) continue;
        let reason = '';
        if (!valid) reason = '隐藏数据长度异常，无法确定清理范围';
        else if (depth !== 8) reason = '该位深存在隐藏数据，已跳过以保留原始精度';
        else if (rgb ? !(color === 6 || (color === 2 && !trans)) : !(color === 6 || color === 4))
          reason = '无法在保留原始颜色和透明度格式的同时移除隐藏数据';
        else if (!rgb && marker !== prefix + 'info') end = withRecovery(image, order, end, capacity);
        found.push({ rgb, order, end, reason });
      }
    }
  }
  return found;
}

function describe(image, ranges) {
  const { width, height, extra, properties } = image;
  const alpha = ranges.some(r => !r.rgb), rgb = ranges.some(r => r.rgb);
  const reason = ranges.find(r => r.reason)?.reason || '';
  const type = ['灰度', '', 'RGB', '索引色', '灰度 + Alpha', '', 'RGBA'][image.color];
  const format = image.bits + ' 位 ' + type;
  return { width, height, format, hidden: alpha || rgb, extra, properties, alpha, rgb, canClean: !reason, reason };
}

function clear(image, ranges) {
  const { raw, channels } = image;
  for (const { rgb, order, end } of ranges) {
    for (let bit = 0; bit < end; ++bit) {
      const pixel = rgb ? Math.floor(bit / 3) : bit;
      const channel = rgb ? bit % 3 : channels - 1;
      const index = coordinates(image, order, pixel) / 8 + channel;
      const value = raw[index];
      raw[index] = (value & 254) | (value >> 7);
    }
  }
}

// Reapply each original filter against the updated rows. Keep row padding,
// pass layout and all non-target sample bytes unchanged.
function refilter({ raw, passes, height, step }) {
  const rows = new Uint8Array(raw.length);
  for (const { y, dy, length, start } of passes) {
    let pos = start + 1;
    for (let row = y; row < height; row += dy, pos += length + 1) {
      const filter = rows[pos - 1] = raw[pos - 1];
      if (!filter) {
        rows.set(raw.subarray(pos, pos + length), pos);
        continue;
      }
      for (let i = pos; i < pos + length; ++i) {
        const left = i - pos >= step ? raw[i - step] : 0;
        const above = row === y ? 0 : raw[i - length - 1];
        const corner = row === y || i - pos < step ? 0 : raw[i - length - 1 - step];
        const predictor = filter === 1 ? left : filter === 2 ? above :
          filter === 3 ? (left + above) >> 1 : paeth(left, above, corner);
        rows[i] = raw[i] - predictor;
      }
    }
  }
  return rows;
}

function makeChunk(name, parts, size) {
  const bytes = new Uint8Array(size + 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, size);
  for (let i = 0; i < 4; ++i) bytes[4 + i] = name.charCodeAt(i);
  let pos = 8;
  for (const part of parts) {
    bytes.set(part, pos);
    pos += part.length;
  }
  view.setUint32(pos, crc(bytes, 4, pos));
  return bytes;
}

function assemble({ before, after }, idats) {
  const parts = [signature, ...before, ...idats, ...after];
  const size = parts.reduce((total, part) => total + part.length, 0);
  requirePng(size <= maxBytes, '清理结果超出文件大小限制');
  const bytes = new Uint8Array(size);
  let pos = 0;
  for (const part of parts) {
    bytes.set(part, pos);
    pos += part.length;
  }
  return bytes;
}

function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; ++i) if (a[i] !== b[i]) return false;
  return true;
}

function sameChunks(a, b) {
  return a.length === b.length && a.every((part, i) => sameBytes(part, b[i]));
}

export async function inspect(bytes) {
  const image = await decode(bytes);
  return describe(image, markers(image));
}

export async function clean(bytes, { exact = false } = {}) {
  const image = await decode(bytes);
  const ranges = markers(image);
  const { hidden, reason } = describe(image, ranges);
  if (exact && hidden) throw new Error('检测到隐藏数据，逐像素保留模式已跳过此图');
  if (reason) throw new Error(reason);
  let idats = image.idats;
  if (hidden) {
    clear(image, ranges);
    const { chunks, size } = await transform([refilter(image)], false, maxBytes - 57);
    idats = [makeChunk('IDAT', chunks, size)];
  }
  const result = assemble(image, idats);
  // Identical IHDR, palette, transparency and compressed IDAT chunks prove
  // identical decoded pixels for the unchanged path, even for 16-bit images.
  const check = hidden ? await decode(result) : parse(result);
  requirePng(!check.extra && check.width === image.width && check.height === image.height &&
    sameChunks(image.before, check.before) && sameChunks(image.after, check.after), '图像属性复查未通过');
  if (hidden) {
    requirePng(sameBytes(image.raw, check.raw), '像素复查未通过');
    requirePng(!markers(check).length, '复查仍发现隐藏数据');
  } else {
    requirePng(sameChunks(image.idats, check.idats), '原始像素数据复查未通过');
  }
  return result;
}

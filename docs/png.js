// Work directly on unfiltered PNG samples. Canvas premultiplication can change
// RGB even at alpha 254. Do not reconstruct text or hidden payloads.
import { exifDensity } from './resolution.js?v=1.4.0';
import { crc32 as crc } from './crc.js?v=1.4.0';
import { encodeLiterals } from './literals.js?v=1.4.0';

const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const maxBytes = 256 * 1024 * 1024;
const stripThreshold = globalThis.navigator?.deviceMemory <= 4 ? 3 * 1048576 : 8 * 1048576;
const properties = new Set(['pHYs', 'gAMA', 'cHRM', 'iCCP', 'sRGB', 'sBIT', 'bKGD', 'cICP', 'mDCV', 'cLLI',
  'sTER', 'pCAL', 'sCAL', 'oFFs', 'hIST']);
const adam7 = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]
];

function requirePng(ok, message = 'PNG 数据不完整或格式有误') {
  if (!ok) throw new Error(message);
}

function parse(bytes) {
  requirePng(bytes instanceof Uint8Array && bytes.length >= 45 &&
    signature.every((v, i) => bytes[i] === v), '不是有效的 PNG');
  requirePng(bytes.length <= maxBytes, '文件过大，最大 256 MB');
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const info = { extra: false, parts: [], before: [], after: [], idats: [] };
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
function codecReader(parts, inflate, limit) {
  const Codec = inflate ? globalThis.DecompressionStream : globalThis.CompressionStream;
  requirePng(Codec && globalThis.ReadableStream, '浏览器不支持本地压缩，请使用新版浏览器');
  const iterator = parts[Symbol.iterator]();
  const windowSize = inflate && limit > stripThreshold ? 8192 : 65536;
  let part, offset = 0;
  const source = new ReadableStream({
    pull(controller) {
      while (!part || offset === part.length) {
        const item = iterator.next();
        if (item.done) return controller.close();
        part = item.value;
        offset = 0;
      }
      const next = part.subarray(offset, offset + windowSize);
      offset += next.length;
      controller.enqueue(next);
    },
    cancel() { return iterator.return?.(); }
  });
  return source.pipeThrough(new Codec('deflate')).getReader();
}

// DecompressionStream allocates fresh output buffers. Give them back as
// soon as a worker has consumed them, even when GC hasn't run yet.
let detachable = typeof WorkerGlobalScope !== 'undefined' && ArrayBuffer.prototype.transfer;
function releaseChunk(value) {
  if (detachable && value && value.byteLength === value.buffer.byteLength) {
    try { value.buffer.transfer(0); }
    catch { detachable = false; }
  }
}

async function transform(parts, inflate, limit, consume, scratch) {
  const chunks = [];
  let buffer;
  if (inflate && !consume) {
    if (scratch && limit <= stripThreshold) {
      if (!scratch.raw || scratch.raw.length < limit)
        scratch.raw = new Uint8Array(Math.ceil(limit / 1048576) * 1048576);
      buffer = scratch.raw.subarray(0, limit);
    } else buffer = new Uint8Array(limit);
  }
  let size = 0, mismatch = false;
  try {
    const reader = codecReader(parts, inflate, limit);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > limit) {
        await reader.cancel();
        throw new Error();
      }
      if (consume) {
        if (!consume(value)) {
          mismatch = true;
          await reader.cancel();
          break;
        }
      } else if (inflate) buffer.set(value, size);
      else chunks.push(value);
      size += value.length;
      if (inflate) releaseChunk(value);
    }
  } catch {
    throw new Error(inflate ? 'PNG 像素解压失败或数据超出尺寸' : 'PNG 压缩失败');
  }
  if (!inflate) return { chunks, size };
  requirePng(!mismatch, '像素复查未通过');
  requirePng(size === limit, 'PNG 像素数据不完整');
  return buffer;
}

function paeth(left, above, corner) {
  const a = Math.abs(above - corner), b = Math.abs(left - corner);
  const c = Math.abs(left + above - 2 * corner);
  return a <= b && a <= c ? left : b <= c ? above : corner;
}

function unfilter(raw, pos, length, step, prior, above) {
  const filter = raw[pos - 1];
  if (!filter) return;
  requirePng(filter <= 4, 'PNG 行滤镜无效');
  const end = pos + length;
  if (filter === 1 || (above < 0 && filter === 4)) {
    for (let i = pos + step; i < end; ++i) raw[i] += raw[i - step];
  } else if (above < 0) {
    if (filter === 3) for (let i = pos + step; i < end; ++i) raw[i] += raw[i - step] >> 1;
  } else if (filter === 2) {
    for (let i = pos; i < end; ++i) raw[i] += prior[above++];
  } else if (filter === 3) {
    for (let i = pos; i < pos + step; ++i) raw[i] += prior[above++] >> 1;
    for (let i = pos + step; i < end; ++i) raw[i] += (raw[i - step] + prior[above++]) >> 1;
  } else {
    for (let i = pos; i < pos + step; ++i) raw[i] += prior[above++];
    for (let i = pos + step; i < end; ++i, ++above) {
      raw[i] += paeth(raw[i - step], prior[above], prior[above - step]);
    }
  }
}

// The longest signature check reads 120 bits of tag, 32 of length and 24
// of gzip prefix. With both dimensions >= 176 the eight possible starts
// are entirely on the four outside edges, including rotated/flipped images.
const prefixPixels = 176;
function edgeSamples(image) {
  const { width, height, step } = image;
  const raw = new Uint8Array(prefixPixels * step * 8);
  function keep(line, pos, order, i, x) {
    const src = pos + x * step, dst = (order * prefixPixels + i) * step;
    for (let c = 0; c < step; c++) raw[dst + c] = line[src + c];
  }
  function add(line, pos, y) {
    if (y < prefixPixels) { keep(line, pos, 0, y, 0); keep(line, pos, 1, y, width - 1); }
    const bottom = height - y - 1;
    if (bottom < prefixPixels) { keep(line, pos, 2, bottom, 0); keep(line, pos, 3, bottom, width - 1); }
    if (!y || !bottom) for (let x = 0; x < prefixPixels; ++x) {
      keep(line, pos, y ? 6 : 4, x, x);
      keep(line, pos, y ? 7 : 5, x, width - 1 - x);
    }
  }
  return { add, read: alpha => markers({ ...image, raw, edges: true, alpha }) };
}

async function scanEdges(image, size, stride) {
  const { width, height, step, depth, color } = image;
  const edges = edgeSamples(image);
  let prev = new Uint8Array(stride), line = new Uint8Array(stride);
  let y = 0, used = 0, alpha;
  let nearOpaque = depth === 8 && (color === 4 || color === 6);
  await transform(image.parts, true, size, bytes => {
    for (let i = 0; i < bytes.length;) {
      const n = Math.min(stride - used, bytes.length - i);
      line.set(bytes.subarray(i, i + n), used);
      used += n;
      i += n;
      if (used < stride) break;
      unfilter(line, 1, stride - 1, step, prev, y ? 1 : -1);
      edges.add(line, 1, y);
      // Only the optional recovery field needs information outside the
      // eight starts. Keep one bit per pixel, and only for 254/255 alpha.
      if (nearOpaque) for (let j = step, p = y * width; j < stride; j += step, p++) {
        if (line[j] === 255) continue;
        if (line[j] < 254) { nearOpaque = false; alpha = null; break; }
        alpha ??= new Uint8Array(Math.ceil(width * height / 8));
        alpha[p >> 3] |= 1 << (p & 7);
      }
      const old = prev;
      prev = line;
      line = old;
      used = 0;
      y++;
    }
    return true;
  });
  return edges.read(alpha);
}

// Keep each Adam7 pass at its original precision and in its original order.
// The low three bits of x,y select the pass for any pixel in the image.
async function decode(bytes, scratch) {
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
  Object.assign(info, { passes, lookup, bits, step });
  if (!interlace && color !== 3 && depth >= 8 && width >= prefixPixels && height >= prefixPixels && size > stripThreshold) {
    const starts = await scanEdges(info, size, passes[0].length + 1);
    return { ...info, starts, size };
  }
  const raw = await transform(info.parts, true, size, null, scratch);
  for (const { y, dy, cols, length, start } of passes) {
    let pos = start + 1;
    for (let row = y; row < height; row += dy, pos += length + 1) {
      unfilter(raw, pos, length, step, raw, row === y ? -1 : pos - length - 1);
      if (color === 3 && palette.length < (3 << depth)) {
        for (let i = 0; i < cols * bits; i += bits) {
          const index = (raw[pos + (i >> 3)] >> (8 - depth - (i & 7))) & ((1 << depth) - 1);
          requirePng(index * 3 < palette.length, 'PNG 调色板索引异常');
        }
      }
    }
  }
  return Object.assign(info, { raw });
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

// Inverse of the scan order for an absolute pixel number. Use this only
// for non-opaque samples so transparent backgrounds can fail fast.
function packetPosition(width, height, order, p) {
  let x = p % width, y = Math.floor(p / width);
  if (order & 1) x = width - 1 - x;
  if (order & 2) y = height - 1 - y;
  return order < 4 ? x * height + y : y * width + x;
}

// Sample a single component, including palette and transparency-key expansion
// for detection only. The two byte planes of 16-bit samples stay independent.
function sample(image, order, rgb, bit, plane = 0) {
  const { color, depth, channels, palette, trans, raw } = image;
  const pixel = rgb ? Math.floor(bit / 3) : bit;
  const start = image.edges ? (order * prefixPixels + pixel) * image.bits : coordinates(image, order, pixel);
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
  if (image.edges) {
    const { alpha, width, height } = image;
    if (!alpha) return end;
    let length = 0;
    for (let i = end; i < end + 32; i++) {
      let x = order < 4 ? Math.floor(i / height) : i % width;
      let y = order < 4 ? i % height : Math.floor(i / width);
      if (order & 1) x = width - 1 - x;
      if (order & 2) y = height - 1 - y;
      const p = y * width + x;
      length = length * 2 + 1 - ((alpha[p >> 3] >> (p & 7)) & 1);
    }
    const limit = end + 32 + length;
    if (!length || length % 8 || limit > capacity) return end;
    for (let j = 0; j < alpha.length; ++j) {
      for (let m = alpha[j], p = j * 8; m; m >>= 1, p++) {
        if (!(m & 1)) continue;
        if (packetPosition(width, height, order, p) >= limit) return end;
      }
    }
    return limit;
  }
  const bits = readBits(image, order, false, 0, end, 32);
  const limit = end + 32 + bits;
  if (!bits || bits % 8 || limit > capacity) return end;
  if (!image.interlace) {
    const { raw, width, height, step } = image;
    let i = step;
    for (let p = 0; p < capacity; p += width, ++i) {
      for (let x = 0; x < width; x++, i += step) {
        if (raw[i] === 255) continue;
        if (raw[i] < 254 || packetPosition(width, height, order, p + x) >= limit) return end;
      }
    }
    return limit;
  }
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

function clear(image, ranges) {
  const { raw, channels } = image;
  if (!image.interlace) {
    const stride = image.width * channels + 1;
    for (let y = 0; y < image.height; ++y) clearRow(image, ranges, y, raw, y * stride);
    return;
  }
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

// Intersect each packet with a single scanline. A packet ending inside a
// pixel only affects its first one or two RGB channels in the scan order.
function clearRow(image, ranges, y, row, offset = 0) {
  const { width, height, step } = image;
  for (const { order, rgb, end } of ranges) {
    const column = order < 4, reverse = order & 1, channels = rgb ? 3 : 1;
    const line = order & 2 ? height - 1 - y : y;
    let bits = end - (column ? line : line * width) * channels;
    if (bits <= 0) continue;
    const delta = (column ? height : 1) * channels;
    const pixels = Math.min(width, Math.ceil(bits / delta));
    let p = offset + 1 + (reverse ? (width - 1) * step : 0) + (rgb ? 0 : step - 1);
    for (let x = 0; x < pixels; ++x, p += reverse ? -step : step, bits -= delta) {
      for (let c = 0; c < channels && c < bits; c++) {
        const value = row[p + c];
        row[p + c] = (value & 254) | (value >> 7);
      }
    }
  }
}

// Keep the original predictors independent of the edited ones. Replaying
// this iterator for verification compares every pixel without a full frame.
async function* strips(image, parts, ranges, encode, edges) {
  const { height, step, size } = image;
  const stride = image.passes[0].length + 1;
  const rows = Math.max(1, Math.floor(65536 / stride));
  const reader = codecReader(parts, true, size);
  let row = new Uint8Array(stride), prev = new Uint8Array(stride);
  let edited = encode && new Uint8Array(stride), above = encode && new Uint8Array(stride);
  const block = new Uint8Array(rows * stride);
  let input, pos = 0, done = false;
  try {
    for (let y = 0; y < height;) {
      const count = Math.min(height - y, rows);
      for (let j = 0; j < count; j++, y++) {
        for (let used = 0; used < stride;) {
          if (!input || pos === input.length) {
            releaseChunk(input);
            const chunk = await reader.read();
            requirePng(!chunk.done, 'PNG 像素数据不完整');
            input = chunk.value;
            pos = 0;
          }
          const n = Math.min(input.length - pos, stride - used);
          row.set(input.subarray(pos, pos + n), used);
          pos += n;
          used += n;
        }
        unfilter(row, 1, stride - 1, step, prev, y ? 1 : -1);
        const at = j * stride, filter = row[0];
        if (!encode) {
          block.set(row, at);
          if (ranges) clearRow(image, ranges, y, block, at);
          if (edges) edges.add(row, 1, y);
        }
        else {
          edited.set(row);
          clearRow(image, ranges, y, edited);
          block[at] = filter;
          if (!filter) block.set(edited, at);
          else for (let i = 1; i < stride; ++i) {
            const left = i > step ? edited[i - step] : 0;
            const up = above[i], corner = i > step ? above[i - step] : 0;
            const prediction = filter === 1 ? left : filter === 2 ? up :
              filter === 3 ? (left + up) >> 1 : paeth(left, up, corner);
            block[at + i] = edited[i] - prediction;
          }
          const previous = above; above = edited; edited = previous;
        }
        const t = prev; prev = row; row = t;
      }
      yield count === rows ? block : block.subarray(0, count * stride);
    }
    requirePng(pos === input.length && (await reader.read()).done, 'PNG 像素数据超出尺寸');
    done = true;
  } finally {
    releaseChunk(input);
    if (!done) await reader.cancel().catch(() => {});
  }
}

// Await each codec write before reusing the strip. A normal ReadableStream
// may prefetch and overwrite the previous block while it is still in use.
async function compressStrips(image, ranges) {
  const stream = new CompressionStream('deflate');
  const writer = stream.writable.getWriter();
  const chunks = [];
  let size = 0;
  const drain = stream.readable.pipeTo(new WritableStream({
    write(part) {
      size += part.length;
      requirePng(size <= maxBytes - 57, '清理结果超出文件大小限制');
      chunks.push(part);
    }
  }));
  try {
    await Promise.all([drain, (async () => {
      for await (const piece of strips(image, image.parts, ranges, true)) await writer.write(piece);
      await writer.close();
    })()]);
    return { size, chunks };
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

async function verifyStrips(image, ranges, check) {
  const edges = edgeSamples(image);
  const actual = strips(image, check.parts, null, false, edges);
  try {
    for await (const expected of strips(image, image.parts, ranges, false)) {
      const item = await actual.next();
      requirePng(!item.done && sameBytes(expected, item.value), '像素复查未通过');
    }
    requirePng((await actual.next()).done && !edges.read().length, '复查仍发现隐藏数据');
  } finally {
    await actual.return();
  }
}

// Feed compression a few rows at a time instead of allocating a second frame.
// Each group includes whole rows, with the original filter and Adam7 layout.
function* refilter({ raw, passes, height, step }, workspace) {
  for (const { y, dy, length, start } of passes) {
    const stride = length + 1, count = Math.ceil((height - y) / dy);
    const group = Math.max(1, Math.floor(65536 / stride));
    for (let row = 0; row < count; row += group) {
      const base = start + row * stride;
      const size = Math.min(group, count - row) * stride;
      const rows = workspace && size <= workspace.length ? workspace.subarray(0, size) : new Uint8Array(size);
      for (let at = 0; at < rows.length; at += stride) {
        const pos = base + at + 1, end = pos + length;
        const filter = rows[at] = raw[pos - 1];
        if (!filter) {
          rows.set(raw.subarray(pos, end), at + 1);
          continue;
        }
        const first = base + at === start;
        for (let i = pos; i < end; ++i) {
          const left = i - pos >= step ? raw[i - step] : 0;
          const above = first ? 0 : raw[i - stride];
          const corner = first || i - pos < step ? 0 : raw[i - stride - step];
          const predictor = filter === 1 ? left : filter === 2 ? above :
            filter === 3 ? (left + above) >> 1 : paeth(left, above, corner);
          rows[i - base] = raw[i] - predictor;
        }
      }
      yield rows;
    }
  }
}

// Check each reconstructed scanline before using it as a predictor. Previously
// verified rows are identical to raw, so verification needs just one spare row.
function verifyRows({ passes, raw, step }) {
  const line = new Uint8Array(Math.max(...passes.map(p => p.length)) + 1);
  let pass = 0, pos = 0, used = 0;
  return bytes => {
    for (let i = 0; i < bytes.length;) {
      const { length, start } = passes[pass];
      const take = Math.min(bytes.length - i, length + 1 - used);
      line.set(bytes.subarray(i, i + take), used);
      used += take;
      i += take;
      if (used <= length) break;
      if (line[0] !== raw[pos]) return false;
      unfilter(line, 1, length, step, raw, pos === start ? -1 : pos - length);
      for (let j = 1; j <= length; ++j) if (line[j] !== raw[pos + j]) return false;
      pos += length + 1;
      if (pos === passes[pass + 1]?.start) ++pass;
      used = 0;
    }
    return true;
  };
}

function writeChunk(bytes, start, name, parts, size) {
  const view = new DataView(bytes.buffer);
  view.setUint32(start, size);
  for (let i = 0; i < 4; ++i) bytes[start + 4 + i] = name.charCodeAt(i);
  let pos = start + 8;
  for (const part of parts) {
    bytes.set(part, pos);
    pos += part.length;
  }
  view.setUint32(pos, crc(bytes, start + 4, pos));
  return pos + 4;
}

function makeChunk(name, parts, size) {
  const bytes = new Uint8Array(size + 12);
  writeChunk(bytes, 0, name, parts, size);
  return bytes;
}

function assemble({ before, after, idats }, compressed) {
  const length = parts => parts.reduce((total, part) => total + part.length, 0);
  const dataSize = compressed ? compressed.size + 12 : length(idats);
  const size = signature.length + length(before) + dataSize + length(after);
  requirePng(size <= maxBytes, '清理结果超出文件大小限制');
  const bytes = new Uint8Array(size);
  let pos = 0;
  function copy(part) {
    bytes.set(part, pos);
    pos += part.length;
  }
  copy(signature);
  before.forEach(copy);
  if (compressed) pos = writeChunk(bytes, pos, 'IDAT', compressed.chunks, compressed.size);
  else idats.forEach(copy);
  after.forEach(copy);
  return bytes;
}

function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let i = 0;
  if (a.length >= 64) {
    const left = new DataView(a.buffer, a.byteOffset, a.length);
    const right = new DataView(b.buffer, b.byteOffset, b.length);
    for (; i <= a.length - 4; i += 4) if (left.getUint32(i, true) !== right.getUint32(i, true)) return false;
  }
  for (; i < a.length; ++i) if (a[i] !== b[i]) return false;
  return true;
}

function sameChunks(a, b) {
  return a.length === b.length && a.every((part, i) => sameBytes(part, b[i]));
}

// The worker can transfer an already-clean file unchanged. Other callers
// retain their input and receive a separate result even for clean files.
let spare;
export async function clean(bytes, owned = false) {
  const scratch = spare ?? { rows: new Uint8Array(65536) };
  spare = null;
  try { return await cleanImage(bytes, scratch, owned); }
  finally { spare = scratch; }
}

async function cleanImage(bytes, scratch, owned) {
  const image = await decode(bytes, scratch);
  const ranges = image.starts ?? markers(image);
  const hidden = ranges.length > 0;
  for (const { reason } of ranges) if (reason) throw new Error(reason);
  let result;
  if (!hidden && !image.extra && owned) return bytes;
  if (hidden && image.starts) {
    const compressed = await compressStrips(image, ranges);
    result = assemble(image, compressed);
    compressed.chunks.forEach(releaseChunk);
  } else if (hidden) {
    clear(image, ranges);
    const original = image.parts.reduce((total, part) => total + part.length, 0);
    const fast = encodeLiterals(refilter(image, scratch.rows), image.raw.length, original, scratch);
    const compressed = fast ?? await transform(refilter(image), false, maxBytes - 57);
    result = assemble(image, compressed);
    if (!fast) compressed.chunks.forEach(releaseChunk);
  } else {
    image.raw = null;
    result = assemble(image);
  }
  // Identical IHDR, palette, transparency and compressed IDAT chunks prove
  // identical decoded pixels for the unchanged path, even for 16-bit images.
  const check = parse(result);
  requirePng(!check.extra && check.width === image.width && check.height === image.height &&
    sameChunks(image.before, check.before) && sameChunks(image.after, check.after), '图像属性复查未通过');
  if (hidden && image.starts) {
    await verifyStrips(image, ranges, check);
  } else if (hidden) {
    await transform(check.parts, true, image.raw.length, verifyRows(image));
    requirePng(!markers(image).length, '复查仍发现隐藏数据');
  } else {
    requirePng(sameChunks(image.idats, check.idats), '原始像素数据复查未通过');
  }
  return result;
}

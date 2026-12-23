// Pure PNG codec for straight RGBA. Canvas premultiplication loses RGB precision
// even at alpha 254. Never parse text chunks or reconstruct a hidden payload.
const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const maxBytes = 256 * 1024 * 1024;
const properties = new Set(['pHYs', 'gAMA', 'cHRM', 'iCCP', 'sRGB', 'sBIT', 'bKGD', 'cICP', 'mDCV', 'cLLI']);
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

function parse(bytes, verify) {
  requirePng(bytes instanceof Uint8Array && bytes.length >= 45 &&
    signature.every((v, i) => bytes[i] === v), '不是有效的 PNG');
  requirePng(bytes.length <= maxBytes, '文件过大，最大 256 MB');
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const info = { extra: false, properties: false, parts: [] };
  let chunks = 0, endedData = false;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    requirePng(++chunks <= 100000, 'PNG 数据块过多');
    const size = data.getUint32(pos), start = pos + 8, end = start + size;
    requirePng(end + 4 <= bytes.length);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, start));
    requirePng(/^[A-Za-z]{4}$/.test(type), 'PNG 数据块名称异常');
    requirePng(crc(bytes, pos + 4, end) === data.getUint32(end), 'PNG 校验失败，文件可能损坏');
    requirePng(pos !== 8 || type === 'IHDR', '缺少 PNG 文件头');
    if (verify) requirePng(['IHDR', 'IDAT', 'IEND'].includes(type), '复查发现额外数据');
    if (info.parts.length && type !== 'IDAT') endedData = true;
    if (type === 'IHDR') {
      requirePng(pos === 8 && size === 13, 'PNG 文件头异常');
      info.width = data.getUint32(start);
      info.height = data.getUint32(start + 4);
      const [depth, color, compression, filter, interlace] = bytes.subarray(start + 8, end);
      requirePng(info.width && info.height && info.width * info.height <= 40000000,
        '尺寸超出范围，最多支持 4000 万像素');
      requirePng(depth <= 8, '跳过高位深 PNG，以免降低精度');
      const channels = [1, 0, 3, 1, 2, 0, 4][color];
      requirePng(channels && (depth === 8 || ([0, 3].includes(color) && [1, 2, 4].includes(depth))) &&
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
        (info.color === 2 && size === 6 && !(bytes[start] | bytes[start + 2] | bytes[start + 4]))
      ), 'PNG 透明度信息异常');
      info.trans = bytes.subarray(start, end);
    } else if (type === 'IDAT') {
      requirePng(!endedData && (info.color !== 3 || info.palette));
      info.parts.push(bytes.subarray(start, end));
    } else if (type === 'IEND') {
      requirePng(!size && info.parts.length);
      if (end + 4 !== bytes.length) info.extra = true;
      return info;
    } else {
      requirePng(!['acTL', 'fcTL', 'fdAT'].includes(type), '不支持 APNG 动画');
      requirePng(bytes[pos + 4] & 32, '无法识别的关键数据块');
      if (properties.has(type)) info.properties = true;
      else info.extra = true;
    }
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

async function decode(bytes, verify = false) {
  const info = parse(bytes, verify);
  const { width, height, color, depth, channels, palette, trans, interlace, extra, properties } = info;
  const passes = [];
  const bits = depth * channels, mask = (1 << depth) - 1;
  let size = 0;
  for (const [x, y, dx, dy] of interlace ? adam7 : [[0, 0, 1, 1]]) {
    if (x >= width || y >= height) continue;
    const length = Math.ceil(Math.ceil((width - x) / dx) * bits / 8);
    size += (length + 1) * Math.ceil((height - y) / dy);
    passes.push({ x, y, dx, dy, length });
  }
  const raw = await transform(info.parts, true, size);
  const pixels = new Uint8Array(width * height * 4);
  let minAlpha = 255, pos = 0;
  for (const { x, y, dx, dy, length } of passes) {
    for (let row = y; row < height; row += dy) {
      unfilter(raw, ++pos, length, Math.ceil(bits / 8), row === y);
      let p = (row * width + x) * 4;
      if (color === 6 && dx === 1) {
        pixels.set(raw.subarray(pos, pos + length), p);
        for (let i = p + 3; i < p + length; i += 4) minAlpha = Math.min(minAlpha, pixels[i]);
      } else {
        let bit = 0;
        for (let col = x; col < width; col += dx, p += 4 * dx, bit += bits) {
          const i = pos + (bit >> 3);
          let alpha = 255;
          if (color === 2 || color === 6) {
            pixels[p] = raw[i];
            pixels[p + 1] = raw[i + 1];
            pixels[p + 2] = raw[i + 2];
            if (color === 6) alpha = raw[i + 3];
            else if (trans && raw[i] === trans[1] && raw[i + 1] === trans[3] && raw[i + 2] === trans[5]) alpha = 0;
          } else {
            const sample = (raw[i] >> (8 - depth - (bit & 7))) & mask;
            if (color === 3) {
              requirePng(sample * 3 < palette.length, 'PNG 调色板索引异常');
              pixels[p] = palette[sample * 3];
              pixels[p + 1] = palette[sample * 3 + 1];
              pixels[p + 2] = palette[sample * 3 + 2];
              if (trans && sample < trans.length) alpha = trans[sample];
            } else {
              pixels[p] = pixels[p + 1] = pixels[p + 2] = sample * 255 / mask;
              if (color === 4) alpha = raw[i + 1];
              else if (trans && sample === trans[1]) alpha = 0;
            }
          }
          pixels[p + 3] = alpha;
          minAlpha = Math.min(minAlpha, alpha);
        }
      }
      pos += length;
    }
  }
  return { width, height, pixels, minAlpha, extra, properties };
}

// Only look at the fixed signature and possible damaged-header gzip marker.
function hasMarker({ width, height, pixels, minAlpha }, rgb) {
  const channels = rgb ? 3 : 1, capacity = Math.floor(width * height * channels / 8);
  if (capacity < 15 || (!rgb && minAlpha === 255)) return false;
  const prefix = rgb ? 'stealth_rgb' : 'stealth_png';
  for (let order = 0; order < 8; ++order) {
    const head = new Uint8Array(Math.min(22, capacity));
    for (let i = 0; i < head.length * 8; ++i) {
      const pixel = Math.floor(i / channels);
      let x = order < 4 ? Math.floor(pixel / height) : pixel % width;
      let y = order < 4 ? pixel % height : Math.floor(pixel / width);
      if (order & 1) x = width - 1 - x;
      if (order & 2) y = height - 1 - y;
      const index = (y * width + x) * 4 + (rgb ? i % 3 : 3);
      head[i >> 3] |= (pixels[index] & 1) << (7 - (i & 7));
    }
    const marker = String.fromCharCode(...head.subarray(0, 15));
    if (marker === prefix + 'comp' || marker === prefix + 'info') return true;
    if (head[19] === 31 && head[20] === 139 && head[21] === 8) {
      const bits = new DataView(head.buffer).getUint32(15);
      if (!(bits & 7) && bits >= 144 && bits / 8 <= capacity - 19) return true;
    }
  }
  return false;
}

function describe(image) {
  const { width, height, extra, properties } = image;
  const alpha = hasMarker(image, false), rgb = hasMarker(image, true);
  return { width, height, hidden: alpha || rgb, extra, properties, alpha, rgb };
}

function normalize(value) {
  return (value & 254) | (value >> 7);
}

function clear(image) {
  const { pixels, minAlpha } = image;
  const { alpha, rgb } = describe(image);
  const normalizeAlpha = minAlpha >= 254 || alpha;
  if (!normalizeAlpha && !rgb) return;
  for (let p = 0; p < pixels.length; p += 4) {
    if (normalizeAlpha) pixels[p + 3] = normalize(pixels[p + 3]);
    if (rgb) {
      pixels[p] = normalize(pixels[p]);
      pixels[p + 1] = normalize(pixels[p + 1]);
      pixels[p + 2] = normalize(pixels[p + 2]);
    }
  }
  if (normalizeAlpha) image.minAlpha = normalize(minAlpha);
}

async function encode({ width, height, pixels, minAlpha }) {
  const channels = minAlpha === 255 ? 3 : 4;
  const stride = width * channels + 1;
  const rows = new Uint8Array(height * stride);
  // Sub for the first row, then Paeth. Predict from the original RGBA
  // buffer so that dropping an opaque alpha never changes the RGB values.
  for (let y = 0, p = 0, j = 0; y < height; ++y) {
    rows[j++] = y ? 4 : 1;
    for (let x = 0; x < width; ++x, p += 4) {
      for (let c = 0; c < channels; ++c) {
        const i = p + c;
        const left = x ? pixels[i - 4] : 0;
        const up = i - width * 4;
        rows[j++] = pixels[i] - (y ? paeth(left, pixels[up], x ? pixels[up - 4] : 0) : left);
      }
    }
  }
  const { chunks, size } = await transform([rows], false, maxBytes - 57);
  const output = new Uint8Array(size + 57);
  const view = new DataView(output.buffer);
  output.set(signature);
  let offset = 8;
  function chunk(name, length, parts) {
    view.setUint32(offset, length);
    const start = offset + 4;
    for (let i = 0; i < 4; ++i) output[start + i] = name.charCodeAt(i);
    offset += 8;
    for (const part of parts) {
      output.set(part, offset);
      offset += part.length;
    }
    view.setUint32(offset, crc(output, start, offset));
    offset += 4;
  }
  const header = new Uint8Array(13);
  const fields = new DataView(header.buffer);
  fields.setUint32(0, width);
  fields.setUint32(4, height);
  header[8] = 8;
  header[9] = channels === 3 ? 2 : 6;
  chunk('IHDR', 13, [header]);
  chunk('IDAT', size, chunks);
  chunk('IEND', 0, []);
  return output;
}

export async function inspect(bytes) {
  return describe(await decode(bytes));
}

export async function clean(bytes) {
  const original = await decode(bytes);
  clear(original);
  const result = await encode(original);
  const check = await decode(result, true);
  requirePng(!check.extra && !check.properties && !describe(check).hidden &&
    check.width === original.width && check.height === original.height &&
    check.minAlpha === original.minAlpha, '清理复查未通过');
  for (let i = 0; i < check.pixels.length; ++i) {
    if (check.pixels[i] !== original.pixels[i]) throw new Error('像素复查未通过');
  }
  return result;
}

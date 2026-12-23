// node tests/web-core.mjs [--input originals --output empty-directory]
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, deflateSync, gzipSync, inflateSync } from 'node:zlib';
import { inspect, clean } from '../docs/png.js';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const cat = (...items) => Buffer.concat(items);
const uint = n => Buffer.from([n >>> 24, n >>> 16, n >>> 8, n]);
function chunk(type, bytes = []) {
  const body = cat(Buffer.from(type), Buffer.from(bytes));
  return cat(uint(body.length - 4), body, uint(crc32(body)));
}

function png(w, h, type, raw, { depth = 8, interlaced = 0, chunks = [], tail = [] } = {}) {
  const header = cat(uint(w), uint(h), Buffer.from([depth, type, 0, 0, interlaced]));
  const compressed = deflateSync(Buffer.from(raw));
  return cat(signature, chunk('IHDR', header), ...chunks, chunk('IDAT', compressed.subarray(0, 3)),
    chunk('IDAT', compressed.subarray(3)), chunk('IEND'), Buffer.from(tail));
}

// Independent decoder for the two output formats. Check every CRC, row and byte.
function predictor(filter, a, b, c) {
  if (filter < 4) return [0, a, b, (a + b) >> 1][filter];
  assert.equal(filter, 4);
  const da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}

function decode(bytes, w, h, channels) {
  const buf = Buffer.from(bytes);
  assert.ok(signature.equals(buf.subarray(0, 8)));
  const data = [];
  let pos = 8;
  for (;;) {
    const size = buf.readUInt32BE(pos);
    const name = buf.toString('latin1', pos + 4, pos + 8);
    const end = pos + 8 + size;
    assert.equal(crc32(buf.subarray(pos + 4, end)), buf.readUInt32BE(end));
    const body = buf.subarray(pos + 8, end);
    if (pos === 8) {
      assert.equal(name, 'IHDR');
      assert.deepEqual(body, cat(uint(w), uint(h), Buffer.from([8, channels === 3 ? 2 : 6, 0, 0, 0])));
    } else if (name === 'IEND') {
      assert.equal(size, 0);
      assert.equal(end + 4, buf.length);
      break;
    } else {
      assert.equal(name, 'IDAT');
      data.push(body);
    }
    pos = end + 4;
  }
  const stride = w * channels;
  const raw = inflateSync(Buffer.concat(data));
  assert.equal(raw.length, h * (1 + stride));
  const pixels = Buffer.alloc(stride * h);
  for (let y = 0, p = 0, i = 0; y < h; y++) {
    const filter = raw[p++];
    for (let x = 0; x < stride; x++, i++) {
      const left = x < channels ? 0 : pixels[i - channels];
      const up = y ? pixels[i - stride] : 0;
      const corner = y && x >= channels ? pixels[i - stride - channels] : 0;
      pixels[i] = raw[p++] + predictor(filter, left, up, corner);
    }
  }
  return pixels;
}

const normalize = n => (n & 254) | (n >>> 7);
let valid = 0, invalid = 0;
async function check(bytes, w, h, rgba, { alpha = false, rgb = false, extra = false, properties = false } = {}) {
  const original = Uint8Array.from(bytes);
  const input = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
  const empty = { width: w, height: h, hidden: false, alpha: false, rgb: false, extra: false, properties: false };
  assert.deepEqual(await inspect(input), { ...empty, hidden: alpha || rgb, alpha, rgb, extra, properties });
  assert.deepEqual(input, original);
  const output = await clean(input);
  assert.ok(output instanceof Uint8Array);
  assert.deepEqual(input, original);
  assert.deepEqual(await inspect(output), empty);
  assert.equal(rgba.length, 4 * w * h);
  const opaque = rgba.every((n, i) => i % 4 !== 3 || n >= 254);
  const expected = rgba.map((n, i) => (i % 4 === 3 ? alpha : rgb) ? normalize(n) : n);
  const pixels = decode(output, w, h, opaque ? 3 : 4);
  assert.deepEqual(pixels, Buffer.from(opaque ? expected.filter((_, i) => i % 4 !== 3) : expected));
  valid++;
}

const W = 43, H = 37;
function embed(pixels, orientation, rgb, compressed, erased) {
  const text = Buffer.from('{"Description":"synthetic-test-only"}');
  const body = compressed ? gzipSync(text) : text;
  const name = 'stealth_' + (rgb ? 'rgb' : 'png') + (compressed ? 'comp' : 'info');
  const packet = cat(erased ? Buffer.alloc(15) : Buffer.from(name), uint(8 * body.length), body);
  const bits = rgb ? 3 : 1;
  assert.ok(packet.length * 8 <= W * H * bits);
  for (let n = 0; n < packet.length * 8; n++) {
    const k = Math.floor(n / bits);
    let x = orientation < 4 ? Math.floor(k / H) : k % W;
    let y = orientation < 4 ? k % H : Math.floor(k / W);
    if (orientation & 1) x = W - 1 - x;
    if (orientation & 2) y = H - 1 - y;
    const i = (y * W + x) * 4 + (rgb ? n % 3 : 3);
    pixels[i] = (pixels[i] & 254) | ((packet[n >> 3] >>> (7 - (n % 8))) & 1);
  }
}

async function image(orientation, { alpha = false, rgb = false, transparent = false, erased = false } = {}) {
  const pixels = Buffer.alloc(W * H * 4);
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = i % 4 === 3 ? (transparent ? i >> 2 : 255) : i * 73 + (i >> 2);
  }
  const compressed = erased || orientation % 2 === 0;
  if (alpha) embed(pixels, orientation, false, compressed, erased);
  if (rgb) embed(pixels, 7 - orientation, true, compressed, erased);
  const rgba = alpha || transparent;
  const channels = rgba ? 4 : 3;
  const samples = rgba ? pixels : pixels.filter((_, i) => i % 4 !== 3);
  const row = W * channels, raw = Buffer.alloc((row + 1) * H);
  for (let y = 0, i = 0, p = 0; y < H; y++) {
    const filter = raw[p++] = y % 5;
    for (let x = 0; x < row; x++, i++) {
      raw[p++] = samples[i] - predictor(filter, x >= channels ? samples[i - channels] : 0,
        y ? samples[i - row] : 0, y && x >= channels ? samples[i - row - channels] : 0);
    }
  }
  await check(png(W, H, rgba ? 6 : 2, raw), W, H, pixels, { alpha, rgb });
}

for (let i = 0; i < 8; i++) {
  await image(i, { alpha: true });
  await image(i, { rgb: true });
}
await image(0, { transparent: true });
await image(2, { transparent: true, alpha: true });
await image(3, { transparent: true, rgb: true });
await image(7, { transparent: true, alpha: true, rgb: true });
await image(1, { erased: true, transparent: true, alpha: true, rgb: true });

const sample = Buffer.from([0, 19, 20, 21, 254]);
const phys = chunk('pHYs', [0, 0, 14, 196, 0, 0, 14, 196, 1]);
const text = chunk('tEXt', Buffer.from('Description\0test'));
const international = chunk('iTXt', cat(Buffer.from('Description\0\x01\0\0\0'), deflateSync('test')));
for (const [chunks, tail, extra, properties] of [
  [[], [], false, false], [[phys], [], false, true], [[text], [], true, false],
  [[international, phys], [], true, true], [[], [1, 2, 3], true, false],
]) {
  await check(png(1, 1, 6, sample, { chunks, tail }), 1, 1, sample.subarray(1), { extra, properties });
}

// Packed samples, row padding, unused palette entries and straight alpha at zero.
const palette = chunk('PLTE', [1, 2, 3, 23, 24, 25, 11, 12, 13, 5, 6, 7]);
await check(png(3, 1, 3, [0, 0x18], { depth: 2, chunks: [palette, chunk('tRNS', [0, 127])] }),
  3, 1, [1, 2, 3, 0, 23, 24, 25, 127, 11, 12, 13, 255]);
await check(png(3, 1, 0, [0, 0xa0], { depth: 1, chunks: [chunk('tRNS', [0, 0])] }),
  3, 1, [255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255]);
await check(png(2, 1, 4, [0, 70, 0, 128, 192]), 2, 1, [70, 70, 70, 0, 128, 128, 128, 192]);
await check(png(1, 1, 2, [0, 8, 9, 10], { chunks: [chunk('tRNS', [0, 8, 0, 9, 0, 10])] }),
  1, 1, [8, 9, 10, 0]);
// 3x3 Adam7 grayscale. Passes 2 and 3 are empty.
await check(png(3, 3, 0, [0, 1, 0, 3, 0, 7, 9, 0, 2, 0, 8, 0, 4, 5, 6], { interlaced: 1 }),
  3, 3, Array.from({ length: 9 }, (_, i) => [i + 1, i + 1, i + 1, 255]).flat());

const good = png(1, 1, 6, sample);
const badCRC = Buffer.from(good);
badCRC[29] ^= 1;
for (const bytes of [
  Buffer.alloc(0), signature, good.subarray(1), good.subarray(0, -12), badCRC,
  png(0, 1, 6, sample), png(99999, 99999, 6, sample), png(1, 1, 6, Buffer.alloc(9), { depth: 16 }),
  png(1, 1, 6, sample, { chunks: [chunk('acTL', cat(uint(1), uint(0)))] }),
  png(1, 1, 6, [5, 1, 2, 3, 4]), png(1, 1, 6, [0, 1]), png(1, 1, 3, [0, 0]),
  png(1, 1, 3, [0, 4], { chunks: [palette] }),
]) {
  for (const run of [inspect, clean]) await assert.rejects(async () => run(Uint8Array.from(bytes)));
  invalid++;
}
console.log('PASS synthetic PNG tests:', valid, 'valid,', invalid, 'rejected.');

const { values: { input, output } } = parseArgs({ options: { input: { type: 'string' }, output: { type: 'string' } } });
if (input !== undefined || output !== undefined) {
  assert.ok(input && output, 'Specify both --input and --output.');
  let count = 0;
  try {
    const files = (await readdir(input, { withFileTypes: true })).filter(f => f.isFile() && /\.png$/i.test(f.name));
    if (!files.length) throw new Error();
    await mkdir(output, { recursive: true });
    if ((await readdir(output)).length) throw new Error();
    for (const entry of files) {
      const original = await readFile(join(input, entry.name));
      const bytes = Uint8Array.from(original);
      const cleaned = await clean(bytes);
      if (!original.equals(bytes)) throw new Error();
      await writeFile(join(output, entry.name), cleaned, { flag: 'wx' });
      count++;
    }
    console.log('PASS local PNG copies:', count);
  } catch {
    console.error('Batch stopped after', count, 'copies. Use a readable PNG folder and an empty writable output folder.');
    process.exitCode = 1;
  }
}

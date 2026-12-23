// node tests/web-core.mjs [--exe path-to-NaiClear.exe] [--input originals --output empty-directory]
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { crc32, deflateSync, gzipSync, inflateSync } from 'node:zlib';
import { inspect, clean } from '../docs/png.js';

const { values: { input: localInput, output: localOutput, exe } } = parseArgs({
  options: { input: { type: 'string' }, output: { type: 'string' }, exe: { type: 'string' } }
});
const desktopCases = [];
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

// Decode independently of the web codec, including packed samples and Adam7.
const passes = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
const rows = [[0, 0, 1, 1]];
function predictor(filter, a, b, c) {
  if (filter < 4) return [0, a, b, (a + b) >> 1][filter];
  assert.equal(filter, 4);
  const da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}

function readChunks(bytes, allowTail = false) {
  const buf = Buffer.from(bytes);
  assert.ok(signature.equals(buf.subarray(0, 8)));
  const chunks = [];
  let pos = 8;
  for (;;) {
    const size = buf.readUInt32BE(pos);
    const name = buf.toString('latin1', pos + 4, pos + 8);
    const end = pos + 8 + size;
    assert.equal(crc32(buf.subarray(pos + 4, end)), buf.readUInt32BE(end));
    chunks.push({ name, body: buf.subarray(pos + 8, end), bytes: buf.subarray(pos, end + 4) });
    if (name === 'IEND') {
      assert.equal(size, 0);
      if (!allowTail) assert.equal(end + 4, buf.length);
      return chunks;
    }
    pos = end + 4;
  }
}

function decode(chunks, w, h) {
  const field = name => chunks.find(c => c.name === name)?.body;
  const hdr = field('IHDR'), palette = field('PLTE'), trans = field('tRNS');
  const depth = hdr[8], type = hdr[9], channels = [1, 0, 3, 1, 2, 0, 4][type];
  const step = Math.ceil(channels * depth / 8), max = depth === 16 ? 65535 : 255;
  const raw = inflateSync(Buffer.concat(chunks.filter(c => c.name === 'IDAT').map(c => c.body)));
  const pixels = new Array(w * h * 4);
  let p = 0;
  for (const [x0, y0, dx, dy] of hdr[12] ? passes : rows) {
    if (x0 >= w || y0 >= h) continue;
    const stride = Math.ceil(Math.ceil((w - x0) / dx) * channels * depth / 8);
    let prev = Buffer.alloc(stride);
    for (let y = y0; y < h; y += dy) {
      const filter = raw[p++], line = Buffer.alloc(stride);
      for (let i = 0; i < stride; i++) {
        line[i] = raw[p++] + predictor(filter, line[i - step] ?? 0, prev[i], prev[i - step] ?? 0);
      }
      prev = line;
      for (let x = x0, i = 0; x < w; x += dx, i += channels) {
        const sample = n => depth === 16 ? line.readUInt16BE(n * 2) :
          (line[(n * depth) >> 3] >> (8 - depth - (n * depth % 8))) & ((1 << depth) - 1);
        const gray = type === 0 || type === 4;
        const first = sample(i);
        const r = gray ? first * max / ((1 << depth) - 1) : type === 3 ? palette[3 * first] : first;
        const g = gray ? r : type === 3 ? palette[3 * first + 1] : sample(i + 1);
        const b = gray ? r : type === 3 ? palette[3 * first + 2] : sample(i + 2);
        let a = max;
        if (type === 3) a = trans?.[first] ?? max;
        else if (type === 4 || type === 6) a = sample(i + channels - 1);
        else if (trans && [first, g, b].slice(0, channels).every((v, c) => v === trans.readUInt16BE(2 * c))) a = 0;
        const k = (y * w + x) * 4;
        pixels[k] = r; pixels[k + 1] = g; pixels[k + 2] = b; pixels[k + 3] = a;
      }
    }
  }
  assert.equal(p, raw.length);
  return pixels;
}

const normalize = n => (n & 254) | (n >>> 7);
let valid = 0, invalid = 0;
async function check(bytes, w, h, rgba, { alpha = false, rgb = false, extra = false,
  properties = false, finalProperties = properties, kept = [], targets = new Set() } = {}) {
  const original = Uint8Array.from(bytes);
  const input = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
  const [channels, name] = { 0: [1, '灰度'], 2: [3, 'RGB'], 3: [1, '索引色'],
    4: [2, '灰度 + Alpha'], 6: [4, 'RGBA'] }[input[25]];
  const format = (input[24] * channels) + ' 位 ' + name;
  const empty = { width: w, height: h, format, hidden: false, alpha: false, rgb: false, extra: false,
    properties: finalProperties, canClean: true, reason: '' };
  assert.deepEqual(await inspect(input), { ...empty, hidden: alpha || rgb, alpha, rgb, extra, properties });
  assert.deepEqual(input, original);
  const output = await clean(input);
  assert.ok(output instanceof Uint8Array);
  const before = readChunks(original, true), after = readChunks(output);
  const idats = chunks => chunks.filter(c => c.name === 'IDAT').map(c => c.bytes);
  assert.deepEqual(after.filter(c => c.name !== 'IDAT').map(c => c.bytes),
    [before[0].bytes, ...kept, chunk('IEND')]);
  assert.equal(after[1 + kept.length].name, 'IDAT');
  if (alpha || rgb) {
    await assert.rejects(clean(input, { exact: true }));
    assert.ok(targets.size > 0);
  } else {
    assert.deepEqual(idats(after), idats(before));
    assert.deepEqual(await clean(input, { exact: true }), output);
  }
  assert.deepEqual(input, original);
  assert.deepEqual(await inspect(output), empty);
  assert.equal(rgba.length, 4 * w * h);
  assert.deepEqual(decode(before, w, h), Array.from(rgba));
  const expected = Array.from(rgba, (n, i) => targets.has(i) ? normalize(n) : n);
  assert.deepEqual(decode(after, w, h), expected);
  if (exe) desktopCases.push({ bytes, expected, after, w, h, marked: alpha || rgb });
  valid++;
}

const W = 43, H = 37;
function embed(pixels, targets, orientation, rgb, compressed, erased, recovery, declaredBits) {
  const text = Buffer.from('{"Description":"synthetic-test-only"}');
  const body = compressed ? gzipSync(text) : text;
  const name = 'stealth_' + (rgb ? 'rgb' : 'png') + (compressed ? 'comp' : 'info');
  const main = cat(erased ? Buffer.alloc(15) : Buffer.from(name), uint(declaredBits ?? (8 * body.length)), body);
  const packet = !recovery ? main : cat(main, uint(recovery === 'invalid' ? 0xffffffff : 24), Buffer.from([9, 7, 22]));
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
    if (n < main.length * 8 || recovery === 'valid') targets.add(i);
  }
}

const sample = Buffer.from([0, 19, 20, 21, 254]);
const phys = chunk('pHYs', [0, 0, 14, 196, 0, 0, 14, 196, 1]);
const gamma = chunk('gAMA', uint(45455));
const profile = chunk('iCCP', cat(Buffer.from('Test\0\0'), deflateSync('synthetic-profile')));
const text = chunk('tEXt', Buffer.from('Description\0test'));
const international = chunk('iTXt', cat(Buffer.from('Description\0\x01\0\0\0'), deflateSync('test')));

// Encode all five filters. Use interlaced scanlines for some of the marked cases.
function filtered(samples, channels, interlaced) {
  const raw = [];
  for (const [x0, y0, dx, dy] of interlaced ? passes : rows) {
    let prev = [];
    for (let y = y0; y < H; y += dy) {
      const filter = y % 5, line = [];
      raw.push(filter);
      for (let x = x0; x < W; x += dx) {
        const pos = (y * W + x) * channels;
        for (let c = 0; c < channels; c++) {
          const i = line.length;
          raw.push(samples[pos + c] - predictor(filter, line[i - channels] ?? 0, prev[i] ?? 0, prev[i - channels] ?? 0));
          line.push(samples[pos + c]);
        }
      }
      prev = line;
    }
  }
  return Buffer.from(raw);
}

async function image(orientation, { alpha = false, rgb = false, transparent = false, erased = false,
  recovery, interlaced = 0, gray = false, near = false, two = false } = {}) {
  const pixels = Buffer.alloc(W * H * 4);
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = i % 4 === 3 ? (transparent ? i >> 2 : near ? 254 + ((i >> 2) & 1) : 255) :
      gray ? i >> 2 : i * 73 + (i >> 2);
  }
  const targets = new Set();
  const compressed = erased || orientation % 2 === 0;
  if (alpha) embed(pixels, targets, orientation, false, compressed, erased, recovery);
  if (two) embed(pixels, targets, orientation ^ 3, false, false, false);
  if (rgb) embed(pixels, targets, 7 - orientation, true, compressed, erased);
  const rgba = alpha || transparent || near;
  const channels = gray ? 2 : rgba ? 4 : 3;
  const samples = gray ? pixels.filter((_, i) => i % 4 === 0 || i % 4 === 3) :
    rgba ? pixels : pixels.filter((_, i) => i % 4 !== 3);
  const kept = [gamma, profile, phys];
  const raw = filtered(samples, channels, interlaced);
  const bytes = png(W, H, gray ? 4 : rgba ? 6 : 2, raw, { chunks: [...kept, text], interlaced });
  await check(bytes, W, H, pixels, { alpha, rgb, extra: true, properties: true, kept, targets });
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
await image(0, { near: true });
await image(4, { near: true, alpha: true, rgb: true, interlaced: 1 });
await image(6, { alpha: true, gray: true, transparent: true, interlaced: 1 });
await image(2, { alpha: true, two: true });
await image(0, { alpha: true, recovery: 'valid' });
await image(6, { alpha: true, recovery: 'valid', interlaced: 1 });
await image(4, { alpha: true, recovery: 'invalid' });
await image(4, { alpha: true, recovery: 'ignore', near: true });
await image(0, { alpha: true, recovery: 'ignore', transparent: true });
await image(1, { alpha: true, recovery: 'ignore' }); // uncompressed "info" has no recovery block

const exif = chunk('eXIf', Buffer.from(
  '49492a00080000000300' + '1a0105000100000032000000' + '1b010500010000003a000000' +
  '280103000100000002000000' + '00000000' + '48000000010000004800000001000000', 'hex'));
const converted = chunk('pHYs', cat(uint(2835), uint(2835), Buffer.from([1])));
for (const [chunks, tail, extra, kept, properties = kept.length > 0] of [
  [[], [], false, []], [[phys], [], false, [phys]], [[text], [], true, []],
  [[international, phys], [], true, [phys]], [[], [1, 2, 3], true, []],
  [[gamma, profile, text, phys], [], true, [gamma, profile, phys]],
  [[exif], [], true, [converted], false], [[phys, exif], [], true, [phys]],
  [[exif, phys], [], true, [phys]], [[chunk('eXIf', [1, 2, 3])], [], true, []],
]) {
  await check(png(1, 1, 6, sample, { chunks, tail }), 1, 1, sample.subarray(1),
    { extra, properties, finalProperties: kept.length > 0, kept });
}

// Packed samples, row padding, unused palette entries and straight alpha at zero.
const palette = chunk('PLTE', [1, 2, 3, 23, 24, 25, 11, 12, 13, 5, 6, 7]);
const indexed = [palette, chunk('tRNS', [0, 127])], key = [chunk('tRNS', [0, 0])];
await check(png(3, 1, 3, [0, 0x18], { depth: 2, chunks: [...indexed, text] }),
  3, 1, [1, 2, 3, 0, 23, 24, 25, 127, 11, 12, 13, 255], { extra: true, kept: indexed });
await check(png(3, 1, 0, [0, 0xa0], { depth: 1, chunks: key }),
  3, 1, [255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255], { kept: key });
await check(png(2, 1, 4, [0, 70, 0, 128, 192]), 2, 1, [70, 70, 70, 0, 128, 128, 128, 192]);
const rgbKey = [chunk('tRNS', [0, 8, 0, 9, 0, 10])];
await check(png(1, 1, 2, [0, 8, 9, 10], { chunks: rgbKey }), 1, 1, [8, 9, 10, 0], { kept: rgbKey });
// 3x3 Adam7 grayscale. Passes 2 and 3 are empty.
await check(png(3, 3, 0, [0, 1, 0, 3, 0, 7, 9, 0, 2, 0, 8, 0, 4, 5, 6], { interlaced: 1 }),
  3, 3, Array.from({ length: 9 }, (_, i) => [i + 1, i + 1, i + 1, 255]).flat());

// Byte-for-byte retention of 16-bit values in each supported color format.
for (const [type, raw, rgba] of [
  [0, [0, 12, 34], [3106, 3106, 3106, 65535]],
  [2, [0, 0, 1, 0, 2, 0, 3], [1, 2, 3, 65535]],
  [4, [0, 1, 2, 254, 255], [258, 258, 258, 65279]],
  [6, [0, 0, 1, 10, 11, 254, 253, 255, 254], [1, 2571, 65277, 65534]],
]) {
  await check(png(1, 1, type, raw, { depth: 16, chunks: [text, phys] }), 1, 1, rgba,
    { extra: true, properties: true, kept: [phys] });
}

// A marker can be identified even when its range cannot safely be edited.
async function refused(bytes, rgb = false) {
  const original = Buffer.from(bytes);
  const result = await inspect(bytes);
  assert.equal(result.hidden, true);
  assert.equal(result.rgb, rgb);
  assert.equal(result.alpha, !rgb);
  assert.equal(result.canClean, false);
  assert.ok(result.reason.length > 0);
  for (const exact of [true, false]) await assert.rejects(clean(bytes, { exact }));
  assert.deepEqual(bytes, original);
  if (exe) desktopCases.push({ bytes, refused: true });
  invalid++;
}
for (const n of [0, 7, 0xfffffff8]) {
  const pixels = Buffer.alloc(W * H * 4, 255);
  embed(pixels, new Set(), 1, false, true, false, null, n);
  await refused(png(W, H, 6, filtered(pixels, 4, 0)));
}
for (const rgb of [true, false]) {
  const pixels = Buffer.alloc(W * H * 4, 255);
  embed(pixels, new Set(), 6, rgb, false, false);
  for (const plane of [0, 1]) {
    const samples = Buffer.alloc(pixels.length * 2, 255);
    pixels.forEach((v, i) => { samples[2 * i + plane] = v; });
    await refused(png(W, H, 6, filtered(samples, 8, 1), { depth: 16, interlaced: 1 }), rgb);
  }
  if (!rgb) {
    const indices = pixels.filter((_, i) => i % 4 === 3).map(n => n & 1);
    const chunks = [chunk('PLTE', [0, 0, 0, 0, 0, 0]), chunk('tRNS', [254, 255])];
    await refused(png(W, H, 3, filtered(indices, 1, 0), { chunks }));
  }
}

const good = png(1, 1, 6, sample);
const badCRC = Buffer.from(good);
badCRC[29] ^= 1;
for (const bytes of [
  Buffer.alloc(0), signature, good.subarray(1), good.subarray(0, -12), badCRC,
  png(0, 1, 6, sample), png(99999, 99999, 6, sample), png(1, 1, 6, Buffer.alloc(8), { depth: 16 }),
  png(1, 1, 6, sample, { chunks: [chunk('acTL', cat(uint(1), uint(0)))] }),
  png(1, 1, 6, [5, 1, 2, 3, 4]), png(1, 1, 6, [0, 1]), png(1, 1, 3, [0, 0]),
  png(1, 1, 3, [0, 4], { chunks: [palette] }),
]) {
  for (const run of [inspect, clean]) await assert.rejects(async () => run(Uint8Array.from(bytes)));
  invalid++;
}
console.log('PASS synthetic PNG tests:', valid, 'valid,', invalid, 'rejected.');

// Exercise both cleaners against the same fixtures. Compression may differ
// on marked inputs, so independently unfilter the results before comparison.
if (exe) {
  const root = await mkdtemp(join(tmpdir(), 'naiclear-parity-'));
  try {
    const source = join(root, 'source');
    await mkdir(source);
    for (const [i, test] of desktopCases.entries()) await writeFile(join(source, i + '.png'), test.bytes);
    const run = promisify(execFile);
    for (const exact of [false, true]) {
      const copies = join(root, exact ? 'exact' : 'default');
      const args = ['--clean', source, copies];
      if (exact) args.push('--exact');
      // The batch includes invalid markers, so partial success is expected.
      await assert.rejects(run(resolve(exe), args, { windowsHide: true }), { code: 1 });
      const outputs = await readdir(copies);
      for (const [i, test] of desktopCases.entries()) {
        const name = i + '.png';
        const skip = test.refused || (exact && test.marked);
        assert.equal(outputs.includes(name), !skip, name);
        if (skip) continue;
        const result = readChunks(await readFile(join(copies, name)));
        const stable = list => list.filter(c => !test.marked || c.name !== 'IDAT').map(c => c.bytes);
        assert.deepEqual(stable(result), stable(test.after), name);
        assert.deepEqual(decode(result, test.w, test.h), test.expected, name);
      }
    }
    console.log('PASS Windows and web parity:', desktopCases.length, 'cases in both modes.');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const input = localInput, output = localOutput;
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

// node tests/low-memory.mjs [path/to/NaiClear.exe]
// Cross-check the low-memory paths with independent PNG fixtures and Node zlib.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { deflateSync, inflateSync, crc32 } from 'node:zlib';
import { clean } from '../docs/png.js';
import { encodeLiterals } from '../docs/literals.js';
import { crc32 as checksum } from '../docs/crc.js';

const cat = (...parts) => Buffer.concat(parts);
const big = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
function chunk(name, data) {
  const body = cat(Buffer.from(name), data);
  return cat(big(data.length), body, big(crc32(body)));
}
let seed = 0xc001;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24;

// Every byte alignment, incomplete words, odd block lengths, skewed trees,
// expansion fallback, and reusing the same output workspace across files.
const scratch = {};
const wideRow = Buffer.alloc(65537, 255);
assert.equal(encodeLiterals([wideRow], wideRow.length, wideRow.length, scratch), null);
for (const n of [65536, 65537, 131073, 260003]) {
  for (const alphabet of [1, 2, 4, 9, 67, 160, 256]) {
    const raw = Buffer.alloc(n);
    for (let i = 0; i < n; i++) raw[i] = random() % alphabet;
    for (let i = 0; i < 12; i++)
      assert.equal(checksum(raw, i, n - 5), crc32(raw.subarray(i, n - 5)));
    const parts = [];
    for (let i = 0; i < n; i += 32765) parts.push(raw.subarray(i, i + 32765));
    const result = encodeLiterals(parts, n, n, scratch);
    assert.ok(result);
    assert.deepEqual(inflateSync(result.chunks[0]), raw);
    if (alphabet === 256) assert.equal(encodeLiterals(parts, n, Math.floor(n / 3), scratch), null);
  }
}

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const density = chunk('pHYs', cat(big(2835), big(2835), Buffer.of(1)));
const end = chunk('IEND', Buffer.alloc(0));
const profile = chunk('gAMA', big(45455));
const comment = chunk('tEXt', Buffer.from('Software\0fixture'));
function predictor(filter, a, b, c) {
  if (filter === 1) return a;
  if (filter === 2) return b;
  if (filter === 3) return (a + b) >> 1;
  assert.equal(filter, 4);
  const v = a + b - c;
  const da = Math.abs(v - a), db = Math.abs(v - b), dc = Math.abs(v - c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}
function fixture(w, h, direction, rgb, noisy = false, depth = 8, recovery = '') {
  const stride = w * (depth / 2) + 1;
  const raw = Buffer.alloc(stride * h, 255);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    if (noisy === 'pairs' && y % 2) {
      raw.copy(raw, y * stride, (y - 1) * stride, y * stride);
    } else if (noisy) for (let x = 0; x < w; x++) {
      const p = y * stride + 1 + x * 4;
      for (let c = 0; c < 3; c++) raw[p + c] = random() & (noisy === 'pairs' ? 255 : 7);
    }
  }
  if (recovery !== 'valid')
    raw[stride * Math.floor(h / 2) + 4 * Math.floor(w / 2)] = recovery === 'transparent' ? 51 : 254;
  const expected = Buffer.from(raw);
  if (direction >= 0) {
    const tag = recovery ? 'stealth_pngcomp' : rgb ? 'stealth_rgbinfo' : 'stealth_pnginfo';
    const main = cat(Buffer.from(tag), big(512), Buffer.alloc(64, 23));
    const bits = recovery ? cat(main, big(8192), Buffer.alloc(1024, 67)) : main;
    for (let i = 0; i < bits.length * 8; i++) {
      const n = rgb ? Math.floor(i / 3) : i;
      let x = direction < 4 ? Math.floor(n / h) : n % w;
      let y = direction < 4 ? n % h : Math.floor(n / w);
      if (direction & 1) x = w - 1 - x;
      if (direction & 2) y = h - 1 - y;
      const p = y * stride + 1 + x * 4 + (rgb ? i % 3 : 3);
      raw[p] = (raw[p] & 254) | (bits[i >> 3] >> (7 - (i % 8)) & 1);
      expected[p] = (i < main.length * 8 || recovery === 'valid') ?
        (raw[p] & 254) | (raw[p] >>> 7) : raw[p];
    }
  }
  // Cover all predictors across strip boundaries. Work backwards to keep
  // left, up and upper-left samples unfiltered as each residual is computed.
  if (recovery) for (let y = h - 1; y >= 0; y--) {
    const k = y * stride;
    const f = raw[k] = y % 5;
    if (f) for (let j = k + stride - 1; j > k; j--)
      raw[j] -= predictor(f, j > k + 4 ? raw[j - 4] : 0, raw[j - stride],
        j > k + 4 ? raw[j - stride - 4] : 0);
  }
  const header = cat(signature, chunk('IHDR', cat(big(w), big(h), Buffer.of(depth, 6, 0, 0, 0))), profile, density);
  const data = deflateSync(raw, { level: 1 });
  const idats = cat(chunk('IDAT', data.subarray(0, 19)), chunk('IDAT', data.subarray(19)));
  const input = cat(header, comment, idats, end);
  return {
    input,
    verify(output) {
      const saved = Buffer.from(output);
      if (direction < 0) return assert.deepEqual(saved, cat(header, idats, end));
      assert.deepEqual(saved.subarray(0, header.length), header);
      const compressed = [];
      let p = header.length;
      while (p < saved.length - 12) {
        const n = saved.readUInt32BE(p);
        assert.equal(saved.toString('ascii', p + 4, p + 8), 'IDAT');
        assert.equal(saved.readUInt32BE(p + n + 8), crc32(saved.subarray(p + 4, p + n + 8)));
        compressed.push(saved.subarray(p + 8, p + n + 8));
        p += n + 12;
      }
      assert.deepEqual(saved.subarray(p), end);
      const pixels = inflateSync(cat(...compressed), { maxOutputLength: expected.length });
      assert.equal(pixels.length, expected.length);
      // Independently undo the filters before comparing every sample.
      for (let y = 0; y < h; y++) {
        const k = y * stride;
        const filter = pixels[k];
        if (!filter) continue;
        pixels[k] = 0;
        for (let j = k + 1; j < k + stride; j++) {
          const a = j > k + 4 ? pixels[j - 4] : 0;
          const b = y ? pixels[j - stride] : 0;
          const c = y && j > k + 4 ? pixels[j - stride - 4] : 0;
          pixels[j] += predictor(filter, a, b, c);
        }
      }
      assert.ok(pixels.equals(expected), 'Unexpected pixel change');
    }
  };
}

const dir = await mkdtemp(join(tmpdir(), 'naiclear-strips-'));
try {
  const source = join(dir, 'in'), dest = join(dir, 'out');
  await mkdir(source);
  const cases = Array.from({ length: 8 }, (_, i) => [1497, 1421, i, !!(i & 1)]);
  for (let i = 0; i < 8; i++) cases.push([1497, 1421, i, false, false, 8, 'valid']);
  cases.push([1497, 1421, 0, false, false, 8, 'transparent'],
    [1497, 1421, 7, false, false, 8, 'padding'], [832, 1216, 0, false, 'pairs']);
  cases.push([1497, 1421, -1], [1200, 909, -1, false, 16], [17000, 9, 5, false, true],
    [832, 1216, 5, true, true], [512, 512, 0, false, true], [510, 240, 2, false, true]);
  for (const [i, args] of cases.entries()) {
    const { input, verify } = fixture(...args);
    const output = await clean(input);
    verify(output);
    if (args[2] < 0) {
      assert.equal(await clean(output, true), output, 'Worker can reuse a validated clean file');
      assert.notEqual(await clean(output), output, 'Caller keeps its own input by default');
    }
    if (process.argv[2]) {
      const name = i + '.png';
      const file = join(source, name);
      await writeFile(file, input);
      await promisify(execFile)(resolve(process.argv[2]), ['--clean', file, dest], { windowsHide: true });
      verify(await readFile(join(dest, name)));
    }
  }
  const first = fixture(832, 512, 3, true, true), second = fixture(521, 238, 6, false, true);
  const results = await Promise.all([clean(first.input), clean(second.input)]);
  first.verify(results[0]);
  second.verify(results[1]);
  console.log('PASS', cases.length, 'images, compression, eight directions, recovery, precision and concurrent calls');
} finally {
  await rm(dir, { recursive: true, force: true });
}

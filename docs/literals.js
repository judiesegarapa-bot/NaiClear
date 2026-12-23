// PNG predictors already turn most illustration samples into small residuals.
// For these images encode the filtered bytes as literal-only DEFLATE blocks,
// avoiding a sliding-window match search. For other images return null and
// let the native compressor handle runs, repeated rows and unusual layouts.
const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const reverse = (code, length) => {
  let result = 0;
  for (let i = 0; i < length; i++) result = (result << 1) | ((code >>> i) & 1);
  return result;
};

// Merge two sorted queues of leaf and internal nodes, then assign canonical
// codes. Scale the frequencies down if necessary to bound every code at 12
// bits, allowing two codes plus seven pending bits to fit into one word.
function codes(hist, lengths, words, weights, parent, leaves) {
  leaves.sort((a, b) => hist[a] - hist[b]);
  for (let shift = 0; ; shift++) {
    for (let i = 0; i < 257; i++) weights[i] = Math.max(1, hist[i] >>> shift);
    let head = 0, next = 257, used = 257;
    const take = () => head < 257 && (next === used || weights[leaves[head]] <= weights[next])
      ? leaves[head++] : next++;
    for (; used < 513; used++) {
      const left = take(), right = take();
      weights[used] = weights[left] + weights[right];
      parent[left] = parent[right] = used;
    }
    lengths[512] = 0;
    for (let i = 511; i >= 0; i--) lengths[i] = lengths[parent[i]] + 1;
    if (lengths[leaves[0]] <= 12) break;
  }
  const starts = new Uint16Array(13);
  let size = 0;
  for (let i = 0; i < 257; i++) {
    starts[lengths[i]]++;
    size += hist[i] * lengths[i];
  }
  for (let i = 1, first = 0; i <= 12; i++) {
    const count = starts[i];
    starts[i] = first;
    first = (first + count) << 1;
  }
  for (let i = 0; i < 257; i++) words[i] = reverse(starts[lengths[i]]++, lengths[i]);
  return size;
}

export function encodeLiterals(rows, rawSize, originalSize, scratch = {}) {
  if (rawSize < 65536 || originalSize < rawSize / 5 || originalSize > 16 * 1024 * 1024) return null;
  const limit = Math.floor(originalSize * 1.08) + 2048;
  const needed = limit + 8;
  let out = scratch.compressed;
  if (!out || out.length < needed) {
    out = new Uint8Array(Math.ceil(needed / 262144) * 262144);
    if (needed <= 4194304) scratch.compressed = out;
  }
  const view = new DataView(out.buffer);
  const hist = new Uint32Array(257), lengths = new Uint8Array(513), words = new Uint16Array(257);
  const weights = new Uint32Array(513), parent = new Uint16Array(513);
  const leaves = Array.from({ length: 257 }, (_, i) => i);
  let pos = 2, bits = 0, pending = 0, a = 1, b = 0, left = rawSize;
  out[0] = 0x78;
  out[1] = 0x01;
  function put(code, count) {
    pending |= code << bits;
    bits += count;
    while (bits >= 8) {
      out[pos++] = pending;
      pending >>>= 8;
      bits -= 8;
    }
  }
  for (const block of rows) {
    // A single ultra-wide row can exceed the normal block size. Leave it to
    // the native stream so the Adler-32 sums stay exact between reductions.
    if (block.length > 65536) return null;
    hist.fill(0);
    hist[256] = 1;
    left -= block.length;
    for (let i = 0; i < block.length; i++) {
      const v = block[i];
      hist[v]++;
      a += v;
      b += a;
    }
    a %= 65521;
    b %= 65521;
    const size = codes(hist, lengths, words, weights, parent, leaves);
    // Don't spend a whole extra pass on images that rely on long matches.
    if (pos === 2 && left && size * rawSize > limit * block.length * 10) return null;
    // Dynamic header + 19 three-bit lengths + 258 four-bit lengths.
    if (pos + Math.ceil((bits + 1106 + size) / 8) + 4 > limit) return null;
    put(left ? 4 : 5, 3);
    put(0, 10);
    put(15, 4);
    for (const symbol of order) put(symbol < 16 ? 4 : 0, 3);
    for (let i = 0; i < 257; i++) put(reverse(lengths[i], 4), 4);
    put(8, 4); // One unused distance code of length one.
    let i = 0;
    for (; i + 1 < block.length; i += 2) {
      const x = block[i], y = block[i + 1];
      pending |= (words[x] | (words[y] << lengths[x])) << bits;
      bits += lengths[x] + lengths[y];
      view.setUint32(pos, pending, true);
      pos += bits >>> 3;
      pending >>>= bits & ~7;
      bits &= 7;
    }
    if (i < block.length) put(words[block[i]], lengths[block[i]]);
    put(words[256], lengths[256]);
  }
  if (bits) out[pos++] = pending;
  view.setUint32(pos, (b << 16) | a);
  return { size: pos + 4, chunks: [out.subarray(0, pos + 4)] };
}

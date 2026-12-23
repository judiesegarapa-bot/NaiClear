// PNG and ZIP both use the IEEE CRC-32 polynomial. Process eight bytes per
// iteration with a single shared 8 KiB table, including unaligned PNG chunks.
const table = new Uint32Array(8 * 256);
for (let i = 0; i < 256; i++) {
  let n = i;
  for (let j = 0; j < 8; j++) {
    for (let k = 0; k < 8; k++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
    table[j * 256 + i] = n;
  }
}

export function crc32(bytes, start = 0, end = bytes.length) {
  let n = -1, p = start;
  for (; p <= end - 8; p += 8) {
    n = table[1792 + ((n ^ bytes[p]) & 255)] ^
        table[1536 + (((n >>> 8) ^ bytes[p + 1]) & 255)] ^
        table[1280 + (((n >>> 16) ^ bytes[p + 2]) & 255)] ^
        table[1024 + ((n >>> 24) ^ bytes[p + 3])] ^
        table[768 + bytes[p + 4]] ^ table[512 + bytes[p + 5]] ^
        table[256 + bytes[p + 6]] ^ table[bytes[p + 7]];
  }
  for (; p < end; p++) n = (n >>> 8) ^ table[(n ^ bytes[p]) & 255];
  return ~n >>> 0;
}

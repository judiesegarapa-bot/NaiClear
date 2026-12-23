// Convert only the three IFD0 resolution fields into a PNG pHYs body.
// Never follow subdirectories, thumbnails or unrelated value offsets.
export function exifDensity(exif) {
  if (!(exif instanceof Uint8Array)) return null;
  const prefix = exif[0] === 69 && exif[1] === 120 && exif[2] === 105 &&
    exif[3] === 102 && exif[4] === 0 && exif[5] === 0 ? 6 : 0;
  const size = exif.byteLength - prefix;
  if (size < 8) return null;
  const data = new DataView(exif.buffer, exif.byteOffset + prefix, size);
  const order = data.getUint16(0), little = order === 0x4949;
  const short = i => data.getUint16(i, little);
  const long = i => data.getUint32(i, little);
  if ((!little && order !== 0x4d4d) || short(2) !== 42) return null;

  const first = long(4);
  if (first < 8 || first + 2 > size) return null;
  const entries = short(first), end = first + 2 + 12 * entries + 4;
  if (entries < 3 || end > size) return null;
  let x = 0, y = 0, unit = 0;
  for (let i = first + 2; i < end - 4; i += 12) {
    const tag = short(i);
    if (tag !== 0x11a && tag !== 0x11b && tag !== 0x128) continue;
    if (long(i + 4) !== 1) return null;
    if (tag === 0x128) {
      if (unit || short(i + 2) !== 3) return null;
      unit = short(i + 8);
      if (unit !== 2 && unit !== 3) return null;
    } else {
      if (short(i + 2) !== 5 || (tag === 0x11a ? x : y)) return null;
      const offset = long(i + 8);
      if (offset < 8 || offset + 8 > size || (offset < end && offset + 8 > first)) return null;
      if (tag === 0x11a) x = offset;
      else y = offset;
    }
  }
  if (!x || !y || !unit) return null;

  // Exactly 5000/127 inches or 100 centimetres per metre. Round half up.
  function pixelsPerMeter(offset) {
    const n = long(offset) * (unit === 2 ? 5000 : 100);
    const d = long(offset + 4) * (unit === 2 ? 127 : 1);
    return d ? Math.floor((2 * n + d) / (2 * d)) : 0;
  }
  const horizontal = pixelsPerMeter(x), vertical = pixelsPerMeter(y);
  if (!horizontal || !vertical || horizontal > 0xffffffff || vertical > 0xffffffff) return null;
  const result = new DataView(new ArrayBuffer(9));
  result.setUint32(0, horizontal);
  result.setUint32(4, vertical);
  result.setUint8(8, 1);
  return new Uint8Array(result.buffer);
}

// PNG data is already compressed. STORE keeps packaging offline and avoids
// another full compression pass, including on browsers without streaming APIs.
const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return value;
});

function crc32(data) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function uniqueName(input, used, counters) {
  let name = input.split(/[\\/]/).pop().normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff<>:"|?*]/gu, "_")
    .trim().replace(/^[. ]+|[. ]+$/g, "") || "image.png";
  if (/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name)) {
    name = "_" + name;
  }

  // Leave room for the extension and a numbered suffix within 255 UTF-8 bytes.
  const ext = name.match(/\.[a-z0-9]{1,16}$/i)?.[0] || "";
  let stem = "", bytes = 0;
  for (const ch of name.slice(0, name.length - ext.length)) {
    const code = ch.codePointAt(0);
    bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
    if (bytes > 224) break;
    stem += ch;
  }
  stem = stem.replace(/[. ]+$/, "");
  const key = (stem + ext).toUpperCase();
  let n = counters.get(key) || 1;
  do {
    name = stem + (n === 1 ? "" : " (" + n + ")") + ext;
    n++;
  } while (used.has(name.toUpperCase()));
  counters.set(key, n);
  used.add(name.toUpperCase());
  return encoder.encode(name);
}

/** Package flat files from [{name: string, data: Uint8Array}] into a ZIP Blob. */
export function makeZip(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error("没有可打包的图片。");
  // Reserve the ZIP64 sentinel values. Check all lengths before computing CRCs.
  if (entries.length >= 0xffff) throw new Error("图片数量过多，请分批下载。");
  const used = new Set(), counters = new Map(), files = [];
  let size = 22;
  for (const entry of entries) {
    if (typeof entry?.name !== "string" || !(entry.data instanceof Uint8Array)) {
      throw new Error("无法打包，请检查图片名称和数据。");
    }
    const name = uniqueName(entry.name, used, counters);
    size += 30 + 46 + 2 * name.length + entry.data.length;
    if (size >= 0xffffffff) throw new Error("压缩包达到 4 GB 上限，请分批下载。");
    files.push({ name, data: entry.data });
  }

  const parts = [], directory = [];
  let offset = 0;
  for (const { name, data } of files) {
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8
    local.setUint16(12, 0x0021, true); // 1980-01-01, no source timestamps
    local.setUint32(14, crc32(data), true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(local.buffer, name, data);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    central.setUint32(42, offset, true);
    directory.push(central.buffer, name);
    offset += 30 + name.length + data.length;
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size - offset - 22, true);
  end.setUint32(16, offset, true);
  return new Blob(parts.concat(directory, end.buffer), { type: "application/zip" });
}

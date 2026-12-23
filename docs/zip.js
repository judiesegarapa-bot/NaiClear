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

// Shared ZIP32 layout for the in-memory and streaming paths. This object
// retains only file names, central directory records and byte counts.
class Directory {
  used = new Set();
  counters = new Map();
  records = [];
  offset = 0;
  size = 22; // Include the end record in every capacity check.

  reserve(entry) {
    if (this.records.length + 1 >= 0xffff) throw new Error("图片数量过多，请分批下载。");
    if (typeof entry?.name !== "string" || !(entry.data instanceof Uint8Array)) {
      throw new Error("无法打包，请检查图片名称和数据。");
    }
    const name = uniqueName(entry.name, this.used, this.counters);
    this.size += 30 + 46 + 2 * name.length + entry.data.length;
    if (this.size >= 0xffffffff) throw new Error("压缩包达到 4 GB 上限，请分批下载。");
    return { name, data: entry.data };
  }

  header({ name, data }) {
    const bytes = new Uint8Array(30 + name.length);
    const local = new DataView(bytes.buffer);
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8
    local.setUint16(12, 0x0021, true); // 1980-01-01, no source timestamps
    local.setUint32(14, crc32(data), true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    bytes.set(name, 30);

    const record = new Uint8Array(46 + name.length);
    const central = new DataView(record.buffer);
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    record.set(bytes.subarray(4, 30), 6);
    central.setUint32(42, this.offset, true);
    record.set(name, 46);
    this.records.push(record);
    this.offset += bytes.length + data.length;
    return bytes;
  }

  end() {
    if (!this.records.length) throw new Error("没有可打包的图片。");
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.records.length, true);
    end.setUint16(10, this.records.length, true);
    end.setUint32(12, this.size - this.offset - 22, true);
    end.setUint32(16, this.offset, true);
    return new Uint8Array(end.buffer);
  }
}

/** Package flat files from [{name: string, data: Uint8Array}] into a ZIP Blob. */
export function makeZip(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error("没有可打包的图片。");
  if (entries.length >= 0xffff) throw new Error("图片数量过多，请分批下载。");
  const directory = new Directory(), parts = [];
  // Check all lengths before computing CRCs or creating a Blob.
  const files = Array.from(entries, entry => directory.reserve(entry));
  for (const file of files) parts.push(directory.header(file), file.data);
  return new Blob(parts.concat(directory.records, directory.end()), { type: "application/zip" });
}

/** Await each add before reusing the PNG buffer. The caller owns close/abort. */
export class ZipWriter {
  #directory = new Directory();
  #sink;
  #busy = false;

  constructor(sink) {
    if (typeof sink?.write !== "function") throw new Error("无法写入压缩包。");
    this.#sink = sink;
  }

  #begin() {
    if (!this.#directory) throw new Error("压缩包写入已经结束。");
    if (this.#busy) throw new Error("请等待上一次写入完成。");
    this.#busy = true;
  }

  async add(entry) {
    this.#begin();
    try {
      const file = this.#directory.reserve(entry);
      await this.#sink.write(this.#directory.header(file));
      await this.#sink.write(file.data);
    } catch (error) {
      // A partial local record cannot be recovered on a non-seekable sink.
      this.#directory = null;
      throw error;
    } finally {
      this.#busy = false;
    }
  }

  async finish() {
    this.#begin();
    try {
      const end = this.#directory.end();
      // Avoid an asynchronous filesystem call per central directory record.
      const block = new Uint8Array(65536);
      let used = 0;
      for (const record of this.#directory.records) {
        if (used + record.length > block.length) {
          await this.#sink.write(block.slice(0, used));
          used = 0;
        }
        block.set(record, used);
        used += record.length;
      }
      if (used) await this.#sink.write(block.subarray(0, used));
      await this.#sink.write(end);
    } finally {
      this.#directory = null;
      this.#busy = false;
    }
  }
}

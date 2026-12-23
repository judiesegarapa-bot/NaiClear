// Optional, local-only Chrome benchmark. Requires Node 24+ and playwright-core
// (installed locally or on NODE_PATH). No private source files are used.
// node tests/browser-batch.mjs --count 220 --marked-every 2 [--output new.zip]
// For a disconnected file:// test, pass --html path/to/NaiClear.html.
// Use --docs path/to/docs for another build, --chrome path/to/chrome.exe for
// a custom browser, --marked-every 0 for no markers, or 1 for all marked.
import assert from "node:assert/strict";
import { once } from "node:events";
import { constants } from "node:fs";
import { copyFile, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const { values } = parseArgs({ options: Object.fromEntries(
  ["count", "marked-every", "docs", "html", "chrome", "output", "timeout"].map(key => [key, { type: "string" }])
) });
const count = Number(values.count ?? 220);
const every = Number(values["marked-every"] ?? 2);
const timeout = Number(values.timeout ?? 600000);
assert(Number.isInteger(count) && count >= 2 && count <= 2000, "--count must be 2–2000");
assert(Number.isSafeInteger(every) && every >= 0, "Invalid --marked-every");
assert(Number.isSafeInteger(timeout) && timeout > 0, "Invalid --timeout");
const docs = resolve(values.docs ?? fileURLToPath(new URL("../docs/", import.meta.url)));
const chrome = values.chrome || process.env.CHROME_PATH;
const width = 832, height = 1216, stride = width * 4 + 1;
const signature = Buffer.from("89504e470d0a1a0a", "hex");
const header = Buffer.alloc(13);
header.writeUInt32BE(width);
header.writeUInt32BE(height, 4);
header[8] = 8;
header[9] = 6;
const density = Buffer.from("00000b1300000b1301", "hex");
const toMiB = bytes => Math.round(bytes * 10 / 1048576) / 10;
const elapsed = start => Math.round(performance.now() - start);

function chunk(type, body) {
  const bytes = Buffer.alloc(body.length + 12);
  bytes.writeUInt32BE(body.length);
  bytes.write(type, 4, "ascii");
  body.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

// A repeatable texture with every other row duplicated gives realistic PNG
// sizes without consulting an image collection. Every image has unique pixels.
function texture() {
  const pixels = Buffer.alloc(stride * height);
  let seed = 1229;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      pixels.writeUInt32BE((seed | 255) >>> 0, y * stride + 1 + x * 4);
    }
    pixels.copy(pixels, (y + 1) * stride, y * stride, (y + 1) * stride);
  }
  pixels[pixels.length - 1] = 254; // outside the marker, must survive cleaning
  return pixels;
}

function withMarker(raw) {
  const marked = Buffer.from(raw);
  const packet = Buffer.alloc(19 + 2048, 0x41);
  packet.write("stealth_pnginfo", 0, "ascii");
  packet.writeUInt32BE((packet.length - 19) * 8, 15);
  for (let bit = 0; bit < packet.length * 8; bit++) {
    const x = Math.floor(bit / height), y = bit % height;
    marked[y * stride + 4 * (x + 1)] = 254 | (packet[bit >> 3] >> (7 - bit % 8) & 1);
  }
  return marked;
}

function identify(raw, id) {
  raw.writeUInt16BE(id, raw.length - 4);
}

async function generate(dir, raw) {
  const marked = withMarker(raw);
  const start = Buffer.concat([signature, chunk("IHDR", header), chunk("pHYs", density),
    chunk("tEXt", Buffer.from("Description\0Synthetic benchmark fixture"))]);
  const end = chunk("IEND", Buffer.alloc(0));
  const files = new Map();
  for (let i = 0; i < count; i++) {
    const hidden = !!every && i % every === 0;
    const pixels = hidden ? marked : raw;
    identify(pixels, i);
    const data = deflateSync(pixels, { level: 1 });
    const bytes = Buffer.concat([start, chunk("IDAT", data), end]);
    const name = "synthetic-" + String(i).padStart(4, "0") + ".png";
    const path = join(dir, name);
    await writeFile(path, bytes, { flag: "wx" });
    files.set(name, { path, hidden, id: i, bytes: bytes.length, idatCRC: crc32(data) });
  }
  return files;
}

function verifyPng(png, file, raw) {
  assert(png.subarray(0, 8).equals(signature));
  const data = [], structure = [];
  for (let p = 8; p < png.length;) {
    const end = p + 8 + png.readUInt32BE(p);
    const type = png.toString("ascii", p + 4, p + 8);
    const body = png.subarray(p + 8, end);
    assert.equal(png.readUInt32BE(end), crc32(png.subarray(p + 4, end)));
    if (type === "IDAT") data.push(body);
    else structure.push(type);
    if (type === "IHDR") assert(body.equals(header));
    if (type === "pHYs") assert(body.equals(density));
    if (type === "IEND") assert(end + 4 === png.length && !body.length);
    p = end + 4;
  }
  assert.deepEqual(structure, ["IHDR", "pHYs", "IEND"]);
  const compressed = Buffer.concat(data);
  if (!file.hidden) assert.equal(crc32(compressed), file.idatCRC);
  identify(raw, file.id);
  // Fixtures use filter 0, which the browser's refilter step preserves.
  assert(inflateSync(compressed, { maxOutputLength: raw.length }).equals(raw),
    "Unexpected pixels, PNG filters or residual hidden data in image " + file.id);
}

// Read a single stored entry at a time, including when the ZIP is hundreds of MB.
async function verifyZip(path, files, raw) {
  const fd = await open(path);
  async function read(offset, length) {
    const buf = Buffer.alloc(length);
    for (let pos = 0; pos < length;) {
      const { bytesRead } = await fd.read(buf, pos, length - pos, offset + pos);
      assert(bytesRead > 0, "Truncated ZIP");
      pos += bytesRead;
    }
    return buf;
  }
  try {
    const { size } = await fd.stat();
    const end = await read(size - 22, 22);
    assert.equal(end.readUInt32LE(0), 0x06054b50);
    assert.equal(end.readUInt16LE(8), files.size);
    assert.equal(end.readUInt16LE(10), files.size);
    const start = end.readUInt32LE(16);
    assert.equal(start + end.readUInt32LE(12), size - 22);
    const missing = new Map(files);
    let pos = start;
    for (let i = 0; i < files.size; i++) {
      const entry = await read(pos, 46);
      assert.equal(entry.readUInt32LE(0), 0x02014b50);
      assert.equal(entry.readUInt16LE(10), 0, "Expected ZIP STORE");
      const length = entry.readUInt32LE(20);
      assert(length <= 8 * 1024 * 1024 && length === entry.readUInt32LE(24));
      const nameBytes = await read(pos + 46, entry.readUInt16LE(28));
      const name = nameBytes.toString("utf8");
      const file = missing.get(name);
      assert(file, "Missing or duplicate name in ZIP");
      missing.delete(name);
      const local = entry.readUInt32LE(42);
      const record = await read(local, 30);
      assert.equal(record.readUInt32LE(0), 0x04034b50);
      assert.equal(record.readUInt16LE(8), 0);
      assert.equal(record.readUInt16LE(26), nameBytes.length);
      assert((await read(local + 30, nameBytes.length)).equals(nameBytes));
      const offset = local + 30 + nameBytes.length + record.readUInt16LE(28);
      assert(offset + length <= start);
      const png = await read(offset, length);
      assert.equal(crc32(png), entry.readUInt32LE(16));
      verifyPng(png, file, raw);
      pos += 46 + nameBytes.length + entry.readUInt16LE(30) + entry.readUInt16LE(32);
    }
    assert.equal(pos, size - 22);
    assert.equal(missing.size, 0);
    return size;
  } finally {
    await fd.close();
  }
}

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost/").pathname;
    const file = pathname === "/" ? "index.html" : pathname.slice(1);
    const mime = types[extname(file)];
    if (!mime || !/^[\w.-]+$/.test(file)) throw new Error();
    const body = await readFile(join(docs, file));
    res.writeHead(200, { "Content-Type": mime + "; charset=utf-8", "Cache-Control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});

async function benchmark(context, paths, dest) {
  const page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(timeout);
  const errors = [], downloads = [];
  if (values.html) {
    await context.setOffline(true);
    page.on("request", request => {
      if (/^https?:/.test(request.url())) errors.push("The offline build requested a network resource");
    });
  }
  page.on("pageerror", error => errors.push(error.message));
  page.on("download", download => downloads.push(download));
  // Inspect only request types. Never retain File objects or transferred buffers.
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage;
    const counters = window.batchProbe = { inspect: 0, sentFiles: 0, exact: 0 };
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message?.task === "inspect") counters.inspect++;
      if (message?.file instanceof File) counters.sentFiles++;
      if (message?.exact === true) counters.exact++;
      return send.call(this, message, ...rest);
    };
  });
  const session = await page.context().newCDPSession(page);
  const metrics = [];
  async function sample(stage) {
    const heap = await session.send("Runtime.getHeapUsage");
    const dom = await session.send("Memory.getDOMCounters");
    const info = await page.evaluate(async () => ({
      removed: [...document.querySelectorAll(
        "#list, #stats, #row, #photo, #viewer, #zoom, #all, #exact, #marked, #hiddenOnly, " +
        "#inspect, #workspace .badge, #workspace .row, #workspace img[src^='blob:'], " +
        "#workspace img[src^='data:'], #workspace canvas"
      )].map(el => el.id || el.tagName),
      status: document.querySelector("#workspace")?.innerText || "",
      probe: window.batchProbe,
      storage: (await navigator.storage.estimate()).usage
    }));
    assert.deepEqual(info.removed, [], stage + " should not expose per-image controls or previews");
    assert.doesNotMatch(info.status, /有隐藏信息|有附加信息|仅图片属性|未检出|无法判断|synthetic-\d+\.png/);
    assert.equal(info.probe.inspect, 0, "Unexpected inspect requests");
    assert.equal(info.probe.exact, 0, "Unexpected exact mode");
    if (stage === "import") assert.equal(info.probe.sentFiles, 0, "Import should only select files");
    metrics.push({ stage, pageHeapMiB: toMiB(heap.usedSize), nodes: dom.nodes,
      ...info.probe, storageMiB: toMiB(info.storage) });
  }
  const url = values.html ? pathToFileURL(resolve(values.html)).href :
    "http://127.0.0.1:" + server.address().port + "/?benchmark=1";
  await page.goto(url);
  await sample("start");
  let start = performance.now();
  await page.locator("#files").setInputFiles(paths);
  await page.locator("#workspace:visible, #notice:visible").first().waitFor();
  await page.locator("#busy").waitFor({ state: "hidden" });
  const importMs = elapsed(start);
  const label = selector => page.locator(selector).innerText();
  if (await page.locator("#notice").isVisible()) throw new Error(await label("#notice"));
  assert.equal(Number((await label("#count")).match(/\d+/)?.[0]), count);
  assert.equal(await page.locator("#clean").isEnabled(), true);
  assert.equal(downloads.length, 0, "Download started before clicking Clean");
  await sample("import");
  start = performance.now();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#clean").click().then(async () => {
      await page.locator("#busy").waitFor({ state: "hidden" });
      if (await page.locator("#notice").isVisible()) throw new Error(await label("#notice"));
    })
  ]);
  assert.match(download.suggestedFilename(), /\.zip$/i);
  const downloadStartedMs = elapsed(start);
  await download.saveAs(dest);
  await page.locator("#busy").waitFor({ state: "hidden" });
  const cleanAndSaveMs = elapsed(start);
  await sample("saved");
  await page.locator("#reset").click();
  await page.locator("#workspace").waitFor({ state: "hidden" });
  // A file URL can deny getDirectory even if the API is present.
  if (!values.html) await page.waitForFunction(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const name of root.keys()) if (name.startsWith("naiclear-batch-")) return false;
    return true;
  }, null, { timeout: 5000 });
  await sample("reset");
  assert.equal(downloads.length, 1, "Expected one download");
  assert.deepEqual(errors, []);
  return { chrome: context.browser().version(), importMs, downloadStartedMs, cleanAndSaveMs, metrics };
}

const dir = await mkdtemp(join(tmpdir(), "naiclear-benchmark-"));
let browser;
try {
  const raw = texture(), start = performance.now();
  const files = await generate(dir, raw);
  const entries = [...files.values()];
  const inputMiB = toMiB(entries.reduce((sum, f) => sum + f.bytes, 0));
  console.log({ count, width, height, marked: entries.filter(f => f.hidden).length, inputMiB, generatedMs: elapsed(start) });
  if (!values.html) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  // Incognito storage may use RAM. Use an isolated regular profile to measure
  // disk-backed archives, and remove the entire generated profile on exit.
  browser = await chromium.launchPersistentContext(join(dir, "profile"), {
    headless: true, acceptDownloads: true, viewport: { width: 1280, height: 900 },
    ...(chrome ? { executablePath: chrome } : { channel: "chrome" })
  });
  const dest = join(dir, "verified.zip");
  const results = await benchmark(browser, entries.map(f => f.path), dest);
  await browser.close();
  browser = null;
  const verifyStart = performance.now();
  const bytes = await verifyZip(dest, files, raw);
  if (values.output) await copyFile(dest, resolve(values.output), constants.COPYFILE_EXCL);
  console.log(JSON.stringify({ ...results, verified: count, zipMiB: toMiB(bytes), verifyMs: elapsed(verifyStart) }, null, 2));
} finally {
  await browser?.close().catch(() => {});
  if (server.listening) server.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}

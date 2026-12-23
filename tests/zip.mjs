// Run with node --test tests/zip.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { makeZip } from "../docs/zip.js";

// Cross-check the central directory and each local header against the source
// byte ranges. A ZIP reader can use either to find entries.
async function unpack(entries) {
  const blob = makeZip(entries);
  assert.equal(blob.type, "application/zip");
  const zip = Buffer.from(await blob.arrayBuffer());
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 8), entries.length);
  assert.equal(zip.readUInt16LE(end + 10), entries.length);
  let central = zip.readUInt32LE(end + 16), local = 0;
  const directoryStart = central, names = [];
  assert.equal(directoryStart + zip.readUInt32LE(end + 12), end);
  for (const { data } of entries) {
    assert.equal(zip.readUInt32LE(central), 0x02014b50);
    assert.equal(zip.readUInt32LE(central + 42), local);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    assert.deepEqual(zip.subarray(central + 6, central + 32), zip.subarray(local + 4, local + 30));
    assert.equal(zip.readUInt16LE(local + 6), 0x0800);
    assert.equal(zip.readUInt16LE(local + 8), 0);
    assert.equal(zip.readUInt32LE(local + 14), crc32(data));
    assert.equal(zip.readUInt32LE(local + 18), data.length);
    assert.equal(zip.readUInt32LE(local + 22), data.length);
    const length = zip.readUInt16LE(local + 26);
    assert.ok(length > 0 && length <= 255);
    const start = local + 30 + length;
    const name = zip.subarray(local + 30, start);
    assert.deepEqual(name, zip.subarray(central + 46, central + 46 + length));
    names.push(new TextDecoder("utf-8", { fatal: true }).decode(name));
    assert.deepEqual(zip.subarray(start, start + data.length), Buffer.from(data));
    local = start + data.length;
    central += 46 + length;
  }
  assert.equal(local, directoryStart);
  assert.equal(central, end);
  return names;
}

test("ZIP headers, Unicode names, path removal and case-insensitive duplicates", async () => {
  const names = ["../图像🌿.png", "D:\\a\\图像🌿.PNG", "A.png", "a (2).png", "a.png",
    "CON.png", ".\\..", "Test?*.png. ", "e\u0301.png", "É.PNG", "file", "FILE"];
  const bytes = Uint8Array.from({ length: 1024 }, (_, i) => i);
  const entries = names.map((name, i) => ({ name, data: bytes.subarray(2, 2 + i * 83) }));
  assert.deepEqual(await unpack(entries), [
    "图像🌿.png", "图像🌿 (2).PNG", "A.png", "a (2).png", "a (3).png",
    "_CON.png", "image.png", "Test__.png", "é.png", "É (2).PNG", "file", "FILE (2)"
  ]);
});

test("long names stay valid and unique after truncation", async () => {
  const entries = Array.from({ length: 120 }, (_, i) => ({
    name: "风景🌱".repeat(64) + i + ".png", data: Uint8Array.of(i)
  }));
  const names = await unpack(entries);
  assert.equal(new Set(names).size, entries.length);
  assert.ok(names.every(name => name.endsWith(".png")));
  assert.ok(names.at(-1).endsWith(" (120).png"));
});

test("empty, malformed and oversized batches fail before generating the ZIP", () => {
  assert.throws(() => makeZip([]), /没有/);
  assert.throws(() => makeZip([{ name: "a", data: null }]), /无法打包/);
  assert.throws(() => makeZip(new Array(0xffff)), /数量/);
  const entry = { name: "a.png", data: new Uint8Array(1024 * 1024) };
  assert.throws(() => makeZip(new Array(4096).fill(entry)), /4 GB/);
});

// Run with node --test tests/zip.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { makeZip, ZipWriter } from "../docs/zip.js";

// Cross-check the central directory and each local header against the source
// byte ranges. A ZIP reader can use either to find entries.
async function unpack(entries) {
  const blob = makeZip(entries);
  assert.equal(blob.type, "application/zip");
  const zip = Buffer.from(await blob.arrayBuffer());
  const writes = [];
  const stream = new ZipWriter({ async write(bytes) {
    assert.ok(bytes instanceof Uint8Array);
    writes.push(Buffer.from(bytes));
  } });
  for (const entry of entries) await stream.add(entry);
  await stream.finish();
  assert.deepEqual(Buffer.concat(writes), zip);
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

test("stream emits each PNG before add resolves and supports reusing its buffer", async () => {
  const chunks = [], entries = [];
  let writing = false;
  const stream = new ZipWriter({
    async write(bytes) {
      assert.equal(writing, false);
      writing = true;
      await Promise.resolve();
      chunks.push(Buffer.from(bytes));
      writing = false;
    },
    close() { assert.fail("caller owns close"); },
    abort() { assert.fail("caller owns abort"); }
  });
  const data = new Uint8Array(257);
  for (let i = 0; i < 5; ++i) {
    data.fill(i + 1);
    const entry = { name: "../🌿.png", data };
    entries.push({ ...entry, data: data.slice() });
    await stream.add(entry);
    assert.equal(writing, false);
    assert.deepEqual(chunks.at(-1), Buffer.from(data));
  }
  data.fill(0);
  await stream.finish();
  assert.equal(writing, false);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(await makeZip(entries).arrayBuffer()));
  await assert.rejects(stream.finish(), /结束/);
  await assert.rejects(stream.add(entries[0]), /结束/);
});

test("stream backpressure rejects overlapping operations without corrupting the ZIP", async () => {
  const entry = { name: "a.png", data: Uint8Array.of(1, 2, 3) };
  const { promise, resolve } = Promise.withResolvers();
  const chunks = [];
  const stream = new ZipWriter({ async write(bytes) {
    await promise;
    chunks.push(Buffer.from(bytes));
  } });
  const pending = stream.add(entry);
  await assert.rejects(stream.add(entry), /等待/);
  await assert.rejects(stream.finish(), /等待/);
  resolve();
  await pending;
  await stream.finish();
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(await makeZip([entry]).arrayBuffer()));
});

test("stream stops after a sink failure and leaves abort and close to the caller", async () => {
  const entry = { name: "one.png", data: Uint8Array.of(8, 9) };
  for (const failAt of [1, 2, 3, 4]) {
    let writes = 0;
    const stream = new ZipWriter({
      async write() { if (++writes === failAt) throw new Error("sink failed"); },
      close() { assert.fail("caller owns close"); },
      abort() { assert.fail("caller owns abort"); }
    });
    await assert.rejects(async () => {
      await stream.add(entry);
      await stream.finish();
    }, /sink failed/);
    await assert.rejects(stream.finish(), /结束/);
    await assert.rejects(stream.add(entry), /结束/);
    assert.equal(writes, failAt);
  }
});

test("stream rejects empty, malformed and ZIP64-size inputs before writing", async () => {
  assert.throws(() => new ZipWriter({}), /无法写入/);
  const sink = { write() { assert.fail("unexpected write"); } };
  await assert.rejects(new ZipWriter(sink).finish(), /没有/);
  await assert.rejects(new ZipWriter(sink).add(null), /无法打包/);
  // Simulate a large entry exactly at the ZIP64 sentinel, including both
  // headers, two copies of its one-byte name, and the end record.
  const data = new Proxy(new Uint8Array(), { get(_, key) {
    if (key === "length") return 0xffffffff - (30 + 46 + 2 + 22);
    assert.fail("CRC must not be computed on oversized input");
  } });
  await assert.rejects(new ZipWriter(sink).add({ name: "x", data }), /4 GB/);
});

test("stream limits the entry count before writing the ZIP64 sentinel entry", async () => {
  let writes = 0;
  const stream = new ZipWriter({ write() { writes++; } });
  const entry = { name: "image.png", data: new Uint8Array() };
  for (let i = 0; i < 0xfffe; ++i) await stream.add(entry);
  const before = writes;
  await assert.rejects(stream.add(entry), /数量/);
  assert.equal(writes, before);
});

test("stream batches a large directory without altering any local offsets", async () => {
  const entries = Array.from({ length: 480 }, (_, i) => ({
    name: "图".repeat(70) + i + ".png", data: Uint8Array.of(i, i >>> 8)
  }));
  const names = await unpack(entries);
  assert.equal(names.length, entries.length);
});

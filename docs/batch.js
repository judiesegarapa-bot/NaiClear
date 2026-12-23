// Keep one lease per temporary ZIP. A different tab or a reload may only
// reclaim files whose owning page is gone. Never enumerate user directories.
const prefix = "naiclear-batch-";
const scratch = /^naiclear-batch-[a-f0-9-]{36}\.zip$/;
const disk = navigator.storage?.getDirectory && navigator.locks && crypto.randomUUID;

async function remove(root, name) {
  for (const delay of [0, 100, 500]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try { await root.removeEntry(name); return; }
    catch (e) { if (e.name === "NotFoundError") return; }
  }
}

async function sweep() {
  if (!disk) return;
  const root = await navigator.storage.getDirectory();
  for await (const name of root.keys()) {
    if (scratch.test(name)) await navigator.locks.request(name, { ifAvailable: true },
      lock => lock && remove(root, name));
  }
}
sweep().catch(() => {}); // Storage may be disabled by the browser.

async function temporaryZip() {
  if (!disk) return null;
  const root = await navigator.storage.getDirectory();
  const name = prefix + crypto.randomUUID() + ".zip";
  let release;
  const lifetime = new Promise(resolve => { release = resolve; });
  return new Promise((resolve, reject) => {
    navigator.locks.request(name, async () => {
      try {
        const handle = await root.getFileHandle(name, { create: true });
        resolve({ handle, release });
        await lifetime;
      } finally {
        await remove(root, name);
      }
    }).catch(reject);
  });
}

// Only one request per worker can be in flight. Transfer cleaned buffers
// instead of copying them across the worker boundary.
function channel() {
  const worker = new Worker(new URL("./worker.js?v=1.2.0", import.meta.url), { type: "module" });
  let pending, failure;
  function fail(error) {
    failure = error;
    pending?.reject(error);
    pending = null;
  }
  worker.onerror = event => {
    event.preventDefault();
    fail(new Error("无法启动图片处理模块，请刷新页面或使用新版浏览器"));
  };
  worker.onmessageerror = () => fail(new Error("无法传输图片数据"));
  worker.onmessage = ({ data }) => {
    if (!pending) return;
    if (data.fatal) fail(new Error(data.fatal));
    else { pending.resolve(data); pending = null; }
  };
  return {
    send(message, transfer = []) {
      return new Promise((resolve, reject) => {
        if (failure) return reject(failure);
        pending = { resolve, reject };
        worker.postMessage(message, transfer);
      });
    },
    stop() { worker.terminate(); fail(new Error("已取消")); }
  };
}

export class Batch {
  workers = [];
  aborted = false;
  temp = null;
  writer = null;
  first = null;
  count = 0;

  stop() {
    this.aborted = true;
    for (const worker of this.workers) worker.stop();
    this.writer?.stop();
    this.workers.length = 0;
    this.temp?.release();
    this.temp = this.first = null;
  }

  check() {
    if (this.aborted) throw new Error("已取消");
  }

  async *process(files) {
    // Large rasters and low-memory devices stay serial. Limit work to one
    // pair, including ZIP writes, before reading the next pair from disk.
    const parallel = files.length >= 8 && navigator.hardwareConcurrency >= 4 && (navigator.deviceMemory ?? 4) >= 4;
    async function small(file) {
      if (file.size > 8 * 1024 * 1024 || file.size < 33) return false;
      try {
        const head = new DataView(await file.slice(0, 26).arrayBuffer());
        return head.getUint8(24) <= 8 && head.getUint32(16) * head.getUint32(20) <= 3000000;
      } catch { return false; }
    }
    let processed = 0;
    for (let i = 0; i < files.length;) {
      this.check();
      const pair = parallel && i + 1 < files.length &&
        (await Promise.all([small(files[i]), small(files[i + 1])])).every(Boolean);
      this.check();
      const n = pair ? 2 : 1;
      const group = files.slice(i, i + n);
      const results = await Promise.all(group.map((file, j) => {
        this.workers[j] ??= channel();
        return this.workers[j].send({ task: "clean", file });
      }));
      processed += n;
      // CompressionStream's native buffers may outlive the JS arrays. Retire
      // the codecs periodically so memory stays bounded even on long runs.
      if (processed >= 32 || i + n === files.length) {
        for (const worker of this.workers) worker.stop();
        this.workers.length = 0;
        processed = 0;
      }
      for (let j = 0; j < n; ++j) {
        this.check();
        yield { file: group[j], ...results[j] };
      }
      i += n;
    }
  }

  async add(name, data) {
    this.check();
    if (!this.count++) {
      // A batch with only one successful image must still return a PNG.
      this.first = { name, data };
      return;
    }
    const writer = this.writer ??= channel();
    if (this.first) {
      const temp = await temporaryZip().catch(() => null);
      if (this.aborted) temp?.release();
      this.check();
      this.temp = temp;
      const { onDisk } = await writer.send({ task: "start", handle: temp?.handle });
      if (!onDisk) { temp?.release(); this.temp = null; }
      await writer.send({ task: "add", ...this.first }, [this.first.data.buffer]);
      this.first = null;
    }
    await writer.send({ task: "add", name, data }, [data.buffer]);
  }

  async finish() {
    this.check();
    if (this.first) {
      const { name, data } = this.first;
      return { name: name.replace(/\.png$/i, "-clean.png"), blob: new Blob([data], { type: "image/png" }) };
    }
    const { blob } = await this.writer.send({ task: "finish" });
    this.check();
    const result = { name: "NaiClear-" + this.count + ".zip", blob, release: this.temp?.release };
    this.temp = null; // The re-download link now owns this file.
    return result;
  }
}

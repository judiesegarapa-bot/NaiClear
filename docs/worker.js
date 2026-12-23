import { clean } from "./png.js?v=1.2.0";
import { ZipWriter } from "./zip.js?v=1.2.0";

let zip, output;

async function openOutput(handle) {
  if (handle?.createSyncAccessHandle) {
    try {
      const file = await handle.createSyncAccessHandle();
      return {
        onDisk: true,
        write(bytes) {
          for (let pos = 0; pos < bytes.length;) {
            const n = file.write(bytes.subarray(pos));
            if (!n) throw new Error("无法写入 ZIP，请检查浏览器可用空间");
            pos += n;
          }
        },
        async finish() {
          file.flush();
          file.close();
          return handle.getFile();
        }
      };
    } catch { /* Private storage is unavailable. Use browser-managed blobs. */ }
  }
  // Snapshot each piece immediately so the worker never retains an array of
  // decoded images or constructs an archive-sized contiguous ArrayBuffer.
  const parts = [];
  return {
    onDisk: false,
    write(bytes) { parts.push(new Blob([bytes])); },
    finish() { return new Blob(parts, { type: "application/zip" }); }
  };
}

self.onmessage = async ({ data: { task, file, handle, name, data } }) => {
  try {
    if (task === "start") {
      output = await openOutput(handle);
      zip = new ZipWriter(output);
      self.postMessage({ onDisk: output.onDisk });
    } else if (task === "add") {
      await zip.add({ name, data });
      self.postMessage({});
    } else if (task === "finish") {
      await zip.finish();
      self.postMessage({ blob: await output.finish() });
    } else {
      if (file.size > 256 * 1024 * 1024) throw new Error("单张图片不能超过 256 MB");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await clean(bytes);
      self.postMessage({ result }, [result.buffer]);
    }
  } catch (error) {
    // Failed PNGs can be skipped. A broken ZIP write invalidates the whole archive.
    if (task === "clean") self.postMessage({ error: true });
    else self.postMessage({ fatal: error.name === "QuotaExceededError" ?
      "浏览器本地空间不足，请释放空间或分批下载。" : error.message || "写入 ZIP 失败，请分批下载。" });
  }
};

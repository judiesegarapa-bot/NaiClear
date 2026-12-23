import { clean } from "./png.js?v=1.4.0";
import { ZipWriter } from "./zip.js?v=1.4.0";

let zip, output;

function discard(bytes) {
  try { bytes.buffer.transfer?.(0); }
  catch { /* Some engines manage the buffer lifetime internally. */ }
}

// A file:// page may not have OPFS. Let the browser stream the ZIP directly
// to its Blob store instead of retaining a list of per-image Blob handles.
function temporaryBlobs() {
  if (typeof TransformStream === "undefined" || typeof Response === "undefined") {
    const parts = [];
    return {
      onDisk: false,
      write(bytes) { parts.push(new Blob([bytes])); },
      finish() { return new Blob(parts, { type: "application/zip" }); }
    };
  }
  const pipe = new TransformStream();
  const writer = pipe.writable.getWriter();
  const result = new Response(pipe.readable, { headers: { "Content-Type": "application/zip" } }).blob();
  result.catch(() => {});
  let previous;
  return {
    onDisk: false,
    async write(bytes) {
      await writer.write(bytes);
      // With zero readable high-water mark the previous chunk has been
      // consumed before this write can complete. Release large PNGs early.
      if (previous?.byteLength >= 65536) discard(previous);
      previous = bytes;
    },
    async finish() {
      await writer.close();
      return result;
    }
  };
}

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
  return temporaryBlobs();
}

self.onmessage = async ({ data: { task, file, handle, name, data } }) => {
  try {
    if (task === "start") {
      output = await openOutput(handle);
      zip = new ZipWriter(output);
      self.postMessage({ onDisk: output.onDisk });
    } else if (task === "add") {
      await zip.add({ name, data });
      // The file sink consumed the buffer synchronously. The fallback
      // stream manages its own lifetime until the browser pulls the data.
      if (output.onDisk) discard(data);
      self.postMessage({});
    } else if (task === "finish") {
      await zip.finish();
      self.postMessage({ blob: await output.finish() });
    } else {
      if (file.size > 256 * 1024 * 1024) throw new Error("单张图片不能超过 256 MB");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await clean(bytes, true);
      const head = new DataView(bytes.buffer);
      const large = head.getUint32(16) * head.getUint32(20) > 4000000;
      if (result.buffer !== bytes.buffer) discard(bytes);
      self.postMessage({ result, large }, [result.buffer]);
    }
  } catch (error) {
    // Failed PNGs can be skipped. A broken ZIP write invalidates the whole archive.
    if (task === "clean") self.postMessage({ error: true });
    else self.postMessage({ fatal: error.name === "QuotaExceededError" ?
      "浏览器本地空间不足，请释放空间或分批下载。" : error.message || "写入 ZIP 失败，请分批下载。" });
  }
};

import { inspect, clean } from "./png.js?v=1.1.0";
import { makeZip } from "./zip.js?v=1.1.0";

// Work on one file at a time. Only the final compressed files are kept for ZIP assembly.
let batch = [];
self.onmessage = async ({ data: { task, file, exact = false } }) => {
  try {
    if (task === "finish") {
      const blob = batch.length === 1 ? new Blob([batch[0].data], { type: "image/png" }) : makeZip(batch);
      const name = batch.length === 1 ? batch[0].name.replace(/\.png$/i, "-clean.png") : "NaiClear-" + batch.length + ".zip";
      batch = [];
      self.postMessage({ result: { blob, name } });
      return;
    }
    if (file.size > 256 * 1024 * 1024) throw new Error("单张图片不能超过 256 MB");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (task === "inspect") {
      self.postMessage({ result: await inspect(bytes) });
    } else if (task === "clean") {
      const data = await clean(bytes, { exact });
      batch.push({ name: file.name, data });
      self.postMessage({ result: true });
    }
  } catch (error) {
    self.postMessage({ error: error.message || "处理失败，请检查原图" });
  }
};

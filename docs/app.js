import { Batch } from "./batch.js?v=1.4.0";

const $ = selector => document.querySelector(selector);
let files = [], job = null, download = null, dragDepth = 0;

function message(text = "") {
  $("#notice").textContent = text;
  $("#notice").hidden = !text;
}

function reset() {
  if (download) {
    URL.revokeObjectURL(download.url);
    download.release?.();
    download = null;
  }
  files = [];
  $("#workspace").hidden = true;
  $("#intro").hidden = false;
  message();
}

function save() {
  const link = document.createElement("a");
  link.download = download.name;
  link.href = download.url;
  document.body.append(link);
  link.click();
  link.remove();
}

function progress(label, value = 0, total = 0) {
  $("#progressText").textContent = label + (total ? "  " + value + " / " + total : "");
  const bar = $("#progress");
  if (total) {
    bar.max = total;
    bar.value = value;
  } else bar.removeAttribute("value");
}

async function run(action) {
  if (job) return;
  const current = job = new Batch();
  message();
  $("#busy").hidden = false;
  $("main").inert = $("header").inert = true;
  $("#cancel").focus({ preventScroll: true });
  try {
    await action(current);
  } catch (error) {
    message(current.aborted ? "已取消，原图未改动。" : error.message);
  } finally {
    current.stop();
    job = null;
    $("#busy").hidden = true;
    $("main").inert = $("header").inert = false;
  }
}

$("#cancel").onclick = () => job?.stop();
$("#reset").onclick = reset;
window.addEventListener("pagehide", event => {
  if (!event.persisted) { job?.stop(); reset(); }
});

// The browser hides absolute paths. Only compare content when name and size
// collide, in bounded chunks so large files never have to be loaded to select.
async function uniqueFiles(input, current) {
  const groups = new Map(), result = [];
  for (const file of input) {
    current.check();
    if (!/\.png$/i.test(file.name)) continue;
    const key = file.name + "/" + file.size;
    const group = groups.get(key) || [];
    let same = false;
    for (const other of group) {
      if (other === file) { same = true; break; }
      if (file.size > 256 * 1024 * 1024) continue;
      same = true;
      for (let i = 0; i < file.size; i += 1048576) {
        current.check();
        const [a, b] = await Promise.all([other, file].map(async f => new Uint8Array(await f.slice(i, i + 1048576).arrayBuffer())));
        if (a.some((byte, n) => byte !== b[n])) { same = false; break; }
      }
      if (same) break;
    }
    if (!same) {
      group.push(file);
      groups.set(key, group);
      result.push(file);
    }
  }
  return result;
}

function load(resolveFiles) {
  return run(async current => {
    progress("正在整理图片");
    const selected = await uniqueFiles(await resolveFiles(current), current);
    current.check();
    if (!selected.length) throw new Error("没有找到 PNG 图片。文件夹只处理第一层。");
    reset();
    files = selected;
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    const size = bytes > 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.ceil(bytes / 1024) + " KB";
    $("#count").textContent = "已选择 " + files.length + " 张 PNG";
    $("#selection").textContent = "共 " + size + "，原图保留在原位置";
    $("#clean span").textContent = "清理并下载 " + (files.length > 1 ? "ZIP" : "PNG");
    $("#intro").hidden = true;
    $("#workspace").hidden = false;
    $("#clean").disabled = false;
  });
}

$("#clean").onclick = () => {
  if (download) return save();
  if (!files.length) return;
  run(async current => {
    let done = 0, failed = 0, lastUpdate = 0;
    const label = files.length > 1 ? "正在清理并打包" : "正在清理";
    progress(label, 0, files.length);
    for await (const { file, result, error } of current.process(files)) {
      if (error) failed++;
      else await current.add(file.name, result);
      done++;
      const now = performance.now();
      if (done === files.length || now - lastUpdate >= 80) {
        progress(label, done, files.length);
        lastUpdate = now;
      }
    }
    if (!current.count) throw new Error("没有可以安全输出的图片，请检查 PNG 格式、图片大小及文件完整性。");
    progress(current.count > 1 ? "正在完成 ZIP" : "正在准备下载");
    const { name, blob, release } = await current.finish();
    download = { name, url: URL.createObjectURL(blob), release };
    $("#count").textContent = "已清理 " + current.count + " 张 PNG";
    $("#selection").textContent = "下载已开始，如未收到文件可以重新下载";
    $("#clean span").textContent = "重新下载 " + (current.count > 1 ? "ZIP" : "PNG");
    if (failed) message("有 " + failed + " 张图片无法安全处理，下载中仅包含成功清理的副本。");
    files = [];
    save();
  });
};

function entryFile(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function fromEntry(entry, current) {
  if (entry instanceof File) return [entry];
  if (entry.isFile) return [await entryFile(entry)];
  if (!entry.isDirectory) return [];
  const reader = entry.createReader(), result = [];
  for (;;) {
    current.check();
    const chunk = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!chunk.length) break;
    const pngs = chunk.filter(child => child.isFile && /\.png$/i.test(child.name));
    for (let i = 0; i < pngs.length; i += 16) {
      current.check();
      result.push(...await Promise.all(pngs.slice(i, i + 16).map(entryFile)));
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

document.addEventListener("dragenter", e => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  if (!job && ++dragDepth === 1) $("#drag").hidden = false;
});
document.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $("#drag").hidden = true;
});
document.addEventListener("dragover", e => {
  e.preventDefault();
  e.dataTransfer.dropEffect = job ? "none" : "copy";
});
document.addEventListener("drop", e => {
  e.preventDefault();
  dragDepth = 0;
  $("#drag").hidden = true;
  if (job) return;
  // Capture entries while the drop event is active, then read in small groups.
  const entries = [...e.dataTransfer.items].filter(i => i.kind === "file").map(i => i.webkitGetAsEntry?.() || i.getAsFile()).filter(Boolean);
  const fallback = [...e.dataTransfer.files];
  load(async current => {
    if (!entries.length) return fallback;
    const groups = [];
    for (let i = 0; i < entries.length; i += 8) {
      current.check();
      groups.push(...await Promise.all(entries.slice(i, i + 8).map(entry => fromEntry(entry, current))));
    }
    return groups.flat();
  });
});
document.addEventListener("paste", e => {
  const pasted = [...(e.clipboardData?.files || [])];
  if (pasted.length) load(() => pasted);
});
for (const button of document.querySelectorAll("[data-open]")) {
  button.onclick = () => document.getElementById(button.dataset.open).click();
}
$("#drop").onclick = e => { if (!e.target.closest("button") && !$("#intro").hidden) $("#files").click(); };
for (const input of [$("#files"), $("#directory")]) {
  input.onchange = () => {
    const selected = [...input.files].filter(f => !f.webkitRelativePath || f.webkitRelativePath.split("/").length === 2);
    input.value = "";
    load(() => selected);
  };
}
document.addEventListener("keydown", e => {
  if (job) { if (e.key === "Escape") $("#cancel").click(); return; }
  if (!(e.ctrlKey || e.metaKey)) return;
  if (e.key.toLowerCase() === "o") { e.preventDefault(); $("#files").click(); }
  if (e.key === "Enter" && (files.length || download)) { e.preventDefault(); $("#clean").click(); }
});

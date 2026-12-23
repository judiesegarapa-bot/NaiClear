const $ = selector => document.querySelector(selector);
const list = $("#list"), viewer = $("#viewer"), all = $("#all"), exact = $("#exact");
let rows = [], index = -1, job = null, download = null, dragDepth = 0;

function message(text = "") {
  $("#notice").textContent = text;
  $("#notice").hidden = !text;
}

function releaseDownload() {
  if (download) URL.revokeObjectURL(download.url);
  download = null;
}

function reset() {
  releaseDownload();
  for (const row of rows) if (row.url) URL.revokeObjectURL(row.url);
  list.replaceChildren();
  rows = [];
  index = -1;
  $("#photo").removeAttribute("src");
  $("#viewer img").removeAttribute("src");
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

function progress(label, value, total) {
  $("#progressText").textContent = label + (total ? "  " + value + " / " + total : "");
  const bar = $("#progress");
  if (total) {
    bar.max = total;
    bar.value = value;
  } else bar.removeAttribute("value");
}

async function run(action) {
  if (job || viewer.open) return;
  message();
  const current = { aborted: false };
  job = current;
  $("#busy").hidden = false;
  $("main").inert = true;
  $("header").inert = true;
  $("#cancel").focus({ preventScroll: true });
  try {
    current.worker = new Worker(new URL("./worker.js?v=1.1.0", import.meta.url), { type: "module" });
    current.worker.onerror = event => {
      event.preventDefault();
      current.failure = new Error("无法启动图片处理模块，请刷新页面或使用新版浏览器");
      current.reject?.(current.failure);
    };
    const process = (task, file) => new Promise((resolve, reject) => {
      if (current.aborted || current.failure) return reject(current.failure || new Error("已取消"));
      current.reject = reject;
      current.worker.onmessage = ({ data }) => {
        current.reject = null;
        if (data.error) reject(new Error(data.error));
        else resolve(data.result);
      };
      current.worker.postMessage({ task, file, exact: exact.checked });
    });
    await action(process, current);
  } catch (error) {
    message(current.aborted ? "已取消，原图未改动。" : error.message);
  } finally {
    current.worker?.terminate();
    job = null;
    $("#busy").hidden = true;
    $("main").inert = false;
    $("header").inert = false;
  }
}

$("#cancel").onclick = () => {
  if (!job) return;
  job.aborted = true;
  job.reject?.(new Error("已取消"));
};

function eligible(row) {
  return !!row.info && !row.skip;
}

function updateSelection() {
  const valid = rows.filter(eligible);
  const selected = valid.filter(r => r.checked);
  const n = selected.length;
  all.checked = n > 0 && n === valid.length;
  all.indeterminate = n > 0 && n < valid.length;
  all.disabled = !valid.length;
  $("#clean").disabled = !n;
  const button = $("#clean span");
  if (download) {
    button.textContent = download.count > 1 ? "重新下载 ZIP" : "重新下载 PNG";
    $("#selection").textContent = "已清理并复查 " + download.count + " 张，原图已保留";
  } else {
    button.textContent = n > 1 ? "清理并下载 ZIP" : "清理并下载 PNG";
    $("#selection").textContent = n ? "已选 " + n + " 张，下载前自动复查" :
      valid.length ? "请勾选要清理的图片" : "没有可处理的图片，请查看跳过原因";
  }
}

function changeSelection() {
  releaseDownload();
  updateSelection();
}

function choose(predicate) {
  for (const row of rows) {
    if (eligible(row)) row.box.checked = row.checked = row.preferred = predicate(row);
  }
  if (!rows[index]?.checked) {
    const first = rows.findIndex(row => row.checked);
    if (first >= 0) select(first, true);
  }
  changeSelection();
}

all.onchange = () => choose(() => all.checked);
$("#marked").onclick = () => choose(r => r.metadata);
$("#hiddenOnly").onclick = () => choose(r => r.info.hidden);

function showStatus(row) {
  const result = row.info?.hidden ? "仅清理隐写位" : "像素完全一致";
  const text = row.skip ? "已跳过 · " + row.skip : row.error || (row.done ? "已复查 · " + result : "待清理");
  const state = row.skip ? "skipped" : row.error ? "error" : row.done ? "ok" : "";
  row.small.textContent = row.skip ? "已跳过" : row.error ? "处理失败" : row.done ? result : text;
  row.small.title = text;
  row.small.className = state;
  if (row === rows[index]) {
    $("#status").textContent = text;
    $("#status").className = state;
  }
}

function select(i, scroll = false) {
  rows[index]?.el.classList.remove("active");
  index = i;
  const row = rows[i], info = row.info;
  row.el.classList.add("active");
  if (scroll) row.el.scrollIntoView({ block: "nearest" });
  $("#filename").textContent = row.file.name;
  $("#filename").title = row.file.name;
  $("#zoom").disabled = !info;
  $("#photo").hidden = !info;
  if (info) {
    $("#photo").src = row.url;
    const types = [info.alpha && "透明通道隐写", info.rgb && "RGB 隐写", info.extra && "文件附加信息", info.properties && "保留图片属性"];
    $("#info").textContent = "原图 " + info.width + " × " + info.height + " · " + info.format + " · " + (types.filter(Boolean).join("、") || "未检出已知元数据");
    $("#viewer img").src = row.url;
    $("#viewer span").textContent = (i + 1) + " / " + rows.length;
  } else {
    $("#photo").removeAttribute("src");
    $("#info").textContent = "无法判断";
  }
  showStatus(row);
}

function applyMode() {
  releaseDownload();
  message();
  $("#modeName").textContent = exact.checked ? "像素完全不变" : "推荐清理";
  if (!rows.length) return;
  for (const row of rows) {
    const info = row.info;
    row.skip = !info ? "" : !info.canClean ? info.reason || "无法安全清理" :
      exact.checked && info.hidden ? "保留全部像素时无法移除隐写，取消勾选可使用推荐清理" : "";
    row.box.disabled = !eligible(row);
    row.box.checked = row.checked = eligible(row) && row.preferred;
    row.done = false;
    if (info) row.error = "";
    showStatus(row);
  }
  const valid = rows.filter(eligible);
  const readable = rows.filter(r => r.info);
  const found = readable.filter(r => r.metadata).length;
  const hidden = readable.filter(r => r.info.hidden).length;
  const props = readable.filter(r => !r.metadata && r.info.properties).length;
  const skipped = readable.length - valid.length;
  const errors = rows.length - readable.length;
  $("#count").textContent = "原图  " + rows.length + " 张";
  $("#stats").textContent = "有元数据 " + found + "（含隐藏 " + hidden + "） · 仅属性 " + props + " · 未检出 " + (readable.length-found-props) +
    (skipped ? " · 跳过 " + skipped : "") + (errors ? " · 无法判断 " + errors : "");
  $("#marked").disabled = !valid.some(r => r.metadata);
  $("#hiddenOnly").disabled = !valid.some(r => r.info.hidden);
  updateSelection();
}
exact.onchange = applyMode;
applyMode();

function render() {
  const group = document.createDocumentFragment();
  rows.forEach((row, i) => {
    const { file, info } = row;
    const el = row.el = $("#row").content.firstElementChild.cloneNode(true);
    const box = row.box = el.querySelector("input");
    box.setAttribute("aria-label", "选中 " + file.name);
    row.preferred = true;
    box.onchange = () => { row.preferred = row.checked = box.checked; changeSelection(); };
    row.metadata = !!info && (info.hidden || info.extra);
    if (info) {
      row.url = URL.createObjectURL(file);
      el.querySelector("img").src = row.url;
    }
    const badge = el.querySelector(".badge");
    const kind = !info ? "failed" : info.hidden ? "hidden" : info.extra ? "extra" : info.properties ? "properties" : "none";
    badge.classList.add(kind);
    badge.textContent = { failed: "无法判断", hidden: "有隐藏信息", extra: "有附加信息", properties: "仅图片属性", none: "未检出" }[kind];
    row.small = el.querySelector("small");
    el.querySelector("strong").textContent = file.name;
    const button = el.querySelector("button");
    button.title = file.name;
    button.onclick = () => select(i);
    group.append(el);
  });
  list.replaceChildren(group);
  list.scrollTop = 0;
  applyMode();
  $("#intro").hidden = true;
  $("#workspace").hidden = false;
  select(Math.max(0, rows.findIndex(r => r.info)));
}

// The browser hides absolute paths. Compare bytes only for colliding names
// and sizes so distinct same-name files from different folders are not lost.
async function uniqueFiles(files, current) {
  const groups = new Map(), result = [];
  for (const file of files) {
    if (current.aborted) throw new Error("已取消");
    if (!/\.png$/i.test(file.name)) continue;
    const key = file.name + "/" + file.size;
    const group = groups.get(key) || [];
    let same = false;
    for (const other of group) {
      if (other === file) { same = true; break; }
      if (file.size > 256 * 1024 * 1024) continue;
      same = true;
      for (let i = 0; i < file.size; i += 1048576) {
        const [a, b] = await Promise.all([other, file].map(async f => new Uint8Array(await f.slice(i, i + 1048576).arrayBuffer())));
        if (a.some((byte, n) => byte !== b[n])) { same = false; break; }
      }
      if (same) break;
    }
    if (same) continue;
    group.push(file);
    groups.set(key, group);
    result.push(file);
  }
  return result;
}

function load(resolveFiles) {
  return run(async (process, current) => {
    progress("正在整理图片");
    const files = await uniqueFiles(await resolveFiles(), current);
    if (!files.length) throw new Error("没有找到 PNG 图片。文件夹只检查当前层。");
    const batch = [];
    for (const file of files) {
      progress("检查元数据标记", batch.length, files.length);
      try { batch.push({ file, info: await process("inspect", file) }); }
      catch (error) {
        if (current.aborted || current.failure) throw error;
        batch.push({ file, error: error.message });
      }
    }
    reset();
    rows = batch;
    render();
    if (rows.some(r => !r.info)) message("部分图片无法处理，点击对应文件查看原因。已自动跳过这些图片。");
  });
}

$("#clean").onclick = () => {
  if (download) return save();
  const selection = rows.filter(r => eligible(r) && r.checked);
  if (!selection.length) return;
  run(async (process, current) => {
    const passed = [];
    for (const [i, row] of selection.entries()) {
      progress("清理和复查", i, selection.length);
      try {
        await process("clean", row.file);
        passed.push(row);
      } catch (error) {
        if (current.aborted || current.failure) throw error;
        row.error = error.message;
        row.done = false;
        showStatus(row);
      }
    }
    if (!passed.length) throw new Error("清理失败，请点击图片查看原因。");
    progress(passed.length > 1 ? "正在打包 ZIP" : "正在准备 PNG");
    const { name, blob } = await process("finish");
    download = { url: URL.createObjectURL(blob), name, count: passed.length };
    for (const row of passed) {
      row.done = true;
      row.error = "";
      showStatus(row);
    }
    if (passed.length !== selection.length) message("有 " + (selection.length - passed.length) + " 张处理失败，仅下载通过复查的图片。");
    updateSelection();
    save();
  });
};

function entryFile(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function fromEntry(entry) {
  if (entry.isFile) return [await entryFile(entry)];
  if (!entry.isDirectory) return [];
  const reader = entry.createReader(), files = [];
  for (;;) {
    const chunk = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!chunk.length) break;
    for (const child of chunk) {
      if (child.isFile && /\.png$/i.test(child.name)) files.push(await entryFile(child));
    }
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

function dragging(event) {
  return event.dataTransfer?.types.includes("Files");
}
document.addEventListener("dragenter", e => {
  if (!dragging(e)) return;
  e.preventDefault();
  if (!job && !viewer.open && ++dragDepth === 1) $("#drag").hidden = false;
});
document.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $("#drag").hidden = true;
});
document.addEventListener("dragover", e => {
  e.preventDefault();
  e.dataTransfer.dropEffect = job || viewer.open ? "none" : "copy";
});
document.addEventListener("drop", e => {
  e.preventDefault();
  dragDepth = 0;
  $("#drag").hidden = true;
  if (job || viewer.open) return;
  // Obtain entries during the event, before DataTransfer becomes inaccessible.
  const entries = [...e.dataTransfer.items].filter(i => i.kind === "file").map(i => i.webkitGetAsEntry?.() || i.getAsFile()).filter(Boolean);
  const files = [...e.dataTransfer.files];
  load(async () => entries.length ? (await Promise.all(entries.map(entry => entry instanceof File ? [entry] : fromEntry(entry)))).flat() : files);
});
document.addEventListener("paste", e => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) load(() => files);
});
for (const button of document.querySelectorAll("[data-open]")) {
  button.onclick = () => document.getElementById(button.dataset.open).click();
}
$("#drop").onclick = e => { if (!e.target.closest("button")) $("#files").click(); };
for (const input of [$("#files"), $("#directory")]) {
  input.onchange = () => {
    const files = [...input.files].filter(f => !f.webkitRelativePath || f.webkitRelativePath.split("/").length === 2);
    input.value = "";
    load(() => files);
  };
}
$("#reset").onclick = reset;
$("#zoom").onclick = () => viewer.showModal();
$("#close").onclick = $("#viewer img").onclick = () => viewer.close();
function move(step) {
  for (let i = index + step; i >= 0 && i < rows.length; i += step) {
    if (viewer.open && !rows[i].info) continue;
    select(i, true);
    break;
  }
}
$("#prev").onclick = () => move(-1);
$("#next").onclick = () => move(1);
document.addEventListener("keydown", e => {
  if (job) { if (e.key === "Escape") $("#cancel").click(); return; }
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") move(e.key === "ArrowLeft" ? -1 : 1);
  if (viewer.open || !(e.ctrlKey || e.metaKey)) return;
  if (e.key.toLowerCase() === "o") { e.preventDefault(); $("#files").click(); }
  if (e.key === "Enter" && rows.length) { e.preventDefault(); $("#clean").click(); }
});

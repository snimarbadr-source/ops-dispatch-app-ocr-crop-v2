/*
  Ops Dispatch - Static App
  - OCR via Tesseract.js (ara+eng)
  - Extract lines as: "الاسم | الكود"
  - Default: مستشفى لوس + في الخدمة
  - Status "خارج الخدمة" counts separately
*/

const $ = (id) => document.getElementById(id);

const imageInput = $("imageInput");
const btnRunOcr = $("btnRunOcr");
const btnClearExtract = $("btnClearExtract");
const rawTextEl = $("rawText");
const extractedListEl = $("extractedList");
const btnAddExtracted = $("btnAddExtracted");
const btnAddSelected = $("btnAddSelected");
const ocrStatus = $("ocrStatus");
const ocrBar = $("ocrBar");
const ocrLang = $("ocrLang");
const preprocessSel = $("preprocess");
const listMode = $("listMode");
const ignoreDotsPct = $("ignoreDotsPct");

// Cropper elements
const cropCanvas = $("cropCanvas");
const cropMeta = $("cropMeta");
const btnApplyCrop = $("btnApplyCrop");
const btnResetCrop = $("btnResetCrop");
const btnFitImage = $("btnFitImage");

const cropCtx = cropCanvas ? cropCanvas.getContext("2d", { willReadFrequently: true }) : null;

// Cropper state
let cropImg = null;           // Image() loaded from file
let cropScale = 1;            // scale from original image -> cropCanvas draw size
let cropDrawW = 0;
let cropDrawH = 0;
let cropDrawX = 0;
let cropDrawY = 0;
let cropRect = null;          // {x,y,w,h} in cropCanvas coords
let cropDragging = false;
let cropStart = null;         // {x,y}
let ocrSourceDataUrl = null;  // if crop applied, this will be used for OCR

const receiverEl = $("receiver");
const deputyEl = $("deputy");
const notesEl = $("notes");
const showEmptyHospEl = $("showEmptyHosp");

const btnCopy = $("btnCopy");
const btnReset = $("btnReset");

const countFieldEl = $("countField");
const countOffEl = $("countOff");
const finalPreview = $("finalPreview");

const unitsBody = $("unitsBody");
const btnAddManual = $("btnAddManual");
const btnSortHosp = $("btnSortHosp");
const btnRemoveAll = $("btnRemoveAll");

const toastEl = $("toast");

const HOSPITALS = [
  { key: "los", label: "مستشفى لوس" },
  { key: "sandy", label: "مستشفى ساندي" },
  { key: "polito", label: "مستشفى بوليتو" },
];

const STATUS = [
  "في الخدمة",
  "مشغول",
  "مشغول - اختبار",
  "مشغول - تدريب",
  "اجازة",
  "طلب غفوة",
  "خارج الخدمة",
];

/** @type {{id:string, nameCode:string, hospitalKey:string, status:string}[]} */
let units = [];

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  window.clearTimeout(showToast._t);
  showToast._t = window.setTimeout(() => toastEl.classList.remove("show"), 1800);
}

function normalizeCode(codeRaw) {
  // Keep letters+digits only, uppercase, remove hyphens/spaces.
  return (codeRaw || "")
    .toString()
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();
}

function cleanOcrLine(line) {
  return (line || "")
    // remove common noisy symbols that OCR often emits on dark UIs
    .replace(/[!@#$%^&*()_+=\[\]{};:"\\|<>\/?~`،؛…]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractNameAndCodeFromLine(line) {
  // Expect something like: "محمد تبر D-1" or "فراس عسيري N-2" or "قصي حمد DS1"
  const cleaned = cleanOcrLine(line)
    .replace(/[|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return null;

  // Find last token matching code pattern at end: letters(1-3) optional hyphen spaces digits.
  const m = cleaned.match(/([A-Za-z]{1,3})\s*-?\s*(\d+)\s*$/);
  if (!m) return null;

  const code = normalizeCode(m[1] + m[2]);
  const name = cleaned.slice(0, m.index).trim();
  if (!name || !code) return null;

  // In your use-case names are Arabic; keep it strict to avoid random Latin garbage.
  if (!/[\u0600-\u06FF]/.test(name)) return null;

  return { name, code };
}

function mergeTwoColumnOcr(leftText, rightText) {
  const clean = (s) => (s || "")
    .replace(/[!@#$%^&*()_+=\[\]{};:"\\|<>\/?~`©®™]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const nameLines = (leftText || "").split(/\r?\n/).map(clean).filter(Boolean);
  const names = nameLines.filter((l) => /[\u0600-\u06FF]/.test(l));

  const codeLines = (rightText || "").split(/\r?\n/).map(clean).filter(Boolean);

  const normalizeCode = (raw) => (raw || "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();

  const codes = codeLines.map((l) => {
    const parts = l.split(" ").filter(Boolean);
    let c = parts.length ? parts[parts.length - 1] : l;
    c = normalizeCode(c);
    if (!/[A-Z]/.test(c) || !/[0-9]/.test(c)) return "";
    return c;
  }).filter(Boolean);

  const out = [];
  const n = Math.min(names.length, codes.length);
  for (let i = 0; i < n; i++) {
    out.push(`${names[i]} | ${codes[i]}`);
  }
  return uniq(out);
}

function parseExtractedText(text) {
  const lines = (text || "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => cleanOcrLine(l))
    .filter(Boolean);

  const out = [];
  for (const line of lines) {
    const item = extractNameAndCodeFromLine(line);
    if (item) out.push(`${item.name} | ${item.code}`);
  }
  // De-dup while keeping order
  const seen = new Set();
  return out.filter((x) => (seen.has(x) ? false : (seen.add(x), true)));
}

function setProgress(pct) {
  const v = Math.max(0, Math.min(100, pct));
  ocrBar.style.width = `${v}%`;
}

async function runOcrOnImage(file) {
  if (!file) throw new Error("اختر صورة أولاً");

  rawTextEl.textContent = "";
  extractedListEl.value = "";
  setProgress(0);
  ocrStatus.textContent = "جاري التحضير...";

  const img = ocrSourceDataUrl ? await dataUrlToImage(ocrSourceDataUrl) : await fileToImage(file);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  const maxW = 2400;
  // Upscale small screenshots for better OCR (up to 3x)
  const scale = Math.min(3, maxW / img.width);
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);

  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const mode = preprocessSel.value;
  if (mode !== "none") {
    preprocessCanvas(ctx, canvas.width, canvas.height, mode);
  }

  const dataUrl = canvas.toDataURL("image/png");

  const lang = ocrLang.value;

  const worker = await Tesseract.createWorker(lang, 1, {
    logger: (m) => {
      if (m.status) {
        ocrStatus.textContent = `OCR: ${m.status}`;
      }
      if (typeof m.progress === "number") {
        setProgress(Math.round(m.progress * 100));
      }
    },
  });

  // Tuning for Arabic names + short codes on list UIs
  await worker.setParameters({
    // PSM 6: assume a uniform block of text (list). Works well for vertical lists.
    tessedit_pageseg_mode: 6,
    preserve_interword_spaces: "1",
    // Reduce junk symbols
    tessedit_char_blacklist: "!@#$%^&*()_+=[]{};:\"\|<>/?~`©®™",
    // Reduce "auto-correction" that produces random latin words
    load_system_dawg: "0",
    load_freq_dawg: "0",
    // Helps on some screenshots
    user_defined_dpi: "300",
  });

  try {
    // If enabled, do a two-column OCR pass:
    // - Left: Arabic names (ara)
    // - Right: English codes (eng)
    const useListMode = listMode ? !!listMode.checked : false;

    let text = "";

    if (useListMode) {
      ocrStatus.textContent = "OCR: وضع القوائم (اسم/كود) ...";

      // Ignore the colored dots column on the far right (tweakable)
      const ignorePct = ignoreDotsPct ? Number(ignoreDotsPct.value || 0) : 0;
      const ignorePx = Math.max(0, Math.min(canvas.width - 1, Math.round(canvas.width * (ignorePct / 100))));
      const rightEnd = canvas.width - ignorePx;

      // Split point (keep enough for names, enough for codes)
      const splitX = Math.max(1, Math.min(rightEnd - 1, Math.round(rightEnd * 0.72)));

      // Create left/right canvases
      const leftCanvas = document.createElement("canvas");
      leftCanvas.width = splitX;
      leftCanvas.height = canvas.height;
      const lctx = leftCanvas.getContext("2d", { willReadFrequently: true });
      lctx.drawImage(canvas, 0, 0, splitX, canvas.height, 0, 0, splitX, canvas.height);

      const rightCanvas = document.createElement("canvas");
      rightCanvas.width = Math.max(1, rightEnd - splitX);
      rightCanvas.height = canvas.height;
      const rctx = rightCanvas.getContext("2d", { willReadFrequently: true });
      rctx.drawImage(canvas, splitX, 0, rightEnd - splitX, canvas.height, 0, 0, rightEnd - splitX, canvas.height);

      // Extra cleanup for code column: force stronger thresholding
      preprocessCanvas(lctx, leftCanvas.width, leftCanvas.height, mode);
      preprocessCanvas(rctx, rightCanvas.width, rightCanvas.height, "super");

      const leftUrl = leftCanvas.toDataURL("image/png");
      const rightUrl = rightCanvas.toDataURL("image/png");

      // Run in parallel with separate workers (more accurate than ara+eng on mixed UI lists)
      const workerAra = await Tesseract.createWorker("ara", 1, options);
      const workerEng = await Tesseract.createWorker("eng", 1, options);

      await workerAra.setParameters({
        tessedit_pageseg_mode: 6,
        preserve_interword_spaces: "1",
        load_system_dawg: "0",
        load_freq_dawg: "0",
        user_defined_dpi: "300",
      });
      await workerEng.setParameters({
        tessedit_pageseg_mode: 6,
        preserve_interword_spaces: "1",
        // limit junk symbols for codes
        tessedit_char_blacklist: "!@#$%^&*()_+=[]{};:\"\\|<>/?~`©®™",
        load_system_dawg: "0",
        load_freq_dawg: "0",
        user_defined_dpi: "300",
      });

      const [resAra, resEng] = await Promise.all([
        workerAra.recognize(leftUrl),
        workerEng.recognize(rightUrl),
      ]);

      await Promise.allSettled([workerAra.terminate(), workerEng.terminate()]);

      const leftText = (resAra && resAra.data && resAra.data.text) ? resAra.data.text : "";
      const rightText = (resEng && resEng.data && resEng.data.text) ? resEng.data.text : "";

      // Combine line-by-line
      const pairs = mergeTwoColumnOcr(leftText, rightText);

      text = [
        "=== أسماء (عمود يسار) ===",
        leftText.trim(),
        "",
        "=== أكواد (عمود يمين) ===",
        rightText.trim(),
      ].join("\n").trim();

      rawTextEl.textContent = text || "(لا يوجد نص مستخرج)";
      extractedListEl.value = pairs.join("\n");
    } else {
      const { data } = await worker.recognize(dataUrl);
      text = (data && data.text) ? data.text : "";

      rawTextEl.textContent = text.trim() || "(لا يوجد نص مستخرج)";

      const parsed = parseExtractedText(text);
      extractedListEl.value = parsed.join("\n");
    }
ocrStatus.textContent = parsed.length
      ? `تم استخراج ${parsed.length} سطر.`
      : "تمت القراءة، لكن لم يتم التعرف على أسطر اسم+كود.";

    return parsed;
  } finally {
    await worker.terminate();
    setProgress(0);
  }
}

function preprocessCanvas(ctx, w, h, mode) {
  // هدفنا: نخلي النص (أبيض) والخلفية (أسود) قدر الإمكان قبل OCR.
  // modes:
  // - none: بدون معالجة
  // - auto: معالجة متوسطة
  // - strong: أقوى للصور الداكنة
  // - super: أفضل دقة (Otsu threshold)

  if (mode === "none") return;

  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;

  const strong = mode === "strong" || mode === "super";
  const superMode = mode === "super";

  const contrast = strong ? 1.85 : 1.55;
  const brighten = strong ? 14 : 8;

  // Histogram for Otsu (0..255)
  const hist = new Array(256).fill(0);
  const grayArr = new Uint8Array(w * h);

  let p = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    let y = 0.2126 * r + 0.7152 * g + 0.0722 * b;

    // Contrast around 128 + small brighten
    y = (y - 128) * contrast + 128 + brighten;

    // clamp
    y = y < 0 ? 0 : (y > 255 ? 255 : y);

    const yi = y | 0;
    grayArr[p++] = yi;
    hist[yi] += 1;
  }

  // Otsu threshold (only for super mode)
  let threshold = strong ? 165 : 175;
  if (superMode) {
    const total = w * h;
    let sum = 0;
    for (let t = 0; t < 256; t++) sum += t * hist[t];

    let sumB = 0;
    let wB = 0;
    let wF = 0;
    let varMax = -1;
    let tMax = threshold;

    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      wF = total - wB;
      if (wF === 0) break;

      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;

      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > varMax) {
        varMax = between;
        tMax = t;
      }
    }
    threshold = tMax;
  } else {
    threshold = strong ? 160 : 175;
  }

  // Apply threshold to B/W
  p = 0;
  for (let i = 0; i < d.length; i += 4) {
    const v = grayArr[p++] > threshold ? 255 : 0;
    d[i] = d[i + 1] = d[i + 2] = v;
  }

  ctx.putImageData(img, 0, 0);
}

function fileToImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
    img.src = url;
  });
}

function dataUrlToImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
}

// --- Cropper ---

function resetCropper(keepImage = false) {
  cropRect = null;
  cropDragging = false;
  cropStart = null;
  ocrSourceDataUrl = null;
  if (!keepImage) cropImg = null;
  drawCropper();
  updateCropMeta();
}

function updateCropMeta(extra) {
  if (!cropMeta) return;
  if (!cropImg) {
    cropMeta.textContent = "لم يتم اختيار صورة بعد.";
    return;
  }

  const base = `الصورة: ${cropImg.width}×${cropImg.height}`;
  const rect = cropRect ? ` | القص: ${Math.round(cropRect.w)}×${Math.round(cropRect.h)}` : " | بدون تحديد";
  const applied = ocrSourceDataUrl ? " | ✅ سيتم استخدام القص" : "";
  cropMeta.textContent = [base + rect + applied, extra].filter(Boolean).join(" — ");
}

function fitCropImage() {
  if (!cropCanvas || !cropCtx || !cropImg) return;
  // Fit image into canvas size while preserving aspect ratio
  const cw = cropCanvas.width;
  const ch = cropCanvas.height;
  const sx = cw / cropImg.width;
  const sy = ch / cropImg.height;
  cropScale = Math.min(sx, sy);
  cropDrawW = Math.round(cropImg.width * cropScale);
  cropDrawH = Math.round(cropImg.height * cropScale);
  cropDrawX = Math.round((cw - cropDrawW) / 2);
  cropDrawY = Math.round((ch - cropDrawH) / 2);
}

function drawCropper() {
  if (!cropCanvas || !cropCtx) return;
  // Clear
  cropCtx.clearRect(0, 0, cropCanvas.width, cropCanvas.height);

  // Background
  cropCtx.fillStyle = "rgba(0,0,0,0.18)";
  cropCtx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);

  if (!cropImg) {
    cropCtx.fillStyle = "rgba(255,255,255,0.65)";
    cropCtx.font = "14px system-ui";
    cropCtx.textAlign = "center";
    cropCtx.fillText("اختر صورة لعرضها هنا", cropCanvas.width / 2, cropCanvas.height / 2);
    return;
  }

  // Make sure image fit computed
  if (!cropDrawW || !cropDrawH) fitCropImage();

  cropCtx.drawImage(cropImg, cropDrawX, cropDrawY, cropDrawW, cropDrawH);

  // Darken outside selection
  if (cropRect) {
    cropCtx.save();
    cropCtx.fillStyle = "rgba(0,0,0,0.45)";
    cropCtx.beginPath();
    cropCtx.rect(0, 0, cropCanvas.width, cropCanvas.height);
    cropCtx.rect(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
    cropCtx.fill("evenodd");
    cropCtx.restore();

    // Selection border
    cropCtx.save();
    cropCtx.strokeStyle = "rgba(94,234,212,0.9)";
    cropCtx.lineWidth = 2;
    cropCtx.strokeRect(cropRect.x + 0.5, cropRect.y + 0.5, cropRect.w, cropRect.h);
    cropCtx.restore();
  }
}

function clampToImageRect(x, y) {
  // Clamp points within drawn image area
  const minX = cropDrawX;
  const minY = cropDrawY;
  const maxX = cropDrawX + cropDrawW;
  const maxY = cropDrawY + cropDrawH;
  return {
    x: Math.max(minX, Math.min(maxX, x)),
    y: Math.max(minY, Math.min(maxY, y)),
  };
}

function canvasPointFromEvent(ev) {
  const rect = cropCanvas.getBoundingClientRect();
  const clientX = ev.touches ? ev.touches[0].clientX : ev.clientX;
  const clientY = ev.touches ? ev.touches[0].clientY : ev.clientY;
  const x = (clientX - rect.left) * (cropCanvas.width / rect.width);
  const y = (clientY - rect.top) * (cropCanvas.height / rect.height);
  return { x, y };
}

function applyCropForOcr() {
  if (!cropImg || !cropRect) {
    ocrSourceDataUrl = null;
    updateCropMeta("لم يتم تطبيق قص (لا يوجد تحديد)");
    showToast("حدد مستطيل ثم طبق القص");
    return;
  }

  // Map cropRect from canvas coords -> original image coords
  const rx = cropRect.x - cropDrawX;
  const ry = cropRect.y - cropDrawY;
  const rScaleX = cropImg.width / cropDrawW;
  const rScaleY = cropImg.height / cropDrawH;
  const ox = Math.max(0, Math.round(rx * rScaleX));
  const oy = Math.max(0, Math.round(ry * rScaleY));
  const ow = Math.max(1, Math.round(cropRect.w * rScaleX));
  const oh = Math.max(1, Math.round(cropRect.h * rScaleY));

  const off = document.createElement("canvas");
  off.width = ow;
  off.height = oh;
  const offCtx = off.getContext("2d", { willReadFrequently: true });
  offCtx.drawImage(cropImg, ox, oy, ow, oh, 0, 0, ow, oh);
  ocrSourceDataUrl = off.toDataURL("image/png");
  updateCropMeta("تم تطبيق القص ✅");
  showToast("تم تطبيق القص");
}

function addUnit(nameCode, hospitalKey = "los", status = "في الخدمة") {
  const nc = (nameCode || "").trim();
  if (!nc) return;
  units.push({ id: uid(), nameCode: nc, hospitalKey, status });
}

function addFromTextarea(all = true) {
  const lines = (extractedListEl.value || "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  if (!lines.length) {
    showToast("لا يوجد سطور لإضافتها");
    return;
  }

  if (all) {
    for (const l of lines) addUnit(l);
    showToast(`تمت إضافة ${lines.length} سطر`);
  } else {
    // selected mode: add only lines that start with [x] or ✅ if user marked
    const selected = lines.filter((l) => /^\[(x|X)\]|^✅/.test(l));
    if (!selected.length) {
      showToast("علّم السطور بإضافة ✅ أو [x] في بدايتها");
      return;
    }
    for (const l of selected) {
      const cleaned = l.replace(/^\[(x|X)\]\s*/i, "").replace(/^✅\s*/, "");
      addUnit(cleaned);
    }
    showToast(`تمت إضافة ${selected.length} سطر محدد`);
  }

  render();
}

function renderUnitsTable() {
  unitsBody.innerHTML = "";

  for (const u of units) {
    const tr = document.createElement("tr");
    tr.className = "tr";

    // nameCode
    const tdName = document.createElement("td");
    const inp = document.createElement("input");
    inp.type = "text";
    inp.value = u.nameCode;
    inp.placeholder = "الاسم | الكود";
    inp.addEventListener("input", () => {
      u.nameCode = inp.value;
      render();
    });
    tdName.appendChild(inp);

    // hospital
    const tdHosp = document.createElement("td");
    const selHosp = document.createElement("select");
    for (const h of HOSPITALS) {
      const opt = document.createElement("option");
      opt.value = h.key;
      opt.textContent = h.label;
      if (h.key === u.hospitalKey) opt.selected = true;
      selHosp.appendChild(opt);
    }
    selHosp.addEventListener("change", () => {
      u.hospitalKey = selHosp.value;
      render();
    });
    tdHosp.appendChild(selHosp);

    // status
    const tdStatus = document.createElement("td");
    const selStatus = document.createElement("select");
    for (const s of STATUS) {
      const opt = document.createElement("option");
      opt.value = s;
      opt.textContent = s;
      if (s === u.status) opt.selected = true;
      selStatus.appendChild(opt);
    }
    selStatus.addEventListener("change", () => {
      u.status = selStatus.value;
      render();
    });
    tdStatus.appendChild(selStatus);

    // actions
    const tdAct = document.createElement("td");
    const btnDel = document.createElement("button");
    btnDel.textContent = "حذف";
    btnDel.className = "danger";
    btnDel.addEventListener("click", () => {
      units = units.filter((x) => x.id !== u.id);
      render();
    });
    const btnUp = document.createElement("button");
    btnUp.textContent = "↑";
    btnUp.title = "أعلى";
    btnUp.addEventListener("click", () => {
      const idx = units.findIndex((x) => x.id === u.id);
      if (idx > 0) {
        const tmp = units[idx - 1];
        units[idx - 1] = units[idx];
        units[idx] = tmp;
        render();
      }
    });
    const btnDown = document.createElement("button");
    btnDown.textContent = "↓";
    btnDown.title = "أسفل";
    btnDown.addEventListener("click", () => {
      const idx = units.findIndex((x) => x.id === u.id);
      if (idx >= 0 && idx < units.length - 1) {
        const tmp = units[idx + 1];
        units[idx + 1] = units[idx];
        units[idx] = tmp;
        render();
      }
    });

    const actWrap = document.createElement("div");
    actWrap.style.display = "flex";
    actWrap.style.gap = "8px";
    actWrap.style.flexWrap = "wrap";
    actWrap.appendChild(btnUp);
    actWrap.appendChild(btnDown);
    actWrap.appendChild(btnDel);
    tdAct.appendChild(actWrap);

    tr.appendChild(tdName);
    tr.appendChild(tdHosp);
    tr.appendChild(tdStatus);
    tr.appendChild(tdAct);

    unitsBody.appendChild(tr);
  }
}

function hospitalLabel(key) {
  return (HOSPITALS.find((h) => h.key === key) || HOSPITALS[0]).label;
}

function buildReportText() {
  const receiver = receiverEl.value.trim();
  const deputy = deputyEl.value.trim();
  const notes = notesEl.value.trim();
  const showEmpty = showEmptyHospEl.value === "yes";

  const inField = units.filter((u) => u.status !== "خارج الخدمة" && u.nameCode.trim());
  const outOfService = units.filter((u) => u.status === "خارج الخدمة" && u.nameCode.trim());

  const byHosp = new Map();
  for (const h of HOSPITALS) byHosp.set(h.key, []);
  for (const u of inField) {
    byHosp.get(u.hospitalKey)?.push(u);
  }

  const lines = [];
  lines.push("📌 استلام العمليات 📌");
  lines.push("");
  if (receiver) lines.push(`المستلم : ${receiver}`);
  if (deputy) lines.push(`النائب : ${deputy}`);
  if (receiver || deputy) lines.push("");

  lines.push(`عدد و اسماء الوحدات الاسعافيه في الميدان :{${inField.length}}`);
  lines.push("");

  for (const h of HOSPITALS) {
    const list = byHosp.get(h.key) || [];
    if (!list.length && !showEmpty) continue;

    lines.push(`🏥 ${h.label}`);
    if (!list.length) {
      lines.push("—");
      lines.push("");
      continue;
    }

    for (const u of list) {
      const nc = u.nameCode.trim();
      if (!nc) continue;
      if (u.status && u.status !== "في الخدمة") {
        lines.push(`${nc}  ( ${u.status} )`);
      } else {
        lines.push(`${nc}`);
      }
    }
    lines.push("");
  }

  lines.push(`خارج الخدمة : (${outOfService.length})`);
  if (outOfService.length) {
    for (const u of outOfService) {
      const nc = u.nameCode.trim();
      if (!nc) continue;
      lines.push(`${nc}`);
    }
  }
  lines.push("");
  lines.push("🎙️ تم استلام العمليات و جاهزون للتعامل مع البلاغات");
  lines.push("");
  lines.push(`الملاحظات : ${notes || ""}`.trimEnd());

  return {
    text: lines.join("\n"),
    countField: inField.length,
    countOff: outOfService.length,
  };
}

function render() {
  renderUnitsTable();
  const rep = buildReportText();
  countFieldEl.textContent = String(rep.countField);
  countOffEl.textContent = String(rep.countOff);
  finalPreview.textContent = rep.text;
}

// --- Events ---

// Load image into cropper on selection
imageInput.addEventListener("change", async () => {
  const file = imageInput.files?.[0];
  resetCropper(false);
  if (!file) {
    drawCropper();
    updateCropMeta();
    return;
  }
  try {
    cropImg = await fileToImage(file);
    // Reset draw params
    cropDrawW = cropDrawH = cropDrawX = cropDrawY = 0;
    cropRect = null;
    ocrSourceDataUrl = null;
    // Fit and draw
    fitCropImage();
    drawCropper();
    updateCropMeta();
  } catch (e) {
    console.error(e);
    showToast("تعذر تحميل الصورة");
  }
});

// Crop selection (mouse/touch)
function onCropDown(ev) {
  if (!cropImg || !cropCanvas) return;
  ev.preventDefault();
  const pt = canvasPointFromEvent(ev);
  const cl = clampToImageRect(pt.x, pt.y);
  cropDragging = true;
  cropStart = cl;
  cropRect = { x: cl.x, y: cl.y, w: 1, h: 1 };
  drawCropper();
  updateCropMeta();
}

function onCropMove(ev) {
  if (!cropDragging || !cropStart || !cropImg) return;
  ev.preventDefault();
  const pt = canvasPointFromEvent(ev);
  const cl = clampToImageRect(pt.x, pt.y);
  const x = Math.min(cropStart.x, cl.x);
  const y = Math.min(cropStart.y, cl.y);
  const w = Math.abs(cl.x - cropStart.x);
  const h = Math.abs(cl.y - cropStart.y);
  cropRect = { x, y, w, h };
  drawCropper();
  updateCropMeta();
}

function onCropUp(ev) {
  if (!cropDragging) return;
  ev.preventDefault();
  cropDragging = false;
  // Minimum selection guard
  if (cropRect && (cropRect.w < 10 || cropRect.h < 10)) {
    cropRect = null;
  }
  drawCropper();
  updateCropMeta();
}

if (cropCanvas) {
  cropCanvas.addEventListener("mousedown", onCropDown);
  cropCanvas.addEventListener("mousemove", onCropMove);
  window.addEventListener("mouseup", onCropUp);

  cropCanvas.addEventListener("touchstart", onCropDown, { passive: false });
  cropCanvas.addEventListener("touchmove", onCropMove, { passive: false });
  window.addEventListener("touchend", onCropUp, { passive: false });
}

btnApplyCrop?.addEventListener("click", () => {
  applyCropForOcr();
});

btnResetCrop?.addEventListener("click", () => {
  ocrSourceDataUrl = null;
  cropRect = null;
  drawCropper();
  updateCropMeta("تم تصفير القص");
  showToast("تم تصفير القص");
});

btnFitImage?.addEventListener("click", () => {
  if (!cropImg) return;
  cropDrawW = cropDrawH = cropDrawX = cropDrawY = 0;
  fitCropImage();
  drawCropper();
  updateCropMeta("تمت الملاءمة");
});

btnRunOcr.addEventListener("click", async () => {
  const file = imageInput.files?.[0];
  if (!file) {
    showToast("اختر صورة أولاً");
    return;
  }
  try {
    btnRunOcr.disabled = true;
    btnRunOcr.textContent = "جاري القراءة...";
    const parsed = await runOcrOnImage(file);
    if (parsed.length) showToast("تم استخراج القائمة");
  } catch (e) {
    console.error(e);
    showToast("فشل OCR — جرّب صورة أوضح أو وضع قوي");
    ocrStatus.textContent = "فشل OCR.";
  } finally {
    btnRunOcr.disabled = false;
    btnRunOcr.textContent = "قراءة الصورة (OCR)";
  }
});

btnClearExtract.addEventListener("click", () => {
  rawTextEl.textContent = "";
  extractedListEl.value = "";
  ocrStatus.textContent = "جاهز.";
  setProgress(0);
  showToast("تم المسح");
});

btnAddExtracted.addEventListener("click", () => addFromTextarea(true));
btnAddSelected.addEventListener("click", () => addFromTextarea(false));

btnAddManual.addEventListener("click", () => {
  addUnit("", "los", "في الخدمة");
  render();
});

btnSortHosp.addEventListener("click", () => {
  const order = new Map(HOSPITALS.map((h, i) => [h.key, i]));
  units.sort((a, b) => {
    const ha = order.get(a.hospitalKey) ?? 0;
    const hb = order.get(b.hospitalKey) ?? 0;
    if (ha !== hb) return ha - hb;
    // Keep خارج الخدمة at end within same hospital
    if (a.status === "خارج الخدمة" && b.status !== "خارج الخدمة") return 1;
    if (a.status !== "خارج الخدمة" && b.status === "خارج الخدمة") return -1;
    return 0;
  });
  render();
});

btnRemoveAll.addEventListener("click", () => {
  units = [];
  render();
  showToast("تم حذف كل السطور");
});

[receiverEl, deputyEl, notesEl, showEmptyHospEl].forEach((el) => {
  el.addEventListener("input", render);
  el.addEventListener("change", render);
});

btnCopy.addEventListener("click", async () => {
  const rep = buildReportText().text;
  try {
    await navigator.clipboard.writeText(rep);
    showToast("تم النسخ ✅");
  } catch {
    // Fallback
    const ta = document.createElement("textarea");
    ta.value = rep;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast("تم النسخ ✅");
  }
});

btnReset.addEventListener("click", () => {
  units = [];
  rawTextEl.textContent = "";
  extractedListEl.value = "";
  receiverEl.value = "";
  deputyEl.value = "";
  notesEl.value = "";
  showEmptyHospEl.value = "no";
  ocrStatus.textContent = "جاهز.";
  setProgress(0);
  render();
  showToast("تم التصفير");
});

// Init defaults
notesEl.value = "تحديث";
render();
resetCropper(false);

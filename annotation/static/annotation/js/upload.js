console.log("Upload page ready.");

// ---------- Initiate a fresh session ----------
localStorage.removeItem('imageSet');

// ---- form submission handler ---------------------------------------------
// document.getElementById('uploadForm').addEventListener('submit', async function(e) {
//   e.preventDefault();
//   const formData = new FormData(this);

//   const response = await fetch('/upload-image/', {
//     method: 'POST',
//     body: formData
//   });

//   const data = await response.json();
//   if (data.status === 'success') {
//     const imageId = data.image_id;
//     window.location.href = `/annotate/${imageId}/`; // Step 3
//   } else {
//     alert('Upload failed: ' + data.message);
//   }
// });

// ---------- CSRF ----------
function getCSRFToken() {
  const name = "csrftoken=";
  return document.cookie.split(";").map(s => s.trim()).find(s => s.startsWith(name))?.slice(name.length) || "";
}

// ---------- DOM ----------
const form = document.getElementById("uploadForm");
const dropArea = document.getElementById("drop-area");
const fileInput = document.getElementById("fileInput");
const clearBtn = document.getElementById("clearBtn");
const progressArea = document.querySelector(".progress_area");
const uploadedArea = document.querySelector(".uploaded_area");
const imgFilesInput      = document.getElementById('imgFiles');
const imgFolderInput     = document.getElementById('imgFolder');
const pickImgFilesBtn    = document.getElementById('pickImgFilesBtn');
const pickImgFolderBtn   = document.getElementById('pickImgFolderBtn');
const imgDrop            = document.getElementById('imgDrop');
const imgQueue           = document.getElementById('imgQueue');
const imgSummary         = document.getElementById('imgSummary');

const yoloFolder         = document.getElementById('yoloFolder');
const pickYoloFolderBtn  = document.getElementById('pickYoloFolderBtn');
const yoloDrop           = document.getElementById('yoloDrop');

const cocoJson           = document.getElementById('cocoJson');
const pickCocoBtn        = document.getElementById('pickCocoBtn');
const cocoDrop           = document.getElementById('cocoDrop');

const annQueue           = document.getElementById('annQueue');
const annSummary         = document.getElementById('annSummary');

const overwriteChk       = document.getElementById('overwriteChk');
const requireMatchChk    = document.getElementById('requireMatchChk');

const UploadBtn          = document.getElementById('dmUploadBtn');
const progressList       = document.getElementById('dmProgress');
const closeBtn  = document.getElementById('dmCloseBtn');
const cancelBtn = document.getElementById('dmCancelBtn');


// state
const activeUploads = new Map();     
const blobUrlById = new Map();                           
const ONLY_REDIRECT_WHEN_ALL_DONE = false; 
const imageFingerprints = new Set(); 
const hashById = new Map();       

const uploadedIds = []; 
let lastUploadedId = null;

// ---------- helpers ----------
// State
const state = {
    images: [],      // File[]
    labels: [],      // File[] of YOLO .txt files
    yaml: null,      // File (data.yaml)
    coco: null,      // File (annotations.json)
    overwrite: true,
    requireMatch: true
  };

  // Helpers
  const bytes = n => {
    if (!n) return '0 B';
    const u = ['B','KB','MB','GB','TB'];
    const i = Math.floor(Math.log(n)/Math.log(1024));
    return (n/Math.pow(1024,i)).toFixed(i?1:0)+' '+u[i];
  };
  const sumSize = files => files.reduce((a,f)=>a+(f.size||0),0);
  const icon = name => {
    const e=(name.split('.').pop()||'').toLowerCase();
    if (['png','jpg','jpeg','apng'].includes(e)) return '🖼️';
    if (['json'].includes(e)) return '📄';
    if (['yaml','yml','txt'].includes(e)) return '📘';
    return '📦';
  };
  
  function renderQueues() {
    // images
    if (imgQueue) {
      imgQueue.innerHTML = '';
      state.images.forEach(f => {
        const li = document.createElement('li');
        li.innerHTML = `<span><i class="bi bi-file-earmark-image-fill"></i> ${safeName(f)}</span><span>${bytes(f.size||0)}</span>`;
        imgQueue.appendChild(li);
      });
    }
    if (imgSummary) imgSummary.textContent = `${state.images.length} file(s) • ${bytes(sumSize(state.images))}`;

    // annotations
    if (annQueue) {
      annQueue.innerHTML = '';
      const staged = [...state.labels];
      if (state.yaml) staged.push(state.yaml);
      if (state.coco) staged.push(state.coco);
      staged.forEach(f => {
        const li = document.createElement('li');
        li.innerHTML = `<span><i class="bi bi-file-earmark-text-fill"></i> ${safeName(f)}</span><span>${bytes(f.size||0)}</span>`;
        annQueue.appendChild(li);
      });
      if (annSummary) annSummary.textContent = `${staged.length} item(s) • ${bytes(sumSize(staged))}`;
    }
  }
  
function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + " bytes";
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1048576).toFixed(1) + " MB";
}

function safeName(file) {
  const name = file.name || "unnamed";
  if (name.length <= 24) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > -1 ? name.slice(dot) : "";
  return name.slice(0, 18) + "…" + ext;
}

function rowLabel(percent, error, phase) {
  if (phase) return phase;
  if (error) return "Failed";
  return percent < 100 ? "Uploading" : "Uploaded";
}

// Take fileId and produce a fixed-size/info via hashing 
async function fingerprintOf(file) {
  if (crypto?.subtle) {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
  }
  // fallback — not perfect but ok when WebCrypto is unavailable
  return `${file.name}:${file.size}:${file.lastModified}`;
}


const annoProgress = document.getElementById('annoProgress');
// ---- Progress panel helpers (drop-in) ----
function getProgressList() {
  // Try existing elements first
  let list  = document.getElementById('importProgress');
  let panel = document.getElementById('importStatus');

  // Create on demand if missing
  if (!list) {
    panel = panel || document.createElement('div');
    panel.id = 'importStatus';
    panel.className = 'import-status';

    const title = document.createElement('div');
    title.className = 'import-status__title';
    title.textContent = 'Status';

    list = document.createElement('ul');
    list.id = 'importProgress';
    list.className = 'import-status__list';
    list.setAttribute('role','status');
    list.setAttribute('aria-live','polite');

    panel.appendChild(title);
    panel.appendChild(list);

    // Append inside your dataset modal if present; otherwise to body
    (document.getElementById('datasetModal') || document.body).appendChild(panel);
  }

  // Ensure visible if someone hid it
  panel.removeAttribute?.('hidden');
  return list;
}

// To log the status
function logProgress(id, text, status) {
  // status: 'ok' | 'err' | '' (neutral)
  const list = getProgressList();
  let li = list.querySelector(`li[data-id="${id}"]`);
  if (!li) {
    li = document.createElement('li');
    li.dataset.id = id;
    list.appendChild(li);
  }
  li.className = status === 'ok' ? 'ok' : (status === 'err' ? 'err' : '');
  li.textContent = text;

  // Auto-scroll as we add lines
  list.scrollTop = list.scrollHeight;
}

function flagsToFD(fd = new FormData()) {
    fd.append('overwrite', String(!!state.overwrite));
    fd.append('require_match', String(!!state.requireMatch));
    return fd;
  }
  async function postImport(fd) {
    const res = await fetch('/import-annotations/', {
      method: 'POST',
      headers: { 'X-CSRFToken': getCSRFToken() },
      body: fd,
      credentials: 'same-origin'
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error || data?.message || `Import failed (${res.status})`;
      throw new Error(msg);
    }
    return data;
  }
  function redirectToAnnotate(data, firstImageId, allIdsCsv) {
    // prefer server returned first_id/ids; fall back to our own
    const first = data?.first_image_id || firstImageId;
    const idsCsv = (Array.isArray(data?.image_ids) && data.image_ids.length)
      ? data.image_ids.join(',')
      : (allIdsCsv || '');
    if (first) {
      const q = idsCsv ? `?ids=${encodeURIComponent(idsCsv)}` : '';
      window.location.assign(`/annotate/${encodeURIComponent(first)}/${q}`);
    }
  }


// ---------- Progress area ----------
// create/update a row in progress_area
function upsertProgressRow({ fileId, name, percent = 0, size = "", error = false, phase = null, previewUrl = null }) {
  let row = progressArea.querySelector(`.row[data-file-id="${fileId}"]`);
  if (!row) {
    row = document.createElement("li");
    row.className = "row";
    row.setAttribute("data-file-id", fileId);
    row.innerHTML = `
      <img class="preview" alt="" />
      <div class="img_content" style="flex:1">
        <div class="img_details" style="display:flex;justify-content:space-between;gap:.5rem">
          <span class="name"></span>
          <span class="percent"></span>
        </div>
        <div class="progress_bar"><div class="progress"></div></div>
        <div class="size" style="margin-top:.25rem;opacity:.8"></div>
      </div>
    `;
    progressArea.insertAdjacentElement("afterbegin", row);
    clearBtn.hidden = false;
  }

  if (previewUrl) row.querySelector(".preview").src = previewUrl;

  row.querySelector(".name").textContent = `${name} • ${phase ? phase : (error ? "Failed" : (percent < 100 ? "Uploading" : "Uploaded"))}`;
  row.querySelector(".percent").textContent = `${percent}%`;
  row.querySelector(".size").textContent = size;
  row.querySelector(".progress").style.width = `${percent}%`;

  if (percent === 100 || error) {
    setTimeout(() => row.remove(), 800);
  }
}

// add row to uploaded_area
function addUploadedFileRow({ fileId, name, size, imageId, previewUrl = null }) {
  if (uploadedArea.querySelector(`.row[data-file-id="${fileId}"]`)) return;
  const row = document.createElement("li");
  row.className = "row";
  row.setAttribute("data-file-id", fileId);
  row.setAttribute("data-image-id", String(imageId));
  row.innerHTML = `
    <div class="img_content" style="flex:1;display:flex;gap:.75rem;align-items:center">
      <img class="preview" alt="" />
      <div class="img_details" style="flex:1">
        <div style="display:flex;justify-content:space-between;gap:.5rem">
          <span class="name">${name} • Uploaded <i class="bi bi-check-circle text-success --bs-success"></i></span>
          <span class="size">${size}</span>
          <button type="button" class="btn btn-sm btn-link text-danger p-0 delete-btn" aria-label="Remove">
              <i class="bi bi-x-square"></i>
          </button>
        </div>
      </div>
    </div>
  `;
  if (previewUrl) row.querySelector(".preview").src = previewUrl;
  uploadedArea.insertAdjacentElement("afterbegin", row);
}

function cleanupPreview(fileId){
  const url = blobUrlById.get(fileId);
  if (url) { URL.revokeObjectURL(url); blobUrlById.delete(fileId); }
}

// queue files and show "Ready" rows, but skip duplicated images before uploading
async function queueFiles(files) {
  for (const file of Array.from(files)) {
    if (!file.type?.startsWith("image/")) continue;

    // compute content fingerprint (hash)
    const fp = await fingerprintOf(file);
    if (imageFingerprints.has(fp)) {
      // simple UX: show a tiny ephemeral notice row (optional)
      console.warn("Duplicate skipped:", file.name);
      // if you want a visible UI note, you can insert a small row here.
      continue;
    }
    imageFingerprints.add(fp);

    const name = safeName(file);
    const fileId = `${name}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const size = formatFileSize(file.size);
    const previewUrl = URL.createObjectURL(file);
    blobUrlById.set(fileId, previewUrl);
    hashById.set(fileId, fp);

    // show a row immediately and auto-start
    upsertProgressRow({ fileId, name, percent: 0, size, phase: "Uploading", previewUrl });
    startUpload({ file, fileId, name, size, previewUrl });

    clearBtn.hidden = false;
  }
}


document.addEventListener('DOMContentLoaded', () => {
  // Modal open/close
  const modal     = document.getElementById('datasetModal');
  const dropArea  = document.getElementById('drop-area');
  const closeBtn  = document.getElementById('dmCloseBtn');
  const cancelBtn = document.getElementById('dmCancelBtn');

  function openModal() {
    if (!modal) return;
    modal.removeAttribute('hidden');
    modal.classList.add('show');
    modal.setAttribute('aria-hidden','false');
  }
  function closeModal() {
    if (!modal) return;
    modal.classList.remove('show');
    modal.setAttribute('aria-hidden','true');
    modal.setAttribute('hidden','');
  }

  // Open modal from landing drop-area
  dropArea?.addEventListener('click', openModal);
  ['dragenter','dragover'].forEach(ev =>
    dropArea?.addEventListener(ev, e => { e.preventDefault(); dropArea.classList.add('dragging'); openModal(); })
  );
  ;['dragleave','drop'].forEach(ev =>
    dropArea?.addEventListener(ev, e => { e.preventDefault(); dropArea.classList.remove('dragging'); })
  );

  // Close buttons
  closeBtn?.addEventListener('click', closeModal);
  cancelBtn?.addEventListener('click', closeModal);


// Show the choice modal when clicking the drop area
dropArea.addEventListener("click", (e) => {
  e.preventDefault();
  openPreUploadModal();
});

// Keyboard: ESC closes
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !preUploadModal.hidden) closePreUploadModal();
});

  pickImgFilesBtn?.addEventListener('click', () => imgFilesInput?.click());
  pickImgFolderBtn?.addEventListener('click', () => imgFolderInput?.click());
  imgFilesInput?.addEventListener('change', () => {
    state.images.push(...Array.from(imgFilesInput.files||[]));
    renderQueues();
  });
  imgFolderInput?.addEventListener('change', () => {
    state.images.push(...Array.from(imgFolderInput.files||[]));
    renderQueues();
  });
  imgDrop?.addEventListener('dragover', e => e.preventDefault());
  imgDrop?.addEventListener('drop', e => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files||[]);
    const accepted = files.filter(f => /image\/(png|jpeg|jpg|apng)/i.test(f.type) || /\.(png|jpe?g|apng)$/i.test(f.name));
    state.images.push(...accepted);
    renderQueues();
  });

  // ----------------------------
  // YOLO folder (stage only; NO import here)
  // ----------------------------
  pickYoloFolderBtn?.addEventListener('click', () => yoloFolder?.click());
  yoloFolder?.addEventListener('change', () => {
    const files = Array.from(yoloFolder.files||[]);
    if (!files.length) return;
    state.labels.push(...files.filter(f=>/\.txt$/i.test(f.name)));
    const y = files.find(f=>/\.(ya?ml)$/i.test(f.name));
    if (y) state.yaml = y;
    renderQueues();
    // clear input for re-pick
    yoloFolder.value = '';
  });
  // DnD stage only
  yoloDrop?.addEventListener('dragover', e => { e.preventDefault(); yoloDrop.classList.add('dragging'); });
  yoloDrop?.addEventListener('dragleave', e => { e.preventDefault(); yoloDrop.classList.remove('dragging'); });
  yoloDrop?.addEventListener('drop', e => {
    e.preventDefault(); yoloDrop.classList.remove('dragging');
    const files = Array.from(e.dataTransfer?.files || []);
    state.labels.push(...files.filter(f=>/\.txt$/i.test(f.name)));
    const y = files.find(f=>/\.(ya?ml)$/i.test(f.name));
    if (y) state.yaml = y;
    renderQueues();
  });

  // ----------------------------
  // COCO JSON (stage only; NO import here)
  // ----------------------------
  pickCocoBtn?.addEventListener('click', () => cocoJson?.click());
  cocoJson?.addEventListener('change', () => {
    const f = cocoJson.files?.[0] || null;
    if (f && !/\.json$/i.test(f.name)) {
      alert('Please select a COCO annotations.json'); return;
    }
    state.coco = f;
    renderQueues();
    cocoJson.value = '';
  });
  cocoDrop?.addEventListener('dragover', e => { e.preventDefault(); cocoDrop.classList.add('dragging'); });
  cocoDrop?.addEventListener('dragleave', e => { e.preventDefault(); cocoDrop.classList.remove('dragging'); });
  cocoDrop?.addEventListener('drop', e => {
    e.preventDefault(); cocoDrop.classList.remove('dragging');
    const f = e.dataTransfer?.files?.[0] || null;
    if (f && !/\.json$/i.test(f.name)) { alert('Please drop a COCO annotations.json'); return; }
    state.coco = f;
    renderQueues();
  });

  // ----------------------------
  // Image upload (one by one)
  // ----------------------------
  async function uploadOneImage(file) {
    const fd = new FormData();
    fd.append('image', file, file.name); // backend serializer field is 'image'
    const res = await fetch('/upload-image/', {
      method: 'POST',
      headers: { 'X-CSRFToken': getCSRFToken() },
      body: fd,
      credentials: 'same-origin'
    });
    const data = await res.json().catch(()=> ({}));
    if (!res.ok || data.status !== 'success' || !data.image_id) {
      const msg = data.message ? JSON.stringify(data.message) : `Upload failed for ${file.name}`;
      throw new Error(msg);
    }
    return data.image_id;
  }

// FINAL: Upload = images -> annotations -> check -> done (uses logProgress)
// ----------------------------
UploadBtn?.addEventListener('click', async () => {
  // clear any previous logs
  const listEl = document.getElementById('importProgress');
  if (listEl) listEl.innerHTML = '';
  logProgress('start', 'Starting import…', '');

  // Validate staged content
  if (!state.images.length) {
    logProgress('noimg', 'No image files queued.', 'err');
    alert('Please add at least one image.');
    return;
  }

  const hasYOLO = state.labels.length || state.yaml;
  const hasCOCO = !!state.coco;
  if (hasCOCO && hasYOLO) {
    logProgress('both', 'Both COCO and YOLO were staged; importing COCO only.', '');
  }

  try {
    // 1) Upload IMAGES
    logProgress('images', 'Uploading images…', '');
    const ids = [];
    for (let i = 0; i < state.images.length; i++) {
      const f = state.images[i];
      //logProgress(`img-${i+1}`, `Uploading image ${i+1}/${state.images.length}: ${f.name}`, '');
      const id = await uploadOneImage(f);
      ids.push(id);
    }
    logProgress('images-done', `Uploaded ${ids.length} images.`, 'ok');

    // 2) Upload ANNOTATIONS (if any)
    let importData = { image_ids: ids };
    const willImportAnnotations = hasCOCO || hasYOLO;
    if (willImportAnnotations) {
      logProgress('ann', 'Uploading annotations…', '');
      // 3) CHECK annotations vs images (server-side via require_match)
      logProgress('check', 'Checking annotations…', '');

      if (hasCOCO) {
        const fd = flagsToFD(new FormData());
        fd.append('file', state.coco, state.coco.name);
        importData = await postImport(fd);
        logProgress('coco-done', `COCO import: ${importData.annotations_imported ?? 0} boxes.`, 'ok');
      } else {
        const total = state.labels.length + (state.yaml ? 1 : 0);
        const fd = flagsToFD(new FormData());
        state.labels.forEach(f => fd.append('files', f, f.webkitRelativePath || f.name));
        if (state.yaml) fd.append('files', state.yaml, state.yaml.webkitRelativePath || state.yaml.name);
        importData = await postImport(fd);
        logProgress('yolo-done', `YOLO import: ${importData.annotations_imported ?? 0} boxes.`, 'ok');

        if (Array.isArray(importData.classes)) {
          try { localStorage.setItem('yolo_class_names', JSON.stringify(importData.classes)); } catch {}
          window.__yoloClassNames = importData.classes;
        }
      }
    } else {
      logProgress('no-ann', 'No annotations staged. Skipping annotation upload and check.', '');
    }

    // 4) DONE
    logProgress('success', 'Successfully uploaded.', 'ok');
    logProgress('redirect', 'Import complete. Redirecting…', 'ok');

    // Redirect to annotator
    const first = ids[0];
    const idsCsv = ids.join(',');
    redirectToAnnotate(importData, first, idsCsv);

  } catch (err) {
    console.error(err);
    logProgress('error', err.message || String(err), 'err');
    alert(err.message || 'Import failed.');
  }
});

});


// Clean-up session if click cancel/close button //
async function cleanupSession() {
  // prefer fetch so we can await the result; fall back to sendBeacon if needed
  try {
    const res = await fetch("/cleanup-session/", {
      method: "POST",
      credentials: "same-origin",
      headers: { "X-CSRFToken": getCSRFToken(), "Content-Type": "application/json" },
      body: "{}"
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(txt || `cleanup failed (${res.status})`);
    }
    return true;
  } catch (err) {
    console.warn("cleanup-session via fetch failed; trying sendBeacon…", err);
    try {
      const ok = navigator.sendBeacon?.("/cleanup-session/", new Blob([], { type: "application/json" }));
      return !!ok; // best effort
    } catch (_) {
      return false;
    }
  }
}

// --- modal helpers (reuse yours if already defined) ---
function closeDatasetModal() {
  const modal = document.getElementById('datasetModal');
  if (!modal) return;
  modal.classList.remove('show');
  modal.setAttribute('aria-hidden','true');
  modal.setAttribute('hidden','');
}
function resetQueuesUI() {
  // clear state (adjust names if different)
  state.images = [];
  state.labels = [];
  state.coco   = null;
  state.yaml   = null;

  // clear lists/summaries
  if (imgQueue) imgQueue.innerHTML = '';
  if (annQueue) annQueue.innerHTML = '';
  if (imgSummary) imgSummary.textContent = '0 files • 0 B';
  if (annSummary) annSummary.textContent = '0 items • 0 B';

  // clear file inputs (so the same files can be re-picked)
  ['imgFiles','imgFolder','yoloFolder','cocoJson'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });

  // clear progress
  const progressList = document.getElementById('dmProgress');
  if (progressList) progressList.innerHTML = '';
}


let cleaningUp = false; // prevent double-taps
async function handleCancelOrClose(ev) {
  if (cleaningUp) return;
  cleaningUp = true;

  const btn = ev?.currentTarget;
  if (btn) btn.disabled = true;

  try {
    const progressList = document.getElementById('dmProgress');
    if (progressList) {
      const li = document.createElement('li');
      li.textContent = 'Cleaning up session…';
      progressList.appendChild(li);
    }
    await cleanupSession();  
  } catch (e) {
    console.warn('cleanup-session error:', e);
    // best-effort fallback (optional)
    try { navigator.sendBeacon?.('/cleanup-session/', new Blob([], { type: 'application/json' })); } catch {}
  } finally {
    resetQueuesUI();
    closeDatasetModal();
    if (btn) btn.disabled = false;
    cleaningUp = false;
  }
}

closeBtn?.addEventListener('click', handleCancelOrClose);
cancelBtn?.addEventListener('click', handleCancelOrClose);
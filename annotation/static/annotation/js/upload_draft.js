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
const uploadBtn = document.getElementById("uploadBtn"); 
const clearBtn = document.getElementById("clearBtn");
const progressArea = document.querySelector(".progress_area");
const uploadedArea = document.querySelector(".uploaded_area");
const postUploadModal = document.getElementById("postUploadModal");
const OnlyImageBtn = document.getElementById("btnOnlyImage");
const AddAnnotationBtn = document.getElementById("btnAddAnnotation");
const btnCloseModal = document.getElementById("btnCloseModal");
const datasetInput = document.getElementById("datasetInput");
const labelsFolderInput = document.getElementById("labelsFolderInput"); // YOLO folder
const cocoJsonInput     = document.getElementById("cocoJsonInput");     // COCO JSON
const yoloSingleTxt     = document.getElementById("yoloSingleTxt");     // single YOLO .txt
const yoloYamlInput     = document.getElementById("yoloYamlInput");
// New modal:
const chooseAnnoModal   = document.getElementById("chooseAnnoFormatModal");
const closeChooseBtn    = document.getElementById("closeChooseAnnoFormat");

// state
const activeUploads = new Map();     
const blobUrlById = new Map();                           
const ONLY_REDIRECT_WHEN_ALL_DONE = false; 
const imageFingerprints = new Set(); 
const hashById = new Map();       

const uploadedIds = []; 
let lastUploadedId = null;

// ---------- helpers ----------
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


// ------- PRE-UPLOAD MODAL WIRING -------
const preUploadModal   = document.getElementById("preUploadModal");
const btnPickFiles     = document.getElementById("btnPickFiles");
const btnPickFolder    = document.getElementById("btnPickFolder");
const btnClosePreModal = document.getElementById("btnClosePreModal");

// open/close helpers
function openPreUploadModal()  { preUploadModal.hidden = false; }
function closePreUploadModal() { preUploadModal.hidden = true;  }

// Show the choice modal when clicking the drop area
dropArea.addEventListener("click", (e) => {
  e.preventDefault();
  openPreUploadModal();
});

// Keyboard: ESC closes
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !preUploadModal.hidden) closePreUploadModal();
});

// Click backdrop to close
preUploadModal.addEventListener("click", (e) => {
  if (e.target === preUploadModal) closePreUploadModal();
});
btnClosePreModal.addEventListener("click", closePreUploadModal);

// Switch input → "Select images" (multiple files, NOT folder)
btnPickFiles.addEventListener("click", () => {
  // Remove folder attributes
  fileInput.removeAttribute("webkitdirectory");
  fileInput.removeAttribute("directory");
  // keep multiple file selection
  fileInput.multiple = true;
  // reset + open
  try { fileInput.value = ""; } catch {}
  closePreUploadModal();
  fileInput.click();
});

// Switch input → "Select folder" (folder picker)
btnPickFolder.addEventListener("click", () => {
  // Enable folder mode
  fileInput.setAttribute("webkitdirectory", "");
  fileInput.setAttribute("directory", "");
  // multiple is ignored in folder mode but keep it set
  fileInput.multiple = true;
  // reset + open
  try { fileInput.value = ""; } catch {}
  closePreUploadModal();
  fileInput.click();
});


// ---------- Pop up Modal ----------
// open/close the custom modal
function openPostUploadModal() {
  // guardrails: only if we have at least one uploaded image
  if (activeUploads.size > 0 && typeof ONLY_REDIRECT_WHEN_ALL_DONE !== "undefined" && ONLY_REDIRECT_WHEN_ALL_DONE) {
    alert("Please wait for uploads to finish.");
    return;
  }
  if (!uploadedIds || uploadedIds.length === 0) {
    alert("No uploaded images yet.");
    return;
  }
  postUploadModal.hidden = false;
}
function closePostUploadModal() {
  postUploadModal.hidden = true;
}

// One-time bindings
uploadBtn.addEventListener("click", (e) => {
  e.preventDefault();
  openPostUploadModal();
});

btnOnlyImage.addEventListener("click", () => {
  const targetId = uploadedIds[0];
  if (!targetId) { alert("No uploaded images yet."); return; }
  window.location.href = `/annotate/${targetId}/`;
});

btnCloseModal.addEventListener("click", () => { postUploadModal.hidden = true; });

postUploadModal.addEventListener("click", (e) => {
  if (e.target === postUploadModal) postUploadModal.hidden = true;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !postUploadModal.hidden) postUploadModal.hidden = true;
});

// Click "Upload Dataset" -> open file picker
//UploadDatasetBtn.addEventListener("click", () => datasetInput.click());

// When a .zip is chosen -> import it
datasetInput.addEventListener("change", () => {
  const file = datasetInput.files[0];
  if (!file) return;
  importDatasetZip(file);
});

// ---------- browse / drag-drop ----------
//dropArea.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  queueFiles(fileInput.files);
});

["dragenter","dragover"].forEach(ev => {
  dropArea.addEventListener(ev, e => { e.preventDefault(); dropArea.classList.add("active"); });
});
["dragleave","drop"].forEach(ev => {
  dropArea.addEventListener(ev, e => { e.preventDefault(); dropArea.classList.remove("active"); });
});
dropArea.addEventListener("drop", e => {
  if (e.dataTransfer?.files?.length) queueFiles(e.dataTransfer.files);
});

// ---------- clear / cancel ----------
function resetUploaderUIOnly() {
  // 1) cancel any in-flight uploads
  for (const [, xhr] of activeUploads) { try { xhr.abort(); } catch {} }
  activeUploads.clear();

  // 2) revoke previews
  for (const url of blobUrlById.values()) { try { URL.revokeObjectURL(url); } catch {} }
  blobUrlById.clear();

  // 3) wipe state
  uploadedIds.length = 0;
  lastUploadedId = null;
  localStorage.removeItem('imageSet');

  // 4) clear UI
  try { fileInput.value = ""; } catch {}
  progressArea.innerHTML = "";
  uploadedArea.innerHTML = "";

  // 5) buttons
  uploadBtn.disabled = true;
  uploadBtn.hidden = true;
  clearBtn.hidden = true;
}

// keep your old reset if you still want a hard reload elsewhere
function resetUploader() {
  resetUploaderUIOnly();
  window.location.reload();
}


// ---------- Click-to-delete ----------
function handleDeleteClick(e) {
  const btn = e.target.closest(".delete-btn");
  if (!btn) return;
  const row = btn.closest(".row");
  if (!row) return;

  const fileId = row.getAttribute("data-file-id");
  const imageIdAttr = row.getAttribute("data-image-id");
  const imageId = imageIdAttr != null ? parseInt(imageIdAttr, 10) : null;

  // 1) cancel in-flight upload if any
  const xhr = activeUploads.get(fileId);
  if (xhr) {
    try { xhr.abort(); } catch {}
    activeUploads.delete(fileId);
  }

  // 2) revoke preview + remove dedupe fingerprint (so user can re-add same file if they want)
  cleanupPreview(fileId);
  const fp = hashById.get(fileId);
  if (fp) { imageFingerprints.delete(fp); hashById.delete(fileId); }

  // 3) update redirect state if this was an uploaded row
  if (imageId != null && !Number.isNaN(imageId)) {
    const idx = uploadedIds.indexOf(imageId);
    if (idx > -1) uploadedIds.splice(idx, 1);
    if (lastUploadedId === imageId) lastUploadedId = uploadedIds[uploadedIds.length - 1] || null;
    localStorage.setItem('imageSet', JSON.stringify(uploadedIds));
  }

  // 4) remove from UI
  row.remove();
  try { fileInput.value = ""; } catch {}

  // 5) maybe hide buttons again
  if (uploadedIds.length === 0) {
    uploadBtn.disabled = true;
    uploadBtn.hidden = true;
    window.location.reload();
  }
  if (activeUploads.size === 0 && !progressArea.querySelector(".row") && !uploadedArea.querySelector(".row")) {
    clearBtn.hidden = true;
    uploadBtn.disabled = true;
    uploadBtn.hidden = true;
  }
}

// delegate clicks from both lists
progressArea.addEventListener("click", handleDeleteClick);
uploadedArea.addEventListener("click", handleDeleteClick);

// ---------- Helper for upload images ----------
function startUpload({ file, fileId, name, size, previewUrl }) {
  const fd = new FormData();
  fd.append("image", file);                 

  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/upload-image/"); 
  xhr.setRequestHeader("X-CSRFToken", getCSRFToken());

  activeUploads.set(fileId, xhr);

  xhr.upload.onprogress = (ev) => {
    if (!ev.lengthComputable) return;
    const pct = Math.round((ev.loaded / ev.total) * 100);
    upsertProgressRow({ fileId, name, percent: pct, size: formatFileSize(ev.total), previewUrl });
  };

  xhr.onload = () => {
    activeUploads.delete(fileId);
    try {
      const res = JSON.parse(xhr.responseText || "{}");
      if (xhr.status >= 200 && xhr.status < 300 && res.status === "success" && res.image_id) {
        upsertProgressRow({ fileId, name, percent: 100, size, previewUrl });
        addUploadedFileRow({ fileId, name, size, imageId: res.image_id, previewUrl });
        cleanupPreview(fileId);

        // track for the redirect button
        uploadedIds.push(res.image_id);
        lastUploadedId = res.image_id;

        // enable the green button
        uploadBtn.hidden = false;
        uploadBtn.disabled = ONLY_REDIRECT_WHEN_ALL_DONE ? activeUploads.size > 0 : false;

        // persist the current batch for the annotate page
        localStorage.setItem('imageSet', JSON.stringify(uploadedIds));
      } else {
        upsertProgressRow({ fileId, name, percent: 0, size, error: true, previewUrl });
        imageFingerprints.delete(hashById.get(fileId));
        hashById.delete(fileId);
        alert(res.message || "Upload failed.");
      }
    } catch {
      upsertProgressRow({ fileId, name, percent: 0, size, error: true, previewUrl });
      alert("Unexpected response from server.");
    }
  };

  xhr.onerror = () => {
    activeUploads.delete(fileId);
    upsertProgressRow({ fileId, name, percent: 0, size, error: true, previewUrl });
    imageFingerprints.delete(hashById.get(fileId));
    hashById.delete(fileId);
    cleanupPreview(fileId);
    alert("Network error while uploading.");
  };

  xhr.send(fd);
}

// ---------- Import dataset (XHR) ---------- 
function importDatasetZip(file) {
  const fd = new FormData();
  fd.append("file", file);
  // optional:
  // fd.append("format", "yolo"); // or "coco" – otherwise backend auto-detects
  fd.append("overwrite", "true");

  // show a row for the ZIP itself
  const fileId = `dataset_${Date.now()}`;
  const name = file.name;
  const size = formatFileSize(file.size);
  upsertProgressRow({ fileId, name, percent: 0, size, phase: "Importing dataset" });

  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/import-dataset/");
  xhr.setRequestHeader("X-CSRFToken", getCSRFToken());

  xhr.upload.onprogress = (e) => {
    if (!e.lengthComputable) return;
    const pct = Math.round((e.loaded / e.total) * 100);
    upsertProgressRow({ fileId, name, percent: pct, size: formatFileSize(e.total), phase: "Uploading ZIP" });
  };

  xhr.onload = () => {
    try {
      const res = JSON.parse(xhr.responseText || "{}");
      if (xhr.status >= 200 && xhr.status < 300 && res.status === "success") {
        // The API returns all images for this session (including any you uploaded individually)
        const ids = Array.isArray(res.imported_ids) ? res.imported_ids : [];
        const firstId = res.first_image_id || ids[0];

        // Persist the batch for the annotator's thumb list
        localStorage.setItem("imageSet", JSON.stringify(ids));

        // Keep the page-level state consistent with your "Images Only" flow
        uploadedIds.length = 0;
        uploadedIds.push(...ids);
        lastUploadedId = firstId || ids[ids.length - 1] || null;

        upsertProgressRow({ fileId, name, percent: 100, size, phase: "Imported" });

        // Close modal and go annotate
        postUploadModal.hidden = true;
        if (firstId) window.location.href = `/annotate/${firstId}/`;
      } else {
        upsertProgressRow({ fileId, name, percent: 0, size, error: true, phase: "Failed" });
        alert(res.error || res.message || "Import failed.");
      }
    } catch {
      upsertProgressRow({ fileId, name, percent: 0, size, error: true, phase: "Failed" });
      alert("Invalid response from server.");
    }
  };

  xhr.onerror = () => {
    upsertProgressRow({ fileId, name, percent: 0, size, error: true, phase: "Failed" });
    alert("Network error while importing dataset.");
  };

  xhr.send(fd);
}

// Clean-up session if click clear //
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


clearBtn.addEventListener("click", async (e) => {
  e.preventDefault();
  if (!confirm("Delete ALL images and annotations in this session? This cannot be undone.")) return;

  // prevent auto-cleanup races while we’re already cleaning
  if (typeof window.beginInternalAction === "function") window.beginInternalAction();

  // disable buttons while working
  clearBtn.disabled = true;
  uploadBtn.disabled = true;

  const ok = await cleanupSession();

  // restore internal-action flag a moment later
  if (typeof window.endInternalActionSoon === "function") window.endInternalActionSoon();

  if (!ok) {
    alert("Failed to clear session on server. Please try again.");
    clearBtn.disabled = false;
    uploadBtn.disabled = uploadedIds.length === 0; // restore state
    return;
  }

  // wipe UI and reload (optional)
  resetUploaderUIOnly();
  
  // window.location.reload();
});


//Annotations //


// Import API wrapper (connects to POST /import-annotations/)
async function importAnnotationsFD(fd) {
  if (!fd.has("overwrite"))      fd.append("overwrite", "true");
  if (!fd.has("require_match"))  fd.append("require_match", "true");
  if (!fd.has("ignore_invalid")) fd.append("ignore_invalid", "true");

  try {
    try { beginInternalAction(); } catch {}

    const res  = await fetch("/import-annotations/", {
      method: "POST",
      credentials: "same-origin",
      body: fd,
    });
    const data = await res.json();

    if (!res.ok || data.status !== "success") {
      const msg = data?.error || `Import failed (${res.status})`;
      console.error("Import error:", data);
      alert(msg);
      return;
    }

    
    if (data.mode === "yolo-yaml" || Array.isArray(data.classes)) {
      // persist class names somewhere your annotator reads
      try { localStorage.setItem("yolo_class_names", JSON.stringify(data.classes)); } catch {}
      // optional: expose globally for immediate use
      window.__yoloClassNames = data.classes;

      alert(`Loaded ${data.classes.length} classes from data.yaml:\n` + data.classes.join(", "));
      // Do NOT try to redirect — there are no boxes or image ids here.
      return;
    }

    // Default path: annotation imports (COCO, YOLO .txt, ZIP, folder)
    console.log(`Imported ${data.annotations_imported} boxes across ${data.matched_labels ?? "?"} files`);

    const targetId = data.first_image_id || (data.imported_ids && data.imported_ids[0]);
    alert(`Successfully imported annotations: ${data.annotations_imported}`);

    if (targetId) {
      setTimeout(() => { window.location.assign(`/annotate/${targetId}/`); }, 50);
    } else {
      // This can happen if you imported labels for images that aren’t in session.
      alert("Import succeeded but no image id was returned.");
    }
  } catch (err) {
    console.error("Import annotations error:", err);
    alert("Import failed due to a network or server error.");
  } finally {
    try { endInternalActionSoon(); } catch {}
  }
}


// Open the format modal when user clicks "Add Annotations"
btnAddAnnotation.addEventListener("click", (e) => {
  e.preventDefault();
  // keep the post-upload modal open behind, or hide it if you prefer:
  // postUploadModal.hidden = true;
  chooseAnnoModal.hidden = false;
  chooseAnnoModal.setAttribute("aria-hidden", "false");
});

// Close actions
function closeChooseModal() {
  chooseAnnoModal.hidden = true;
  chooseAnnoModal.setAttribute("aria-hidden", "true");
}
closeChooseBtn.addEventListener("click", closeChooseModal);
chooseAnnoModal.addEventListener("click", (e) => {
  if (e.target === chooseAnnoModal) closeChooseModal(); // click backdrop to close
});
document.addEventListener("keydown", (e) => {
  if (!chooseAnnoModal.hidden && e.key === "Escape") closeChooseModal();
});


/// --- Shared temp stashes so we can combine YAML + folder into one request
let _pendingLabelFiles = null;   // Array<File>
let _pendingYamlFile   = null;   // File

function resetPickers() {
  try { if (labelsFolderInput) labelsFolderInput.value = ""; } catch {}
  try { if (yoloYamlInput)     yoloYamlInput.value     = ""; } catch {}
}


async function uploadCombinedOrSolo({ files, yaml }) {
  const haveFolder = Array.isArray(files) && files.length > 0;
  const fd = new FormData();

  if (haveFolder) {
    for (const f of files) fd.append("files", f, f.webkitRelativePath || f.name);
    if (yaml instanceof File) {
      // include data.yaml alongside the .txt files
      fd.append("files", yaml, yaml.name);
    }
  } else if (yaml instanceof File) {
    // send single YAML as a single file payload
    fd.append("file", yaml, yaml.name);
  } else {
    return; // nothing to send
  }

  await importAnnotationsFD(fd);
  if (postUploadModal) postUploadModal.hidden = true;
  resetPickers();
}

function folderHasMapping(files) {
  const hasClassesTxt = files.some(f => f.name.toLowerCase().endsWith("classes.txt"));
  const hasDataYaml = files.some(f =>
    /(^|\/)data\.ya?ml$/i.test(f.webkitRelativePath || f.name) ||
    f.name.toLowerCase() === "data.yaml" ||
    f.name.toLowerCase() === "data.yml"
  );
  return { hasClassesTxt, hasDataYaml };
}

async function maybeUploadNow() {
  if (_pendingYamlFile && _pendingLabelFiles && _pendingLabelFiles.length) {
    const files = _pendingLabelFiles;
    const yaml  = _pendingYamlFile;
    _pendingLabelFiles = null;
    _pendingYamlFile   = null;
    await uploadCombinedOrSolo({ files, yaml }); // YAML goes in "files"
    return true;
  }
  return false;
}

// ---------- Choose-modal click (unchanged) ----------
chooseAnnoModal.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-anno-choice]");
  if (!btn) return;
  const choice = btn.getAttribute("data-anno-choice");
  closeChooseModal();

  switch (choice) {
    case "yolo-yaml":
      yoloYamlInput?.click();
      break;
    case "yolo-folder":
      labelsFolderInput?.click();
      break;
    case "coco-json":
      cocoJsonInput?.click();
      break;
    case "yolo-single":
      yoloSingleTxt?.click();
      break;
  }
});


if (yoloYamlInput) {
  yoloYamlInput.addEventListener("change", async () => {
    const yaml = yoloYamlInput.files?.[0];
    if (!yaml) return;

    _pendingYamlFile = yaml;

    // If folder already chosen, upload both now
    if (await maybeUploadNow()) return;

   await uploadCombinedOrSolo({ files: null, yaml });

   
  });
}

// ---------- Labels folder ----------
if (labelsFolderInput) {
  labelsFolderInput.addEventListener("change", async () => {
    const files = Array.from(labelsFolderInput.files || []);
    if (!files.length) return;

    _pendingLabelFiles = files;

    // If YAML was picked earlier, upload both now
    if (await maybeUploadNow()) return;

    const { hasClassesTxt, hasDataYaml } = folderHasMapping(files);

  
    const onlyFiles = _pendingLabelFiles;
    _pendingLabelFiles = null;
    await uploadCombinedOrSolo({ files: onlyFiles, yaml: null });
  });
}

// ---------- COCO single JSON (unchanged) ----------
if (cocoJsonInput) {
  cocoJsonInput.addEventListener("change", async () => {
    const f = cocoJsonInput.files?.[0];
    if (!f) return;
    try {
      const fd = new FormData();
      fd.append("file", f, f.name);
      await importAnnotationsFD(fd);
      if (postUploadModal) postUploadModal.hidden = true;
    } finally {
      cocoJsonInput.value = "";
    }
  });
}

// ---------- YOLO single .txt (unchanged) ----------
if (yoloSingleTxt) {
  yoloSingleTxt.addEventListener("change", async () => {
    const f = yoloSingleTxt.files?.[0];
    if (!f) return;
    try {
      const fd = new FormData();
      fd.append("file", f, f.name);
      await importAnnotationsFD(fd);
      if (postUploadModal) postUploadModal.hidden = true;
    } finally {
      yoloSingleTxt.value = "";
    }
  });
}


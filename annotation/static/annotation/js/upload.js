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
const UploadDatasetBtn = document.getElementById("btnUploadDataset");
const AddAnnotationBtn = document.getElementById("btnAddAnnotation");
const btnCloseModal = document.getElementById("btnCloseModal");
const datasetInput = document.getElementById("datasetInput");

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
function resetUploader() {
  // 1) cancel any in-flight uploads
  for (const [, xhr] of activeUploads) {
    try { xhr.abort(); } catch {}
  }
  activeUploads.clear();


  // 2) revoke all preview object URLs
  for (const url of blobUrlById.values()) {
    try { URL.revokeObjectURL(url); } catch {}
  }
  blobUrlById.clear();

  // 3) wipe state used for redirect
  uploadedIds.length = 0;
  lastUploadedId = null;
  localStorage.removeItem('imageSet');

  // 4) clear UI + input
  fileInput.value = "";
  progressArea.innerHTML = "";
  uploadedArea.innerHTML = "";

  // 5) buttons
  uploadBtn.disabled = true;
  uploadBtn.hidden = true; 
  clearBtn.hidden = true;

  // 6) reload the current page 
    window.location.reload();
}

clearBtn.addEventListener("click", (e) => {
  e.preventDefault();
  resetUploader();
});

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



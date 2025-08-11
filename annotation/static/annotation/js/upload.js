console.log("Upload page ready.");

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

// ---- setup CSRF token ----------------------------------------------------
function getCSRFToken() {
  const name = "csrftoken=";
  const parts = document.cookie.split(";").map(p => p.trim());
  for (const p of parts) if (p.startsWith(name)) return p.slice(name.length);
  return "";
}
function setFileOnInput(input, file) {
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
}

// ---- elements ---------------------------------------------------
const form = document.getElementById("uploadForm");
const dropzone = document.getElementById("drop-area");
const fileInput = document.getElementById("fileInput");
const fileName = document.getElementById("fileName");
const fileSize = document.getElementById("fileSize");
const preview = document.getElementById("preview");
const progress = document.getElementById("progress");
const bar = document.getElementById("bar");
const uploadBtn = document.getElementById("uploadBtn");
const clearBtn = document.getElementById("clearBtn");

// ---- drag/drop + browse -----------------------------------------
function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + " bytes";
    else if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
    else return (bytes / 1048576).toFixed(1) + " MB";
}

function pickFile(file) {
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    alert("Please choose an image file.");
    return;
  }
  setFileOnInput(fileInput, file);
  const fileId = file.name.length >= 12 
        ? `${file.name.substring(0, 12)}...${file.name.substring(file.name.lastIndexOf('.'))}`
        : file.name;
  fileName.textContent = `${fileId}`;
  fileName.style.display = "inline";
  fileSize.textContent = ` ${formatFileSize(file.size)}`;
  fileSize.style.display = "inline";

  // preview
  const reader = new FileReader();
  reader.onload = e => {
    preview.src = e.target.result;
    preview.style.display = "block";
  };
  reader.readAsDataURL(file);

  uploadBtn.hidden = false;
  clearBtn.hidden = false;
}

dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") fileInput.click();
});
fileInput.addEventListener("change", e => pickFile(e.target.files[0]));

["dragenter","dragover"].forEach(ev => {
  dropzone.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation();
    dropzone.classList.add("dragover");
  });
});
["dragleave","drop"].forEach(ev => {
  dropzone.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation();
    dropzone.classList.remove("dragover");
  });
});
dropzone.addEventListener("drop", e => pickFile(e.dataTransfer.files[0]));

// ---- clear ------------------------------------------------------
clearBtn.addEventListener("click", () => {
  fileInput.value = "";
  fileName.style.display = "none";
  fileSize.style.display = "none";
  preview.style.display = "none";
  progress.style.display = "none";
  bar.style.width = "0%";
  uploadBtn.hidden = true;
  clearBtn.hidden = true;
});

// ---- submit with progress (XHR -> easier progress than fetch) ---
form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!fileInput.files.length) return;

  const data = new FormData();
  data.append("image", fileInput.files[0]);

  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/upload-image/");
  xhr.setRequestHeader("X-CSRFToken", getCSRFToken());

  xhr.upload.onprogress = (evt) => {
    if (!evt.lengthComputable) return;
    const pct = (evt.loaded / evt.total) * 100;
    progress.style.display = "block";
    bar.style.width = pct.toFixed(2) + "%";
  };

  xhr.onload = () => {
    try {
      const res = JSON.parse(xhr.responseText || "{}");
      if (xhr.status >= 200 && xhr.status < 300 && res.status === "success" && res.image_id) {
        window.location.href = `/annotate/${res.image_id}/`;
      } else {
        alert(res.message || "Upload failed.");
      }
    } catch {
      alert("Unexpected response from server.");
    }
  };

  xhr.onerror = () => alert("Network error while uploading.");
  xhr.send(data);
});

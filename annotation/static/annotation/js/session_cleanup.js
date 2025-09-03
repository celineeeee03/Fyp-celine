// session_cleanup.js

let allowCleanup = true;        // we disable it briefly during internal actions
let exportInProgress = false;
let cleanupSent = false;

function sendCleanupOnce() {
  if (cleanupSent || !allowCleanup || exportInProgress) return;
  cleanupSent = true;

  const payload = new Blob([], { type: "application/json" });
  const ok = navigator.sendBeacon && navigator.sendBeacon("/cleanup-session/", payload);

  if (!ok) {
    try {
      fetch("/cleanup-session/", {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }).catch(() => {});
    } catch (_) {}
  }
}

// Mark app-driven actions so we don't cleanup mid-export/nav
window.beginInternalAction = function() { allowCleanup = false; };
window.endInternalActionSoon = function() { setTimeout(() => { allowCleanup = true; }, 1500); };
window.setExportInProgress = function (v) { exportInProgress = !!v; };

// Fire on closes/backgrounding
window.addEventListener("pagehide", sendCleanupOnce); //navigate away from tab
window.addEventListener("beforeunload", sendCleanupOnce); //reloads the page 


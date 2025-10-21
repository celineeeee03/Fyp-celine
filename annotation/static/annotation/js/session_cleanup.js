// session_cleanup.js (reload-safe version with enhanced debug)

let allowCleanup = true;
let exportInProgress = false;
let cleanupSent = false;

function debugLog(msg) {
console.log(`[CLEANUP DEBUG] ${msg}`);
}

function sendCleanupOnce(reason = "navigation-away") {
if (cleanupSent) {
debugLog(`Skipped cleanup (already sent).`);
return;
}
if (!allowCleanup) {
debugLog(`Skipped cleanup (allowCleanup=false).`);
return;
}
if (exportInProgress) {
debugLog(`Skipped cleanup (exportInProgress=true).`);
return;
}

cleanupSent = true;
debugLog(`Sending cleanup with reason="${reason}"...`);

const payload = JSON.stringify({ reason });
const blob = new Blob([payload], { type: "application/json" });

// Try sendBeacon first
const ok = navigator.sendBeacon && navigator.sendBeacon("/cleanup-session/", blob);
if (ok) {
debugLog("Cleanup sent using sendBeacon()");
} else {
debugLog("sendBeacon failed, using fetch fallback");
fetch("/cleanup-session/", {
method: "POST",
credentials: "same-origin",
keepalive: true,
headers: { "Content-Type": "application/json" },
body: payload,
})
.then(() => debugLog("Cleanup sent using fetch()"))
.catch((err) => debugLog(`Cleanup fetch failed: ${err}`));
}
}

// Manual control hooks
window.beginInternalAction = function () {
allowCleanup = false;
debugLog("Internal action started → cleanup disabled");
};
window.endInternalActionSoon = function () {
setTimeout(() => {
allowCleanup = true;
debugLog("Internal action ended → cleanup re-enabled");
}, 1500);
};
window.setExportInProgress = function (v) {
exportInProgress = !!v;
debugLog(`Export in progress set to ${exportInProgress}`);
};

// Detect reload navigation
function isReloadNavigation() {
const navEntries = performance.getEntriesByType("navigation");
if (navEntries.length > 0) {
const navType = navEntries[0].type;
debugLog(`Detected navigation type: ${navType}`);
return navType === "reload";
}

// Fallback for older browsers
if (performance.navigation && performance.navigation.type === performance.navigation.TYPE_RELOAD) {
debugLog("Detected reload via deprecated performance.navigation API");
return true;
}
return false;
}

// Unified cleanup trigger
function handleCleanupEvent(eventName) {
debugLog(`${eventName} event fired`);
const isReload = isReloadNavigation();

if (eventName === "pagehide" && event.persisted) {
debugLog("Skipped cleanup: persisted pagehide (bfcache)");
return;
}
if (isReload) {
debugLog("Skipped cleanup: reload detected");
return;
}

sendCleanupOnce("navigation-away");
}

// Register events
window.addEventListener("pagehide", (e) => handleCleanupEvent("pagehide"));
window.addEventListener("beforeunload", (e) => handleCleanupEvent("beforeunload"));

debugLog("session_cleanup.js initialized (reload-safe)");

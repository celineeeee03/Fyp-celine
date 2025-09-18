const image = document.getElementById('image-to-annotate');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');


let startX = 0;
let startY = 0;
let drawing = false;
let shapes = [];
let undoStack = [];
let canvasOffsetX = 0;
let canvasOffsetY = 0;
let imageScaleX = 1;
let imageScaleY = 1;
let highlightedIndex = -1;
let panning = false;
let panStart = { x: 0, y: 0 };
let currentTool = 'cursor';  
let view = { scale: 1, panX: 0, panY: 0 };
const MIN_SCALE = 1, MAX_SCALE = 6, SCALE_STEP = 1.25;


// -----Helpers to set up tools on the sidebar-----
function setTool(tool) {
    // toggle: clicking the active tool returns to 'cursor'
    currentTool = (currentTool === tool) ? 'cursor' : tool;

    document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
    const btn = document.getElementById('tool-' + currentTool);
    // don't highlight 'cursor' (optional)
    if (btn && currentTool !== 'cursor') btn.classList.add('active');

    // cursor hints
    canvas.style.cursor =
        currentTool === 'bbox' ? 'crosshair' :
        currentTool === 'pan'  ? 'grab' :
        'default';
}

function clampPan() {
    const cont = document.getElementById('stage');
    const w = cont.clientWidth, h = cont.clientHeight;
    const scaledW = w * view.scale, scaledH = h * view.scale;
    const maxX = Math.max(0, (scaledW - w) / 2);
    const maxY = Math.max(0, (scaledH - h) / 2);
    view.panX = Math.max(-maxX, Math.min(maxX, view.panX));
    view.panY = Math.max(-maxY, Math.min(maxY, view.panY));
}


// -----Helper for canvas display-----
function applyViewport() {
    clampPan();

    const target = document.getElementById('stage');

    if (!target) return;

    target.style.transform = `translate(${view.panX}px, ${view.panY}px) scale(${view.scale})`;
}

// -----Helper functions to render the thumbnail list-----
function getBatchIds() {
    try { return JSON.parse(localStorage.getItem('imageSet') || '[]'); }
    catch { return []; }
}

function setBatchIds(ids) {
    localStorage.setItem('imageSet', JSON.stringify(ids));
}

function thumbUrl(id) {
    // backend should return a small-sized image; see API below
    return `/thumb/${id}/`;
}

function renderImageList() {
    const container = document.getElementById('image-list');
    if (!container) return;
    const ids = getBatchIds();
    container.innerHTML = '';

    ids.forEach((id) => {
        const card = document.createElement('button');
        card.className = 'thumb' + (String(id) === String(window.imageId) ? ' active' : '');
        card.title = `Image ${id}`;
        card.addEventListener('click', () => {
        if (String(id) !== String(window.imageId)) gotoImage(id);
        });

        const img = document.createElement('img');
        img.src = thumbUrl(id);
        img.alt = `Image ${id}`;
        img.loading = 'lazy';

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'delete-btn';
        del.innerHTML = '×';
        del.title = 'Remove from session';
        del.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        await deleteImageFromSession(id);
        });

        card.appendChild(img);
        card.appendChild(del);
        container.appendChild(card);
    });
}

// ----- Bounding box color setting----- (refer to views.py)
let classColors = {
    'ambulance': '#FF0000',        // Red
    'army vehicle': '#008000',     // Green
    'auto rickshaw': '#0000FF',    // Blue
    'bicycle': '#FFA500',          // Orange
    'bus': '#800080',              // Purple
    'car': '#00CED1',              // Dark Turquoise
    'garbagevan': '#FFD700',       // Gold
    'human hauler': '#A52A2A',     // Brown
    'minibus': '#DC143C',          // Crimson
    'minivan': '#20B2AA',          // Light Sea Green
    'motorbike': '#FF69B4',        // Hot Pink
    'pickup': '#808000',           // Olive
    'policecar': '#4169E1',        // Royal Blue
    'rickshaw': '#FF4500',         // Orange Red
    'scooter': '#6A5ACD',          // Slate Blue
    'suv': '#2E8B57',              // Sea Green
    'taxi': '#FFFF00',             // Yellow
    'three wheelers -CNG-': '#00FF7F', // Spring Green
    'truck': '#8B0000',            // Dark Red
    'van': '#4682B4',              // Steel Blue
    'wheelbarrow': '#708090'    // Slate Gray
};

const colorPicker = document.getElementById('color-picker');
let currentColor = colorPicker ? colorPicker.value : '#FF0000';

if (colorPicker) {
    colorPicker.addEventListener('input', () => {
        currentColor = colorPicker.value;
    });
}

// -----Load image and annotations from backend-----
async function loadImageAndAnnotations() {
    try {
        const response = await fetch(`/get-annotations/${window.imageId}/`);
        if (!response.ok) throw new Error("Failed to fetch annotation data");

        const data = await response.json();

        // Load the image
        image.src = data.image_url;

        // Correctly set canvas size after the image is ready
        image.onload = () => {
            const container = document.getElementById('stage');
            
            // Set canvas dimensions to match the container
            canvas.width = container.clientWidth;
            canvas.height = container.clientHeight;

            canvasOffsetX = (container.clientWidth - image.clientWidth) / 2;
            canvasOffsetY = (container.clientHeight - image.clientHeight) / 2;

            if (data.original_width && data.original_height) {
                imageScaleX = image.clientWidth / data.original_width;
                imageScaleY = image.clientHeight / data.original_height;
            }

            if (Array.isArray(data.annotations) && data.annotations.length > 0) {
                shapes = data.annotations.map(box => ({
                    x: box.x, 
                    y: box.y, 
                    w: box.width, 
                    h: box.height,
                    label: box.label, 
                    color: box.color || classColors[(box.label || '').toLowerCase()] || currentColor,
                    source: box.source || 'auto'
                }));
          
                document.querySelector('.info-col').style.visibility = 'visible';
            } else {
                shapes = [];
            }

            drawAll();
            updateShapeList();
        };

    } catch (error) {
        console.error("Error loading image or annotations:", error);
    }
}

// -----Mouse Events for Manual Bounding Box Drawing and Related Features-----
canvas.addEventListener('mousedown', (e) => {

    // Handle PAN (move icon)
    if (currentTool === 'pan'){
        panning = true;
        panStart.x = e.clientX - view.panX;
        panStart.y = e.clientY - view.panY;
        canvas.style.cursor = 'grabbing';
        return;
    }

    // Allow manual bounding box drawing by clicking on the bbox icon
    if (currentTool !== 'bbox') return;
    drawing = true;

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;

    const canvasClickX = (e.clientX - rect.left) * scaleX - canvasOffsetX;
    const canvasClickY = (e.clientY - rect.top) * scaleY - canvasOffsetY;

    // Convert to original image coordinates by dividing by the scale
    startX = canvasClickX / imageScaleX;
    startY = canvasClickY / imageScaleY;

    // Subtract the offset to get image-relative coordinates
    // startX = (e.clientX - rect.left) * scaleX - canvasOffsetX;
    // startY = (e.clientY - rect.top) * scaleY - canvasOffsetY;

    const selectedClass = document.getElementById('vehicle-class').value;
    shapes.push({
        x: startX, y: startY, w: 0, h: 0,
        label: selectedClass, 
        color: (classColors[selectedClass?.toLowerCase()] || currentColor),
        source: "manual"
    });
});

// Update mousemove
canvas.addEventListener('mousemove', (e) => {

    if (panning) {
        view.panX = e.clientX - panStart.x;
        view.panY = e.clientY - panStart.y;
        
        applyViewport();
        return;
    }

    if (drawing) {
        const rect   = canvas.getBoundingClientRect();
        const scaleX = canvas.width  / rect.width;
        const scaleY = canvas.height / rect.height;

        const canvasMouseX = (e.clientX - rect.left) * scaleX - canvasOffsetX;
        const canvasMouseY = (e.clientY - rect.top) * scaleY - canvasOffsetY;

        // Convert to original image coordinates
        const imageMouseX = canvasMouseX / imageScaleX;
        const imageMouseY = canvasMouseY / imageScaleY;
        
        const current = shapes[shapes.length - 1];
        current.w = imageMouseX - current.x;
        current.h = imageMouseY - current.y;

        drawAll();
        return;
    }
});

canvas.addEventListener('mousemove', (e) => {
    if (panning || drawing) return;

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const canvasMouseX = (e.clientX - rect.left) * scaleX;
    const canvasMouseY = (e.clientY - rect.top) * scaleY;

    let foundIndex = -1;
    let hoveringDelete = false;

    for (let i = shapes.length - 1; i >= 0; i--) {
        const shape = shapes[i];
        const drawX = (shape.x * imageScaleX) + canvasOffsetX;
        const drawY = (shape.y * imageScaleY) + canvasOffsetY;
        const drawW = shape.w * imageScaleX;
        const drawH = shape.h * imageScaleY;

        const buttonSize = 20;
        const hoverPadding = buttonSize; 

        if (canvasMouseX >= drawX - hoverPadding && canvasMouseX <= drawX + drawW + hoverPadding &&
            canvasMouseY >= drawY - hoverPadding && canvasMouseY <= drawY + drawH + hoverPadding) {
            
            foundIndex = i;

            const buttonX = drawX + drawW - (buttonSize / 2);
            const buttonY = drawY - (buttonSize / 2);
            const distance = Math.sqrt(Math.pow(canvasMouseX - buttonX, 2) + Math.pow(canvasMouseY - buttonY, 2));
            if (distance <= buttonSize / 2) {
                hoveringDelete = true;
            }

            break;
        }
    }

    if (hoveringDelete) {
        canvas.style.cursor = 'pointer';
    } else {
        canvas.style.cursor =
            currentTool === 'bbox' ? 'crosshair' :
            currentTool === 'pan' ? 'grab' :
            'default';
    }

    if (highlightedIndex !== foundIndex) {
        highlightedIndex = foundIndex;
        drawAll();

        document.querySelectorAll('#shapes .shape-item').forEach(item => {
            if (parseInt(item.dataset.index) === highlightedIndex) {
                item.classList.add('highlighted');
            } else {
                item.classList.remove('highlighted');
            }
        });
    }
});

canvas.addEventListener('mouseup', async() => {
    if (panning) {
        panning = false;
        canvas.style.cursor = 'grab';
    }

    if (drawing) {
        drawing = false;
        updateShapeList();
        try { await saveAnnotations(); } catch (e) { console.warn(e); }
    }
});

canvas.addEventListener('click', async (e) => {

    if (highlightedIndex === -1 || drawing || panning) return;

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const canvasMouseX = (e.clientX - rect.left) * scaleX;
    const canvasMouseY = (e.clientY - rect.top) * scaleY;

    const shape = shapes[highlightedIndex];
    const drawX = (shape.x * imageScaleX) + canvasOffsetX;
    const drawY = (shape.y * imageScaleY) + canvasOffsetY;
    const drawW = shape.w * imageScaleX;
    
    const buttonSize = 20;
    const buttonX = drawX + drawW - (buttonSize / 2);
    const buttonY = drawY - (buttonSize / 2);

    const distance = Math.sqrt((canvasMouseX - buttonX) ** 2 + (canvasMouseY - buttonY) ** 2);

    if (distance <= buttonSize / 2) {
        shapes.splice(highlightedIndex, 1);
        
        highlightedIndex = -1;

        drawAll(); 
        updateShapeList(); 
        try { await saveAnnotations(); } catch (err) { console.warn(err); }
    }
});

// -----Draw all bounding boxes-----
function drawAll() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    shapes.forEach((shape, index) => {
        const drawX = (shape.x * imageScaleX) + canvasOffsetX;
        const drawY = (shape.y * imageScaleY) + canvasOffsetY;
        const drawW = shape.w * imageScaleX;
        const drawH = shape.h * imageScaleY;

        if (index === highlightedIndex) {
            ctx.strokeStyle = '#FFFF00'; 
            ctx.lineWidth = 4;

            const buttonSize = 20;
            const buttonX = drawX + drawW - (buttonSize / 2);
            const buttonY = drawY - (buttonSize / 2);

            ctx.beginPath();
            ctx.arc(buttonX, buttonY, buttonSize / 2, 0, 2 * Math.PI, false);
            ctx.fillStyle = 'rgba(255, 0, 0, 0.85)';
            ctx.fill();

            ctx.fillStyle = 'white';
            ctx.font = "bold 14px Arial";
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('×', buttonX, buttonY + 1); 

        } else {
            ctx.strokeStyle = shape.color || '#000';
            ctx.lineWidth = 2;
        }

        ctx.strokeRect(drawX, drawY, drawW, drawH);

        ctx.fillStyle = shape.color; 
        ctx.font = "16px Arial";
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(shape.label, drawX + 5, drawY - 5);
    });
}

// ------Summary list for annotation coordinates (optional)------
function updateShapeList() {
    const list = document.getElementById('shapes');
    if (!list) return;

    list.innerHTML = '';
    shapes.forEach((shape, index) => {
        const details = document.createElement('details');
        details.className = 'shape-item';
        details.dataset.index = index;

        const summary = document.createElement('summary');
        summary.className = 'shape-header';
        summary.textContent = `Box ${index + 1}: ${shape.label}`;

        // Add event listeners directly to the clickable header
        summary.addEventListener('mouseenter', () => {
            highlightedIndex = index;
            drawAll(); // Redraw canvas to highlight the box
        });
        
        summary.addEventListener('mouseleave', () => {
            highlightedIndex = -1;
            drawAll(); // Redraw canvas to remove highlight
        });

        const coords = document.createElement('div');
        coords.className = 'shape-coords';
        coords.textContent = `(${(shape.x).toFixed(1)}, ${(shape.y).toFixed(1)}, ${(shape.w).toFixed(1)}, ${(shape.h).toFixed(1)})`;

        details.appendChild(summary);
        details.appendChild(coords);
        list.appendChild(details);
    });
}

// -----Undo/Redo/Reset/... functionalities on the top nav bar & sidebar-----
function undo() {
    if (shapes.length > 0) {
        undoStack.push(shapes.pop());
        drawAll();
        updateShapeList();
    }
}

function redo() {
    if (undoStack.length > 0) {
        shapes.push(undoStack.pop());
        drawAll();
        updateShapeList();
    }
}

function clear(){
    if (shapes.length > 0 || undoStack.length > 0) {
        shapes.length = 0; 
        drawAll(); 
        updateShapeList(); 
    }
}

function resetView(){ 
    view.scale = 1; 
    view.panX = 0; 
    view.panY = 0; 
    applyViewport(); 
}

function zoom(delta){
    const before = view.scale;
    view.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, before * (delta > 0 ? SCALE_STEP : 1/SCALE_STEP)));
    applyViewport();
    drawAll();
}

//-----Zoom in and out------
const container = document.getElementById('stage');
container.addEventListener('wheel', (e) => {
    if (drawing) return;
    e.preventDefault();
    
    const dir = e.deltaY < 0 ? +1 : -1;
    const before = view.scale;

    view.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, before * (dir > 0 ? SCALE_STEP : 1/SCALE_STEP)));
    applyViewport();}, 
    { passive: false });


// -----Batch Auto Annotation-----
async function batchAutoAnnotate() {
    const ids = getBatchIds();
    if (ids.length === 0) {
        alert("No images in session to annotate.");
        return;
    }

    if (!confirm(`This will auto-annotate all ${ids.length} images in your session. Continue?`)) {
        return;
    }

    const loader = document.getElementById('loader-overlay');
    const loaderText = document.getElementById('loader-text');
    const progressContainer = document.getElementById('progress-container');
    const progressBar = document.getElementById('progress-bar');
    
    loader.style.display = 'flex';
    progressContainer.style.display = 'flex';
    progressBar.style.width = '0%';

    try {
        for (let i = 0; i < ids.length; i++) {
            const imageId = ids[i];
            const progress = ((i + 1) / ids.length) * 100;

            loaderText.textContent = `Processing image ${i + 1} of ${ids.length}...`;
            progressBar.style.width = `${progress}%`;

            const newAnnotations = await autoAnnotate(imageId);

            const annotationsToSave = newAnnotations.map(ann => ({
                x: ann.x,
                y: ann.y,
                width: ann.width,
                height: ann.height,
                label: ann.label,
                color: ann.color,
                source: 'auto' 
            }));

            await saveAnnotations(imageId, annotationsToSave);

            if (String(imageId) === String(window.imageId)) {

                shapes = shapes.concat(annotationsToSave.map(box => ({
                    x: box.x, y: box.y, w: box.width, h: box.height,
                    label: box.label, color: box.color, source: box.source
                })));
                drawAll();
                updateShapeList();
            }
        }
        loaderText.textContent = "Batch annotation complete!";
    } catch (error) {
        console.error("Batch annotation error:", error);
        alert("An error occurred during batch processing. Check the console for details.");
        loaderText.textContent = "An error occurred.";
    } finally {
        setTimeout(() => {
            loader.style.display = 'none';
            progressContainer.style.display = 'none';
            loaderText.textContent = "Working on it..."; 
        }, 2000);
    }
}

// ----Event listeners for buttons and everything-----
document.addEventListener('DOMContentLoaded', async () => {
    loadImageAndAnnotations(); 
    const undoBtn = document.getElementById('undo-btn');
    const redoBtn = document.getElementById('redo-btn');
    const resetBtn = document.getElementById('reset-btn');
    const nextBtn = document.getElementById('next-img');
    const prevBtn = document.getElementById('prev-img');

    if (undoBtn) undoBtn.addEventListener('click', undo);
    if (redoBtn) redoBtn.addEventListener('click', redo);
    if (resetBtn) resetBtn.addEventListener('click', async () => {
        clear();
        resetView(); 
        try { await saveAnnotations(); } catch(e){ console.warn(e); }
    });

    if (!localStorage.getItem('imageSet')) {
        localStorage.setItem('imageSet', JSON.stringify([window.imageId]));
    }
    try { updateCounter(await fetchIndex(window.imageId)); } catch {}

    if (location.pathname !== '/annotate/') {
    history.replaceState({ imageId: window.imageId }, '', '/annotate/');
    }

    renderImageList();  

    if (nextBtn) nextBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        const meta = await fetchNeighbor('next');
        gotoImage(meta.image_id, meta);
        renderImageList();  
    });

    if (prevBtn) prevBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        const meta = await fetchNeighbor('prev');
        gotoImage(meta.image_id, meta);
        renderImageList();  
    });

    const bboxBtn = document.getElementById('tool-bbox');
    if (bboxBtn){
        bboxBtn.addEventListener('click', (e) => {
        e.preventDefault();
        setTool('bbox');
        });
    }

    const cursorBtn = document.getElementById('tool-cursor');
    if (cursorBtn){
        cursorBtn.addEventListener('click', e => { 
            e.preventDefault(); 
            setTool('cursor'); 
        });
    }

    const panBtn = document.getElementById('tool-pan');
    if (panBtn){
        panBtn.addEventListener('click', e => {
            e.preventDefault(); 
            setTool('pan');    
        });
    }

    const zoomInBtn = document.getElementById('tool-zoom-in');
    const zoomOutBtn= document.getElementById('tool-zoom-out');
    if (zoomInBtn){
        zoomInBtn.addEventListener('click', e => { 
            e.preventDefault(); 
            zoom(+1); 
        });
    }
    if (zoomOutBtn){
        zoomOutBtn.addEventListener('click', e => { 
            e.preventDefault(); 
            zoom(-1); 
        });
    }

    // quick escape to cursor
    document.addEventListener('keydown', e => { 
        if (e.key === 'Escape') setTool('cursor'); 
    });

    // Color pickers per class (optional)
    document.querySelectorAll('.color-picker').forEach(picker => {
        picker.addEventListener('input', (e) => {
            const vehicleClass = e.target.getAttribute('data-class');
            classColors[vehicleClass] = e.target.value;
        });
    });
});

// ----- Auto Annotate Helpers-----
async function autoAnnotate(imageId) {
    const response = await fetch(`/auto-annotate/${imageId}/`, {
        method: 'POST',
        headers: {
            "X-CSRFToken": getCookie("csrftoken")
        },
    });

    if (!response.ok) {
        const err = await response.text();
        throw new Error(`Auto annotation failed for image ${imageId}: ${err}`);
    }

    const data = await response.json();
    return data.annotations;
}

//-----Track Ids for multiple images-----
function activeIdsQS(){
    const set = JSON.parse(localStorage.getItem('imageSet') || '[]');
    return set.length ? `?ids=${set.join(',')}` : '';
}

async function fetchIndex(id){
    const res = await fetch(`/image-index/${id}/${activeIdsQS()}`);
    return await res.json();
}

async function fetchNeighbor(direction){
    const res = await fetch(`/image-nav/${window.imageId}/${direction}/${activeIdsQS()}`);
    return await res.json();
}

function updateCounter({index, total}){
    const el = document.getElementById('image-counter');
    if (el) el.innerHTML = `<small>${index} / ${total}</small>`;
}

async function gotoImage(newId, navMeta){
    // Save current image before leaving it
    try { await saveAnnotations(); } catch(e) { console.warn(e); }

    // Reset in-memory state for *this* view only
    window.imageId = newId;
    shapes = [];
    undoStack = [];
    highlightedIndex = -1;
    view = { scale: 1, panX: 0, panY: 0 };
    applyViewport();

    // Load new image and refresh counter
    await loadImageAndAnnotations();
    if (navMeta) updateCounter(navMeta); else updateCounter(await fetchIndex(newId));
    renderImageList();  
}

// ----- Auto Annotate images one by one-----
document.getElementById('auto-annotate-btn').addEventListener('click', async () => {
    if (!window.imageId) {
        alert("No image ID found. Please upload an image first.");
        return;
    }

    const loader = document.getElementById('loader-overlay');
    try {
        loader.style.display = 'flex';

        const newAnnotations = await autoAnnotate(window.imageId);

        shapes = shapes.concat(newAnnotations.map(box => ({
            x: box.x, y: box.y, w: box.width, h: box.height,
            label: box.label, color: box.color, source: "auto"
        })));
        
        drawAll();
        updateShapeList();
        
        await saveAnnotations(window.imageId, getAllAnnotationsFromCanvas());

    } catch (error) {
        console.error("Auto annotation error:", error);
        alert("Failed to auto annotate.");
    } finally {
        loader.style.display = 'none';
    }
});

document.getElementById('auto-annotate-all-btn').addEventListener('click', batchAutoAnnotate);

// -----Manual Annotate Included-----
function getAllAnnotationsFromCanvas() {
    return shapes.map(shape => ({
        x: shape.x,
        y: shape.y,
        width: shape.w,
        height: shape.h,
        label: shape.label,
        source: shape.source || "manual"
    }));
}

// -----Save annotations to backend----
async function saveAnnotations(imageId, annotations) {
    const res = await fetch("/save-annotations/", {
        method: "POST",
        headers: {
        "Content-Type": "application/json",
        "X-CSRFToken": getCookie("csrftoken"),
        },
        body: JSON.stringify({
        image_id: imageId,
        annotations: Array.isArray(annotations) ? annotations : [], // force list
        }),
    });
    if (!res.ok) {
        const txt = await res.text();
        throw new Error(`Failed to save annotations for image ${imageId}: ${txt}`);
    }
}

// -----Export annotations after saving-----
async function exportAnnotations(format) {
    try {
        beginInternalAction();
        
        const annotationsToSave = getAllAnnotationsFromCanvas();
        await saveAnnotations(window.imageId, annotationsToSave);
        
        setExportInProgress(true);

        const url = `/export/${format}/zip/`;
        const resp = await fetch(url, { credentials: "same-origin" });
        if (!resp.ok) throw new Error(`Export failed (${resp.status})`);
        
        const blob = await resp.blob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `${format}_annotations.zip`;
        document.body.appendChild(a);
        a.click();
        URL.revokeObjectURL(a.href);
        a.remove();
    } catch (err) {
        alert("Export failed: " + err.message);
        console.error(err);
    } finally {
        setExportInProgress(false);
        endInternalActionSoon();
    }
}


// -----Helper to get CSRF token (needed if CSRF is active)-----
function getCookie(name) {
    let cookieValue = null;
    if (document.cookie && document.cookie !== "") {
        const cookies = document.cookie.split(";");
        for (let cookie of cookies) {
            cookie = cookie.trim();
            if (cookie.startsWith(name + "=")) {
                cookieValue = decodeURIComponent(cookie.substring(name.length + 1));
                break;
            }
        }
    }
    return cookieValue;
}

// -----trigger exportation-----
document.addEventListener("DOMContentLoaded", function () {
    const imageId = document.body.dataset.imageId;

    document.getElementById("export-yolo-zip").addEventListener("click", function (e) {
        e.preventDefault();
        exportAnnotations("yolo");
    });

    document.getElementById("export-coco-zip").addEventListener("click", function (e) {
        e.preventDefault();
        exportAnnotations("coco");
    });
});

document.addEventListener("click", (e) => {
    const a = e.target.closest("a");
    if (!a) return;
    try {
        const u = new URL(a.href, window.location.origin);
        if (u.origin === window.location.origin) {
        beginInternalAction();
        endInternalActionSoon();
        }
    } catch (_) {}
});

// -----Delete image(s) from the image list and db-----
async function deleteImageFromSession(id) {
    if (!confirm('Delete this image from the session (and database)?')) return;

    // 1) Ask the backend to remove the image & its annotations
    const resp = await fetch(`/images/${id}/delete/`, { method: 'POST', headers: { 'X-CSRFToken': getCookie('csrftoken') }});
    if (!resp.ok) {
        alert('Failed to delete image.');
        return;
    }

    // 2) Update the batch in localStorage
    const ids = getBatchIds();
    const idx = ids.indexOf(id);
    const nextIds = ids.filter(x => x !== id);
    setBatchIds(nextIds);

    // 3) If we deleted the current image, navigate to a sensible neighbor
    if (String(id) === String(window.imageId)) {
        if (nextIds.length) {
        // Prefer previous neighbor if possible, else first in list
        const newIndex = Math.max(0, idx - 1);
        await gotoImage(nextIds[newIndex]);
        } else {
        // No images left — send them to upload page
        window.location.href = '/upload/';
        return;
        }
    }

    // 4) Refresh UI
    try { updateCounter(await fetchIndex(window.imageId)); } catch {}
    renderImageList();
}


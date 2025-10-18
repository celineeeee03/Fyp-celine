// --- A flag for live preview only running in batch annotation ---
window.__batchMode = false;

// -----Global Vars-----
const image = document.getElementById('image-to-annotate');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const MIN_SCALE = 0.25, MAX_SCALE = 6, SCALE_STEP = 1.25;
const handleSize = 8;
const padding = 5;
const minFontSize = 10;
const maxFontSize = 20;
const livePreviewSection = document.getElementById('live-preview');
const originalLpParent = livePreviewSection ? livePreviewSection.parentElement : null;
const galleryOverlay = document.getElementById("gallery-overlay");

let startX = 0;
let startY = 0;
let drawing = false;
let shapes = [];
let historyState = [];
let historyIndex = -1;
let undoStack = [];
let canvasOffsetX = 0;
let canvasOffsetY = 0;
let imageScaleX = 1;
let imageScaleY = 1;
let panning = false;
let panStart = { x: 0, y: 0 };
let currentTool = 'cursor';  
let view = { scale: 0.75, panX: 0, panY: 0 };
let hoverIndex = -1;
let selectedShapeIndex = -1;
let isResizing = false;
let isMoving = false;
let resizeHandle = ''; 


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

// This is for "Live Preview"
function getPreviewUrlForImage(id) {
    // If the finished image is the one currently displayed, reuse the on-page <img> src
    if (String(window.imageId) === String(id) && image?.src) {
        return image.src;
    }
    // Otherwise use the thumb endpoint for THAT id 
    return `/thumb/${id}/?v=${Date.now()}`; // cache-buster keeps it fresh
}

function toPreviewBoxes(arr) {
    if (!Array.isArray(arr)) return [];
    // Accept both width/height (server payload) and w/h (canvas shapes)
    return arr.map(b => ({
        x: b.x,
        y: b.y,
        w: b.w != null ? b.w : b.width,
        h: b.h != null ? b.h : b.height,
        label: b.label
    }));
}

// Helpers for models //
function getCSRFToken() {
  const m = document.cookie.match(/csrftoken=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}
 
function getSelectedModel() {
  return document.getElementById('model-select')?.value || 'yolov11n';
}

// Isolate annotation fetching from live preview loader (This is for thumbnail's ID directly)
async function fetchAnnotationsById(imageId) {
    try {
        // Use the ID directly, bypassing global window.imageId
        const response = await fetch(`/get-annotations/${imageId}/`);
        if (!response.ok) throw new Error("Failed to fetch annotation data");
        const data = await response.json();
        
        // Return only the data required for the preview (image URL and boxes)
        return {
            imageUrl: data.image_url,
            annotations: data.annotations || [],
            originalWidth: data.original_width,
            originalHeight: data.original_height
        };

    } catch (error) {
        console.error("Error fetching preview data:", error);
        return { annotations: [] };
    }
}

// ---- Seed image set from URL once ----
(function initImageSet() {
  const qs = new URLSearchParams(window.location.search);
  const qsIds = qs.get('ids');            // from /annotate/<id>/?ids=1,2,3,...
  if (qsIds) {
    const arr = qsIds.split(',')
      .map(s => parseInt(s, 10))
      .filter(Number.isFinite);
    if (arr.length) {
      window.imageSet = arr;              // in-memory
      try { localStorage.setItem('imageSet', JSON.stringify(arr)); } catch {}
    }
  } else if (!window.imageSet) {
    // fallback: keep prior set if it exists
    try { window.imageSet = JSON.parse(localStorage.getItem('imageSet') || '[]'); } catch { window.imageSet = []; }
  }
})();

// ----- Bounding box color setting----- (refer to views.py)
let classColors = {
    'ambulance': '#e6194B',        // Red
    'army vehicle': '#3cb44b',     // Green
    'auto rickshaw': '#0000FF',    // Blue
    'bicycle': '#FFA500',          // Orange
    'bus': '#911eb4',              // Purple
    'car': '#00CCCC',              // Dark Turquoise
    'garbagevan': '#FFD700',       // Gold
    'human hauler': '#9A6324',     // Brown
    'minibus': '#893F45',          // Cordovan
    'minivan': '#008080',          // Teal
    'motorbike': '#C54B8C',        // Mulberry
    'pickup': '#997A8D',           // Mountbatten pink 
    'policecar': '#4169E1',        // Royal Blue
    'rickshaw': '#BCB88A',         // Sage
    'scooter': '#702963',          // Byzantium
    'suv': '#013220',              // Dark Green
    'taxi': '#FDEE00',             // Yellow
    'three wheelers -CNG-': '#808000', // Olive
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

        // CRITICAL FIX: Add a promise to wait for the image to load.
        await new Promise((resolve) => {
            image.onload = resolve;
            image.src = data.image_url;
            
            // Handle cached images that fire 'load' instantly
            if (image.complete) resolve(); 
        });

        // Clear shapes immediately after image is confirmed loaded
        shapes = []; 
        
        // The image is loaded and sized
        const container = document.getElementById('stage');
        
        canvas.width = container.clientWidth;
        canvas.height = container.clientHeight;
        
        canvasOffsetX = (container.clientWidth - image.clientWidth) / 2;
        canvasOffsetY = (container.clientHeight - image.clientHeight) / 2;
        
        if (data.original_width && data.original_height) {
            imageScaleX = image.clientWidth / data.original_width;
            imageScaleY = image.clientHeight / data.original_height;
        }

        // Add to shapes array
        if (Array.isArray(data.annotations) && data.annotations.length > 0) {
            shapes = data.annotations.map(box => ({
                x: box.x, y: box.y, w: box.width, h: box.height,
                label: box.label, 
                color: box.color || classColors[(box.label || '').toLowerCase()] || currentColor,
                source: box.source || 'auto'
            }));
            document.querySelector('.info-col').style.visibility = 'visible';
        } else {
            // Note: shapes was already cleared, but this keeps logic consistent
            shapes = []; 
        }

        // Finalize state
        historyState = [];
        historyIndex = -1;
        saveHistoryState();
        drawAll(); // Call draw after shapes is fully updated
        updateShapeList();
        renderCountsCurrent();

        if (document.querySelector('#c-all.counts-pane.active')) {
            requestIdleCallback ? requestIdleCallback(renderCountsAll) : setTimeout(renderCountsAll, 0);
        }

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
    if (currentTool === 'bbox') {
        drawing = true;
    
        const rect = canvas.getBoundingClientRect();
        const scaleX = canvas.width / rect.width;
        const scaleY = canvas.height / rect.height;
    
        const canvasClickX = (e.clientX - rect.left) * scaleX - canvasOffsetX;
        const canvasClickY = (e.clientY - rect.top) * scaleY - canvasOffsetY;
    
        // Convert to original image coordinates by dividing by the scale
        startX = canvasClickX / imageScaleX;
        startY = canvasClickY / imageScaleY;
    
        const selectedClass = document.getElementById('vehicle-class').value;
        shapes.push({
            x: startX, y: startY, w: 0, h: 0,
            label: selectedClass, 
            color: (classColors[selectedClass?.toLowerCase()] || currentColor),
            source: "manual"
        });
        return;
    }

    // --- LOGIC for moving and resizing ---
    if (currentTool === 'cursor') {
        const rect = canvas.getBoundingClientRect();
        
        // Convert mouse coordinates to canvas coordinates
        const mouseX = (e.clientX - rect.left) * (canvas.width / rect.width);
        const mouseY = (e.clientY - rect.top) * (canvas.height / rect.height);
        
        // topmost to bottom
        let hit = -1;
        for(let i = shapes.length - 1; i >= 0; i--){
            const s = shapes[i];
            const x = (s.x * imageScaleX) + canvasOffsetX;
            const y = (s.y * imageScaleY) + canvasOffsetY;
            const w = s.w * imageScaleX;
            const h = s.h * imageScaleY;
            if (mouseX >= x && mouseX <= x + w && mouseY >= y && mouseY <= y + h){ 
                hit = i; 
                break; 
            }
        }

        // clicked empty; clear selection
        if (hit === -1) {
            selectedShapeIndex = -1;
            drawAll(hoverIndex);
            return;
        }

        // select the box we click 
        selectedShapeIndex = hit;
        const shape = shapes[selectedShapeIndex];

        const handle = getHandle(mouseX, mouseY, shape);
        if (handle) {
            isResizing = true;
            resizeHandle = handle;
            return; 
        } else {
            isMoving = true;
        }
        startX = mouseX;
        startY = mouseY;
        drawAll(hoverIndex)
    }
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
    const mouseX = (e.clientX - rect.left) * scaleX;
    const mouseY = (e.clientY - rect.top) * scaleY;

    // --- LOGIC FOR RESIZING ---
    if (isResizing) {
        const i = selectedShapeIndex;
        if (i < 0 || !shapes[i]) { 
            isResizing = false; 
            resizeHandle = ''; 
            return; 
        }

        const shape = shapes[i];
        const imageMouseX = (mouseX - canvasOffsetX) / imageScaleX;
        const imageMouseY = (mouseY - canvasOffsetY) / imageScaleY;

        const oldX = shape.x;
        const oldY = shape.y;
        const oldW = shape.w;
        const oldH = shape.h;

        switch (resizeHandle) {
            case 'bottom-right':
                shape.w = imageMouseX - oldX;
                shape.h = imageMouseY - oldY;
                break;
            case 'bottom-left':
                shape.w = (oldX + oldW) - imageMouseX;
                shape.h = imageMouseY - oldY;
                shape.x = imageMouseX;
                break;
            case 'top-right':
                shape.w = imageMouseX - oldX;
                shape.h = (oldY + oldH) - imageMouseY;
                shape.y = imageMouseY;
                break;
            case 'top-left':
                shape.w = (oldX + oldW) - imageMouseX;
                shape.h = (oldY + oldH) - imageMouseY;
                shape.x = imageMouseX;
                shape.y = imageMouseY;
                break;
        }
        drawAll();
        return;
    }

    // --- LOGIC FOR MOVING ---
    if (isMoving) {
        const i = selectedShapeIndex;
        if (i < 0 || !shapes[i]) { 
            isMoving = false; 
            return; 
        }

        const shape = shapes[i];
        const dx = (mouseX - startX) / imageScaleX;
        const dy = (mouseY - startY) / imageScaleY;

        shape.x += dx;
        shape.y += dy;

        startX = mouseX;
        startY = mouseY;

        drawAll();
        return;
    }

    // --- LOGIC FOR HOVER DETECTION AND CURSOR CHANGE ---
    let foundIndex = -1;
    let newCursor = 'default';
    if (currentTool === 'bbox') newCursor = 'crosshair';
    if (currentTool === 'pan') newCursor = 'grab';

    for (let i = shapes.length - 1; i >= 0; i--) {
        const shape = shapes[i];
        const drawX = (shape.x * imageScaleX) + canvasOffsetX;
        const drawY = (shape.y * imageScaleY) + canvasOffsetY;
        const drawW = shape.w * imageScaleX;
        const drawH = shape.h * imageScaleY;

        if (mouseX >= drawX - handleSize && mouseX <= drawX + drawW + handleSize &&
            mouseY >= drawY - handleSize && mouseY <= drawY + drawH + handleSize) {
            
            foundIndex = i;
            
            // Check for handle hover first
            const handle = getHandle(mouseX, mouseY, shape);
            if (currentTool === 'cursor') {
                if (handle === 'top-left' || handle === 'bottom-right') newCursor = 'nwse-resize';
                else if (handle === 'top-right' || handle === 'bottom-left') newCursor = 'nesw-resize';
                else if (mouseX > drawX && mouseX < drawX + drawW && mouseY > drawY && mouseY < drawY + drawH) {
                    newCursor = 'move';
                }
            }
            break;
        }
    }
    canvas.style.cursor = newCursor;
    
    // Update highlighting
    if (hoverIndex !== foundIndex) {
    hoverIndex = foundIndex;
    drawAll(hoverIndex);

    // Update list classes to reflect selection, not hover:
    document.querySelectorAll('#shapes .shape-item').forEach(item => {
        const idx = parseInt(item.dataset.index, 10);
        item.classList.toggle('selected', idx === selectedShapeIndex);
        // let CSS :hover handle hover visuals in the list 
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
        saveHistoryState();
        await ensureSaved();
    }
    
    // --- LOGIC for finalizing move/resize ---
    if (isResizing || isMoving) {
        // Normalize box if width/height is negative
        const i = selectedShapeIndex;
        if (i >= 0 && shapes[i]){
            const shape = shapes[i];
            if (shape.w < 0) {
                shape.x += shape.w;
                shape.w = -shape.w;
            }
            if (shape.h < 0) {
                shape.y += shape.h;
                shape.h = -shape.h;
            }
        }

        isResizing = false;
        isMoving = false;
        
        updateShapeList();
        renderCountsCurrent();
        saveHistoryState();
        await ensureSaved();
    }
});

// Click handler for direct delete the annotation box
canvas.addEventListener('click', async (e) => {
    // Case 1: Prevent click actions during other operations
    if (drawing || panning || isMoving || isResizing) return;

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const canvasMouseX = (e.clientX - rect.left) * scaleX;
    const canvasMouseY = (e.clientY - rect.top) * scaleY;

    let hit = -1;
    for (let i = shapes.length - 1; i >= 0; i--) {
        const shape = shapes[i];
        const drawX = (shape.x * imageScaleX) + canvasOffsetX;
        const drawY = (shape.y * imageScaleY) + canvasOffsetY;
        const drawW = shape.w * imageScaleX;
        const drawH = shape.h * imageScaleY;
        if (canvasMouseX >= drawX && canvasMouseX <= drawX + drawW && canvasMouseY >= drawY && canvasMouseY <= drawY + drawH ){
            hit = i;
            break;
        }
    }

    if (hit === -1) {
        selectedShapeIndex = -1;
        drawAll(hoverIndex);
        return;
    }

    // select what we clicked
    selectedShapeIndex = hit;

    const s = shapes[selectedShapeIndex];
    const x = (s.x * imageScaleX) + canvasOffsetX;
    const y = (s.y * imageScaleY) + canvasOffsetY;
    const w = s.w * imageScaleX;
    const h = s.h * imageScaleY;
    const fs = Math.max(minFontSize, Math.min(h * 0.2, maxFontSize));
    const r  = fs / 1.5;
    const bx = x + w - (r / 2);
    const by = y - (r / 2);

    const hitDelete = Math.hypot(canvasMouseX - bx, canvasMouseY - by) <= (r / 2);

    if (hitDelete) {
        shapes.splice(selectedShapeIndex, 1);
        selectedShapeIndex = -1;
        isResizing = false;
        isMoving = false;
        resizeHandle = '';
        drawAll(hoverIndex);
        updateShapeList();
        saveHistoryState();
        await ensureSaved();
    } else {
        drawAll(hoverIndex);
        updateShapeList(); 
    }
});

// Delete selected box with delete/backspace with keyboard support
document.addEventListener('keydown', async(e) => {
    if (e.key!== 'Delete' && e.key!== 'Backspace') 
        return;
    if (selectedShapeIndex === -1) return;

    shapes.splice(selectedShapeIndex, 1);
    selectedShapeIndex = -1;
    selectedShapeIndex = -1;

    drawAll();
    updateShapeList();
    saveHistoryState();
    await ensureSaved();
});


// -----Draw all bounding boxes-----
function drawAll(hover = -1) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    shapes.forEach((shape, index) => {
        const drawX = (shape.x * imageScaleX) + canvasOffsetX;
        const drawY = (shape.y * imageScaleY) + canvasOffsetY;
        const drawW = shape.w * imageScaleX;
        const drawH = shape.h * imageScaleY;

        const desiredFontSize = drawH * 0.2;
        const dynamicFontSize = Math.max(minFontSize, Math.min(desiredFontSize, maxFontSize));
        ctx.font = `${dynamicFontSize}px Arial`;
        const textWidth = ctx.measureText(shape.label);
        const ascent  = textWidth.actualBoundingBoxAscent  ?? dynamicFontSize * 0.8;
        const descent = textWidth.actualBoundingBoxDecent ?? dynamicFontSize * 0.2; 

        const bgW = Math.ceil(textWidth.width) + padding * 2;
        const bgH = Math.ceil(ascent + descent) + padding * 2;

        const baseY = drawY - padding;
        const bgX = drawX - 1;
        const bgY = baseY - ascent - padding;

        if (index === selectedShapeIndex) {
            ctx.fillStyle = '#FFFF00';
            ctx.fillRect(bgX, bgY, bgW, bgH);

            ctx.strokeStyle = '#FFFF00'; 

            // --- DRAW RESIZE HANDLES ---
            ctx.fillStyle = '#FFFF00';
            const halfHandle = handleSize / 2;
            ctx.fillRect(drawX - halfHandle, drawY - halfHandle, handleSize, handleSize);
            ctx.fillRect(drawX + drawW - halfHandle, drawY - halfHandle, handleSize, handleSize);
            ctx.fillRect(drawX - halfHandle, drawY + drawH - halfHandle, handleSize, handleSize);
            ctx.fillRect(drawX + drawW - halfHandle, drawY + drawH - halfHandle, handleSize, handleSize);
            
            // --- DRAW DELETE BUTTON ---
            const buttonSize = dynamicFontSize / 1.5;
            const buttonX = drawX + drawW - (buttonSize / 2);
            const buttonY = drawY - (buttonSize / 2);

            ctx.beginPath();
            ctx.arc(buttonX, buttonY, buttonSize, 0, 2 * Math.PI);
            ctx.fillStyle = 'rgba(255, 0, 0, 0.85)';
            ctx.fill();

            ctx.fillStyle = '#fff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('×', buttonX, buttonY); 

        } else {
            // default outline
            ctx.strokeStyle = shape.color || '#000';

            // Hover outline (*)
            if (index === hover){
                //Save the entire canvas state temporarily with in-built 
                ctx.save(); 
                ctx.strokeStyle = '#FFFF00';
                ctx.lineWidth = 6;
                ctx.setLineDash([12, 6])
                ctx.strokeRect(drawX, drawY, drawW, drawH);
                ctx.restore();
            }
        }

        // Bounding box outline 
        ctx.strokeRect(drawX, drawY, drawW, drawH);

        // Bounding box label background and text
        ctx.fillStyle = shape.color || '#000';
        ctx.fillRect(bgX, bgY, bgW, bgH);

        ctx.lineWidth = 3;
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#fff';
        ctx.fillText(shape.label, drawX + padding, baseY);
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

        const rowDel = document.createElement('button');
        rowDel.type = 'button';
        rowDel.className = 'shape-del btn-danger';
        rowDel.title = 'Delete this box';
        rowDel.innerHTML = '<i class="bi bi-trash3"></i>';

        // Add event listeners directly to the clickable header
        summary.addEventListener('mouseenter', () => {
            hoverIndex = index;
            drawAll(hoverIndex); // Redraw canvas to highlight the box
        });
        
        summary.addEventListener('mouseleave', () => {
            hoverIndex = -1;
            drawAll(hoverIndex); // Redraw canvas to remove highlight
        });

        summary.addEventListener('click', () => {
            selectedShapeIndex = index;
            drawAll(hoverIndex);
        });

        rowDel.addEventListener('click', async (evt) => {
        evt.preventDefault();
        evt.stopPropagation();

        shapes.splice(index, 1);
        if (selectedShapeIndex === index) selectedShapeIndex = -1;
        else if (selectedShapeIndex > index) selectedShapeIndex -= 1;

        drawAll();
        updateShapeList();
        renderCountsCurrent(); 
        saveHistoryState();
        await ensureSaved();
        });

        const coords = document.createElement('div');
        coords.className = 'shape-coords';
        coords.textContent = `(${(shape.x).toFixed(1)}, ${(shape.y).toFixed(1)}, ${(shape.w).toFixed(1)}, ${(shape.h).toFixed(1)})`;

        details.appendChild(summary);
        details.appendChild(coords);
        list.appendChild(details);
        summary.appendChild(rowDel);
    });
}

// -----Undo/Redo/Reset/... functionalities on the top nav bar & sidebar-----
function saveHistoryState() {
    if (historyIndex < historyState.length - 1) {
        historyState = historyState.slice(0, historyIndex + 1);
    }
    // Create a deep copy of the shapes array
    const shapeArr = JSON.parse(JSON.stringify(shapes));
    // Prevent duplicates (prevent push history on clicks that don’t change any shapes)
    const last = historyIndex >= 0 ? JSON.stringify(historyState[historyIndex]) : null;
    if (JSON.stringify(shapes) === last) return;
    historyState.push(shapeArr);
    historyIndex++;
}

function undo() {
    if (historyIndex > 0) {
        historyIndex--;
        shapes = JSON.parse(JSON.stringify(historyState[historyIndex]));
        drawAll();
        updateShapeList();
        renderCountsCurrent();
    }
}

function redo() {
    if (historyIndex < historyState.length - 1) {
        historyIndex++;
        shapes = JSON.parse(JSON.stringify(historyState[historyIndex]));
        drawAll();
        updateShapeList();
        renderCountsCurrent();
    }
}

function clear(){
    if (shapes.length > 0) {
        shapes.length = 0; 
        historyState.length = 0;
        drawAll(); 
        updateShapeList(); 
        saveHistoryState();
        renderCountsCurrent();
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

  if (!confirm(`This will auto-annotate all ${ids.length} images using "${getSelectedModel()}". Continue?`)) {
    return;
  }

  const loader = document.getElementById('loader-overlay');
  const loaderText = document.getElementById('loader-text');
  const progressContainer = document.getElementById('progress-container');
  const progressBar = document.getElementById('progress-bar');

  loader.style.display = 'flex';
  progressContainer.style.display = 'flex';
  progressBar.style.width = '0%';

  window.__batchMode = true;
  document.getElementById('live-preview')?.style.removeProperty('display');

  let ok = 0, fail = 0;

  try {
    for (let i = 0; i < ids.length; i++) {
      const imageId = ids[i];
      const progress = Math.round(((i + 1) / ids.length) * 100);

      loaderText.textContent = `Processing image ${i + 1} of ${ids.length}…`;
      progressBar.style.width = `${progress}%`;

      try {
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

        // Save WITHOUT replace/overwrite flags (append on backend)
        await saveAnnotations(imageId, annotationsToSave);

        // If this is the currently viewed image, append locally (no clearing)
        if (String(imageId) === String(window.imageId)) {
          shapes = (shapes || []).concat(annotationsToSave.map(box => ({
            x: box.x, y: box.y, w: box.width, h: box.height,
            label: box.label, color: box.color, source: box.source
          })));

          drawAll();
          updateShapeList();
          renderCountsCurrent();
          await ensureSaved?.();

          if (document.querySelector('#c-all.counts-pane.active')) {
            requestAnimationFrame(renderCountsAll);
          }
        }

        // Push preview frame for this finished image
        if (typeof window.pushLivePreview === 'function') {
          const boxes = toPreviewBoxes(annotationsToSave);
          const imageUrl = getPreviewUrlForImage(imageId);
          window.pushLivePreview({ imageUrl, boxes, itemId: imageId, ts: Date.now() });
        }

        ok++;
      } catch (innerErr) {
        console.warn("Auto-annotate failed for", imageId, innerErr);
        fail++;
        // Continue to next image
      }
    }

    loaderText.textContent = `Batch annotation complete. Success: ${ok}, Failed: ${fail}`;

  } catch (error) {
    console.error("Batch annotation error:", error);
    alert(error.message || "An error occurred during batch processing.");
    loaderText.textContent = "An error occurred.";
  } finally {
    window.__batchMode = false;

    setTimeout(() => {
      loader.style.display = 'none';
      progressContainer.style.display = 'none';
      loaderText.textContent = "Working on it...";
    }, 1200);
  }
}


// Helper for Draggable view-all-btn gallery (from W3School)
function dragElement(elmnt) {
    var pos1 = 0, pos2 = 0, pos3 = 0, pos4 = 0;
    elmnt.onmousedown = dragMouseDown;
    
    function dragMouseDown(e) {
    e = e || window.event;
    e.preventDefault();
    // get the mouse cursor position at startup:
    pos3 = e.clientX;
    pos4 = e.clientY;
    document.onmouseup = closeDragElement;
    // call a function whenever the cursor moves:
    document.onmousemove = elementDrag;
  }

  function elementDrag(e) {
    e = e || window.event;
    e.preventDefault();
    // calculate the new cursor position:
    pos1 = pos3 - e.clientX;
    pos2 = pos4 - e.clientY;
    pos3 = e.clientX;
    pos4 = e.clientY;
    // set the element's new position:
    elmnt.style.top = (elmnt.offsetTop - pos2) + "px";
    elmnt.style.left = (elmnt.offsetLeft - pos1) + "px";
  }

  function closeDragElement() {
    // stop moving when mouse button is released:
    document.onmouseup = null;
    document.onmousemove = null;
  }
}


function hexToRgba(hex, alpha = 1) {
    if (!hex) return '';
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// Refactor Image list code into Gallery 
async function renderGalleryGrid() {
    const galleryGrid = document.getElementById("gallery-grid");
    if (!galleryGrid) return;

    galleryGrid.innerHTML = ""; // Clear previous content

    const ids = JSON.parse(localStorage.getItem("imageSet") || "[]");
    if (!ids.length) {
        galleryGrid.innerHTML = "<p>No uploaded images found.</p>";
        return;
    }

    // 1. Create an array of promises. Each promise will create one thumbnail element.
    // This starts all network requests concurrently for maximum speed.
    const thumbnailPromises = ids.map(async (id) => {
        const thumbContainer = document.createElement('div');
        thumbContainer.className = 'gallery-thumb-container';
        thumbContainer.dataset.id = id;

        thumbContainer.addEventListener("click", async () => {
            await gotoImage(id);
            galleryOverlay.classList.remove("open");
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'gallery-delete-btn';
        deleteBtn.innerHTML = '&times;';
        deleteBtn.title = 'Delete Image';
        deleteBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            await deleteImageFromSession(id);
        });
        
        let visualElement;
        try {
            const previewData = await fetchAnnotationsById(id);
            const hasAnnotations = previewData.annotations && previewData.annotations.length > 0;

            if (hasAnnotations) {
                // Create and draw on a canvas
                const canvas = document.createElement('canvas');
                canvas.className = 'gallery-visual';
                const ctx = canvas.getContext('2d');
                
                const img = new Image();
                img.crossOrigin = "anonymous";
                img.src = `/thumb/${id}/`;

                // Use a promise to wait for the image to load before drawing
                await new Promise(resolve => img.onload = resolve);

                // --- Drawing logic (Corrected from previous version) ---
                const containerAspectRatio = 16 / 9;
                const imageAspectRatio = img.naturalWidth / img.naturalHeight;
                let sourceX = 0, sourceY = 0;
                let sourceWidth = img.naturalWidth, sourceHeight = img.naturalHeight;

                if (imageAspectRatio > containerAspectRatio) {
                    sourceWidth = img.naturalHeight * containerAspectRatio;
                    sourceX = (img.naturalWidth - sourceWidth) / 2;
                } else if (imageAspectRatio < containerAspectRatio) {
                    sourceHeight = img.naturalWidth / containerAspectRatio;
                    sourceY = (img.naturalHeight - sourceHeight) / 2;
                }
                canvas.width = sourceWidth;
                canvas.height = sourceHeight;
                ctx.drawImage(img, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, sourceWidth, sourceHeight);

                previewData.annotations.forEach(box => {
                    const scaleX = img.naturalWidth / previewData.originalWidth;
                    const scaleY = img.naturalHeight / previewData.originalHeight;
                    const x = (box.x * scaleX) - sourceX, y = (box.y * scaleY) - sourceY;
                    const w = box.width * scaleX, h = box.height * scaleY;
                    if (x + w > 0 && x < canvas.width && y + h > 0 && y < canvas.height) {
                         // ... (rest of the detailed drawing logic for boxes and labels)
                        const color = box.color || '#22c55e';
                        ctx.strokeStyle = color;
                        ctx.fillStyle = hexToRgba(color, 0.15);
                        ctx.lineWidth = 2;
                        ctx.fillRect(x, y, w, h);
                        ctx.strokeRect(x, y, w, h);

                        if (box.label) {
                            const fontSize = Math.max(8, Math.min(h * 0.5, 12));
                            ctx.font = `bold ${fontSize}px Arial`;
                            ctx.textBaseline = 'top';
                            const label = box.label;
                            const textWidth = ctx.measureText(label).width;
                            const padding = 3;
                            ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
                            ctx.fillRect(x, y, textWidth + padding * 2, fontSize + padding * 1.5);
                            ctx.fillStyle = '#fff';
                            ctx.fillText(label, x + padding, y + padding / 2);
                        }
                    }
                });
                visualElement = canvas;
            }
        } catch (error) {
            console.warn(`Could not render thumbnail for image ${id}:`, error);
        }

        if (!visualElement) {
            const img = document.createElement("img");
            img.className = 'gallery-visual';
            img.src = `/thumb/${id}/`;
            img.alt = `Image ${id}`;
            visualElement = img;
        }

        thumbContainer.appendChild(visualElement);
        thumbContainer.appendChild(deleteBtn);
        return thumbContainer; // The promise resolves with the finished element
    });

    // 2. Wait for all thumbnails to be created in memory.
    const thumbElements = await Promise.all(thumbnailPromises);

    // 3. Append them to the DOM in the correct order, all at once.
    galleryGrid.append(...thumbElements);

    // 4. Update the active state now that everything is rendered.
    updateGalleryActiveState();
}

document.addEventListener('DOMContentLoaded', async () => {
    // === Load initial image and annotations ===
    loadImageAndAnnotations(); 
    const undoBtn = document.getElementById('undo-btn');
    const redoBtn = document.getElementById('redo-btn');
    const resetBtn = document.getElementById('reset-btn');
    const nextBtn = document.getElementById('next-img');
    const prevBtn = document.getElementById('prev-img');

    // === Undo / Redo / Reset ===
    if (undoBtn) undoBtn.addEventListener('click', async () => {
        undo();
        await ensureSaved();
    });
    if (redoBtn) redoBtn.addEventListener('click', async () => {
        redo();
        await ensureSaved();
    });
    if (resetBtn) resetBtn.addEventListener('click', async () => {
        clear();
        resetView(); 
        await ensureSaved();
    });

    // === Image navigation tracking ===
    if (!localStorage.getItem('imageSet')) {
        localStorage.setItem('imageSet', JSON.stringify([window.imageId]));
    }
    try { updateCounter(await fetchIndex(window.imageId)); } catch {}

    if (location.pathname !== '/annotate/') {
        history.replaceState({ imageId: window.imageId }, '', '/annotate/');
    }

    window.imageSet = (JSON.parse(localStorage.getItem('imageSet') || '[]')).map(String);
    window.currentIndex = window.imageSet.findIndex(v => v === String(window.imageId));

    if (typeof renderDock === 'function') renderDock();
    if (typeof updateDockActive === 'function') updateDockActive();

    // === Prev / Next Buttons ===
    if (nextBtn) nextBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        const meta = await fetchNeighbor('next');
        gotoImage(meta.image_id, meta);
        if (typeof updateDockActive === 'function') updateDockActive();
    });

    if (prevBtn) prevBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        const meta = await fetchNeighbor('prev');
        gotoImage(meta.image_id, meta);
        if (typeof updateDockActive === 'function') updateDockActive();
    });

    // === Toolbar tools ===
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

    // === Keyboard shortcuts ===
    document.addEventListener('keydown', async(e) => { 
        if (e.key === 'Escape') setTool('cursor'); 
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z'){
            e.preventDefault(); 
            undo();
            await ensureSaved();
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y'){
            e.preventDefault(); 
            redo();
            await ensureSaved();
        }
    });

    // === Color pickers for each class ===
    document.querySelectorAll('.color-picker').forEach(picker => {
        picker.addEventListener('input', (e) => {
            const vehicleClass = e.target.getAttribute('data-class');
            classColors[vehicleClass] = e.target.value;
        });
    });

    // Floating overlay collapsible Gallery (newly developed by Bryan to replace bottom dock image list)
    // Declare variables 
    const viewAllBtn = document.getElementById("view-all-btn");
    const galleryGrid = document.getElementById("gallery-grid");
    const closeGalleryBtn = document.getElementById("close-gallery-btn");

    dragElement(viewAllBtn);

    // This replaces the code block of the original code 
    // (double click to prevent accidentally open the gallery while drag around the viewAllButton)
    if (viewAllBtn && galleryOverlay && galleryGrid && closeGalleryBtn) {
        viewAllBtn.addEventListener("dblclick", async () => {
            galleryOverlay.classList.add("open");
            await renderGalleryGrid(); // Just call the new function
        });

        closeGalleryBtn.addEventListener("click", () => {
            galleryOverlay.classList.remove("open");
        });

        galleryOverlay.addEventListener("click", (e) => {
            if (e.target === galleryOverlay) galleryOverlay.classList.remove("open");
        });
    }
});

function updateGalleryActiveState() {
    const galleryGrid = document.getElementById('gallery-grid');
    // Don't do anything if the gallery isn't even rendered
    if (!galleryGrid || !galleryGrid.children.length) return;

    // 1. Remove active state from the previous item
    const currentActive = galleryGrid.querySelector('.gallery-thumb-container[data-active="true"]');
    if (currentActive) {
        currentActive.removeAttribute('data-active');
    }

    // 2. Add active state to the new current item
    const newActiveId = window.imageId;
    const newActiveThumb = galleryGrid.querySelector(`.gallery-thumb-container[data-id="${newActiveId}"]`);
    if (newActiveThumb) {
        newActiveThumb.setAttribute('data-active', 'true');
    }
}

// prefer ids from current URL; fallback to seeded window.imageSet/localStorage
function getIdsCsv() {
  const urlCsv = new URLSearchParams(window.location.search).get('ids');
  if (urlCsv) return urlCsv;
  if (Array.isArray(window.imageSet) && window.imageSet.length) return window.imageSet.join(',');
  try {
    const ls = JSON.parse(localStorage.getItem('imageSet') || '[]');
    if (ls.length) return ls.join(',');
  } catch {}
  return '';
}

function withIds(urlPath) {
  const idsCsv = getIdsCsv();
  if (!idsCsv) return urlPath;
  const u = new URL(urlPath, window.location.origin);
  u.searchParams.set('ids', idsCsv);
  return u.toString();
}
document.addEventListener("DOMContentLoaded", () => {
  function adjustWorkspaceHeight() {
    const dock = document.getElementById("dock");
    const workspace = document.querySelector(".workspace");
    if (!dock || !workspace) return;

    const dockHeight = dock.offsetHeight || 100;
    const newHeight = `calc(100vh - ${dockHeight + 40}px)`; // 40px for top toolbar margin
    workspace.style.height = newHeight;
    workspace.style.overflow = "visible";
  }

  adjustWorkspaceHeight();
  window.addEventListener("resize", adjustWorkspaceHeight);
});


// ----- Auto Annotate Helpers-----
async function autoAnnotate(imageId) {
  const model = getSelectedModel();
  const res = await fetch(`/auto-annotate/${encodeURIComponent(imageId)}/?model=${encodeURIComponent(model)}`, {
    method: 'POST',
    headers: { 'X-CSRFToken': getCSRFToken() },
    credentials: 'same-origin'
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error || `Auto-annotate failed (${res.status})`;
    throw new Error(msg);
  }

  // Accept either {annotations: [...]} or a raw array [...]
  const anns = Array.isArray(data) ? data : (data.annotations || []);
  return anns;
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
    try { await saveAnnotations(window.imageId, getAllAnnotationsFromCanvas()); } catch(e) { console.warn(e); }

    // Reset in-memory state for *this* view only
    window.imageId = newId;
    shapes = [];
    // undoStack = [];
    historyState = [];
    historyIndex = -1
    selectedShapeIndex = -1;
    view = { scale: 1, panX: 0, panY: 0 };
    applyViewport();

    // Load new image and refresh counter
    await loadImageAndAnnotations();
    if (navMeta) {
        updateCounter(navMeta);
    } else {
        try { updateCounter(await fetchIndex(newId)); } catch {}
    }
    
    // Tell the dock which thumbnail is active
    if (Array.isArray(window.imageSet)) {
        const key = String(newId);
        window.currentIndex = window.imageSet.findIndex(v => String(v) === key);
        if (typeof window.updateDockActive === 'function') 
            // window.updateDockActive();
        updateGalleryActiveState();
    }  
}


function toPayload(arr) {
  return arr.map(a => ({
    x: a.x, y: a.y,
    width: a.width, height: a.height,
    label: a.label,
    color: a.color,   
    source: a.source || "auto",
  }));
}

// ----- Auto Annotate single image  -----
document.getElementById('auto-annotate-btn').addEventListener('click', async () => {
  if (!window.imageId) {
    alert("No image ID found. Please upload an image first.");
    return;
  }

  // Confirm merge
  const ok = window.confirm("Auto-annotate will ADD new boxes to this image. Continue?");
  if (!ok) return;

  const loader = document.getElementById('loader-overlay');

  try {
    loader.style.display = 'flex';
    document.getElementById('live-preview')?.style.setProperty('display', 'none');

    const newAnnotations = await autoAnnotate(window.imageId);

    const payload = toPayload(newAnnotations.map(box => ({
      x: box.x, y: box.y,
      width: box.width, height: box.height,
      label: box.label,
      color: box.color,
      source: "auto",
    })));

    // Append new boxes to existing shapes
    shapes = (shapes || []).concat(payload.map(b => ({
      x: b.x, y: b.y, w: b.width, h: b.height,
      label: b.label, color: b.color, source: b.source
    })));

    // Save merged annotations from current canvas state
    await saveAnnotations(window.imageId, getAllAnnotationsFromCanvas());

    drawAll();
    updateShapeList();
    saveHistoryState?.();
    renderCountsCurrent();
    if (document.querySelector('#c-all.counts-pane.active')) {
      requestAnimationFrame(renderCountsAll);
    }

  } catch (err) {
    console.error("Auto annotation error:", err);
    alert(err.message || "Failed to auto annotate.");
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

// ----- NEW HELPER FUNCTION for move/resize -----
function getHandle(mouseX, mouseY, shape) {
    const drawX = (shape.x * imageScaleX) + canvasOffsetX;
    const drawY = (shape.y * imageScaleY) + canvasOffsetY;
    const drawW = shape.w * imageScaleX;
    const drawH = shape.h * imageScaleY;

    if (Math.abs(mouseX - drawX) < handleSize && Math.abs(mouseY - drawY) < handleSize) return 'top-left';
    if (Math.abs(mouseX - (drawX + drawW)) < handleSize && Math.abs(mouseY - drawY) < handleSize) return 'top-right';
    if (Math.abs(mouseX - drawX) < handleSize && Math.abs(mouseY - (drawY + drawH)) < handleSize) return 'bottom-left';
    if (Math.abs(mouseX - (drawX + drawW)) < handleSize && Math.abs(mouseY - (drawY + drawH)) < handleSize) return 'bottom-right';
    
    return null;
}

// -----Save annotations to backend -----
async function saveAnnotations(imageId, annotations, opts = {}) {
  const {
    replace = false,  // when true: backend should delete existing boxes for this image_id, then save exactly these
    extra   = null,   // place for future fields (e.g., model name, confidence thresholds)
  } = opts;

  const payload = {
    image_id: imageId,
    annotations: Array.isArray(annotations) ? annotations : [],
    replace: !!replace
    
  };
  if (extra && typeof extra === "object") Object.assign(payload, extra);

  const res = await fetch("/save-annotations/", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRFToken": getCookie("csrftoken"),
    },
    credentials: "same-origin",
    body: JSON.stringify(payload),
  });

  // Better error surfacing
  if (!res.ok) {
    const ct = res.headers.get("content-type") || "";
    let detail = "";
    try {
      detail = ct.includes("application/json") ? JSON.stringify(await res.json()) : await res.text();
    } catch {}
    throw new Error(`Failed to save annotations for image ${imageId} (${res.status}): ${detail}`);
  }

  let data = null;
  try { data = await res.json(); } catch {}
  return data; // may be null if backend returns no body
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

async function ensureSaved() {
    try {
        await saveAnnotations(window.imageId, getAllAnnotationsFromCanvas());
        
    } catch (e) {
        console.warn('save failed before preview:', e);
    }
}

// -----Delete image(s) from the image list and db-----
async function deleteImageFromSession(id) {
    if (!confirm('Delete this image from the session (and database)?')) return false;

    // 1) Ask the backend to remove the image & its annotations
    const resp = await fetch(`/images/${id}/delete/`, { 
        method: 'POST',
        headers: { 'X-CSRFToken': getCookie('csrftoken') }
    });
    if (!resp.ok) {
        alert('Failed to delete image.');
        return false;
    }

    // 2) Update the batch in localStorage
    const ids = getBatchIds();
    const idx = ids.indexOf(id);
    const nextIds = ids.filter(x => String(x) !== String(id));
    setBatchIds(nextIds);
    window.imageSet = nextIds;

    // 3) If we deleted the current image, navigate to a sensible neighbor
    if (String(id) === String(window.imageId)) {
        if (nextIds.length) {
        // Prefer previous neighbor if possible, else first in list
        const newIndex = Math.max(0, idx - 1);
        await gotoImage(nextIds[newIndex], await fetchIndex(nextIds[newIndex]));
        } else {
        // No images left — send them to upload page
        window.location.href = '/upload/';
        return true;
        }
    }

    // 4) Refresh UI, counter & dock
    try { updateCounter(await fetchIndex(window.imageId)); } catch {}
    // if (typeof window.renderDock === 'function') window.renderDock();
    // if (typeof window.updateDockActive === 'function') window.updateDockActive();
    const galleryOverlay = document.getElementById("gallery-overlay");
    if (galleryOverlay.classList.contains('open')) {
        await renderGalleryGrid();
    }
    return true;
}

window.deleteImageFromSession = deleteImageFromSession;

// -----Bottom Dock controller-----
// (() => {
//     const dock = document.getElementById('dock');
//     if (!dock) return;

//     const rail = document.getElementById('thumb-rail');
//     const toggleBtn = document.getElementById('dock-toggle');
//     const countEl = document.getElementById('dock-count');

//     // ---- load persisted height/collapse ----
//     const h = +localStorage.getItem('dock.h');
//     if (h && h >= 20 && h <= 100) dock.style.setProperty('--dock-h', `${h}px`);
//     const collapsed = localStorage.getItem('dock.collapsed') === '1';
//     dock.dataset.collapsed = String(collapsed);
//     toggleBtn.setAttribute('aria-expanded', (!collapsed).toString());

//     // ---- collapse/expand ----
//     toggleBtn.addEventListener('click', () => {
//         const newState = dock.dataset.collapsed !== 'true' ? 'true' : 'false';
//         dock.dataset.collapsed = newState;
//         localStorage.setItem('dock.collapsed', newState === 'true' ? '1' : '0');
//         toggleBtn.setAttribute('aria-expanded', (newState !== 'true').toString());
//     });

//     // ---- Jump to an image by index in the current batch ----
//     window.gotoIndex = async function gotoIndex(idx) {
//     const ids = getBatchIds();
//     if (!ids.length) return;

//     const clamped = Math.max(0, Math.min(idx, ids.length - 1));
//     const targetId = ids[clamped];

//     // Update global index first so dock can highlight optimistically
//     window.currentIndex = clamped;

//     // handles saving + loading
//     const meta = await fetchIndex(targetId);  // {index, total}
//     await gotoImage(targetId, meta);

//     // Keep the dock in sync
//     if (typeof window.updateDockActive === 'function') window.updateDockActive();
//     };

//     // ---- thumbnail helpers ----
//     const THUMB_URL = (id) => `/thumb/${id}/`;  
//     const SELECT = (idx) => typeof gotoIndex === 'function' ? gotoIndex(idx) : null;
//     // const livePreviewCanvas = document.getElementById('lp-canvas'); 
//     const livePreviewSection = document.getElementById('live-preview');
//     const originalLpParent = livePreviewSection ? livePreviewSection.parentElement : null;

//     // Borrowing functions from Live Preview 
//     function PREVIEW_IMAGE(id, boxes, imageUrl, imageWidth, imageHeight) {
//         // Create the fixed overlay/modal container and "borrow" canvas from Live Preview
//         const overlay = document.createElement('div');
//         overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:1000;display:grid;place-items:center;padding:24px;';
//         const canvas = document.getElementById('lp-canvas'); 
        
//         if (!canvas || !originalLpParent) {
//             console.error("Live Preview Canvas or its original parent not found. Cannot show preview.");
//             return;
//         }

//         // Temporarily move the canvas into the new overlay
//         // NOTE: This automatically removes it from the #live-preview section.
//         overlay.append(canvas);
        
//         // Temporarily set canvas styles for large modal view
//         const originalCanvasStyle = canvas.style.cssText;
//         canvas.style.cssText = 'max-width:90vw;max-height:85vh;border-radius:10px;display:block;background:#111;';
        
//         // Set up the close handler to restore the element
//         overlay.addEventListener('click', (e) => {
//             // Only close if clicking outside the canvas
//             if (canvas.contains(e.target)) return;
            
//             // Restore the canvas to its original parent (#live-preview section)
//             livePreviewSection.append(canvas); 
//             canvas.style.cssText = originalCanvasStyle; 
//             overlay.remove(); 
//         });

//         // Append the overlay to the body
//         document.body.append(overlay); 
        
//         if (typeof window.pushLivePreview === 'function') {
//             const boxesForPreview = toPreviewBoxes(boxes); 
            
//             // Push the new frame with a small delay to allow DOM layout 
//             window.pushLivePreview({ 
//                 imageUrl: imageUrl, 
//                 boxes: boxesForPreview,
//                 itemId: id, 
//                 ts: Date.now(),
//                 imageWidth: imageWidth,
//                 imageHeight: imageHeight
//             });
//         }
//     }

//     // ---- virtualization: lazy load with IntersectionObserver ----
//     const io = new IntersectionObserver((entries) => {
//         entries.forEach((en) => {
//         if (en.isIntersecting) {
//             const t = en.target;
//             const id = t.getAttribute('data-id');
//             const img = t.querySelector('img');
//             if (!img.getAttribute('src')) img.src = THUMB_URL(id);
//             io.unobserve(t);
//         }
//         });
//     }, { root: rail, rootMargin: '200px', threshold: 0.01 });

//     // ---- render the rail ----
//     window.renderDock = function renderDock() {
//         if (!Array.isArray(window.imageSet)) return;
//         const images = window.imageSet;
//         countEl.textContent = images.length;
        

//         rail.innerHTML = '';
//         images.forEach((id, idx) => {
//         const li = document.createElement('button');
//         li.type = 'button';
//         li.className = 'thumb';
//         li.setAttribute('data-id', id);
//         li.setAttribute('role', 'option');
//         li.setAttribute('aria-label', `Image ${idx + 1}`);
//         if (idx === window.currentIndex) li.dataset.active = 'true';

//         li.innerHTML = `
//             <img alt="">
//             <div class="opts">
//                 <button class="opt prev"  type="button">Preview</button>
//                 <button class="opt sel"   type="button">Select</button>
//                 <button class="opt del"   type="button">Delete</button>
//             </div>
//         `;

//         li.querySelector('.opt.sel') .addEventListener('click', async (e) => { 
//             e.stopPropagation(); 
//             const currentActive = document.querySelector('.thumb[data-active="true"]');
//             if (currentActive) {
//                 currentActive.removeAttribute('data-active');
//             }
//             SELECT(idx); 
//             li.dataset.active = 'true';
//         });
//         li.querySelector('.opt.prev').addEventListener('click', async (e) => { 
//             e.stopPropagation(); 
//             const previewData = await fetchAnnotationsById(id); 
//             const boxes = previewData.annotations.map(box => ({
//                 x: box.x, 
//                 y: box.y, 
//                 w: box.width, 
//                 h: box.height,
//                 label: box.label, 
//                 color: box.color 
//             }));
//             PREVIEW_IMAGE(id, boxes, previewData.imageUrl, previewData.originalWidth, previewData.originalHeight); 
//         });
//         // ---- delete image ----
//         li.querySelector('.opt.del').addEventListener('click', async (e) => {
//             e.stopPropagation();
//             await deleteImageFromSession(id); 
//             // Re-sync the in-memory list used by the dock and refresh the rail
//             window.imageSet = (JSON.parse(localStorage.getItem('imageSet') || '[]')).map(String);
//             if (typeof renderDock === 'function') renderDock();
//             if (typeof updateDockActive === 'function') updateDockActive();
//             await ensureSaved();
//         });

//         rail.appendChild(li);
//         io.observe(li);
//         });
//     };

//     // wire paging behavior with smooth next/prev
//     window.updateDockActive = function updateDockActive() {
//         const kids = rail.children;
//         for (let i = 0; i < kids.length; i++) {
//         kids[i].toggleAttribute('data-active', i === window.currentIndex);
//         kids[i].setAttribute('aria-selected', i === window.currentIndex ? 'true' : 'false');
//         }
//         // keep current centered
//         const currentEl = rail.children[window.currentIndex];
//         if (currentEl) currentEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
//     };

//    (function initDockPaging(){
//         const rail = document.getElementById('thumb-rail');
//         if (!rail) return;

//         const prevBtn = document.getElementById('dock-prev');
//         const nextBtn = document.getElementById('dock-next');

//         // How far to move per page (≈ visible width minus a little)
//         const pageSize = () => Math.max(120, Math.floor(rail.clientWidth * 0.9));

//         function page(direction){  // -1 = left, +1 = right
//             rail.scrollBy({ left: direction * pageSize(), behavior: 'smooth' });
//         }

//         function updatePagerDisabled(){
//             // Pad by 2px to avoid flicker at edges
//             const maxLeft = rail.scrollWidth - rail.clientWidth;
//             const left    = rail.scrollLeft;
//             prevBtn.disabled = left <= 2;
//             nextBtn.disabled = left >= maxLeft - 2;
//         }

//         // Clicks
//         prevBtn.addEventListener('click', () => page(-1));
//         nextBtn.addEventListener('click', () => page(+1));

//         // Keyboard when the rail has focus
//         rail.tabIndex = 0; 
//         rail.addEventListener('keydown', (e) => {
//             if (e.key === 'ArrowLeft')  { e.preventDefault(); page(-1); }
//             if (e.key === 'ArrowRight') { e.preventDefault(); page(+1); }
//             if (e.key === 'Home')       { e.preventDefault(); rail.scrollTo({left: 0, behavior:'smooth'}); }
//             if (e.key === 'End')        { e.preventDefault(); rail.scrollTo({left: rail.scrollWidth, behavior:'smooth'}); }
//         });

//         // Keep the disabled state correct
//         rail.addEventListener('scroll', updatePagerDisabled, { passive:true });
//         window.addEventListener('resize', () => {
//             // Snap to nearest page after big resizes
//             const newLeft = Math.round(rail.scrollLeft / pageSize()) * pageSize();
//             rail.scrollTo({ left: newLeft });
//             updatePagerDisabled();
//         });

//         // Initial state (after first render)
//         // requestAnimationFrame(updatePagerDisabled);
//         window._updateDockPager = () => updatePagerDisabled();
//         requestAnimationFrame(() => window._updateDockPager?.());
//     })();

//     if (Array.isArray(window.imageSet)) renderDock();
// })();

// ----- Class Counts helpers -----
function countsFor(shapes) {
    const c = Object.create(null);
    for (const s of shapes) c[s.label] = (c[s.label] || 0) + 1;
    return c; 
}

function entriesSorted(countMap) {
    return Object.entries(countMap).sort((a,b) => a[0].localeCompare(b[0]));
}

function colorFor(label) {
    return (classColors && classColors[label]) || '#888';
}

// update the cache for any image so 'All images' can use it without a re-fetch
function updateCountsCacheFromAnnotations(imageId, annotations) {
    const map = Object.create(null);
    for (const a of (annotations || [])) {
        const label = a.label || '';
        map[label] = (map[label] || 0) + 1;
    }
    window.imageMeta[ String(imageId) ] = window.imageMeta[ String(imageId) ] || {};
    window.imageMeta[ String(imageId) ].counts = map;
    window.imageMeta[ String(imageId) ].at = Date.now();
}

// Cache per-image counts to avoid refetching
window.imageMeta = window.imageMeta || {};

function renderCountsCurrent() {
    const box = document.getElementById('counts-current');
    const empty = document.getElementById('counts-current-empty');
    const totalEl = document.getElementById('counts-current-total');
    if (!box) return;

    const map = countsFor(shapes || []);
    const rows = entriesSorted(map);

    box.innerHTML = '';
    if (!rows.length) {
        empty?.removeAttribute('hidden');
        if (totalEl) { totalEl.hidden = false; totalEl.textContent = 'Total: 0'; }
        return;
    }
    empty?.setAttribute('hidden','');

    for (const [label, n] of rows) {
        const li = document.createElement('li');
        li.className = 'count-row';
        li.innerHTML = `
        <span class="count-dot" style="background:${colorFor(label)}"></span>
        <span class="count-label">${label}</span>
        <span class="count-num">${n}</span>
        `;
        box.appendChild(li);
    }

    // total across all classes for this image
    if (totalEl) {
        const sum = rows.reduce((acc, [,n]) => acc + n, 0);
        totalEl.hidden = false;
        totalEl.textContent = `Total: ${sum} detected`;
    }

    // update cache for this image
    const id = String(window.imageId);
    window.imageMeta[id] = window.imageMeta[id] || {};
    window.imageMeta[id].counts = map;
    window.imageMeta[id].at = Date.now();
}

async function fetchCountsFor(id) {
    try {
        const res = await fetch(`/get-annotations/${id}/`);
        if (!res.ok) return;
        const data = await res.json(); 
        const map = countsFor(Array.isArray(data.annotations) ? data.annotations : []);
        window.imageMeta[id] = window.imageMeta[id] || {};
        window.imageMeta[id].counts = map;
        window.imageMeta[id].at = Date.now();
    } catch (e) {
        console.warn('counts fetch failed for', id, e);
    }
}

async function renderCountsAll() {
    const box = document.getElementById('counts-all');
    const hint = document.getElementById('counts-all-hint');
    if (!box) return;

    const ids = (window.imageSet || []).map(String);
    const totals = Object.create(null);
    const missing = [];

    for (const id of ids) {
        const meta = window.imageMeta[id];
        if (!meta || !meta.counts) { missing.push(id); continue; }
        for (const [label, n] of Object.entries(meta.counts)) {
        totals[label] = (totals[label] || 0) + n;
        }
    }

    // Render what we have now
    box.innerHTML = '';
    for (const [label, n] of entriesSorted(totals)) {
        const li = document.createElement('li');
        li.className = 'count-row';
        li.innerHTML = `
        <span class="count-dot" style="background:${colorFor(label)}"></span>
        <span class="count-label">${label}</span>
        <span class="count-num">${n}</span>
        `;
        box.appendChild(li);
    }

    // Hint
    if (!ids.length) {
        hint.textContent = 'No images in batch.';
    } else if (missing.length) {
        hint.textContent = `Counting… (${ids.length - missing.length}/${ids.length})`;
    } else {
        hint.textContent = `Counted ${ids.length} image${ids.length>1?'s':''}.`;
    }

  // Backfill missing incrementally (throttle)
    if (missing.length) {
        const chunk = missing.slice(0, 12); // up to 12 per tick
        for (const id of chunk) {
        // eslint-disable-next-line no-await-in-loop
        await fetchCountsFor(id);
        }
        // re-render to incorporate new data (queue to next frame)
        requestAnimationFrame(renderCountsAll);
    }
}

// Tabs switching for counts box
document.addEventListener('click', (e) => {
    const btn = e.target.closest('.c-tab');
    if (!btn) return;
    const wrap = document.getElementById('counts-panel');
    if (!wrap) return;

    wrap.querySelectorAll('.c-tab').forEach(b => b.classList.toggle('active', b === btn));
    wrap.querySelectorAll('.counts-pane').forEach(p => p.classList.remove('active'));
    document.getElementById(btn.dataset.for)?.classList.add('active');

    if (btn.dataset.for === 'c-all') {
        renderCountsAll();
    }
});

// ----- Live Preview (ring buffer + canvas) -----
(function () {
    const FPS = 12, MAX_FRAMES = 300;
    const st = {
        buf: [], idx: 0, playing: true, speed: 1, follow: true, last: 0,
        canvas: null, ctx: null, cache: new Map()
    };
    const $ = (id) => document.getElementById(id);

    function init() {
        st.canvas = $('lp-canvas'); st.ctx = st.canvas?.getContext('2d');
        if (!st.canvas || !st.ctx) return;
        requestAnimationFrame(loop);
    }

    function loop(t) {
        const meta = $('lp-meta');
        if (!st.buf.length) {
        if (st.ctx && st.canvas) st.ctx.clearRect(0,0,st.canvas.width,st.canvas.height);
        if (meta) meta.textContent = 'Waiting…';
        return requestAnimationFrame(loop);
        }
        const iv = 1000 / (FPS * st.speed);
        if (st.playing && (!st.last || (t - st.last) >= iv)) {
        st.idx = st.follow ? st.buf.length - 1 : (st.idx + 1) % st.buf.length;
        draw(st.buf[st.idx]); st.last = t;
        }
        requestAnimationFrame(loop);
    }

    function fit(img, explicitW, explicitH) {
        // Prioritize the dimensions we passed, fall back to img.width (which is 0 when loading)
        const naturalW = explicitW || img.width;
        const naturalH = explicitH || img.height;
        
        // SAFETY: If we don't know the dimensions yet, return a neutral scale of 1
        if (naturalW === 0 || naturalH === 0) return 1; 

        const cont = st.canvas.parentElement;
        maxW = cont ? cont.clientWidth : naturalW;
        const scale = maxW / naturalW;

        st.canvas.width = Math.max(1, Math.floor(naturalW * scale));
        st.canvas.height = Math.max(1, Math.floor(naturalH * scale));
        return scale;
    }

    function draw(frame) {
        if (!frame || !st.ctx) return;
        const { imageUrl, boxes = [], itemId, ts, imageWidth, imageHeight } = frame; 

        let img = st.cache.get(imageUrl);
        if (!img) {
        img = new Image(); img.crossOrigin = 'anonymous';
        img.src = imageUrl + (imageUrl.includes('?') ? '&' : '?') + '_lp=' + Date.now();
        st.cache.set(imageUrl, img);
        img.onload = () => draw(frame);
        const meta = $('lp-meta'); if (meta) meta.textContent = 'Loading preview…';
        return;
        }
        if (!img.complete) return;

        const k = fit(img, imageWidth, imageHeight);
        st.ctx.clearRect(0,0,st.canvas.width,st.canvas.height);
        st.ctx.drawImage(img, 0, 0, st.canvas.width, st.canvas.height);

        st.ctx.lineWidth = 2; st.ctx.font = '12px ui-sans-serif'; st.ctx.textBaseline = 'top';
        boxes.forEach(b => {
            const sourceW = imageWidth || img.width;   
            const sourceH = imageHeight || img.height; 

            if (sourceW === 0 || sourceH === 0) return; 

            const norm = b.w <= 1 && b.h <= 1 && b.x <= 1 && b.y <= 1;
            const x = (norm ? b.x * sourceW  : b.x) * k;
            const y = (norm ? b.y * sourceH : b.y) * k;
            const w = (norm ? b.w * sourceW  : b.w) * k;
            const h = (norm ? b.h * sourceH : b.h) * k;
            st.ctx.fillStyle = 'rgba(34,197,94,0.15)'; st.ctx.strokeStyle = '#22c55e';
            st.ctx.fillRect(x,y,w,h); st.ctx.strokeRect(x,y,w,h);
            const tag = `${b.label ?? ''}${b.score!=null?' '+Math.round(b.score*100)+'%':''}`;
            if (tag.trim()) {
                const pad=4, th=16, tw = st.ctx.measureText(tag).width + pad*2;
                st.ctx.fillStyle = 'rgba(0,0,0,0.6)'; st.ctx.fillRect(x, Math.max(0,y-th), tw, th);
                st.ctx.fillStyle = '#fff'; st.ctx.fillText(tag, x+pad, Math.max(0,y-th)+2);
            }
        });
        const meta = $('lp-meta');
        if (meta) meta.textContent = `${ts ? new Date(ts).toLocaleTimeString() : ''} · ${st.buf.length} frame(s)`;
    }

    // Public API: push a preview frame
    window.pushLivePreview = function ({ 
        imageUrl, 
        boxes = [], 
        itemId, 
        ts = Date.now(), 
        imageWidth,
        imageHeight 
    }) {
        if (!imageUrl) return;
        // MUST STORE THESE IN THE BUFFER
        st.buf.push({ imageUrl, boxes, itemId, ts, imageWidth, imageHeight }); 
        if (st.buf.length > MAX_FRAMES) st.buf.shift();
        if (st.follow) st.idx = st.buf.length - 1;
    };
    document.addEventListener('DOMContentLoaded', () => {
        if (document.getElementById('lp-canvas')) init();
    });
})();


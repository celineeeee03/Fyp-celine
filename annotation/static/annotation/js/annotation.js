// -----Global Vars-----
const image = document.getElementById('image-to-annotate');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const MIN_SCALE = 0.25, MAX_SCALE = 6, SCALE_STEP = 1.25;
const handleSize = 8;
const padding = 5;
const minFontSize = 10;
const maxFontSize = 20;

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
let view = { scale: 1, panX: 0, panY: 0 };
// Note: Hover is only for visual purpose; click-to-select (selectedShapeIndex) replaces hover-like-selection (highlightedIndex) 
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

            historyState = [];
            historyIndex = -1;

            saveHistoryState();
            drawAll();
            updateShapeList();
            renderCountsCurrent();

            if (document.querySelector('#c-all.counts-pane.active')) {
                requestIdleCallback ? requestIdleCallback(renderCountsAll) : setTimeout(renderCountsAll, 0);
            }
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

// // Add a visible “Delete” button to the annotation coordinates list
// const delShapeBtn = document.getElementById('delete-shape');
// if (delShapeBtn) delShapeBtn.addEventListener('click', async () => {
//     if (selectedShapeIndex === -1) return;
//     shapes.splice(selectedShapeIndex, 1);
//     selectedShapeIndex = -1;
//     isResizing = false;
//     isMoving = false;
//     resizeHandle = '';
//     drawAll();
//     updateShapeList();
//     saveHistoryState();
//     await ensureSaved();
// });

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

        // delete this specific row's shape
        shapes.splice(index, 1);
        if (selectedShapeIndex === index) selectedShapeIndex = -1;
        else if (selectedShapeIndex > index) selectedShapeIndex -= 1;

        drawAll();
        updateShapeList();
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

    if (!confirm(`This will auto-annotate all ${ids.length} images and replace existing annotation in your session. Continue?`)) {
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

            await saveAnnotations(imageId, annotationsToSave, { replace: true, overwrite: true });

            if (String(imageId) === String(window.imageId)) {
                shapes = [];
                shapes = shapes.concat(annotationsToSave.map(box => ({
                    x: box.x, y: box.y, w: box.width, h: box.height,
                    label: box.label, color: box.color, source: box.source
                })));
                drawAll();
                updateShapeList();
                updateShapeList();
                renderCountsCurrent();
                await ensureSaved();

                // If user is looking at the ALL tab, keep totals fresh
                if (document.querySelector('#c-all.counts-pane.active')) {
                    requestAnimationFrame(renderCountsAll);
                }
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

    if (!localStorage.getItem('imageSet')) {
        localStorage.setItem('imageSet', JSON.stringify([window.imageId]));
    }
    try { updateCounter(await fetchIndex(window.imageId)); } catch {}

    if (location.pathname !== '/annotate/') {
    history.replaceState({ imageId: window.imageId }, '', '/annotate/');
    }

    window.imageSet = (JSON.parse(localStorage.getItem('imageSet') || '[]')).map(String);
    // window.currentIndex = Math.max(0, window.imageSet.indexOf(String(window.imageId)));
    window.currentIndex = window.imageSet.findIndex(v => v === String(window.imageId));
    if (typeof renderDock === 'function') renderDock();
    if (typeof updateDockActive === 'function') updateDockActive();

    // First render of the dock and highlight the active tile
    if (typeof renderDock === 'function') 
        renderDock();
    if (typeof updateDockActive === 'function') 
        updateDockActive();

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

    // keyboard support for cursor, undo and redo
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
            window.updateDockActive();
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

// ----- Auto Annotate images one by one-----
document.getElementById('auto-annotate-btn').addEventListener('click', async () => {
    if (!window.imageId) {
        alert("No image ID found. Please upload an image first.");
        return;
    }

    // Confirm overwrite for the current image
    const ok = window.confirm(
        "This will DELETE all existing annotations on this image and replace them with auto-generated boxes. Continue?"
    );
    if (!ok) return;

    const loader = document.getElementById('loader-overlay');

    try {
        loader.style.display = 'flex';

        
        const newAnnotations = await autoAnnotate(window.imageId);

        const payload = toPayload(newAnnotations.map(box => ({
        x: box.x, y: box.y,
        width: box.width, height: box.height,
        label: box.label,
        color: box.color,
        source: "auto",
        })));

        
        await saveAnnotations(window.imageId, payload, { replace: true, overwrite: true });

        
        shapes = []; // clear existing
        shapes = shapes.concat(payload.map(b => ({
        x: b.x, y: b.y, w: b.width, h: b.height,
        label: b.label,
        color: b.color,       
        source: b.source
        })));

        drawAll();
        updateShapeList();
        saveHistoryState?.();
        renderCountsCurrent();
        if (document.querySelector('#c-all.counts-pane.active')) {
        requestAnimationFrame(renderCountsAll);
        }


    } catch (err) {
        console.error("Auto annotation error:", err);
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

// -----Save annotations to backend----
async function saveAnnotations(imageId, annotations, opts = {}) {
  const {
    replace   = false,   // when true: backend should delete existing boxes for this image_id, then save exactly these
    overwrite = true,    // useful if your backend enforces locks/ownership; keep if you already support it
    extra     = null,    // place for future fields (e.g., model name, confidence thresholds)
  } = opts;

  const payload = {
    image_id: imageId,
    annotations: Array.isArray(annotations) ? annotations : [],
    replace: replace ? true : false,
    overwrite: overwrite ? true : false,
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

  // Optional: consume JSON response for counts/ids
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
    if (typeof window.renderDock === 'function') window.renderDock();
    if (typeof window.updateDockActive === 'function') window.updateDockActive();
    return true;
}

window.deleteImageFromSession = deleteImageFromSession;

// -----Bottom Dock controller-----
(() => {
    const dock = document.getElementById('dock');
    if (!dock) return;

    const rail = document.getElementById('thumb-rail');
    const toggleBtn = document.getElementById('dock-toggle');
    const countEl = document.getElementById('dock-count');

    // ---- load persisted height/collapse ----
    const h = +localStorage.getItem('dock.h');
    if (h && h >= 20 && h <= 100) dock.style.setProperty('--dock-h', `${h}px`);
    const collapsed = localStorage.getItem('dock.collapsed') === '1';
    dock.dataset.collapsed = String(collapsed);
    toggleBtn.setAttribute('aria-expanded', (!collapsed).toString());

    // ---- collapse/expand ----
    toggleBtn.addEventListener('click', () => {
        const newState = dock.dataset.collapsed !== 'true' ? 'true' : 'false';
        dock.dataset.collapsed = newState;
        localStorage.setItem('dock.collapsed', newState === 'true' ? '1' : '0');
        toggleBtn.setAttribute('aria-expanded', (newState !== 'true').toString());
    });

    // ---- Jump to an image by index in the current batch ----
    window.gotoIndex = async function gotoIndex(idx) {
    const ids = getBatchIds();
    if (!ids.length) return;

    const clamped = Math.max(0, Math.min(idx, ids.length - 1));
    const targetId = ids[clamped];

    // Update global index first so dock can highlight optimistically
    window.currentIndex = clamped;

    // handles saving + loading
    const meta = await fetchIndex(targetId);  // {index, total}
    await gotoImage(targetId, meta);

    // Keep the dock in sync
    if (typeof window.updateDockActive === 'function') window.updateDockActive();
    };

    // ---- thumbnail helpers ----
    const THUMB_URL = (id) => `/thumb/${id}/`;  
    const SELECT = (idx) => typeof gotoIndex === 'function' ? gotoIndex(idx) : null;

    function PREVIEW_IMAGE(id) {
        // lightweight modal preview using the same thumb route (or a /media URL)
        const overlay = document.createElement('div');
        overlay.style.cssText =
        'position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:1000;display:grid;place-items:center;padding:24px;';
        const img = document.createElement('img');
        img.src = THUMB_URL(id);
        img.alt = 'Preview';
        img.style.cssText = 'max-width:90vw;max-height:85vh;border-radius:10px;box-shadow:0 12px 48px rgba(0,0,0,.6)';
        overlay.append(img);
        overlay.addEventListener('click', () => overlay.remove());
        document.body.append(overlay);
    }

    // ---- virtualization: lazy load with IntersectionObserver ----
    const io = new IntersectionObserver((entries) => {
        entries.forEach((en) => {
        if (en.isIntersecting) {
            const t = en.target;
            const id = t.getAttribute('data-id');
            const img = t.querySelector('img');
            if (!img.getAttribute('src')) img.src = THUMB_URL(id);
            io.unobserve(t);
        }
        });
    }, { root: rail, rootMargin: '200px', threshold: 0.01 });

    // ---- render the rail ----
    window.renderDock = function renderDock() {
        if (!Array.isArray(window.imageSet)) return;
        const images = window.imageSet;
        countEl.textContent = images.length;
        

        rail.innerHTML = '';
        images.forEach((id, idx) => {
        const li = document.createElement('button');
        li.type = 'button';
        li.className = 'thumb';
        li.setAttribute('data-id', id);
        li.setAttribute('role', 'option');
        li.setAttribute('aria-label', `Image ${idx + 1}`);
        if (idx === window.currentIndex) li.dataset.active = 'true';

        li.innerHTML = `
            <img alt="">
            <div class="opts">
                <button class="opt prev"  type="button">Preview</button>
                <button class="opt sel"   type="button">Select</button>
                <button class="opt del"   type="button">Delete</button>
            </div>
        `;

        // clicks
        li.addEventListener('click', (e) => {
            // only bare click on the tile selects; option pills have their own handlers
            if (e.target.closest('.opt')) return;
            SELECT(idx);
        });
        li.querySelector('.opt.sel') .addEventListener('click', async (e) => { e.stopPropagation(); SELECT(idx); });
        li.querySelector('.opt.prev').addEventListener('click', async (e) => { e.stopPropagation(); await ensureSaved(); await loadImageAndAnnotations(); PREVIEW_IMAGE(id); });
        // ---- delete image ----
        li.querySelector('.opt.del').addEventListener('click', async (e) => {
            e.stopPropagation();
            await deleteImageFromSession(id); 
            // Re-sync the in-memory list used by the dock and refresh the rail
            window.imageSet = (JSON.parse(localStorage.getItem('imageSet') || '[]')).map(String);
            if (typeof renderDock === 'function') renderDock();
            if (typeof updateDockActive === 'function') updateDockActive();
            await ensureSaved();
        });

        rail.appendChild(li);
        io.observe(li);
        });
    };

    // wire paging behavior with smooth next/prev
    window.updateDockActive = function updateDockActive() {
        const kids = rail.children;
        for (let i = 0; i < kids.length; i++) {
        kids[i].toggleAttribute('data-active', i === window.currentIndex);
        kids[i].setAttribute('aria-selected', i === window.currentIndex ? 'true' : 'false');
        }
        // keep current centered
        const currentEl = rail.children[window.currentIndex];
        if (currentEl) currentEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    };

   (function initDockPaging(){
        const rail = document.getElementById('thumb-rail');
        if (!rail) return;

        const prevBtn = document.getElementById('dock-prev');
        const nextBtn = document.getElementById('dock-next');

        // How far to move per page (≈ visible width minus a little)
        const pageSize = () => Math.max(120, Math.floor(rail.clientWidth * 0.9));

        function page(direction){  // -1 = left, +1 = right
            rail.scrollBy({ left: direction * pageSize(), behavior: 'smooth' });
        }

        function updatePagerDisabled(){
            // Pad by 2px to avoid flicker at edges
            const maxLeft = rail.scrollWidth - rail.clientWidth;
            const left    = rail.scrollLeft;
            prevBtn.disabled = left <= 2;
            nextBtn.disabled = left >= maxLeft - 2;
        }

        // Clicks
        prevBtn.addEventListener('click', () => page(-1));
        nextBtn.addEventListener('click', () => page(+1));

        // Keyboard when the rail has focus
        rail.tabIndex = 0; 
        rail.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowLeft')  { e.preventDefault(); page(-1); }
            if (e.key === 'ArrowRight') { e.preventDefault(); page(+1); }
            if (e.key === 'Home')       { e.preventDefault(); rail.scrollTo({left: 0, behavior:'smooth'}); }
            if (e.key === 'End')        { e.preventDefault(); rail.scrollTo({left: rail.scrollWidth, behavior:'smooth'}); }
        });

        // Keep the disabled state correct
        rail.addEventListener('scroll', updatePagerDisabled, { passive:true });
        window.addEventListener('resize', () => {
            // Snap to nearest page after big resizes
            const newLeft = Math.round(rail.scrollLeft / pageSize()) * pageSize();
            rail.scrollTo({ left: newLeft });
            updatePagerDisabled();
        });

        // Initial state (after first render)
        // requestAnimationFrame(updatePagerDisabled);
        window._updateDockPager = () => updatePagerDisabled();
        requestAnimationFrame(() => window._updateDockPager?.());
    })();

    // keyboard: left/right to move highlight when thumb is focus 
    // thumb.addEventListener('keydown', (e) => {
    //     if (e.key === 'ArrowRight') { 
    //         e.preventDefault(); 
    //         SELECT(Math.min(window.currentIndex + 1, window.imageSet.length - 1)); 
    //     }
    //     if (e.key === 'ArrowLeft')  { 
    //         e.preventDefault(); 
    //         SELECT(Math.max(window.currentIndex - 1, 0)); 
    //     }
    // });

    if (Array.isArray(window.imageSet)) renderDock();
})();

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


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



let classColors = {
    'car': '#FF0000',        // red
    'bus': '#0000FF',        // blue
    'motorcycle': '#FFA500',  // orange
    'truck': '#00FF00'       // green
};

const imageId = window.imageId;
const colorPicker = document.getElementById('color-picker');
let currentColor = colorPicker ? colorPicker.value : '#FF0000';

if (colorPicker) {
    colorPicker.addEventListener('input', () => {
        currentColor = colorPicker.value;
    });
}

// Load image and annotations from backend
async function loadImageAndAnnotations() {
    try {
        const response = await fetch(`/get-annotations/${imageId}/`);
        if (!response.ok) throw new Error("Failed to fetch annotation data");

        const data = await response.json();

        // Load the image
        image.src = data.image_url;

        // Correctly set canvas size after the image is ready
        image.onload = () => {
            const container = document.getElementById('image-container');
            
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
                    x: box.x, y: box.y, w: box.width, h: box.height,
                    label: box.label, color: classColors[box.label] || '#000'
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



// Mouse Events for Manual Drawing
canvas.addEventListener('mousedown', (e) => {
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
    startX = (e.clientX - rect.left) * scaleX - canvasOffsetX;
    startY = (e.clientY - rect.top) * scaleY - canvasOffsetY;

    const selectedClass = document.getElementById('vehicle-class').value;
    shapes.push({
        x: startX, y: startY, w: 0, h: 0,
        label: selectedClass, color: classColors[selectedClass], source: "manual"
    });
});

// Update mousemove
canvas.addEventListener('mousemove', (e) => {
    // ...
    const canvasMouseX = (e.clientX - rect.left) * scaleX - canvasOffsetX;
    const canvasMouseY = (e.clientY - rect.top) * scaleY - canvasOffsetY;

    // Convert to original image coordinates
    const imageMouseX = canvasMouseX / imageScaleX;
    const imageMouseY = canvasMouseY / imageScaleY;
    
    const current = shapes[shapes.length - 1];
    current.w = imageMouseX - current.x;
    current.h = imageMouseY - current.y;

    drawAll();
});

canvas.addEventListener('mousemove', (e) => {
    // This listener is for highlighting, not drawing
    if (drawing) return;

    const rect = canvas.getBoundingClientRect();
    const canvasMouseX = e.clientX - rect.left;
    const canvasMouseY = e.clientY - rect.top;

    let foundIndex = -1;
    // Loop backwards to check boxes on top first
    for (let i = shapes.length - 1; i >= 0; i--) {
        const shape = shapes[i];
        const drawX = (shape.x * imageScaleX) + canvasOffsetX;
        const drawY = (shape.y * imageScaleY) + canvasOffsetY;
        const drawW = shape.w * imageScaleX;
        const drawH = shape.h * imageScaleY;

        // Check if the mouse is inside the current shape
        if (canvasMouseX >= drawX && canvasMouseX <= drawX + drawW &&
            canvasMouseY >= drawY && canvasMouseY <= drawY + drawH) {
            foundIndex = i;
            break; 
        }
    }

    if (highlightedIndex !== foundIndex) {
        highlightedIndex = foundIndex;
        drawAll(); // Redraw canvas to update box highlight
        
        // Find all dropdown items and update their highlight class
        document.querySelectorAll('#shapes .shape-item').forEach(item => {
            // Check if this item's index matches the one we should highlight
            if (parseInt(item.dataset.index) === highlightedIndex) {
                item.classList.add('highlighted');
            } else {
                item.classList.remove('highlighted');
            }
        });
    }
});


canvas.addEventListener('mouseup', () => {
    drawing = false;
    updateShapeList();
});

// Draw all boxes
function drawAll() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    shapes.forEach((shape, index) => {
        const drawX = (shape.x * imageScaleX) + canvasOffsetX;
        const drawY = (shape.y * imageScaleY) + canvasOffsetY;
        const drawW = shape.w * imageScaleX;
        const drawH = shape.h * imageScaleY;

        // Check if the current shape is the highlighted one
        if (index === highlightedIndex) {
            ctx.strokeStyle = '#FFFF00'; // Bright yellow for highlight
            ctx.lineWidth = 4;
        } else {
            ctx.strokeStyle = shape.color || '#000';
            ctx.lineWidth = 2;
        }

        ctx.strokeRect(drawX, drawY, drawW, drawH);

        // Always use the original color for the text fill
        ctx.fillStyle = shape.color; 
        ctx.font = "16px Arial";
        ctx.fillText(shape.label, drawX + 5, drawY - 5);
    });
}

// Update list below canvas (optional)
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

// Undo/Redo functionality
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

// Event listeners for buttons
document.addEventListener('DOMContentLoaded', () => {
    loadImageAndAnnotations(); 
    const undoBtn = document.getElementById('undo-btn');
    const redoBtn = document.getElementById('redo-btn');
    const resetBtn = document.getElementById('reset-btn');

    if (undoBtn) undoBtn.addEventListener('click', undo);
    if (redoBtn) redoBtn.addEventListener('click', redo);
    if (resetBtn) resetBtn.addEventListener('click', clear);

    // Color pickers per class (optional)
    document.querySelectorAll('.color-picker').forEach(picker => {
        picker.addEventListener('input', (e) => {
            const vehicleClass = e.target.getAttribute('data-class');
            classColors[vehicleClass] = e.target.value;
        });
    });

    
});

async function autoAnnotate(imageId) {
    // The new endpoint will take the image ID in the URL
    const response = await fetch(`/auto-annotate/${imageId}/`, {
        method: 'POST',
        headers: {
            "X-CSRFToken": getCookie("csrftoken")
        },
    });

    if (!response.ok) {
        const err = await response.text();
        throw new Error("Auto annotation failed: " + err);
    }

    const data = await response.json();
    return data.annotations;
}

document.getElementById('auto-annotate-btn').addEventListener('click', async () => {
    if (!window.imageId) {
        alert("No image ID found. Please upload an image first.");
        return;
    }

    const loader = document.getElementById('loader-overlay');
    const infoCol = document.querySelector('.info-col');

    try {
        loader.style.display = 'flex'; // Show the loader

        const annotations = await autoAnnotate(window.imageId);

        // Add new annotations to the existing ones
        shapes = shapes.concat(annotations.map(box => ({
            x: box.x,
            y: box.y,
            w: box.width,
            h: box.height,
            label: box.label,
            color: box.color,
            source: "auto"
        })));

        drawAll();
        updateShapeList();
        
        // Show the results column
        infoCol.style.visibility = 'visible';

    } catch (error) {
        console.error("Auto annotation error:", error);
        alert("Failed to auto annotate.");
    } finally {
        loader.style.display = 'none'; 
    }
});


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

// Save annotations to backend
async function saveAnnotations() {
    const annotations = getAllAnnotationsFromCanvas();
    const response = await fetch("/save-annotations/", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-CSRFToken": getCookie("csrftoken") // only needed if CSRF enabled
        },
        body: JSON.stringify({
            image_id: imageId,
            annotations: annotations
        })
    });

    if (!response.ok) {
        throw new Error(`Failed to save annotations: ${await response.text()}`);
    }
}

// Export annotations after saving
async function exportAnnotations(format) {
    try {
        await saveAnnotations();
        window.location.href = `/export/${format}/${imageId}/`;
    } catch (err) {
        alert("Export failed: " + err.message);
        console.error(err);
    }
}

// Helper to get CSRF token (needed if CSRF is active)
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


// trigger exportation
document.addEventListener("DOMContentLoaded", function () {
    const imageId = document.body.dataset.imageId;

    document.getElementById("export-yolo").addEventListener("click", function (e) {
        e.preventDefault();
        exportAnnotations("yolo");
    });

    document.getElementById("export-coco").addEventListener("click", function (e) {
        e.preventDefault();
        exportAnnotations("coco");
    });
});


const image = document.getElementById('image-to-annotate');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');

let startX = 0;
let startY = 0;
let drawing = false;
let shapes = [];
let undoStack = [];

let classColors = {
    Car: '#FF0000',
    Bus: '#00FF00',
    Motorcycle: '#0000FF'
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

        image.onload = () => {
            canvas.width = image.clientWidth;
            canvas.height = image.clientHeight;
            canvas.style.width = image.clientWidth + "px";
            canvas.style.height = image.clientHeight + "px";

            // Safely load annotations if they exist
            if (Array.isArray(data.annotations)) {
                shapes = data.annotations.map(box => ({
                    x: box.x,
                    y: box.y,
                    w: box.width,
                    h: box.height,
                    label: box.label,
                    color: classColors[box.label] || '#000'
                }));
            } else {
                shapes = [];
                console.log("No annotation data found, skipping load.");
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

    startX = (e.clientX - rect.left) * scaleX;
    startY = (e.clientY - rect.top) * scaleY;

    const selectedClass = document.getElementById('vehicle-class').value;
    shapes.push({
        x: startX,
        y: startY,
        w: 0,
        h: 0,
        label: selectedClass,
        color: classColors[selectedClass],
        source: "manual" // mark as manual annotation
    });
});

canvas.addEventListener('mousemove', (e) => {
    if (!drawing) return;

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;

    const current = shapes[shapes.length - 1];
    current.w = (e.clientX - rect.left) * scaleX - current.x;
    current.h = (e.clientY - rect.top) * scaleY - current.y;

    drawAll();
});

canvas.addEventListener('mouseup', () => {
    drawing = false;
    updateShapeList();
});

// Draw all boxes
function drawAll() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const shape of shapes) {
        ctx.strokeStyle = shape.color || '#000';
        ctx.lineWidth = 2;
        ctx.strokeRect(shape.x, shape.y, shape.w, shape.h);

        ctx.fillStyle = shape.color;
        ctx.font = "16px Arial";
        ctx.fillText(shape.label, shape.x + 5, shape.y - 5);
    }
}

// Update list below canvas (optional)
function updateShapeList() {
    const list = document.getElementById('shapes');
    if (!list) return;

    list.innerHTML = '';
    shapes.forEach((shape, index) => {
        const li = document.createElement('li');
        li.textContent = `Box ${index + 1}: (${shape.x.toFixed(1)}, ${shape.y.toFixed(1)}, ${shape.w.toFixed(1)}, ${shape.h.toFixed(1)}) - ${shape.label}`;
        list.appendChild(li);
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

async function autoAnnotate(imageFile) {
    const formData = new FormData();
    formData.append('image', imageFile);

    const response = await fetch('/auto-annotate/', {
  method: 'POST',
  body: formData,
});

    if (!response.ok) {
        const err = await response.text();
        throw new Error("Auto annotation failed: " + err);
    }

    const data = await response.json();
    return data.annotations;  // Must return [{label, x, y, width, height}]
}

document.getElementById('auto-annotate-btn').addEventListener('click', async () => {
    const fileInput = document.getElementById('image-upload');
    
    if (!fileInput.files || fileInput.files.length === 0) {
        alert("Please select an image first.");
        fileInput.click();  // trigger file chooser
        return;
    }

    const file = fileInput.files[0];

    try {
        const annotations = await autoAnnotate(file);

        // Add to current shapes
        shapes = shapes.concat(annotations.map(box => ({
        x: box.x,
        y: box.y,
        w: box.width,
        h: box.height,
        label: box.label,
        color: box.color,
        source: "auto" // from auto annotation
    })));


        drawAll();
        updateShapeList();
    } catch (error) {
        console.error("Auto annotation error:", error);
        alert("Failed to auto annotate.");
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


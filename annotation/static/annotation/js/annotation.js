const image = document.getElementById('image-to-annotate');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');


let startX = 0;
let startY = 0;
let drawing = false;
let shapes = [];
let undoStack = [];

// Define colors for each class
let classColors = {
    Car: '#FF0000',
    Bus: '#00FF00',
    Motorcycle: '#0000FF'
};

// Set canvas size and position when image loads
image.onload = () => {

    canvas.width = image.clientWidth;
    canvas.height = image.clientHeight;

    canvas.style.width = image.clientWidth + "px";
    canvas.style.height = image.clientHeight + "px";
};

// Track current selected class color (if you have a general color picker)
const colorPicker = document.getElementById('color-picker');
let currentColor = colorPicker ? colorPicker.value : '#FF0000';

if (colorPicker) {
    colorPicker.addEventListener('input', () => {
        currentColor = colorPicker.value;
    });
}

// Mouse events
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
        color: classColors[selectedClass]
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

function updateShapeList() {
    const list = document.getElementById('shapes');
    list.innerHTML = '';
    shapes.forEach((shape, index) => {
        const li = document.createElement('li');
        li.textContent = `Box ${index + 1}: (${shape.x.toFixed(1)}, ${shape.y.toFixed(1)}, ${shape.w.toFixed(1)}, ${shape.h.toFixed(1)})`;
        list.appendChild(li);
    });
}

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

// Setup button listeners
document.addEventListener('DOMContentLoaded', () => {
    const undoBtn = document.getElementById('undo-btn');
    const redoBtn = document.getElementById('redo-btn');

    if (undoBtn) undoBtn.addEventListener('click', undo);
    if (redoBtn) redoBtn.addEventListener('click', redo);

    // Color pickers for each class (if multiple)
    document.querySelectorAll('.color-picker').forEach(picker => {
        picker.addEventListener('input', (e) => {
            const vehicleClass = e.target.getAttribute('data-class');
            classColors[vehicleClass] = e.target.value;
        });
    });
});

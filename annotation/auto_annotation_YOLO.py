# YOLO object detection
import cv2
import numpy as np
import time
import torch
from matplotlib import pyplot as plt



def auto2(img):
    model = torch.hub.load('ultralytics/yolov5', 'yolov5s', pretrained=True)

    # Load image or video
    # img  # can be a path, URL, numpy array, or PIL image

    # Inference
    results = model(img)

    # Show results
    results.print()
    results.show()  # Opens image with detections
    results.save()  # Saves image with detections

    # Get results as pandas dataframe
    df = results.pandas().xyxy[0]

    # Filter for vehicles (based on COCO class names)
    vehicle_classes = ['car', 'motorcycle', 'bus', 'truck']
    vehicles = df[df['name'].isin(vehicle_classes)]

    print("Detected Vehicles:")
    print(vehicles)

    return results.xyxy[0].tolist()  # Returns bounding boxes in [x1, y1, x2, y2, confidence, class] format
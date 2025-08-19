from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from rest_framework.decorators import api_view
from .models import Annotation, UploadedImage
from .serializers import*
from django.shortcuts import get_object_or_404
from django.shortcuts import render
from rest_framework.permissions import AllowAny
from rest_framework.parsers import MultiPartParser
from ultralytics import YOLO
import os
import tempfile
from django.http import HttpResponse, JsonResponse
import json
import zipfile
import io

CLASSES = ["car", "bus", "motorcycle", "truck"]
CLASS_TO_ID = {name: i for i, name in enumerate(CLASSES)}

def get_cls_id_from_annotation(ann):
    """
    Returns a YOLO class id (0..3) from annotation.
    """
    
    label = (getattr(ann, "label", "") or "").strip().lower()
    if label in CLASS_TO_ID:
        return CLASS_TO_ID[label]

    
    if hasattr(ann, "class_id") and ann.class_id in range(len(CLASSES)):
        return int(ann.class_id)

    
    return 0

def parse_id_batch(request):
    ids_param = request.GET.get("ids", "").strip()
    if not ids_param:
        return None
    try:
        ids = [int(s) for s in ids_param.split(",") if s.strip().isdigit()]
        return ids or None
    except ValueError:
        return None
    
class UploadImageView(APIView):
    def post(self, request, *args, **kwargs):
        serializer = UploadedImageSerializer(data=request.data)
        if serializer.is_valid():
            uploaded_image = serializer.save()
            return Response({'status': 'success', 'image_id': uploaded_image.id}, status=status.HTTP_201_CREATED)
        return Response({'status': 'error', 'message': serializer.errors}, status=status.HTTP_400_BAD_REQUEST)
    
class ImageIndexAPIView(APIView):
    permission_classes = [AllowAny]
    def get(self, request, image_id):
        ids = parse_id_batch(request)
        if ids is None:
            ids = list(UploadedImage.objects.order_by("id").values_list("id", flat=True))
        total = len(ids)
        if total == 0:
            return Response({"error": "no images"}, status=404)
        try:
            index = ids.index(int(image_id)) + 1
        except ValueError:
            return Response({"error": "image not found in set"}, status=404)
        return Response({"image_id": int(image_id), "index": index, "total": total})

    
class ImageNavAPIView(APIView):
    permission_classes = [AllowAny]
    def get(self, request, image_id, direction):
        ids = parse_id_batch(request)
        if ids is None:
            ids = list(UploadedImage.objects.order_by("id").values_list("id", flat=True))
        total = len(ids)
        if total == 0:
            return Response({"error": "no images"}, status=404)
        try:
            i = ids.index(int(image_id))
        except ValueError:
            return Response({"error": "image not found in set"}, status=404)

        if direction == "next":
            i = (i + 1) % total
        elif direction == "prev":
            i = (i - 1) % total
        else:
            return Response({"error": "bad direction"}, status=400)

        new_id = int(ids[i])
        return Response({"image_id": new_id, "index": i + 1, "total": total})


class SaveAnnotationAPIView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        try:
            data = request.data
            image_id = data.get('image_id')
            annotations = data.get('annotations', [])

            if not image_id or not isinstance(annotations, list):
                return Response({'status': 'error', 'message': 'Invalid data format'}, status=status.HTTP_400_BAD_REQUEST)

            # Get the image object
            image = get_object_or_404(UploadedImage, id=image_id)

            # Wipe existing, then bulk create the new set
            Annotation.objects.filter(image=image).delete()

            new_rows = []
            for a in annotations:
                for key in ['x','y','width','height','label','source']:
                    if key not in a:
                        return Response({'status':'error','message':f'Missing key: {key}'}, status=400)
                new_rows.append(Annotation(
                    image=image,
                    x=a['x'], y=a['y'],
                    width=a['width'], height=a['height'],
                    label=a['label'], source=a['source'],
                ))
            if new_rows:
                Annotation.objects.bulk_create(new_rows)

            return Response({'status': 'success', 'count': len(new_rows)})
        except Exception as e:
            return Response({'status': 'error', 'message': str(e)}, status=500)
        
class GetAnnotationsAPIView(APIView):
    def get(self, request, image_id):
        try:
            image = UploadedImage.objects.get(id=image_id)
            annotations = Annotation.objects.filter(image=image)

            data = {
                "image_url": image.image.url,
                # Add these two new lines
                "original_width": image.image.width,
                "original_height": image.image.height,
                "annotations": [
                    {
                        "x": ann.x,
                        "y": ann.y,
                        "width": ann.width,
                        "height": ann.height,
                        "label": ann.label,
                    }
                    for ann in annotations
                ]
            }
            return Response(data, status=status.HTTP_200_OK)
        except UploadedImage.DoesNotExist:
            return Response({"error": "Image not found"}, status=status.HTTP_404_NOT_FOUND)

class AutoAnnotateAPIView(APIView):
    parser_classes = [MultiPartParser]

    def post(self, request, image_id=None, *args, **kwargs):
        # The image_id from the URL takes precedence
        if image_id:
            uploaded_image = get_object_or_404(UploadedImage, id=image_id)
        
        # Fallback for handling a direct file upload without an ID
        else:
            image_file = request.FILES.get('image')
            if not image_file:
                return Response({"error": "No image file provided."}, status=status.HTTP_400_BAD_REQUEST)
            uploaded_image = UploadedImage.objects.create(image=image_file)

        # --- The rest of the logic remains the same ---

        # Run YOLO detection
        # Use the image content directly from the model instance to avoid re-reading
        image_content = uploaded_image.image.read()
        
        with tempfile.NamedTemporaryFile(delete=False, suffix='.jpg') as tmp:
            tmp.write(image_content)
            tmp_path = tmp.name

        model = YOLO("yolov8m.pt")
        results = model.predict(
            source=tmp_path,
            conf=0.5,
            iou=0.4
        )
        os.remove(tmp_path)

        color_map = {
            'car': '#FF0000',
            'truck': '#00FF00',
            'bus': '#0000FF',
            'motorcycle': '#FFA500',
        }

        annotations = []
        for result in results:
            for box in result.boxes:
                cls_id = int(box.cls)
                label = result.names[cls_id].lower()
                if label in color_map:
                    x1, y1, x2, y2 = box.xyxy[0].tolist()
                    
                    # Create the annotation record in the database
                    Annotation.objects.create(
                        image=uploaded_image,
                        x=x1,
                        y=y1,
                        width=x2 - x1,
                        height=y2 - y1,
                        label=label,
                        source="auto"
                    )
                    
                    # Prepare the annotation data to be sent back to the frontend
                    annotations.append({
                        "label": label,
                        "x": x1,
                        "y": y1,
                        "width": x2 - x1,
                        "height": y2 - y1,
                        "color": color_map[label]
                    })

        return Response({
            "status": "success",
            "image_id": uploaded_image.id,
            "annotations": annotations
        })



class ExportYOLOAPIView(APIView):
    def get(self, request, image_id):
        try:
            image = UploadedImage.objects.get(id=image_id)
            annotations = image.annotations.all()
            img_w, img_h = image.image.width, image.image.height

            def clamp(v): 
                return max(0.0, min(1.0, float(v)))

            lines = []
            for ann in annotations:
                cls_id = get_cls_id_from_annotation(ann)

                x_center = (ann.x + ann.width / 2) / img_w
                y_center = (ann.y + ann.height / 2) / img_h
                w_norm   = ann.width / img_w
                h_norm   = ann.height / img_h

                x_center = clamp(x_center)
                y_center = clamp(y_center)
                w_norm   = clamp(w_norm)
                h_norm   = clamp(h_norm)

                # format to fixed decimals (YOLO readers are fine with floats)
                lines.append(f"{cls_id} "
                             f"{x_center:.6f} {y_center:.6f} {w_norm:.6f} {h_norm:.6f}")

            content = "\n".join(lines) + ("\n" if lines else "")
            response = HttpResponse(content, content_type="text/plain")
            response["Content-Disposition"] = f'attachment; filename="{image.id}.txt"'
            return response

        except UploadedImage.DoesNotExist:
            return Response({"error": "Image not found"}, status=404)


class ExportCOCOAPIView(APIView):
    def get(self, request, image_id):
        try:
            image = UploadedImage.objects.get(id=image_id)
            annotations = image.annotations.all()

            # COCO categories — commonly 1..N (not 0..N-1)
            categories = [{"id": i + 1, "name": name} for i, name in enumerate(CLASSES)]

            coco = {
                "images": [{
                    "id": int(image.id),
                    "file_name": image.image.name,     
                    "width": image.image.width,
                    "height": image.image.height,
                }],
                "annotations": [],
                "categories": categories,
            }

            ann_id = 1
            for ann in annotations:
                cls_id = get_cls_id_from_annotation(ann)   # 0..3
                category_id = cls_id + 1                   # COCO ids starts from 1 

                coco["annotations"].append({
                    "id": ann_id,
                    "image_id": int(image.id),
                    "category_id": category_id,
                    "bbox": [float(ann.x), float(ann.y), float(ann.width), float(ann.height)],  # [x,y,w,h] in pixels
                    "area": float(ann.width * ann.height),
                    "iscrowd": 0,
                    "segmentation": [],  # optional; empty for boxes-only datasets
                })
                ann_id += 1

            response = HttpResponse(json.dumps(coco, indent=2), content_type="application/json")
            response["Content-Disposition"] = f'attachment; filename="{image.id}.json"'
            return response

        except UploadedImage.DoesNotExist:
            return Response({"error": "Image not found"}, status=404)









#home page view
def home(request):
    return render(request, 'annotation/home.html')


#upload page view
# views.py
def upload_page(request):
    return render(request, 'annotation/upload.html')


def annotate_image(request, image_id):
    return render(request, 'annotation/annotate.html', {'image_id': image_id})
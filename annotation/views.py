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
            img_width = image.image.width
            img_height = image.image.height

            lines = []
            for ann in annotations:
                cls_id = 0  # You can map this dynamically
                x_center = (ann.x + ann.width / 2) / img_width
                y_center = (ann.y + ann.height / 2) / img_height
                w_norm = ann.width / img_width
                h_norm = ann.height / img_height
                lines.append(f"{cls_id} {x_center} {y_center} {w_norm} {h_norm}")

            response = HttpResponse("\n".join(lines), content_type="text/plain")
            response['Content-Disposition'] = f'attachment; filename={image.id}.txt'
            return response

        except UploadedImage.DoesNotExist:
            return Response({"error": "Image not found"}, status=404)


class ExportCOCOAPIView(APIView):
    def get(self, request, image_id):
        try:
            image = UploadedImage.objects.get(id=image_id)
            annotations = image.annotations.all()

            coco_data = {
                "images": [
                    {
                        "id": image.id,
                        "file_name": image.image.name,
                        "width": image.image.width,
                        "height": image.image.height
                    }
                ],
                "annotations": [],
                "categories": [{"id": 1, "name": "vehicle"}]
            }

            for idx, ann in enumerate(annotations, start=1):
                coco_data["annotations"].append({
                    "id": idx,
                    "image_id": image.id,
                    "category_id": 1,
                    "bbox": [ann.x, ann.y, ann.width, ann.height],
                    "area": ann.width * ann.height,
                    "iscrowd": 0
                })

            response = HttpResponse(
                json.dumps(coco_data, indent=4),
                content_type="application/json"
            )
            response['Content-Disposition'] = f'attachment; filename={image.id}.json'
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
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


class UploadImageView(APIView):
    def post(self, request, *args, **kwargs):
        serializer = UploadedImageSerializer(data=request.data)
        if serializer.is_valid():
            uploaded_image = serializer.save()
            return Response({'status': 'success', 'image_id': uploaded_image.id}, status=status.HTTP_201_CREATED)
        return Response({'status': 'error', 'message': serializer.errors}, status=status.HTTP_400_BAD_REQUEST)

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

            # Process each annotation
            for anno in annotations:
                required_fields = ['x', 'y', 'width', 'height', 'label', 'source']
                for field in required_fields:
                    if field not in anno:
                        return Response(
                            {'status': 'error', 'message': f"Missing key: {field}"},
                            status=status.HTTP_400_BAD_REQUEST
                        )

                # Create annotation entry
                Annotation.objects.create(
                    image=image,
                    x=anno['x'],
                    y=anno['y'],
                    width=anno['width'],
                    height=anno['height'],
                    label=anno['label'],
                    source=anno['source']  # manual or auto
                )

            return Response({'status': 'success', 'message': 'Annotations saved'})

        except Exception as e:
            return Response(
                {'status': 'error', 'message': str(e)},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

class GetAnnotationsAPIView(APIView):
    def get(self, request, image_id):
        try:
            image = UploadedImage.objects.get(id=image_id)
            annotations = Annotation.objects.filter(image=image)

            data = {
                "image_url": image.image.url,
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

    def post(self, request, *args, **kwargs):
        image_file = request.FILES.get('image')
        image_id = request.data.get('image_id')  # Optional, for already uploaded images

        # Validate that at least one source of image is provided
        if not image_file and not image_id:
            return Response({"error": "No image or image_id provided."}, status=status.HTTP_400_BAD_REQUEST)

        # Handle new uploads
        if image_file:
            # Create a new UploadedImage record
            uploaded_image = UploadedImage.objects.create(image=image_file)
        # handles existing image is referenced by ID
        else:
            # Retrieve the UploadedImage instance from DB by ID
            uploaded_image = get_object_or_404(UploadedImage, id=image_id)

        # Run YOLO detection
        with tempfile.NamedTemporaryFile(delete=False, suffix='.jpg') as tmp:
            tmp.write(uploaded_image.image.read())
            tmp_path = tmp.name

        model = YOLO("yolov8m.pt")
        results = model.predict(
            source=tmp_path,
            conf=0.5,   # higher confidence → fewer low-quality boxes
            iou=0.4     # lower IoU → stricter duplicate removal
        )
        os.remove(tmp_path)

        color_map = {
            'car': '#FF0000',        # red
            'truck': '#00FF00',      # green
            'bus': '#0000FF',        # blue
            'motorcycle': '#FFA500',  # orange
        }

        annotations = []
        for result in results:
            for box in result.boxes:
                cls_id = int(box.cls)
                label = result.names[cls_id].lower()
                if label in color_map:
                    x1, y1, x2, y2 = box.xyxy[0].tolist()
                    annotation = Annotation.objects.create(
                        image=uploaded_image,
                        x=x1,
                        y=y1,
                        width=x2 - x1,
                        height=y2 - y1,
                        label=label,
                        source="auto"  # Track this as auto-generated
                    )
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


            if not image_id:
                return Response({'status': 'error', 'message': 'Image ID is required'}, status=status.HTTP_400_BAD_REQUEST)

            # check if the image exist 
            try:
                image = UploadedImage.objects.get(id=image_id)
            except UploadedImage.DoesNotExist:
                return Response({'status': 'error', 'message': f"Image with id {image_id} does not exist."}, status=status.HTTP_404_NOT_FOUND)

            # Load and process the image, then save it
            annotations = auto2(image.image.path)
            
            if not annotations:
                return Response({'status': 'error', 'message': 'No annotations found'}, status=status.HTTP_404_NOT_FOUND)
            
            return Response({'status': 'success', 'annotations': annotations}, status=status.HTTP_200_OK)
        except Exception as e:
            return Response({'status': 'error', 'message': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


#home page view
def home(request):
    return render(request, 'annotation/home.html')


#upload page view
# views.py
def upload_page(request):
    return render(request, 'annotation/upload.html')


def annotate_image(request, image_id):
    return render(request, 'annotation/annotate.html', {'image_id': image_id})
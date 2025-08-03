from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from rest_framework.decorators import api_view
from .models import Annotation, UploadedImage
from .serializers import*
from django.shortcuts import get_object_or_404
from django.shortcuts import render
from rest_framework.permissions import AllowAny

from .auto_annotation_YOLO import auto2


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


            # check if the image exist 
            try:
                image = UploadedImage.objects.get(id=image_id)
            except UploadedImage.DoesNotExist:
                return Response({'status': 'error', 'message': f"Image with id {image_id} does not exist."}, status=status.HTTP_404_NOT_FOUND)

            for anno in annotations:
                required_fields = ['x', 'y', 'width', 'height', 'label']
                for field in required_fields:
                    if field not in anno:
                        return Response({'status': 'error', 'message': f"Missing key: {field}"}, status=status.HTTP_400_BAD_REQUEST)

                Annotation.objects.create(
                    image=image,  
                    x=anno['x'],
                    y=anno['y'],
                    width=anno['width'],
                    height=anno['height'],
                    label=anno['label']
                )

            return Response({'status': 'success', 'message': 'Annotations saved'})
        except Exception as e:
            return Response({'status': 'error', 'message': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)   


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


class AutoAnnotationAPIView(APIView):
    def post(self, request):
        try:
            data = request.data
            image_id = data.get('image_id')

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
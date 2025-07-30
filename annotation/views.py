from django.shortcuts import render, get_object_or_404, redirect
from django.conf import settings
from django.core.files.storage import default_storage
from django.http import JsonResponse, HttpResponse
from .models import Annotation, UploadedImage
import json
from django.views.decorators.csrf import csrf_exempt
from .forms import ImageForm
from PIL import Image



@csrf_exempt
def upload_image(request):
    if request.method == 'POST' and request.FILES.get('image'):
        image = request.FILES['image']
        uploaded_image = UploadedImage.objects.create(image=image)
        return JsonResponse({'status': 'success', 'image_id': uploaded_image.id})
    return JsonResponse({'status': 'error', 'message': 'No image provided'}, status=400)



@csrf_exempt
def save_annotation(request):
    if request.method == 'POST':
        try:
            data = json.loads(request.body)
            image_id = data['image_id']
            annotations = data['annotations']

            for anno in annotations:
                required_fields = ['x', 'y', 'width', 'height', 'label']
                for field in required_fields:
                    if field not in anno:
                        raise KeyError(field)

                # Save annotation
                Annotation.objects.create(
                    image_id=image_id,
                    x=anno['x'],
                    y=anno['y'],
                    width=anno['width'],
                    height=anno['height'],
                    label=anno['label']
                )

            return JsonResponse({'status': 'success', 'message': 'Annotations saved'})
        except KeyError as e:
            return JsonResponse({'status': 'error', 'message': f"Missing key: {str(e)}"}, status=400)
        except Exception as e:
            return JsonResponse({'status': 'error', 'message': str(e)}, status=500)



@csrf_exempt
def get_annotations(request, image_id):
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
        return JsonResponse(data)
    except UploadedImage.DoesNotExist:
        return JsonResponse({"error": "Image not found"}, status=404)




    image_id_map = {}
    for idx, img in enumerate(images):
        coco["images"].append({
            "id": img.id,
            "file_name": img.image.name,
            "width": img.width,
            "height": img.height,
        })
        image_id_map[img.id] = idx + 1  # Ensure unique image ids

    annotation_id = 1
    category_map = {"car": 1, "bus": 2, "motorcycle": 3}

    for ann in annotations:
        coco["annotations"].append({
            "id": annotation_id,
            "image_id": ann.image.id,
            "category_id": category_map.get(ann.label, 1),
            "bbox": [ann.x, ann.y, ann.width, ann.height],
            "area": ann.width * ann.height,
            "iscrowd": 0
        })
        annotation_id += 1

    response = HttpResponse(json.dumps(coco, indent=4), content_type="application/json")
    response['Content-Disposition'] = 'attachment; filename=annotations_coco.json'
    return response









#home page view
def home(request):
    return render(request, 'annotation/home.html')


#upload page view
# views.py
def upload_page(request):
    return render(request, 'annotation/upload.html')


def annotate_image(request, image_id):
    return render(request, 'annotation/annotate.html', {'image_id': image_id})
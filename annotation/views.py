from django.shortcuts import render, get_object_or_404, redirect

from .forms import ImageForm

from django.http import JsonResponse
from .models import Annotation, UploadedImage
import json

from django.views.decorators.csrf import csrf_exempt
@csrf_exempt  # Or use @csrf_protect with proper token handling
def save_annotations(request):
    if request.method == 'POST':
        data = json.loads(request.body)
        image_id = data.get('image_id')
        image = UploadedImage.objects.get(id=image_id)
        boxes = data.get('boxes', [])
        for box in boxes:
            Annotation.objects.create(
                image=image,
                x=box['x'],
                y=box['y'],
                width=box['width'],
                height=box['height'],
                label=box.get('label', '')
            )
        return JsonResponse({'status': 'success'})
    return JsonResponse({'status': 'error'}, status=400)


#home page view
def home(request):
    return render(request, 'annotation/home.html')


#upload page view
# views.py
def upload_image(request):
    if request.method == 'POST':
        form = ImageForm(request.POST, request.FILES)
        if form.is_valid():
            image = form.save()
            return redirect('annotate_image', image_id=image.id)
    else:
        form = ImageForm()
    return render(request, 'annotation/upload.html', {'form': form})



def annotate_image(request, image_id):
    image = get_object_or_404(UploadedImage, id=image_id)
    return render(request, 'annotation/annotate.html', {'image': image})
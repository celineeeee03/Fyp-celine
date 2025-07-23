from django.contrib import admin
from .models import UploadedImage, Annotation

# admin interface for django app

admin.site.register(UploadedImage)
admin.site.register(Annotation)


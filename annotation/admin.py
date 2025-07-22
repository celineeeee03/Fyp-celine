from django.contrib import admin
from .models import Image, Annotation

# admin interface for django app

admin.site.register(Image)
admin.site.register(Annotation)


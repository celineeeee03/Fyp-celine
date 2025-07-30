from django.urls import path
from . import views
from django.conf import settings
from django.conf.urls.static import static

urlpatterns = [
    path('', views.home, name='home'),
    path('api/upload-image/', views.upload_image, name='upload_image'),
    path('api/get-annotations/<int:image_id>/', views.get_annotations, name='get_annotations'),
    path('api/save-annotation/', views.save_annotation, name='save_annotations'),
    path('upload/', views.upload_page, name='upload_page'),
    path('annotate/<int:image_id>/', views.annotate_image, name='annotate_image'),




]


if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)


from . import views
from django.urls import path
from .views import *
from django.conf import settings
from django.conf.urls.static import static
from .views_import import *


urlpatterns = [
    # Frontend pages
    path('', views.home, name='home'),
    path('upload/', views.upload_page, name='upload_page'),
    path('annotate/', views.annotate_blank, name='annotate_blank'), 
    path('annotate/<int:image_id>/', views.annotate_image, name='annotate_image'),

    # API endpoints
    path('upload-image/', UploadImageView.as_view(), name='upload-image'),
    path("import-dataset/", ImportDatasetZipAPIView.as_view(), name="import_dataset"),
    path("import-annotations/", ImportAnnotationsAPIView.as_view(), name="import_annotations"),
    path("image-index/<int:image_id>/", ImageIndexAPIView.as_view()),
    path("image-nav/<int:image_id>/<str:direction>/", ImageNavAPIView.as_view()),
    path("images/meta/", views.images_meta, name="images_meta"),
    path('save-annotations/', SaveAnnotationAPIView.as_view(), name='save-annotations'),  # unified save
    path('get-annotations/<int:image_id>/', GetAnnotationsAPIView.as_view(), name='get_annotations'),
    path('thumb/<int:image_id>/', views.image_thumb, name='image_thumb'),
    path('images/<int:image_id>/delete/', views.delete_image, name='delete_image'),
    path('auto-annotate/', AutoAnnotateAPIView.as_view(), name='auto-annotate'),  # will now call save-annotations inside
    path('auto-annotate/<int:image_id>/', AutoAnnotateAPIView.as_view(), name='auto-annotate-existing'),
    path('api/get-class-colors/', views.get_class_colors, name='get_class_colors'),
    path("export/yolo/zip/", ExportYOLOZipAPIView.as_view(), name="export-yolo-zip"),
    path("export/coco/zip/", ExportCOCOZipAPIView.as_view(), name="export-coco-zip"),
    path("cleanup-session/", CleanupSessionAPIView.as_view(), name="cleanup-session"),

]


if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)

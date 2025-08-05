
from . import views
from django.urls import path
from .views import *
from django.conf import settings
from django.conf.urls.static import static


urlpatterns = [
    path('', views.home, name='home'),
    path('upload/', views.upload_page, name='upload_page'),
    path('upload-image/', UploadImageView.as_view(), name='upload-image'), # upload image
    path('save-annotations/', SaveAnnotationAPIView.as_view(), name='save-annotations'),
    path('get-annotations/<int:image_id>/', GetAnnotationsAPIView.as_view(), name='get_annotations'),
    path('auto-annotate/', AutoAnnotateAPIView.as_view(), name='auto-annotate'),

    path('annotate/<int:image_id>/', views.annotate_image, name='annotate_image'),

]


if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)

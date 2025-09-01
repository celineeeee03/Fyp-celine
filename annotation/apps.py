from django.apps import AppConfig
import os, shutil
from pathlib import Path
from django.apps import AppConfig
from django.conf import settings


class AnnotationConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'annotation'


    def ready(self):
        # Run only once per dev server start (skip autoreloader parent)
        if not settings.DEBUG:
            return
        if os.environ.get("RUN_MAIN") != "true":
            return
        if os.environ.get("ANNOTATION_START_CLEAN", "0") != "1":
            return

        from annotation.models import UploadedImage  # import here to avoid circulars

        # 1) Delete DB rows (CASCADE removes annotations)
        UploadedImage.objects.all().delete()

        # 2) Clear media/images
        images_dir = Path(settings.MEDIA_ROOT) / "images"
        shutil.rmtree(images_dir, ignore_errors=True)
        images_dir.mkdir(parents=True, exist_ok=True)

        print("[annotation] Start-clean done: DB and media/images cleared.")

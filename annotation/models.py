from django.db import models
from django.utils import timezone
from django.db.models.signals import post_delete
from django.dispatch import receiver
import os
import time
from django.core.files.storage import default_storage


# what kind of data to store and how it relates
# use django to create database migrations


def upload_to_session(instance, filename):
    # keep files grouped by session id (helps cleanup)
    sid = instance.session_id or "anonymous"
    return f"images/{sid}/{filename}"


class UploadedImage(models.Model):
    image = models.ImageField(upload_to=upload_to_session)
    session_id = models.CharField(
        max_length=64,
        db_index=True,
        null=True,    # <= allow null in DB
        blank=True   
    )
    uploaded_at = models.DateTimeField(auto_now_add=True)


class Annotation(models.Model):
    image = models.ForeignKey(UploadedImage, on_delete=models.CASCADE, related_name='annotations')
    
    # store bounding box coordinates 
    x = models.FloatField()
    y = models.FloatField()
    width = models.FloatField()
    height = models.FloatField()
    label = models.CharField(max_length=100)
    source = models.CharField(max_length=20, default="manual")  # 'manual' or 'auto'
    color = models.CharField(max_length=7, blank=True, null=True, help_text="Hex color code, e.g., #FF0000")




@receiver(post_delete, sender=UploadedImage)
def remove_file_on_delete(sender, instance, **kwargs):
    # If there is no name/path, nothing to do
    name = getattr(instance.image, "name", None)
    if not name:
        return

    # 1) If a file handle was already opened earlier, close it.
    #    IMPORTANT: use _file to avoid auto-opening the file.
    f = getattr(instance.image, "_file", None)
    if f and hasattr(f, "close"):
        try:
            f.close()
        except Exception:
            pass

    # 2) Delete via storage with a tiny retry (handles brief locks on Windows)
    for _ in range(3):
        try:
            default_storage.delete(name)   # safe if already missing
            break
        except PermissionError:
            time.sleep(0.25)
        except FileNotFoundError:
            break
        except Exception:
            break
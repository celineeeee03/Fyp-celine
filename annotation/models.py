from django.db import models
from django.utils import timezone
from django.db.models.signals import post_delete
from django.dispatch import receiver
import os
# what kind of data to store and how it relates
# use django to create database migrations


def upload_to_session(instance, filename):
    # keep files grouped by session id (helps cleanup)
    sid = instance.session_id or "anonymous"
    return f"images/{sid}/{filename}"

# models.py
class UploadedImage(models.Model):
    image = models.ImageField(upload_to='images/')
    session_id = models.CharField(
        max_length=64,
        db_index=True,
        null=True,    # <= allow null in DB
        blank=True    # <= allow blank in forms/serializer
    )
    uploaded_at = models.DateTimeField(auto_now_add=True)


class Annotation(models.Model):
    image = models.ForeignKey(UploadedImage, on_delete=models.CASCADE, related_name='annotations')
    
    # store bouding box coordinates 
    x = models.FloatField()
    y = models.FloatField()
    width = models.FloatField()
    height = models.FloatField()
    label = models.CharField(max_length=100)
    source = models.CharField(max_length=20, default="manual")  # 'manual' or 'auto'

@receiver(post_delete, sender=UploadedImage)
def remove_file_on_delete(sender, instance, **kwargs):
    if instance.image and instance.image.path and os.path.isfile(instance.image.path):
        try:
            os.remove(instance.image.path)
        except OSError:
            pass
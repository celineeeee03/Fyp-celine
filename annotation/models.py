from django.db import models
# what kind of data to store and how it relates
# use django to create database migrations


class UploadedImage(models.Model):
    image = models.ImageField(upload_to='images/') #file path 
    uploaded_at = models.DateTimeField(auto_now_add=True) #upload date

class Annotation(models.Model):
    image = models.ForeignKey(UploadedImage, on_delete=models.CASCADE, related_name='annotations')
    
    # store bouding box coordinates 
    x = models.FloatField()
    y = models.FloatField()
    width = models.FloatField()
    height = models.FloatField()
    label = models.CharField(max_length=100)
    source = models.CharField(max_length=20, default="manual")  # 'manual' or 'auto'

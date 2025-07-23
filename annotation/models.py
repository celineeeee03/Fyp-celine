from django.db import models
# what kind of data to store and how it relates
# use django to create database migrations

# create tables 
# class Image(models.Model):
#     image = models.ImageField(upload_to='images/') # file path to uploaded image 
#     uploaded_at = models.DateTimeField(auto_now_add=True) #auto-filled timestamp

class UploadedImage(models.Model):
    image = models.ImageField(upload_to='images/')
    uploaded_at = models.DateTimeField(auto_now_add=True)

class Annotation(models.Model):
    image = models.ForeignKey(UploadedImage, on_delete=models.CASCADE)
    
    # store bouding box coordinates 
    x = models.FloatField()
    y = models.FloatField()
    width = models.FloatField()
    height = models.FloatField()
    label = models.CharField(max_length=100)


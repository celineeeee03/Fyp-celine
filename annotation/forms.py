from django import forms
from .models import UploadedImage

# to upload image forms
class ImageForm(forms.ModelForm):
    class Meta:
        model = UploadedImage
        fields = ['image']
        
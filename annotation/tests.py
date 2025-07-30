from django.test import TestCase, Client
from django.core.files.uploadedfile import SimpleUploadedFile
from annotation.models import UploadedImage, Annotation
import json
from django.urls import reverse

class ImageUploadAPITest(TestCase):
    def test_upload_image(self):
        image_data = SimpleUploadedFile(
            "test_image.jpg",
            b"file_content_here",  # Dummy content
            content_type="image/jpeg"
        )

        response = self.client.post(
            "/api/upload-image/",  
            {'image': image_data}
        )

        self.assertEqual(response.status_code, 200)
        self.assertJSONEqual(response.content, {'status': 'success', 'image_id': 1})
        self.assertEqual(UploadedImage.objects.count(), 1)






# class AnnotationAPITest(TestCase):
#     def setUp(self):
#         # Create a dummy image object for testing
#         self.client = Client()
#         dummy_image = SimpleUploadedFile("test.jpg", b"file_content", content_type="image/jpeg")
#         self.image = UploadedImage.objects.create(image=dummy_image)

#     def test_save_annotations(self):
#         annotations = [
#             {"x": 10, "y": 20, "width": 50, "height": 40, "label": "car"},
#             {"x": 100, "y": 200, "width": 30, "height": 20, "label": "truck"},
#         ]

#         response = self.client.post(
#             "/save_annotations/",
#             data=json.dumps({
#                 "image_id": self.image.id,
#                 "annotations": annotations
#             }),
#             content_type="application/json"
#         )

#         print("Response:", response.content)

#         self.assertEqual(response.status_code, 200)
#         self.assertEqual(Annotation.objects.count(), 2)

#         saved_annots = Annotation.objects.filter(image=self.image)
#         for i, ann in enumerate(annotations):
#             self.assertEqual(saved_annots[i].label, ann["label"])
#             self.assertEqual(saved_annots[i].x, ann["x"])
#             self.assertEqual(saved_annots[i].y, ann["y"])

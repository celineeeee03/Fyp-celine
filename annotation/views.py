from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from rest_framework.decorators import api_view
from .models import Annotation, UploadedImage
from .serializers import*
from django.shortcuts import get_object_or_404
from django.shortcuts import render
from django.shortcuts import get_list_or_404
from rest_framework.permissions import AllowAny
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from ultralytics import YOLO
import os, shutil
import tempfile
from django.http import HttpResponse, JsonResponse
import json
import zipfile
import io
from django.conf import settings
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_exempt
from django.http import FileResponse, Http404
import mimetypes
from functools import lru_cache

import io
import os
import zipfile
import logging
import hashlib

from django.http import FileResponse, HttpResponse
from rest_framework.response import Response
from rest_framework.views import APIView

logger = logging.getLogger(__name__)
#WEIGHTS_DIR = os.path.join(settings.BASE_DIR, "weights")

CLASSES = [
    'ambulance', 'army vehicle', 'auto rickshaw', 'bicycle', 'bus', 'car', 'garbagevan',
    'human hauler', 'minibus', 'minivan', 'motorbike', 'pickup', 'policecar', 'rickshaw',
    'scooter', 'suv', 'taxi', 'three wheelers -CNG-', 'truck', 'van', 'wheelbarrow'
]
CLASS_TO_ID = {name: i for i, name in enumerate(CLASSES)}
COLOR_OVERRIDES = {
    'ambulance': '#E63946',
    'army vehicle': '#3366FF',
    'auto rickshaw': '#2ECC71',
    'bicycle': '#FFB300',
    'bus': '#D81B60',
    'car': '#00ACC1',
    'garbagevan': '#FB8C00',
    'human hauler': '#8E24AA',
    'minibus': '#42A5F5',
    'minivan': '#9CCC65',
    'motorbike': '#FF7043',
    'pickup': '#AEEA00',
    'policecar': '#4682B4',
    'rickshaw': '#FFD54F',
    'scooter': '#607D8B',
    'suv': '#B388FF',
    'taxi': '#4DD0E1',
    'three wheelers -CNG-': '#EF5350',
    'truck': '#E76F51',
    'van': '#7CB342',
    'wheelbarrow': '#1565C0',
}

LABEL_ALIASES = {
    'motorcycle': 'motorbike',
    'auto-rickshaw': 'auto rickshaw',
    'autorickshaw': 'auto rickshaw',
    'police car': 'policecar',
    'garbage van': 'garbagevan',
    'three wheelers cng': 'three wheelers -CNG-',
    'three-wheeler cng': 'three wheelers -CNG-',
    'three-wheeler': 'three wheelers -CNG-',
    'suvs': 'suv',
    'bicycles': 'bicycle',
    'cars': 'car',
}

MODEL_REGISTRY = {
    # Your YOLOv11 (best.pt) path
    "yolov11n": "best.pt",
    # Ultralytics v8m (Ultralytics will auto-download if only the name is given)
    "yolov8m": "yolov8m.pt",
    # Project default (change if you have another default)
    "custom":  "YOLOv11x Custom.pt",
}

DEFAULT_MODEL_KEY = "yolov11n"

#----------------HELPER----------------------------------#
def get_session_id(request):
    if not request.session.session_key:
        request.session.create()
    return request.session.session_key

def get_cls_id_from_annotation(ann):
    """
    Returns a YOLO class id (0..3) from annotation.
    """
    
    label = (getattr(ann, "label", "") or "").strip().lower()
    if label in CLASS_TO_ID:
        return CLASS_TO_ID[label]

    
    if hasattr(ann, "class_id") and ann.class_id in range(len(CLASSES)):
        return int(ann.class_id)

    
    return 0

def parse_id_batch(request):
    ids_param = request.GET.get("ids", "").strip()
    if not ids_param:
        return None
    try:
        ids = [int(s) for s in ids_param.split(",") if s.strip().isdigit()]
        return ids or None
    except ValueError:
        return None
    
def _yolo_names_yaml(names):
    def _q(s: str) -> str:
        s = str(s)
        # quote if special chars; escape single quotes
        if any(ch in s for ch in ":#-{}[],&*?|>!%@\\\"'"):
            return "'" + s.replace("'", "''") + "'"
        return s
    return "nc: {nc}\nnames: [{names}]\n".format(
        nc=len(names),
        names=", ".join(_q(n) for n in names),
    )

def write_classes_files_to_zip(zip_file, names):
    # classes.txt
    zip_file.writestr("classes.txt", "\n".join(map(str, names)) + "\n")
    # data.yaml (minimal)
    zip_file.writestr("data.yaml", _yolo_names_yaml(list(names)))
    
@lru_cache(maxsize=8)
def get_yolo_model(model_key: str) -> YOLO:
    """Load & cache a YOLO model by UI key."""
    weight = MODEL_REGISTRY.get(model_key, MODEL_REGISTRY[DEFAULT_MODEL_KEY])
    return YOLO(weight)

def canonicalize(label: str) -> str:
    raw = (label or '').strip().lower()
    if raw in LABEL_ALIASES:
        return LABEL_ALIASES[raw]
    simplified = raw.replace('-', ' ').replace('_', ' ')
    simplified = ' '.join(simplified.split())
    return LABEL_ALIASES.get(simplified, raw)

def _fallback_color(label: str) -> str:
    h = hashlib.md5((label or '').encode('utf-8')).hexdigest()
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    r, g, b = max(r, 40), max(g, 40), max(b, 40)
    return f"#{r:02x}{g:02x}{b:02x}"

def color_for(label: str) -> str:
    key = canonicalize(label)
    return COLOR_OVERRIDES.get(key, _fallback_color(key))


#----------------FUNCTION---------------------------------#

class UploadImageView(APIView):
    def post(self, request, *args, **kwargs):
        sid = get_session_id(request)

        serializer = UploadedImageSerializer(data=request.data)
        if serializer.is_valid():
            uploaded_image = serializer.save(session_id=sid)
            return Response({'status': 'success', 'image_id': uploaded_image.id}, status=status.HTTP_201_CREATED)
        
        return Response({'status': 'error', 'message': serializer.errors}, status=status.HTTP_400_BAD_REQUEST)
    

#----------------Image----------------------------------#    
class ImageIndexAPIView(APIView):
    permission_classes = [AllowAny]
    def get(self, request, image_id):
        ids = parse_id_batch(request)
        if ids is None:
            ids = list(UploadedImage.objects.order_by("id").values_list("id", flat=True))
        total = len(ids)
        if total == 0:
            return Response({"error": "no images"}, status=404)
        try:
            index = ids.index(int(image_id)) + 1
        except ValueError:
            return Response({"error": "image not found in set"}, status=404)
        return Response({"image_id": int(image_id), "index": index, "total": total})

    
class ImageNavAPIView(APIView):
    permission_classes = [AllowAny]
    def get(self, request, image_id, direction):
        ids = parse_id_batch(request)
        if ids is None:
            ids = list(UploadedImage.objects.order_by("id").values_list("id", flat=True))
        total = len(ids)
        if total == 0:
            return Response({"error": "no images"}, status=404)
        try:
            i = ids.index(int(image_id))
        except ValueError:
            return Response({"error": "image not found in set"}, status=404)

        if direction == "next":
            i = (i + 1) % total
        elif direction == "prev":
            i = (i - 1) % total
        else:
            return Response({"error": "bad direction"}, status=400)

        new_id = int(ids[i])
        return Response({"image_id": new_id, "index": i + 1, "total": total})


#----------------Annotation----------------------------------#
def get_class_colors(request):
    """
    API endpoint to provide the predefined class colors to the frontend.
    """
    return JsonResponse(COLOR_OVERRIDES)

class SaveAnnotationAPIView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        try:
            data = request.data
            image_id = data.get('image_id')
            annotations = data.get('annotations', [])

            if not image_id or not isinstance(annotations, list):
                return Response({'status': 'error', 'message': 'Invalid data format'}, status=status.HTTP_400_BAD_REQUEST)

            # Get the image object
            image = get_object_or_404(UploadedImage, id=image_id)

            # Wipe existing, then bulk create the new set
            Annotation.objects.filter(image=image).delete()

            new_rows = []
            for a in annotations:
                for key in ['x','y','width','height','label','source']:
                    if key not in a:
                        return Response({'status':'error','message':f'Missing key: {key}'}, status=400)
                new_rows.append(Annotation(
                    image=image,
                    x=a['x'], y=a['y'],
                    width=a['width'], 
                    height=a['height'],
                    label=a['label'], 
                    source=a['source'],
                    color=a.get('color')
                ))
            if new_rows:
                Annotation.objects.bulk_create(new_rows)

            return Response({'status': 'success', 'count': len(new_rows)})
        except Exception as e:
            return Response({'status': 'error', 'message': str(e)}, status=500)
        
class GetAnnotationsAPIView(APIView):
    def get(self, request, image_id):
        try:
            image = UploadedImage.objects.get(id=image_id)
            annotations = Annotation.objects.filter(image=image)

            data = {
                "image_url": image.image.url,
                # Add these two new lines
                "original_width": image.image.width,
                "original_height": image.image.height,
                "annotations": [
                    {
                        "x": ann.x,
                        "y": ann.y,
                        "width": ann.width,
                        "height": ann.height,
                        "label": ann.label,
                        "color": ann.color,
                    }
                    for ann in annotations
                ]
            }
            return Response(data, status=status.HTTP_200_OK)
        except UploadedImage.DoesNotExist:
            return Response({"error": "Image not found"}, status=status.HTTP_404_NOT_FOUND)

# Auto Annotate API
class AutoAnnotateAPIView(APIView):
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request, image_id=None, *args, **kwargs):
        # 1) Resolve image
        if image_id:
            uploaded_image = get_object_or_404(UploadedImage, id=image_id)
        else:
            image_file = request.FILES.get('image')
            if not image_file:
                return Response({"error": "No image file provided."},
                                status=status.HTTP_400_BAD_REQUEST)
            uploaded_image = UploadedImage.objects.create(image=image_file)

        # 2) Model selection
        model_key = (request.GET.get("model")
                     or request.data.get("model")
                     or DEFAULT_MODEL_KEY)
        if model_key not in MODEL_REGISTRY:
            model_key = DEFAULT_MODEL_KEY

        # 3) Read image once
        try:
            uploaded_image.image.open()
        except Exception:
            pass
        uploaded_image.image.seek(0)
        img_bytes = uploaded_image.image.read()

        # 4) Temp file + inference
        with tempfile.NamedTemporaryFile(delete=False, suffix=".jpg") as tmp:
            tmp.write(img_bytes or b"")
            tmp_path = tmp.name
        try:
            model = get_yolo_model(model_key)
            # (Optional) vary thresholds by model_key if you want
            results = model.predict(source=tmp_path, conf=0.5, iou=0.4)
        finally:
            try: os.remove(tmp_path)
            except OSError: pass

        # 5) Persist + return annotations (labels normalized, colors from the map/fallback)
        ann_out = []
        for result in results:
            names = result.names  # {class_id: label}
            for box in result.boxes:
                cls_id = int(box.cls)
                raw_label = names.get(cls_id, str(cls_id))
                label = canonicalize(raw_label)
                
                # Check if the cleaned label is in your predefined list
                if label not in CLASSES:
                    continue 
                
                x1, y1, x2, y2 = map(float, box.xyxy[0].tolist())

                Annotation.objects.create(
                    image=uploaded_image,
                    x=x1, y=y1,
                    width=x2 - x1, height=y2 - y1,
                    label=label,
                    source="auto",
                )
                ann_out.append({
                    "label": label,
                    "x": x1, "y": y1,
                    "width": x2 - x1, "height": y2 - y1,
                    "color": color_for(label),
                })

        return Response({
            "status": "success",
            "image_id": uploaded_image.id,
            "model_used": model_key,
            "count": len(ann_out),
            "annotations": ann_out,
        })


#----------------EXPORT----------------------------------#
class ExportYOLOZipAPIView(APIView):
    def get(self, request):
        req_id = f"exp-{int(__import__('time').time() * 1000)}"
        try:
            sid = get_session_id(request)
            logger.info("[%s] YOLO export start | sid=%s", req_id, sid)

            images = UploadedImage.objects.filter(session_id=sid).order_by("id")
            img_count = images.count()
            if not img_count:
                logger.warning("[%s] No images found for session=%s", req_id, sid)
                return Response({"error": "No images found"}, status=404)

            # Did we run auto-annotate
            has_auto = Annotation.objects.filter(image__session_id=sid, source="auto").exists()
            source = (request.GET.get("source") or "").lower()

            # --- CLASS NAME SELECTION PRIORITY ---
            # 1) Explicit ?source=auto OR auto annotations present -> canonical CLASSES
            # 2) Else if user uploaded data.yaml earlier -> session yolo_class_names
            # 3) Else -> canonical CLASSES
            session_yaml = request.session.get("yolo_class_names")
            if source == "auto" or has_auto:
                names = list(CLASSES)
                class_source = "auto/canonical"
            elif isinstance(session_yaml, list) and session_yaml:
                names = list(session_yaml)
                class_source = "session-data.yaml"
            else:
                names = list(CLASSES)
                class_source = "default/canonical"

            # Build a mapping consistent with the selected 'names'
            name_to_id = {str(n): i for i, n in enumerate(names)}
            logger.debug("[%s] Class source=%s | nc=%d | sample=%s",
                         req_id, class_source, len(names), names[:10])

            buffer = io.BytesIO()
            total_labels = 0
            images_with_labels = 0

            with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zip_file:
                # classes.txt + data.yaml (matches the chosen names)
                write_classes_files_to_zip(zip_file, names)
                logger.debug("[%s] Wrote classes.txt and data.yaml", req_id)

                # labels
                for idx, image in enumerate(images, start=1):
                    try:
                        anns = list(image.annotations.all())
                        img_w, img_h = image.image.width, image.image.height
                        base = os.path.splitext(os.path.basename(image.image.name))[0]

                        lines = []
                        for ann in anns:
                            try:
                                # Resolve cls_id:
                                # - if ann.label already an int-like string, use it
                                # - else map by name using the *selected* names list
                                cls_id: int
                                try:
                                    cls_id = int(ann.label)
                                except (TypeError, ValueError):
                                    cls_id = name_to_id.get(str(ann.label), 0)  # safe default 0

                                x_c = (ann.x + ann.width / 2) / img_w
                                y_c = (ann.y + ann.height / 2) / img_h
                                w_n = ann.width / img_w
                                h_n = ann.height / img_h
                                lines.append(f"{cls_id} {x_c:.6f} {y_c:.6f} {w_n:.6f} {h_n:.6f}")
                            except Exception:
                                logger.exception("[%s] Failed converting annotation id=%s on image id=%s",
                                                 req_id, getattr(ann, "id", "?"), image.id)

                        zip_file.writestr(f"{base}.txt", "\n".join(lines) + ("\n" if lines else ""))
                        total_labels += len(lines)
                        if lines:
                            images_with_labels += 1

                        if idx <= 5:
                            logger.debug(
                                "[%s] Image#%d id=%s file=%s | labels=%d",
                                req_id, idx, image.id, base, len(lines)
                            )
                    except Exception:
                        logger.exception("[%s] Failed processing image id=%s name=%s",
                                         req_id, getattr(image, "id", "?"), getattr(image.image, "name", "?"))

            buffer.seek(0)
            logger.info("[%s] YOLO export done | images=%d | images_with_labels=%d | total_labels=%d | bytes=%d",
                        req_id, img_count, images_with_labels, total_labels, buffer.getbuffer().nbytes)

            # Stream the ZIP
            try:
                resp = FileResponse(buffer, content_type="application/zip")
                resp["Content-Disposition"] = 'attachment; filename="yolo_annotations.zip"'
                return resp
            except Exception:
                logger.exception("[%s] FileResponse failed; falling back to HttpResponse bytes", req_id)
                return HttpResponse(buffer.getvalue(), content_type="application/zip")

        except Exception:
            logger.exception("[%s] Export YOLO ZIP failed (outer)", req_id)
            return Response({"error": "Failed to export YOLO ZIP"}, status=500)



class ExportCOCOZipAPIView(APIView):
    def get(self, request):
        try:
            sid = get_session_id(request)
            images = UploadedImage.objects.filter(session_id=sid).order_by("id")
            if not images.exists():
                return Response({"error": "No images found"}, status=404)

            # Build COCO dataset
            coco_data = {
                "images": [],
                "annotations": [],
                "categories": [
                    {"id": i + 1, "name": name} for i, name in enumerate(CLASSES)
                ],
            }

            ann_id = 1
            for image in images:
                annotations = image.annotations.all()
                img_w, img_h = image.image.width, image.image.height

                # Add image info
                coco_data["images"].append({
                    "id": int(image.id),
                    "file_name": image.image.name,
                    "width": img_w,
                    "height": img_h,
                })

                # Add annotations
                for ann in annotations:
                    cls_id = get_cls_id_from_annotation(ann)
                    coco_data["annotations"].append({
                        "id": ann_id,
                        "image_id": int(image.id),
                        "category_id": cls_id + 1,  # COCO starts from 1
                        "bbox": [
                            float(ann.x),
                            float(ann.y),
                            float(ann.width),
                            float(ann.height),
                        ],
                        "area": float(ann.width * ann.height),
                        "iscrowd": 0,
                        "segmentation": [],
                    })
                    ann_id += 1

            # Put COCO JSON inside a ZIP
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zip_file:
                zip_file.writestr("coco_annotations.json", json.dumps(coco_data, indent=2))

            buffer.seek(0)
            response = HttpResponse(buffer, content_type="application/zip")
            response["Content-Disposition"] = 'attachment; filename="coco_annotations.zip"'
            return response

        except UploadedImage.DoesNotExist:
            return Response({"error": "Image not found"}, status=404)


            if not image_id:
                return Response({'status': 'error', 'message': 'Image ID is required'}, status=status.HTTP_400_BAD_REQUEST)

            # check if the image exist 
            try:
                image = UploadedImage.objects.get(id=image_id)
            except UploadedImage.DoesNotExist:
                return Response({'status': 'error', 'message': f"Image with id {image_id} does not exist."}, status=status.HTTP_404_NOT_FOUND)

            # Load and process the image, then save it
            annotations = auto2(image.image.path)
            
            if not annotations:
                return Response({'status': 'error', 'message': 'No annotations found'}, status=status.HTTP_404_NOT_FOUND)
            
            return Response({'status': 'success', 'annotations': annotations}, status=status.HTTP_200_OK)
        except Exception as e:
            return Response({'status': 'error', 'message': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        except Exception as e:
            return Response({"error": str(e)}, status=500)


# ----------- Clean up API (with debug logs) -------------------
@method_decorator(csrf_exempt, name="dispatch")
class CleanupSessionAPIView(APIView):
    def post(self, request):
        reason = (
            request.data.get("reason")
            or request.POST.get("reason")
            or ""
        )
        sid = get_session_id(request)
        print(f"[CLEANUP DEBUG] Cleanup called with reason='{reason}', session_id='{sid}'")

        # Skip cleanup if reload or reason not explicitly navigation-away
        if reason != "navigation-away":
            print("[CLEANUP DEBUG] Skipped cleanup (reason not navigation-away)")
            return Response({"status": "skipped"})

        # Proceed with cleanup
        print("[CLEANUP DEBUG] Performing cleanup for session:", sid)
        UploadedImage.objects.filter(session_id=sid).delete()

        session_dir = os.path.join(settings.MEDIA_ROOT, "images", sid)
        shutil.rmtree(session_dir, ignore_errors=True)

        print("[CLEANUP DEBUG] Cleanup complete for session:", sid)
        return Response({"status": "ok"})

#-----Make sure URL has no image ids-----
def annotate_blank(request):
    # No ID in the URL; the client will pick one (see template JS below)
    return render(request, 'annotation/annotate.html', {'image_id': ''})

def annotate_image(request, image_id):
    return render(request, 'annotation/annotate.html', {'image_id': image_id})

#-----Image List-----
def image_thumb(request, image_id):
  """
  Return a thumbnail (or the original if you prefer).
  For now, stream the original file; you can swap in a real thumbnail later.
  """
  obj = get_object_or_404(UploadedImage, id=image_id)
  if not obj.image:
      raise Http404()
  ctype, _ = mimetypes.guess_type(obj.image.name)
  return FileResponse(obj.image.open('rb'), content_type=ctype or 'image/jpeg')

# Delete images from interface and db
@csrf_exempt 
def delete_image(request, image_id):
  if request.method != 'POST':
    return JsonResponse({'error': 'POST required'}, status=405)
  obj = get_object_or_404(UploadedImage, id=image_id)
  # remove annotations first (if FK CASCADE already handles this, you can skip)
  Annotation.objects.filter(image=obj).delete()
  obj.delete()
  return JsonResponse({'ok': True})

# Get images ids and names 
def images_meta(request):
    """
    ?ids=1,2,3 -> {"items":[{"id":1,"name":"foo.jpg"}, ...]} (preserves order)
    """
    ids_param = request.GET.get("ids", "")
    if not ids_param.strip():
        return JsonResponse({"error": "ids required"}, status=400)

    try:
        ids = [int(x) for x in ids_param.split(",") if x.strip().isdigit()]
    except ValueError:
        return JsonResponse({"error": "bad ids"}, status=400)
    if not ids:
        return JsonResponse({"items": []})

    qs = UploadedImage.objects.filter(id__in=ids).values("id", "image")
    name_map = {row["id"]: os.path.basename(row["image"] or "") for row in qs}

    items = [{"id": i, "name": name_map.get(i) or f"Image {i}"} for i in ids]
    return JsonResponse({"items": items})



#home page view
def home(request):
    return render(request, 'annotation/home.html')


#upload page view
# views.py
def upload_page(request):
    return render(request, 'annotation/upload.html')


def annotate_image(request, image_id):
    return render(request, 'annotation/annotate.html', {'image_id': image_id})




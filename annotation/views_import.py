import json, zipfile, os
from pathlib import Path

from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db import transaction
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_exempt

from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status, parsers

from .models import * 

### FOR UPLOAD DATASETS FUNCTION FILES ### (Last modified by Celine)

ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".png"}
MAX_FILES_IN_ZIP = 5000           # guard-rail; tune to your needs
MAX_ZIP_BYTES   = 512 * 1024 * 1024  # 512 MB

# ---------- helpers ----------
def get_session_id(request):
    if not request.session.session_key:
        request.session.create()
    return request.session.session_key

def _safe_members(zf: zipfile.ZipFile):
    """Prevent zip-slip by filtering unsafe names."""
    for name in zf.namelist():
        if ".." in name or name.startswith(("/", "\\")):
            continue
        yield name

def _is_image(name: str) -> bool:
    return Path(name).suffix.lower() in ALLOWED_IMAGE_EXTS

def _read_text(zf: zipfile.ZipFile, name: str) -> str:
    return zf.read(name).decode("utf-8", errors="replace")

# check format 
def _detect_format(zf: zipfile.ZipFile) -> str | None:
    names = [n.lower() for n in zf.namelist()]
    if any(n.endswith("annotations.json") for n in names):
        return "coco"
    if any(("/labels/" in n and n.endswith(".txt")) for n in names):
        return "yolo"
    # fallback heuristic: many *.txt and same stems as images
    txts = [n for n in names if n.endswith(".txt")]
    imgs = [n for n in names if _is_image(n)]
    if txts and imgs:
        return "yolo"
    return None

def _classes_from_txt(zf: zipfile.ZipFile) -> dict[int, str]:
    """Load YOLO classes.txt if present: id -> name."""
    for n in _safe_members(zf):
        if n.lower().endswith("classes.txt"):
            text = _read_text(zf, n)
            classes = [ln.strip() for ln in text.splitlines() if ln.strip()]
            return {i: c for i, c in enumerate(classes)}
    return {}

# ---------- YOLO parser ----------

def _parse_yolo_and_save(zf: zipfile.ZipFile, sid: str, overwrite: bool) -> tuple[int, int]:
    """
    YOLO expected layout:
      images/<name>.<ext>
      labels/<name>.txt
      classes.txt (optional)
    Each label line: <cls_id> <x_center> <y_center> <w> <h> (normalized)
    """
    filelist = list(_safe_members(zf))
    # 1) Save all images for this ZIP
    stem_to_imgobj: dict[str, UploadedImage] = {}
    created_images = 0
    created_boxes = 0

    for name in filelist:
        if not _is_image(name):
            continue
        src = name
        dst_rel = f"images/{sid}/{Path(name).name}"  # per-session folder
        default_storage.save(dst_rel, ContentFile(zf.read(src)))
        ui = UploadedImage.objects.create(image=dst_rel, session_id=sid)
        stem_to_imgobj[Path(name).stem] = ui
        created_images += 1

    # 2) Load classes
    class_map = _classes_from_txt(zf)  # id -> label

    # 3) Parse labels per image stem
    for name in filelist:
        if not name.lower().endswith(".txt"):
            continue
        if name.lower().endswith("classes.txt"):
            continue

        stem = Path(name).stem
        if stem not in stem_to_imgobj:
            # label without image → skip
            continue

        img_obj = stem_to_imgobj[stem]
        if overwrite:
            Annotation.objects.filter(image=img_obj, source__in=["import", "auto"]).delete()

        img_w = img_obj.image.width
        img_h = img_obj.image.height

        for ln in _read_text(zf, name).splitlines():
            ln = ln.strip()
            if not ln:
                continue
            parts = ln.split()
            if len(parts) < 5:
                continue
            cls_id = int(float(parts[0]))
            x_c = float(parts[1]); y_c = float(parts[2])
            w_n = float(parts[3]); h_n = float(parts[4])

            w = w_n * img_w
            h = h_n * img_h
            x = (x_c * img_w) - (w / 2.0)
            y = (y_c * img_h) - (h / 2.0)

            label = class_map.get(cls_id, str(cls_id))
            Annotation.objects.create(
                image=img_obj,
                x=x, y=y, width=w, height=h,
                label=label,
                source="import",
                # score=None,
            )
            created_boxes += 1

    return created_images, created_boxes

# ---------- COCO parser ----------

def _parse_coco_and_save(zf: zipfile.ZipFile, sid: str, overwrite: bool) -> tuple[int, int]:
    """
    COCO instances:
      images: [{id, file_name, width, height, ...}]
      annotations: [{image_id, category_id, bbox:[x,y,w,h], ...}]
      categories: [{id, name}]
    """
    # find annotations.json
    anno_name = None
    for n in _safe_members(zf):
        if n.lower().endswith(".json") and "annotation" in n.lower():
            anno_name = n; break
    if not anno_name:
        raise ValueError("COCO annotations.json not found")

    data = json.loads(_read_text(zf, anno_name))
    cat_map = {c["id"]: c["name"] for c in data.get("categories", [])}

    # 1) Save images listed in JSON
    id_to_imgobj: dict[int, UploadedImage] = {}
    created_images = 0
    created_boxes = 0

    zipnames = set(_safe_members(zf))
    for img in data.get("images", []):
        file_name = img["file_name"]
        # COCO may have paths; we only need the basename to store
        basename = Path(file_name).name
        # try to locate the actual file in zip
        candidates = {file_name, f"images/{basename}", basename}
        found = next((c for c in candidates if c in zipnames), None)
        if not found:
            continue

        dst_rel = f"images/{sid}/{basename}"
        default_storage.save(dst_rel, ContentFile(zf.read(found)))
        ui = UploadedImage.objects.create(image=dst_rel, session_id=sid)
        id_to_imgobj[int(img["id"])] = ui
        created_images += 1

    # 2) Create boxes
    for ann in data.get("annotations", []):
        img_id = int(ann["image_id"])
        if img_id not in id_to_imgobj:
            continue
        img_obj = id_to_imgobj[img_id]

        # overwrite per image (only once) if needed:
        # (cheap guard: delete on first encounter of this image)
        if overwrite and not hasattr(img_obj, "_overwritten"):
            Annotation.objects.filter(image=img_obj, source__in=["import", "auto"]).delete()
            img_obj._overwritten = True

        if "bbox" not in ann:
            continue
        x, y, w, h = ann["bbox"][:4]
        label = cat_map.get(int(ann.get("category_id", -1)), str(ann.get("category_id")))
        Annotation.objects.create(
            image=img_obj,
            x=float(x), y=float(y), width=float(w), height=float(h),
            label=label,
            source="import",
        )
        created_boxes += 1

    return created_images, created_boxes

# ---------- API view ----------

@method_decorator(csrf_exempt, name="dispatch")  # keep if you don't send CSRF from JS
class ImportDatasetZipAPIView(APIView):
    """
    POST /api/import-dataset/
    form-data:
      - file: <.zip> (required)
      - format: yolo|coco (optional; auto-detect if omitted)
      - overwrite: true|false (default true)
    """
    parser_classes = [parsers.MultiPartParser]

    def post(self, request):
        sid = get_session_id(request)

        z = request.FILES.get("file")
        if not z or not z.name.lower().endswith(".zip"):
            return Response({"error": "Please upload a .zip file."}, status=400)

        # size guard
        if hasattr(z, "size") and z.size and z.size > MAX_ZIP_BYTES:
            return Response({"error": "ZIP too large."}, status=400)

        fmt = (request.POST.get("format") or "").lower()
        overwrite = request.POST.get("overwrite", "true").lower() == "true"

        try:
            with zipfile.ZipFile(z) as zf:
                # cheap file-count guard
                if len(zf.namelist()) > MAX_FILES_IN_ZIP:
                    return Response({"error": "ZIP contains too many files."}, status=400)

                if not fmt:
                    fmt = _detect_format(zf) or ""
                if fmt not in {"yolo", "coco"}:
                    return Response({"error": "Unsupported or unknown format. Use 'yolo' or 'coco'."}, status=400)

                with transaction.atomic():
                    if fmt == "yolo":
                        imgs, boxes = _parse_yolo_and_save(zf, sid, overwrite=overwrite)
                    else:
                        imgs, boxes = _parse_coco_and_save(zf, sid, overwrite=overwrite)

            # build ordered ids for redirect/use in annotate page
            imported_ids = list(
                UploadedImage.objects.filter(session_id=sid)
                .order_by("id")
                .values_list("id", flat=True)
            )
            first_image_id = imported_ids[0] if imported_ids else None

        except zipfile.BadZipFile:
            return Response({"error": "Invalid ZIP file."}, status=400)
        except Exception as e:
            return Response({"error": str(e)}, status=500)

        return Response({
            "status": "success",
            "format": fmt,
            "images_imported": imgs,
            "annotations_imported": boxes,
            "session_id": sid,
            "imported_ids": imported_ids,         
            "first_image_id": first_image_id,     
        }, status=200)
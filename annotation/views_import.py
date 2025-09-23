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
from django.utils.text import get_valid_filename
from PIL import Image


from .models import * 

### FOR UPLOAD DATASETS FUNCTION FILES ###

ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".png"}
MAX_FILES_IN_ZIP = 200           # guard-rail; tune to your needs
MAX_ZIP_BYTES   = 512 * 1024 * 1024  # 512 MB
ALLOWED_LABEL_EXTS = {".txt"}  # YOLO
ALLOWED_JSON_EXTS  = {".json"} # COCO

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

def _session_image_index(sid: str) -> dict[str, UploadedImage]:
    """
    Build mapping using both stem and basename (without path)→ UploadedImage.
    Example:
      '0001' -> ui
      '0001.jpg' -> ui
    """
    idx = {}
    qs = UploadedImage.objects.filter(session_id=sid)
    for ui in qs:
        name = Path(ui.image.name).name  # e.g., '0001.jpg'
        stem = Path(name).stem           # e.g., '0001'
        idx[stem] = ui
        idx[name] = ui
    return idx

def _image_size(ui: UploadedImage) -> tuple[int,int]:
    from django.core.files.storage import default_storage
    with default_storage.open(ui.image.name, "rb") as fh:
        with Image.open(fh) as im:
            return im.size

# ---------- YOLO parser ----------

def _parse_yolo_and_save(zf: zipfile.ZipFile, sid: str, overwrite: bool) -> tuple[int, int]:
    """
    Accepts either:
      - Full YOLO dataset (images/ + labels/)
      - Labels-only zip (just labels/ and maybe classes.txt)
    Will attach to existing session images if images are not in the zip.
    """
    filelist = list(_safe_members(zf))
    created_images = 0
    created_boxes = 0

    # 0) Index any already-uploaded images in this session
    stem_to_imgobj: dict[str, UploadedImage] = _session_image_index(sid)

    # 1) Save images found in the zip (if any)
    for name in filelist:
        if not _is_image(name):
            continue
        src = name
        dst_rel = f"images/{sid}/{Path(name).name}"  # per-session folder
        default_storage.save(dst_rel, ContentFile(zf.read(src)))
        ui = UploadedImage.objects.create(image=dst_rel, session_id=sid)
        # update/override mapping (zip images take precedence for the same stem)
        stem_to_imgobj[Path(name).stem] = ui
        stem_to_imgobj[Path(name).name] = ui
        created_images += 1

    # 2) Load classes
    class_map = _classes_from_txt(zf)  # id -> label

    # 3) Parse labels (works whether or not images were in this zip)
    for name in filelist:
        low = name.lower()
        if not low.endswith(".txt") or low.endswith("classes.txt"):
            continue

        stem = Path(name).stem
        img_obj = stem_to_imgobj.get(stem) or stem_to_imgobj.get(f"{stem}.jpg") or stem_to_imgobj.get(f"{stem}.png")
        if not img_obj:
            # label with no matching image in this session (and not in zip) → skip
            continue

        if overwrite:
            Annotation.objects.filter(image=img_obj, source__in=["import", "auto"]).delete()

        # read actual stored image size (don’t rely on .width/.height fields)
        img_w, img_h = _image_size(img_obj)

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
            )
            created_boxes += 1

    return created_images, created_boxes

# ---------- COCO parser ----------

def _parse_coco_and_save(zf: zipfile.ZipFile, sid: str, overwrite: bool) -> tuple[int, int]:
    """
    Accepts either:
      - COCO images + annotations.json
      - annotations.json only (attach to existing session images by basename)
    """
    # find annotations.json
    anno_name = None
    for n in _safe_members(zf):
        if n.lower().endswith(".json") and "annotation" in n.lower():
            anno_name = n; break
    if not anno_name:
        raise ValueError("COCO annotations.json not found")

    data = json.loads(_read_text(zf, anno_name))
    cat_map = {int(c["id"]): c["name"] for c in data.get("categories", [])}

    # 0) Index existing session images by basename
    basename_idx = _session_image_index(sid)  # contains both stem and basename keys

    # 1) Try to save images from zip if present
    zipnames = set(_safe_members(zf))
    id_to_imgobj: dict[int, UploadedImage] = {}
    created_images = 0
    created_boxes = 0

    for img in data.get("images", []):
        file_name = img.get("file_name", "")
        basename = Path(file_name).name

        # If the zip actually carries the image, save it; else fall back to session image
        candidates = {file_name, f"images/{basename}", basename}
        found = next((c for c in candidates if c in zipnames and _is_image(c)), None)

        if found:
            dst_rel = f"images/{sid}/{basename}"
            default_storage.save(dst_rel, ContentFile(zf.read(found)))
            ui = UploadedImage.objects.create(image=dst_rel, session_id=sid)
            created_images += 1
        else:
            # no image in zip → try to match existing one by basename
            ui = basename_idx.get(basename)

        if ui:
            id_to_imgobj[int(img["id"])] = ui

    # 2) Create boxes where the image exists (newly saved or pre-existing)
    seen_overwrite = set()
    for ann in data.get("annotations", []):
        img_id = int(ann["image_id"])
        img_obj = id_to_imgobj.get(img_id)
        if not img_obj:
            continue

        if overwrite and img_obj.id not in seen_overwrite:
            Annotation.objects.filter(image=img_obj, source__in=["import", "auto"]).delete()
            seen_overwrite.add(img_obj.id)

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

@method_decorator(csrf_exempt, name="dispatch")
class ImportDatasetZipAPIView(APIView):
    """
    POST /import-dataset/
    Accepts EITHER:
      A) file=<.zip>  (YOLO/COCO as before)
      B) files[]=<image, image, ...>  (folder uploads via webkitdirectory)

    Optional:
      - format: yolo|coco (only if sending .zip; otherwise ignored)
      - overwrite: true|false (default true; only applies to annotations case)
    """
    parser_classes = [parsers.MultiPartParser]

    def _save_images_only(self, files, sid):
        imported_ids = []
        count = 0

        if len(files) > MAX_FILES_IN_ZIP:
            # reuse guard; it's just a count cap
            raise ValueError("Too many files in one request.")

        for f in files:
            ext = Path(f.name).suffix.lower()
            if ext not in ALLOWED_IMAGE_EXTS:
                continue

            # sanitize and optionally dedupe filenames
            safe_name = get_valid_filename(Path(f.name).name)
            dst_rel = f"images/{sid}/{safe_name}"

            # if same name repeats, let storage uniquify it:
            path_saved = default_storage.save(dst_rel, ContentFile(f.read()))
            ui = UploadedImage.objects.create(image=path_saved, session_id=sid)
            imported_ids.append(ui.id)
            count += 1

        return count, imported_ids

    def post(self, request):
        sid = get_session_id(request)

        # CASE A: .zip upload (unchanged path)
        z = request.FILES.get("file")
        if z and z.name.lower().endswith(".zip"):
            if hasattr(z, "size") and z.size and z.size > MAX_ZIP_BYTES:
                return Response({"error": "ZIP too large."}, status=400)

            fmt = (request.POST.get("format") or "").lower()
            overwrite = request.POST.get("overwrite", "true").lower() == "true"

            try:
                with zipfile.ZipFile(z) as zf:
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
                "mode": "zip",
                "format": fmt,
                "images_imported": imgs,
                "annotations_imported": boxes,
                "session_id": sid,
                "imported_ids": imported_ids,
                "first_image_id": first_image_id,
            }, status=200)

        # CASE B: folder (many image files)
        files = request.FILES.getlist("files")
        if files:
            try:
                imgs, imported_ids = self._save_images_only(files, sid)
            except Exception as e:
                return Response({"error": str(e)}, status=400)

            first_image_id = imported_ids[0] if imported_ids else None
            return Response({
                "status": "success",
                "mode": "images",
                "images_imported": imgs,
                "annotations_imported": 0,
                "session_id": sid,
                "imported_ids": imported_ids,
                "first_image_id": first_image_id,
            }, status=200)

        # Neither a .zip nor files[]
        return Response({"error": "Provide either 'file' (.zip) or 'files[]' (images)."}, status=400)
    


@method_decorator(csrf_exempt, name="dispatch")
class ImportAnnotationsAPIView(APIView):
    """
    POST /api/import-annotations/
    Accepts:
      A) file=<annotations.zip>         (YOLO/COCO)      
      B) files[]=<*.txt...,classes.txt> (YOLO folder)
      C) file=<annotations.json>        (COCO JSON)
      D) file=<image_stem>.txt          (YOLO single file)  
    """
    
    parser_classes = [parsers.MultiPartParser]

    def post(self, request):
        sid = get_session_id(request)
        overwrite = request.POST.get("overwrite", "true").lower() == "true"
        fmt = (request.POST.get("format") or "").lower()

        # ---------- Helper: build session index ----------
        stem_idx = _session_image_index(sid)  # keys: 'stem' and 'basename' -> UploadedImage

        # ---------- CASE A/C: single file (.zip or .json or .txt) ----------
        single = request.FILES.get("file")
        if single:
            lowname = single.name.lower()

            # A) ZIP (YOLO/COCO) — optional, keep if you still want to support zips
            if lowname.endswith(".zip"):
                try:
                    with zipfile.ZipFile(single) as zf:
                        if not fmt:
                            fmt = _detect_format(zf) or ""
                        if fmt not in {"yolo", "coco"}:
                            return Response({"error": "Unknown format in zip."}, status=400)

                        with transaction.atomic():
                            if fmt == "yolo":
                                imgs, boxes, diag = _parse_yolo_and_save(zf, sid, overwrite=overwrite, session_index=stem_idx)
                            else:
                                imgs, boxes, diag = _parse_coco_and_save(zf, sid, overwrite=overwrite, session_index=stem_idx)
                except zipfile.BadZipFile:
                    return Response({"error": "Invalid ZIP."}, status=400)

                ids = list(UploadedImage.objects.filter(session_id=sid).order_by("id").values_list("id", flat=True))
                return Response({
                    "status": "success", "mode": "zip", "format": fmt,
                    "images_imported": imgs, "annotations_imported": boxes,
                    "matched_labels": diag.get("matched_labels", 0),
                    "unmatched_labels": diag.get("unmatched_labels", 0),
                    "imported_ids": ids, "first_image_id": ids[0] if ids else None
                }, status=200)

            # C) Single COCO JSON
            if lowname.endswith(".json"):
                # Wrap into a pseudo-zip the COCO parser can read
                data = json.loads(single.read().decode("utf-8", errors="replace"))

                # Minimal inline COCO handler: match by basename to session images
                cat_map = {int(c["id"]): c.get("name", str(c["id"])) for c in data.get("categories", [])}

                # Build image_id -> UploadedImage based on file_name basename
                id_to_imgobj = {}
                created_images = 0
                created_boxes = 0
                matched = 0
                unmatched = 0

                # Try to match each image by basename to session
                for img in data.get("images", []):
                    basename = Path(img.get("file_name", "")).name
                    ui = stem_idx.get(basename)
                    if ui:
                        id_to_imgobj[int(img["id"])] = ui

                seen_overwrite = set()
                for ann in data.get("annotations", []):
                    img_id = int(ann.get("image_id", -1))
                    ui = id_to_imgobj.get(img_id)
                    if not ui:
                        unmatched += 1
                        continue

                    if overwrite and ui.id not in seen_overwrite:
                        Annotation.objects.filter(image=ui, source__in=["import","auto"]).delete()
                        seen_overwrite.add(ui.id)

                    bbox = ann.get("bbox")
                    if not bbox or len(bbox) < 4:
                        continue
                    x, y, w, h = map(float, bbox[:4])
                    label = cat_map.get(int(ann.get("category_id", -1)), str(ann.get("category_id")))
                    Annotation.objects.create(
                        image=ui, x=x, y=y, width=w, height=h,
                        label=label, source="import",
                    )
                    created_boxes += 1
                    matched += 1

                ids = list(UploadedImage.objects.filter(session_id=sid).order_by("id").values_list("id", flat=True))
                return Response({
                    "status": "success", "mode": "coco-json", "format": "coco",
                    "images_imported": created_images, "annotations_imported": created_boxes,
                    "matched_labels": matched, "unmatched_labels": unmatched,
                    "imported_ids": ids, "first_image_id": ids[0] if ids else None
                }, status=200)

            # D) NEW: Single YOLO TXT (for one image)
            if Path(lowname).suffix in ALLOWED_LABEL_EXTS:
                stem = Path(lowname).stem
                ui = stem_idx.get(stem) or stem_idx.get(f"{stem}.jpg") or stem_idx.get(f"{stem}.png")
                if not ui:
                    return Response({"error": f"No image found in current session matching '{stem}'."}, status=400)

                if overwrite:
                    Annotation.objects.filter(image=ui, source__in=["import","auto"]).delete()

                img_w, img_h = _image_size(ui)
                txt = single.read().decode("utf-8", errors="replace")

                created_boxes = 0
                for ln in txt.splitlines():
                    ln = ln.strip()
                    if not ln: continue
                    parts = ln.split()
                    if len(parts) < 5: continue
                    cls_id = int(float(parts[0]))
                    x_c = float(parts[1]); y_c = float(parts[2])
                    w_n = float(parts[3]); h_n = float(parts[4])

                    w = w_n * img_w; h = h_n * img_h
                    x = (x_c * img_w) - (w / 2.0)
                    y = (y_c * img_h) - (h / 2.0)

                    Annotation.objects.create(
                        image=ui, x=x, y=y, width=w, height=h,
                        label=str(cls_id),  # no classes.txt here; store numeric id as string
                        source="import",
                    )
                    created_boxes += 1

                ids = list(UploadedImage.objects.filter(session_id=sid).order_by("id").values_list("id", flat=True))
                return Response({
                    "status": "success", "mode": "yolo-single", "format": "yolo",
                    "images_imported": 0, "annotations_imported": created_boxes,
                    "matched_labels": created_boxes, "unmatched_labels": 0,
                    "imported_ids": ids, "first_image_id": ids[0] if ids else None
                }, status=200)

        # ---------- CASE B: YOLO labels folder (files[]=...) ----------
        files = request.FILES.getlist("files")
        if files:
            label_files = []
            classes_txt = None
            for f in files:
                low = f.name.lower()
                if low.endswith("classes.txt"):
                    classes_txt = f
                elif Path(low).suffix in ALLOWED_LABEL_EXTS:
                    label_files.append(f)

            if not label_files and not classes_txt:
                return Response({"error": "No YOLO label files (.txt) found."}, status=400)

            # Build class map if classes.txt provided
            class_map = {}
            if classes_txt is not None:
                text = classes_txt.read().decode("utf-8", errors="replace")
                names = [ln.strip() for ln in text.splitlines() if ln.strip()]
                class_map = {i: c for i, c in enumerate(names)}

            created_boxes = 0
            overwritten = set()
            matched = 0
            unmatched = 0

            for f in label_files:
                stem = Path(f.name).stem
                ui = stem_idx.get(stem) or stem_idx.get(f"{stem}.jpg") or stem_idx.get(f"{stem}.png")
                if not ui:
                    unmatched += 1
                    continue

                if overwrite and ui.id not in overwritten:
                    Annotation.objects.filter(image=ui, source__in=["import","auto"]).delete()
                    overwritten.add(ui.id)

                img_w, img_h = _image_size(ui)

                text = f.read().decode("utf-8", errors="replace")
                for ln in text.splitlines():
                    ln = ln.strip()
                    if not ln: continue
                    parts = ln.split()
                    if len(parts) < 5: continue
                    cls_id = int(float(parts[0]))
                    x_c = float(parts[1]); y_c = float(parts[2])
                    w_n = float(parts[3]); h_n = float(parts[4])

                    w = w_n * img_w; h = h_n * img_h
                    x = (x_c * img_w) - (w / 2.0)
                    y = (y_c * img_h) - (h / 2.0)

                    label = class_map.get(cls_id, str(cls_id))
                    Annotation.objects.create(
                        image=ui, x=x, y=y, width=w, height=h,
                        label=label, source="import",
                    )
                    created_boxes += 1
                matched += 1  # this label file matched an image

            ids = list(UploadedImage.objects.filter(session_id=sid).order_by("id").values_list("id", flat=True))
            return Response({
                "status": "success", "mode": "yolo-folder", "format": "yolo",
                "images_imported": 0, "annotations_imported": created_boxes,
                "matched_labels": matched, "unmatched_labels": unmatched,
                "imported_ids": ids, "first_image_id": ids[0] if ids else None
            }, status=200)

        # ---------- No recognized payload ----------
        return Response({"error": "Provide YOLO labels as 'files[]' (folder) or 'file=<label.txt>' (single), or COCO 'file=<annotations.json>'."}, status=400)
import json, zipfile, os
from pathlib import Path
import yaml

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

import logging, time, traceback, json, zipfile
from pathlib import Path
from django.conf import settings
import re

logger = logging.getLogger(__name__)



from .models import * 

### FOR UPLOAD DATASETS FUNCTION FILES ###

ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".png"}
MAX_FILES_IN_ZIP = 200           # guard-rail; tune to your needs
MAX_ZIP_BYTES   = 512 * 1024 * 1024  # 512 MB
ALLOWED_LABEL_EXTS = {".txt"}  # YOLO
ALLOWED_JSON_EXTS  = {".json"} # COCO
ALLOWED_YAML_EXTS = {".yaml", ".yml"}

# ---------- helpers ----------
def _norm_name(name: str) -> str:
    return Path(name).name.lower()

def _norm_stem(name: str) -> str:
    return Path(name).stem.lower()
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
    idx = {}
    qs = UploadedImage.objects.filter(session_id=sid)
    for ui in qs:
        base = Path(ui.image.name).name.lower()  # e.g., 'xxx.rf.hash.jpg'
        stem = Path(base).stem.lower()
        idx[base] = ui
        idx[stem] = ui
        for ex in (".jpg", ".jpeg", ".png"):
            idx[f"{stem}{ex}"] = ui
        # NEW: index by rf-hash if present
        h = _rf_hash(base)
        if h:
            idx[f"rf:{h}"] = ui
    return idx

def _image_size(ui: UploadedImage) -> tuple[int,int]:
    from django.core.files.storage import default_storage
    with default_storage.open(ui.image.name, "rb") as fh:
        with Image.open(fh) as im:
            return im.size
        
def _create_import_box(ui: UploadedImage, x: float, y: float, w: float, h: float, label) -> bool:
    """Validate + clamp bbox to image bounds, then save."""
    W, H = _image_size(ui)
    if w <= 0 or h <= 0:
        return False
    # clamp to image bounds
    if x < 0:
        w += x
        x = 0
    if y < 0:
        h += y
        y = 0
    if x + w > W:
        w = W - x
    if y + h > H:
        h = H - y
    if w <= 0 or h <= 0:
        return False

    Annotation.objects.create(
        image=ui, x=float(x), y=float(y), width=float(w), height=float(h),
        label=str(label), source="import",
    )
    return True


def _rf_hash(name: str) -> str | None:
    """
    Extracts the Roboflow-like suffix hash from names:
    e.g. 'foo_jpg.rf.abcdef123.jpg' -> 'abcdef123'
    Works on full names or stems.
    """
    m = re.search(r"\.rf\.([0-9a-fA-F]+)", name.lower())
    return m.group(1) if m else None

def _normalize_label_stem(stem: str) -> str:
    """
    Light normalization for YOLO label stems:
    - lowercase
    - strip trailing image extension tokens embedded in the stem (e.g., '_jpg', '_png', '_jpeg')
    - unify '-' and '_' (optional)
    """
    s = stem.lower()
    # remove embedded format tokens before .rf. if present
    s = re.sub(r"_(jpg|jpeg|png)(?=\.rf\.)", "", s)
    # optional: treat '-' and '_' as equivalent
    # s = s.replace("-", "_")
    return s


def _classes_from_yaml_dict(d: dict) -> dict[int, str]:
    """
    Supports typical YOLO data.yaml formats:
      names: ["car","bus","truck"]  OR  names: {0:"car",1:"bus"}
    """
    if not isinstance(d, dict):
        return {}
    names = d.get("names")
    if isinstance(names, list):
        return {i: str(n) for i, n in enumerate(names)}
    if isinstance(names, dict):
        out = {}
        for k, v in names.items():
            try:
                out[int(k)] = str(v)
            except Exception:
                pass
        return out
    return {}

def _class_map_from_session(request):
    names = request.session.get("yolo_class_names")
    if isinstance(names, list) and names:
        return {i: n for i, n in enumerate(names)}
    return {}

def handle_yolo_yaml(file_obj):
    """Parse YOLO data.yaml and return class list."""
    text = file_obj.read().decode("utf-8", errors="replace")
    data = yaml.safe_load(text) or {}
    names = data.get("names")

    if isinstance(names, dict):
        # handles both {0:"car", 1:"bus"} and {"0":"car", "1":"bus"}
        keys = sorted(map(int, names.keys()))
        names = [names[str(k)] if str(k) in names else names[k] for k in keys]

    if not isinstance(names, list):
        raise ValueError("data.yaml must define `names` as list or dict.")

    return names

# ---------- YOLO parser ----------

def _parse_yolo_and_save(zf: zipfile.ZipFile, sid: str, overwrite: bool) -> tuple[int, int, dict]:
    """
    Accepts either:
      - Full YOLO dataset (images/ + labels/)
      - Labels-only zip (labels/ and maybe classes.txt)
    Will attach to existing session images if images are not in the zip.
    Returns: (created_images, created_boxes, diag)
      diag = {"matched_labels": int, "unmatched_labels": int, "invalid_rows": int}
    """
    filelist = list(_safe_members(zf))
    created_images = 0
    created_boxes = 0
    invalid_rows = 0
    unmatched = 0
    matched = 0

    stem_to_imgobj: dict[str, UploadedImage] = _session_image_index(sid)

    # (1) Save any images present in zip
    for name in filelist:
        if not _is_image(name):
            continue
        dst_rel = f"images/{sid}/{Path(name).name}"
        default_storage.save(dst_rel, ContentFile(zf.read(name)))
        ui = UploadedImage.objects.create(image=dst_rel, session_id=sid)
        # refresh index entries for this stem/basename
        stem = _norm_stem(name)
        base = _norm_name(name)
        stem_to_imgobj[stem] = ui
        stem_to_imgobj[base] = ui
        for ex in (".jpg", ".jpeg", ".png"):
            stem_to_imgobj[f"{stem}{ex}"] = ui
        created_images += 1

    # (2) Classes map
    class_map_txt  = _classes_from_txt(zf)
    class_map_yaml = _classes_from_yaml_in_zip(zf)
    class_map = {**class_map_yaml, **class_map_txt}

    # (3) Labels
    for name in filelist:
        low = name.lower()
        if not low.endswith(".txt") or low.endswith("classes.txt"):
            continue

        stem = Path(name).stem.lower()
        img_obj = (stem_to_imgobj.get(stem) or
                   stem_to_imgobj.get(f"{stem}.jpg") or
                   stem_to_imgobj.get(f"{stem}.jpeg") or
                   stem_to_imgobj.get(f"{stem}.png"))
        if not img_obj:
            unmatched += 1
            continue

        if overwrite:
            Annotation.objects.filter(image=img_obj, source__in=["import", "auto"]).delete()

        img_w, img_h = _image_size(img_obj)

        for ln in _read_text(zf, name).splitlines():
            ln = ln.strip()
            if not ln:
                continue
            parts = ln.split()
            if len(parts) < 5:
                invalid_rows += 1
                continue

            cls_id = int(float(parts[0]))
            x_c = float(parts[1]); y_c = float(parts[2])
            w_n = float(parts[3]); h_n = float(parts[4])

            w = w_n * img_w
            h = h_n * img_h
            x = (x_c * img_w) - (w / 2.0)
            y = (y_c * img_h) - (h / 2.0)

            label = class_map.get(cls_id, str(cls_id))

            if _create_import_box(img_obj, x, y, w, h, label):
                created_boxes += 1
            else:
                invalid_rows += 1
        matched += 1

    diag = {"matched_labels": matched, "unmatched_labels": unmatched, "invalid_rows": invalid_rows}
    return created_images, created_boxes, diag


def _parse_coco_and_save(zf: zipfile.ZipFile, sid: str, overwrite: bool) -> tuple[int, int, dict]:
    """
    Accepts either:
      - COCO images + annotations.json
      - annotations.json only (attach to existing session images by basename)
    Returns: (created_images, created_boxes, diag)
      diag = {"matched_labels": int, "unmatched_labels": int, "invalid_rows": int}
    """
    # find annotations.json
    anno_name = None
    for n in _safe_members(zf):
        if n.lower().endswith(".json") and "annotation" in n.lower():
            anno_name = n
            break
    if not anno_name:
        raise ValueError("COCO annotations.json not found")

    data = json.loads(_read_text(zf, anno_name))
    cat_map = {int(c["id"]): c.get("name", str(c["id"])) for c in data.get("categories", [])}

    basename_idx = _session_image_index(sid)
    zipnames = set(_safe_members(zf))

    id_to_imgobj: dict[int, UploadedImage] = {}
    created_images = 0
    created_boxes = 0
    invalid_rows = 0
    unmatched = 0
    matched_img_ids = set()

    # (1) Ensure images are available (save from zip if present; otherwise match existing)
    for img in data.get("images", []):
        file_name = img.get("file_name", "")
        basename = Path(file_name).name
        candidates = {file_name, f"images/{basename}", basename}

        found = next((c for c in candidates if c in zipnames and _is_image(c)), None)
        if found:
            dst_rel = f"images/{sid}/{basename}"
            default_storage.save(dst_rel, ContentFile(zf.read(found)))
            ui = UploadedImage.objects.create(image=dst_rel, session_id=sid)
            created_images += 1
        else:
            ui = basename_idx.get(basename)

        if ui:
            id_to_imgobj[int(img["id"])] = ui

    # (2) Create boxes for images we have
    seen_overwrite = set()
    for ann in data.get("annotations", []):
        img_id = int(ann.get("image_id", -1))
        img_obj = id_to_imgobj.get(img_id)
        if not img_obj:
            unmatched += 1
            continue

        if overwrite and img_obj.id not in seen_overwrite:
            Annotation.objects.filter(image=img_obj, source__in=["import", "auto"]).delete()
            seen_overwrite.add(img_obj.id)

        bbox = ann.get("bbox")
        if not bbox or len(bbox) < 4:
            invalid_rows += 1
            continue

        x, y, w, h = map(float, bbox[:4])
        label = cat_map.get(int(ann.get("category_id", -1)), str(ann.get("category_id")))

        if _create_import_box(img_obj, x, y, w, h, label):
            created_boxes += 1
            matched_img_ids.add(img_obj.id)
        else:
            invalid_rows += 1

    diag = {
        "matched_labels": len(matched_img_ids),
        "unmatched_labels": unmatched,
        "invalid_rows": invalid_rows,
    }
    return created_images, created_boxes, diag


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
    

# ===========================================================
#                    ANNOTATIONS IMPORT
# ===========================================================
@method_decorator(csrf_exempt, name="dispatch")
class ImportAnnotationsAPIView(APIView):
    parser_classes = [parsers.MultiPartParser]

    def post(self, request):
        t0 = time.time()
        req_id = f"imp-{int(t0*1000)}"
        try:
            overwrite = request.POST.get("overwrite", "true").lower() == "true"
            require_match = request.POST.get("require_match", "true").lower() == "true"
            ignore_invalid = request.POST.get("ignore_invalid", "true").lower() == "true"
            fmt = (request.POST.get("format") or "").lower()

            files_keys = list(request.FILES.keys())
            files_counts = {k: len(request.FILES.getlist(k)) for k in files_keys}
            post_keys = list(request.POST.keys())
            logger.info("[%s] ImportAnnotations POST start | POST=%s | FILES=%s", req_id, post_keys, files_counts)
            logger.debug("[%s] Flags | overwrite=%s require_match=%s ignore_invalid=%s fmt=%s",
                         req_id, overwrite, require_match, ignore_invalid, fmt)

            sid = get_session_id(request)
            stem_idx = _session_image_index(sid)
            session_img_count = UploadedImage.objects.filter(session_id=sid).count()
            logger.info("[%s] session images count=%s", req_id, session_img_count)
            if stem_idx:
                logger.debug("[%s] session index keys sample=%s", req_id, list(stem_idx.keys())[:20])
            else:
                logger.debug("[%s] session index is EMPTY", req_id)

            # -------- single payload: .zip / .json / .yaml / .txt --------
            single = request.FILES.get("file")
            if single:
                lowname = single.name.lower()
                logger.info("[%s] Single file branch | name=%s size=%s", req_id, lowname, getattr(single, 'size', '?'))

                # ZIP (YOLO/COCO)
                if lowname.endswith(".zip"):
                    try:
                        with zipfile.ZipFile(single) as zf:
                            if not fmt:
                                detected = _detect_format(zf) or ""
                                logger.info("[%s] ZIP detected format='%s'", req_id, detected)
                                fmt = detected
                            if fmt not in {"yolo", "coco"}:
                                return Response({"error": "Unknown format in zip."}, status=400)
                            with transaction.atomic():
                                if fmt == "yolo":
                                    imgs, boxes, diag = _parse_yolo_and_save(zf, sid, overwrite=overwrite)
                                else:
                                    imgs, boxes, diag = _parse_coco_and_save(zf, sid, overwrite=overwrite)
                    except zipfile.BadZipFile:
                        logger.exception("[%s] BadZipFile while reading zip", req_id)
                        return Response({"error": "Invalid ZIP."}, status=400)

                    updated = (Annotation.objects
                               .filter(image__session_id=sid, source="import")
                               .values("image_id")
                               .annotate(count=models.Count("id"))
                               .order_by("image_id"))
                    updated_summary = [{"image_id": r["image_id"], "count": r["count"]} for r in updated]
                    ids = list(UploadedImage.objects.filter(session_id=sid).order_by("id").values_list("id", flat=True))
                    first_image_id = (updated_summary[0]["image_id"] if updated_summary else (ids[0] if ids else None))

                    if require_match and diag.get("unmatched_labels", 0) > 0 and boxes == 0:
                        return Response({"error": "No matching images for provided annotations.",
                                         "unmatched_labels": diag.get("unmatched_labels", 0)}, status=400)

                    resp = {
                        "status": "success", "mode": "zip", "format": fmt,
                        "images_imported": imgs, "annotations_imported": boxes,
                        "matched_labels": diag.get("matched_labels", 0),
                        "unmatched_labels": diag.get("unmatched_labels", 0),
                        "invalid_rows": 0 if (request.POST.get("ignore_invalid","true").lower()=="true") else diag.get("invalid_rows", 0),
                        "updated": updated_summary,
                        "imported_ids": ids, "first_image_id": first_image_id
                    }
                    if settings.DEBUG and diag.get("invalid_examples"):
                        resp["invalid_examples"] = diag["invalid_examples"]
                    return Response(resp, status=200)

                # COCO JSON
                if lowname.endswith(".json"):
                    data = json.loads(single.read().decode("utf-8", errors="replace"))

                    # COCO category map from file
                    cat_map = {int(c["id"]): c.get("name", str(c["id"])) for c in data.get("categories", [])}

                    # NEW: fallback map from previously uploaded data.yaml (session)
                    class_map = _class_map_from_session(request)  # ← ensure this helper exists

                    id_to_imgobj = {}
                    created_boxes = 0
                    matched = 0
                    unmatched = 0
                    invalid_rows = 0
                    bad_examples = []

                    for img in data.get("images", []):
                        basename = Path(img.get("file_name", "")).name.lower()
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
                            Annotation.objects.filter(image=ui, source__in=["import", "auto"]).delete()
                            seen_overwrite.add(ui.id)

                        bbox = ann.get("bbox")
                        if not bbox or len(bbox) < 4:
                            if not ignore_invalid:
                                invalid_rows += 1
                                if len(bad_examples) < 5:
                                    bad_examples.append({"file": single.name, "line": "missing/short bbox"})
                            continue

                        x, y, w, h = map(float, bbox[:4])
                        if w <= 0 or h <= 0:
                            if not ignore_invalid:
                                invalid_rows += 1
                                if len(bad_examples) < 5:
                                    bad_examples.append({"file": single.name, "line": f"non-positive bbox {bbox[:4]}"} )
                            continue

                        cat_id_raw = ann.get("category_id", -1)
                        try:
                            cat_id = int(cat_id_raw)
                        except (TypeError, ValueError):
                            cat_id = -1

                        # Label resolution with fallbacks
                        if cat_id in cat_map:
                            label = cat_map[cat_id]
                        elif cat_id in class_map:
                            label = class_map[cat_id]
                        else:
                            label = str(cat_id_raw)

                        if Annotation.objects.create(image=ui, x=x, y=y, width=w, height=h, label=label, source="import"):
                            created_boxes += 1
                            matched += 1
                        else:
                            if not ignore_invalid:
                                invalid_rows += 1

                    updated = (Annotation.objects
                               .filter(image__session_id=sid, source="import")
                               .values("image_id")
                               .annotate(count=models.Count("id"))
                               .order_by("image_id"))
                    updated_summary = [{"image_id": r["image_id"], "count": r["count"]} for r in updated]
                    ids = list(UploadedImage.objects.filter(session_id=sid).order_by("id").values_list("id", flat=True))
                    first_image_id = (updated_summary[0]["image_id"] if updated_summary else (ids[0] if ids else None))

                    if require_match and unmatched > 0 and created_boxes == 0:
                        return Response({"error": "No matching images for provided annotations.",
                                         "unmatched_labels": unmatched}, status=400)

                    resp = {
                        "status": "success", "mode": "coco-json", "format": "coco",
                        "images_imported": 0, "annotations_imported": created_boxes,
                        "matched_labels": matched, "unmatched_labels": unmatched,
                        "invalid_rows": invalid_rows if not ignore_invalid else 0,
                        "updated": updated_summary,
                        "imported_ids": ids, "first_image_id": first_image_id
                    }
                    if settings.DEBUG and bad_examples:
                        resp["invalid_examples"] = bad_examples
                    return Response(resp, status=200)

                # Single YOLO data.yaml
                if Path(lowname).suffix in ALLOWED_YAML_EXTS:
                    try:
                        class_names = handle_yolo_yaml(single)
                        request.session["yolo_class_names"] = class_names  # persist
                        request.session.modified = True
                        # Optional: keep it for a week
                        # request.session.set_expiry(60*60*24*7)
                        logger.info("[%s] data.yaml parsed | classes=%s", req_id, class_names)
                        return Response({
                            "status": "success", "mode": "yolo-yaml", "format": "yolo",
                            "classes": class_names
                        }, status=200)
                    except Exception as e:
                        logger.exception("[%s] Failed parsing data.yaml", req_id)
                        return Response({"error": f"Failed to parse data.yaml: {e}"}, status=400)

                # Single YOLO TXT (one image)
                if Path(lowname).suffix in ALLOWED_LABEL_EXTS:
                    stem = Path(lowname).stem.lower()
                    # rf first
                    h = _rf_hash(lowname) or _rf_hash(stem)
                    ui = stem_idx.get(f"rf:{h}") if h else None
                    if not ui:
                        s = _normalize_label_stem(stem)
                        ui = (stem_idx.get(s) or
                              stem_idx.get(f"{s}.jpg") or
                              stem_idx.get(f"{s}.jpeg") or
                              stem_idx.get(f"{s}.png"))
                        if not ui and ("-" in s or "_" in s):
                            alt = s.replace("-", "_")
                            ui = (stem_idx.get(alt) or
                                  stem_idx.get(f"{alt}.jpg") or
                                  stem_idx.get(f"{alt}.jpeg") or
                                  stem_idx.get(f"{alt}.png"))
                    if not ui:
                        return Response({"error": f"No image found in current session matching '{stem}'."}, status=400)

                    if overwrite:
                        Annotation.objects.filter(image=ui, source__in=["import","auto"]).delete()

                    img_w, img_h = _image_size(ui)
                    txt = single.read().decode("utf-8", errors="replace")
                    created_boxes = 0
                    invalid_rows = 0

                    # NEW: pick up saved class names (if any)
                    class_map = _class_map_from_session(request)

                    for raw in txt.splitlines():
                        ln = raw.strip()
                        if not ln or ln.startswith("#"):
                            continue
                        parts = ln.split()
                        if len(parts) < 5:
                            if not ignore_invalid: invalid_rows += 1
                            continue
                        try:
                            cls_id = int(float(parts[0]))
                            x_c = float(parts[1]); y_c = float(parts[2])
                            w_n = float(parts[3]); h_n = float(parts[4])
                        except ValueError:
                            if not ignore_invalid: invalid_rows += 1
                            continue

                        w = w_n * img_w; h = h_n * img_h
                        x = (x_c * img_w) - (w / 2.0)
                        y = (y_c * img_h) - (h / 2.0)

                        # NEW: map id → name if available
                        label = class_map.get(cls_id, str(cls_id))

                        if Annotation.objects.create(image=ui, x=x, y=y, width=w, height=h, label=label, source="import"):
                            created_boxes += 1
                        else:
                            if not ignore_invalid: invalid_rows += 1

                    updated = (Annotation.objects
                               .filter(image__session_id=sid, source="import")
                               .values("image_id")
                               .annotate(count=models.Count("id"))
                               .order_by("image_id"))
                    updated_summary = [{"image_id": r["image_id"], "count": r["count"]} for r in updated]
                    ids = list(UploadedImage.objects.filter(session_id=sid).order_by("id").values_list("id", flat=True))
                    first_image_id = (updated_summary[0]["image_id"] if updated_summary else (ids[0] if ids else None))

                    resp = {
                        "status": "success", "mode": "yolo-single", "format": "yolo",
                        "images_imported": 0, "annotations_imported": created_boxes,
                        "matched_labels": created_boxes, "unmatched_labels": 0,
                        "invalid_rows": invalid_rows if not ignore_invalid else 0,
                        "updated": updated_summary,
                        "imported_ids": ids, "first_image_id": first_image_id
                    }
                    return Response(resp, status=200)

            # -------- folder of YOLO label files (and optional data.yaml/classes.txt) --------
            files = request.FILES.getlist("files")
            if files:
                logger.info("[%s] YOLO folder branch | file_count=%s", req_id, len(files))
                label_files, classes_txt, yaml_file = [], None, None

                for f in files:
                    low = f.name.lower()
                    if low.endswith("classes.txt"):
                        classes_txt = f
                    elif Path(low).suffix in ALLOWED_LABEL_EXTS:
                        label_files.append(f)
                    elif Path(low).suffix in ALLOWED_YAML_EXTS:
                        yaml_file = f  # data.yaml

                if not label_files and not classes_txt and not yaml_file:
                    return Response({"error": "No YOLO label files (.txt) or data.yaml found."}, status=400)

                # sample incoming stems
                logger.debug("[%s] incoming label stems sample=%s",
                             req_id, [Path(f.name).stem.lower() for f in label_files[:20]])

                # Build class map (id -> name) from data.yaml or classes.txt (priority: yaml > classes.txt)
                class_map = {}
                if yaml_file is not None:
                    try:
                        names = handle_yolo_yaml(yaml_file)
                        yaml_file.seek(0)
                        class_map = {i: n for i, n in enumerate(names)}
                        # persist for later rendering elsewhere
                        request.session["yolo_class_names"] = names
                        request.session.modified = True
                        logger.debug("[%s] data.yaml loaded | classes=%s", req_id, len(class_map))
                    except Exception:
                        logger.warning("[%s] Failed to parse data.yaml in folder", req_id)

                if not class_map and classes_txt is not None:
                    text = classes_txt.read().decode("utf-8", errors="replace")
                    names = [ln.strip() for ln in text.splitlines() if ln.strip()]
                    class_map = {i: c for i, c in enumerate(names)}
                    logger.debug("[%s] classes.txt loaded | classes=%s", req_id, len(class_map))

                # NEW: fallback to session-stored classes if no yaml/classes.txt present
                if not class_map:
                    class_map = _class_map_from_session(request)
                    if class_map:
                        logger.debug("[%s] using session-stored classes | classes=%s", req_id, len(class_map))

                created_boxes = 0
                matched = 0
                unmatched = 0
                invalid_rows = 0
                overwritten = set()
                unmatched_names = []
                bad_examples = []
                per_file_stats = {}

                for f in label_files:
                    original_name = f.name
                    stem = Path(original_name).stem.lower()

                    # rf-hash first
                    h = _rf_hash(original_name) or _rf_hash(stem)
                    ui = stem_idx.get(f"rf:{h}") if h else None
                    if not ui:
                        s = _normalize_label_stem(stem)
                        ui = (stem_idx.get(s) or
                              stem_idx.get(f"{s}.jpg") or
                              stem_idx.get(f"{s}.jpeg") or
                              stem_idx.get(f"{s}.png"))
                        if not ui and ("-" in s or "_" in s):
                            alt = s.replace("-", "_")
                            ui = (stem_idx.get(alt) or
                                  stem_idx.get(f"{alt}.jpg") or
                                  stem_idx.get(f"{alt}.jpeg") or
                                  stem_idx.get(f"{alt}.png"))

                    if not ui:
                        unmatched += 1
                        unmatched_names.append(original_name)
                        continue

                    if overwrite and ui.id not in overwritten:
                        Annotation.objects.filter(image=ui, source__in=["import","auto"]).delete()
                        overwritten.add(ui.id)

                    img_w, img_h = _image_size(ui)
                    stats = {"lines": 0, "empty": 0, "invalid": 0, "created": 0}
                    text = f.read().decode("utf-8", errors="replace")
                    for raw in text.splitlines():
                        stats["lines"] += 1
                        ln = raw.strip()
                        if not ln or ln.startswith("#"):
                            stats["empty"] += 1
                            continue
                        parts = ln.split()
                        if len(parts) < 5:
                            if not ignore_invalid:
                                invalid_rows += 1
                                stats["invalid"] += 1
                                if len(bad_examples) < 5:
                                    bad_examples.append({"file": f.name, "line": raw})
                            continue
                        try:
                            cls_id = int(float(parts[0]))
                            x_c = float(parts[1]); y_c = float(parts[2])
                            w_n = float(parts[3]); h_n = float(parts[4])
                        except ValueError:
                            if not ignore_invalid:
                                invalid_rows += 1
                                stats["invalid"] += 1
                                if len(bad_examples) < 5:
                                    bad_examples.append({"file": f.name, "line": raw})
                            continue

                        w = w_n * img_w; h = h_n * img_h
                        x = (x_c * img_w) - (w / 2.0)
                        y = (y_c * img_h) - (h / 2.0)

                        label = class_map.get(cls_id, str(cls_id))
                        if Annotation.objects.create(image=ui, x=x, y=y, width=w, height=h, label=label, source="import"):
                            created_boxes += 1
                            stats["created"] += 1
                        else:
                            if not ignore_invalid:
                                invalid_rows += 1
                                stats["invalid"] += 1
                                if len(bad_examples) < 5:
                                    bad_examples.append({"file": f.name, "line": raw})
                    per_file_stats[f.name] = stats
                    matched += 1

                logger.info("[%s] YOLO folder done | boxes=%s matched_files=%s unmatched_files=%s invalid_rows=%s",
                            req_id, created_boxes, matched, unmatched, invalid_rows)

                updated = (Annotation.objects
                           .filter(image__session_id=sid, source="import")
                           .values("image_id")
                           .annotate(count=models.Count("id"))
                           .order_by("image_id"))
                updated_summary = [{"image_id": r["image_id"], "count": r["count"]} for r in updated]
                ids = list(UploadedImage.objects.filter(session_id=sid).order_by("id").values_list("id", flat=True))
                first_image_id = (updated_summary[0]["image_id"] if updated_summary else (ids[0] if ids else None))

                if require_match and unmatched > 0 and created_boxes == 0:
                    return Response({"error": "No matching images for provided annotations.",
                                     "unmatched_labels": unmatched,
                                     "sample_unmatched": unmatched_names[:10]}, status=400)

                resp = {
                    "status": "success", "mode": "yolo-folder", "format": "yolo",
                    "images_imported": 0, "annotations_imported": created_boxes,
                    "matched_labels": matched, "unmatched_labels": unmatched,
                    "invalid_rows": invalid_rows if not ignore_invalid else 0,
                    "updated": updated_summary,
                    "imported_ids": ids, "first_image_id": first_image_id
                }
                if settings.DEBUG:
                    resp["per_file_stats_sample"] = list(per_file_stats.items())[:5]
                    if bad_examples:
                        resp["invalid_examples"] = bad_examples
                return Response(resp, status=200)

            # -------- nothing recognized --------
            return Response({"error": "Provide YOLO labels as 'files[]' (folder) or 'file=<label.txt>' (single), or COCO 'file=<annotations.json>' / 'file=<annotations.zip>' / YOLO 'file=<data.yaml>'."}, status=400)

        except Exception:
            logger.exception("[%s] Unhandled error in import-annotations", req_id)
            payload = {"error": "Server error while importing annotations."}
            if settings.DEBUG:
                payload["trace"] = traceback.format_exc(limit=2)
            return Response(payload, status=500)
        finally:
            logger.info("[%s] ImportAnnotations POST finished in %.3fs", req_id, time.time() - t0)
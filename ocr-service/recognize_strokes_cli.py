import sys
import os
import math
import json
import time
import zlib
import struct
import base64
from pathlib import Path
from typing import List, Dict, Any, Tuple, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))


def _get_configured_provider(override: Optional[str] = None) -> str:
    prov = (override or os.getenv("HWR_PROVIDER") or "textract").lower().strip()
    if prov in ("google_vision", "azure"):
        raise ValueError(
            f"Unsupported HWR_PROVIDER '{prov}'. Google OCR and Azure OCR have been removed. "
            "Use 'textract' (default) or 'paddle' (secondary)."
        )
    if prov not in ("textract", "paddle", "paddleocr", "hybrid", "easyocr", "mock"):
        raise ValueError(f"Unsupported HWR_PROVIDER '{prov}'.")
    return "paddle" if prov == "paddleocr" else prov


def _encode_rgb_png(width: int, height: int, rgb_bytes: bytearray) -> bytes:
    """Encodes a raw RGB buffer (width * height * 3) into a valid lossless PNG binary using stdlib zlib."""
    def make_chunk(chunk_type: bytes, data: bytes) -> bytes:
        chunk = chunk_type + data
        return struct.pack(">I", len(data)) + chunk + struct.pack(">I", zlib.crc32(chunk) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw_rows = bytearray()
    row_stride = width * 3
    for y in range(height):
        raw_rows.append(0)  # Filter type 0 (None)
        start = y * row_stride
        raw_rows.extend(rgb_bytes[start : start + row_stride])

    compressed = zlib.compress(bytes(raw_rows), level=6)
    return (
        b"\x89PNG\r\n\x1a\n"
        + make_chunk(b"IHDR", ihdr)
        + make_chunk(b"IDAT", compressed)
        + make_chunk(b"IEND", b"")
    )


def _draw_thick_line(
    buf: bytearray, width: int, height: int, x0: int, y0: int, x1: int, y1: int, radius: int, color: Tuple[int, int, int]
) -> None:
    """Draws a filled line with round caps into an RGB bytearray buffer."""
    dx = x1 - x0
    dy = y1 - y0
    steps = max(abs(dx), abs(dy), 1)
    r, g, b = color
    for step in range(steps + 1):
        cx = int(round(x0 + dx * (step / steps)))
        cy = int(round(y0 + dy * (step / steps)))
        for oy in range(-radius, radius + 1):
            py = cy + oy
            if py < 0 or py >= height:
                continue
            for ox in range(-radius, radius + 1):
                px = cx + ox
                if px < 0 or px >= width:
                    continue
                if ox * ox + oy * oy <= radius * radius + 1:
                    idx = (py * width + px) * 3
                    buf[idx] = r
                    buf[idx + 1] = g
                    buf[idx + 2] = b


def _sample_quadratic_bezier(
    p0: Tuple[float, float, float],
    p1: Tuple[float, float, float],
    p2: Tuple[float, float, float],
    steps: int = 8,
) -> List[Tuple[float, float, float]]:
    """Evaluates a smooth quadratic Bezier segment with interpolated pressure."""
    out: List[Tuple[float, float, float]] = []
    for i in range(steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = mt * mt * p0[0] + 2.0 * mt * t * p1[0] + t * t * p2[0]
        y = mt * mt * p0[1] + 2.0 * mt * t * p1[1] + t * t * p2[1]
        pr = mt * mt * p0[2] + 2.0 * mt * t * p1[2] + t * t * p2[2]
        out.append((x, y, pr))
    return out


def _render_strokes_pure_python(
    strokes: List[Dict[str, Any]], scale: float = 2.0
) -> Tuple[str, bytes, Dict[str, Any]]:
    """
    Renders digital handwriting strokes to a high-resolution white-background PNG
    using quadratic Bezier curve smoothing and pressure-sensitive thickness (pure stdlib).
    Returns (data_uri, png_bytes, metadata).
    """
    pen_x: List[float] = []
    pen_y: List[float] = []
    total_points = 0

    for st in strokes:
        pts = st.get("points") or []
        is_eraser = bool(st.get("isEraser")) or str(st.get("color") or "").lower() in (
            "#ffffff",
            "#fff",
            "white",
            "#fcfeff",
            "#f8fafc",
        )
        for pt in pts:
            px = float(pt.get("x", 0.0))
            py = float(pt.get("y", 0.0))
            total_points += 1
            if not is_eraser:
                pen_x.append(px)
                pen_y.append(py)

    if not pen_x or not pen_y:
        w, h = 360, 140
        buf = bytearray(b"\xff" * (w * h * 3))
        png_bytes = _encode_rgb_png(w, h, buf)
        png_b64 = base64.b64encode(png_bytes).decode("ascii")
        return f"data:image/png;base64,{png_b64}", png_bytes, {
            "empty": True,
            "canvas_width": w,
            "canvas_height": h,
            "stroke_count": len(strokes),
            "point_count": total_points,
        }

    min_x, max_x = min(pen_x), max(pen_x)
    min_y, max_y = min(pen_y), max(pen_y)
    bbox_w = max(max_x - min_x, 12.0)
    bbox_h = max(max_y - min_y, 12.0)

    pad = max(int(round(40 * max(scale * 0.6, 1.0))), 36)
    max_dim = 1800.0 if scale >= 1.5 else 900.0
    eff_scale = min(scale, (max_dim - pad * 2) / max(bbox_w, bbox_h, 1.0))
    eff_scale = max(eff_scale, 0.5)
    w = max(min(int(math.ceil(bbox_w * eff_scale + pad * 2)), int(max_dim)), 320)
    h = max(min(int(math.ceil(bbox_h * eff_scale + pad * 2)), int(max_dim)), 160)

    buf = bytearray(b"\xff" * (w * h * 3))
    for st in strokes:
        pts = st.get("points") or []
        if not pts:
            continue
        is_eraser = bool(st.get("isEraser")) or str(st.get("color") or "").lower() in (
            "#ffffff",
            "#fff",
            "white",
            "#fcfeff",
            "#f8fafc",
        )
        color = (255, 255, 255) if is_eraser else (10, 15, 30)
        base_w = float(st.get("width", 3.0) or 3.0)
        base_rad = max(int(round(base_w * (eff_scale ** 0.65) * 0.5)), 2 if scale >= 1.5 else 1)

        scaled: List[Tuple[float, float, float]] = [
            (
                (float(p.get("x", 0.0)) - min_x) * eff_scale + pad,
                (float(p.get("y", 0.0)) - min_y) * eff_scale + pad,
                max(0.15, min(1.0, float(p.get("pressure", 0.5) or 0.5))),
            )
            for p in pts
        ]

        if len(scaled) == 1:
            sx, sy, pr = scaled[0]
            rad = base_rad if is_eraser else max(int(round(base_rad * (0.75 + 0.5 * pr))), 1)
            _draw_thick_line(buf, w, h, int(round(sx)), int(round(sy)), int(round(sx)), int(round(sy)), rad, color)
        elif len(scaled) == 2:
            p0, p1 = scaled[0], scaled[1]
            pr = (p0[2] + p1[2]) * 0.5
            rad = base_rad if is_eraser else max(int(round(base_rad * (0.75 + 0.5 * pr))), 1)
            _draw_thick_line(buf, w, h, int(round(p0[0])), int(round(p0[1])), int(round(p1[0])), int(round(p1[1])), rad, color)
        else:
            prev_mid = scaled[0]
            for i in range(1, len(scaled) - 1):
                ctrl = scaled[i]
                nxt = scaled[i + 1]
                mid = ((ctrl[0] + nxt[0]) * 0.5, (ctrl[1] + nxt[1]) * 0.5, (ctrl[2] + nxt[2]) * 0.5)
                curve_pts = _sample_quadratic_bezier(prev_mid, ctrl, mid, steps=6)
                for j in range(len(curve_pts) - 1):
                    c0, c1 = curve_pts[j], curve_pts[j + 1]
                    pr = (c0[2] + c1[2]) * 0.5
                    rad = base_rad if is_eraser else max(int(round(base_rad * (0.75 + 0.5 * pr))), 1)
                    _draw_thick_line(buf, w, h, int(round(c0[0])), int(round(c0[1])), int(round(c1[0])), int(round(c1[1])), rad, color)
                prev_mid = mid
            last_pt = scaled[-1]
            pr = (prev_mid[2] + last_pt[2]) * 0.5
            rad = base_rad if is_eraser else max(int(round(base_rad * (0.75 + 0.5 * pr))), 1)
            _draw_thick_line(buf, w, h, int(round(prev_mid[0])), int(round(prev_mid[1])), int(round(last_pt[0])), int(round(last_pt[1])), rad, color)

    png_bytes = _encode_rgb_png(w, h, buf)
    png_b64 = base64.b64encode(png_bytes).decode("ascii")
    return f"data:image/png;base64,{png_b64}", png_bytes, {
        "empty": False,
        "scale": round(eff_scale, 3),
        "canvas_width": w,
        "canvas_height": h,
        "bbox": [round(min_x, 1), round(min_y, 1), round(max_x, 1), round(max_y, 1)],
        "stroke_count": len(strokes),
        "point_count": total_points,
    }


def _decode_data_url_image(data_url: Optional[str]) -> Optional[bytes]:
    """Decodes a data:image/png;base64,... or data:image/jpeg;base64,... string into raw image bytes."""
    if not data_url or not isinstance(data_url, str):
        return None
    if "," in data_url and data_url.startswith("data:image/"):
        try:
            raw = base64.b64decode(data_url.split(",", 1)[1])
            if raw.startswith(b"\x89PNG\r\n\x1a\n") or raw.startswith(b"\xff\xd8\xff"):
                return raw
        except Exception:
            return None
    return None


def _classify_character_cluster_benchmark(cluster_strokes: List[Dict[str, Any]]) -> str:
    """
    Order-invariant geometric stroke feature classifier used ONLY for Part G
    vector-stroke vs image-OCR accuracy benchmarking (never for production grading).
    """
    pts_all = []
    for st in cluster_strokes:
        for p in st.get("points") or []:
            pts_all.append((float(p.get("x", 0.0)), float(p.get("y", 0.0))))
    if not pts_all:
        return ""

    xs = [p[0] for p in pts_all]
    ys = [p[1] for p in pts_all]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    w = max(max_x - min_x, 1.0)
    h = max(max_y - min_y, 1.0)
    n_strokes = len(cluster_strokes)

    def norm_pts(st):
        return [
            ((float(p.get("x", 0.0)) - min_x) / w, (float(p.get("y", 0.0)) - min_y) / h)
            for p in (st.get("points") or [])
        ]

    norm_strokes = [norm_pts(st) for st in cluster_strokes if (st.get("points") or [])]
    if not norm_strokes:
        return ""

    if n_strokes == 1:
        np0 = norm_strokes[0]
        if len(np0) >= 6:
            return "S"
        if len(np0) == 5:
            start, end = np0[0], np0[-1]
            if math.hypot(start[0] - end[0], start[1] - end[1]) < 0.25:
                return "O"
        if len(np0) == 4:
            start, end = np0[0], np0[-1]
            if start[0] > 0.6 and end[0] > 0.6:
                return "C"
        if w < h * 0.35:
            return "I"
        return "C"

    if n_strokes == 2:
        for idx, s in enumerate(norm_strokes):
            s_dy = max(p[1] for p in s) - min(p[1] for p in s)
            s_dx = max(p[0] for p in s) - min(p[0] for p in s)
            s_ymin = min(p[1] for p in s)
            if s_dy < 0.25 and s_dx > 0.6 and s_ymin < 0.25:
                return "T"
            if s_dy < 0.25 and s_dx > 0.6 and s_ymin > 0.75:
                return "L"
        loop_strokes = [s for s in norm_strokes if len(s) > 2]
        if loop_strokes:
            return "P" if max(p[1] for p in loop_strokes[0]) < 0.72 else "D"
        return "D"

    if n_strokes == 3:
        horiz_strokes = []
        full_height_strokes = []
        upper_loop_strokes = []
        lower_leg_strokes = []
        for s in norm_strokes:
            dy = max(p[1] for p in s) - min(p[1] for p in s)
            dx = max(p[0] for p in s) - min(p[0] for p in s)
            ymin = min(p[1] for p in s)
            ymax = max(p[1] for p in s)
            if dy < 0.22 and dx > 0.4:
                horiz_strokes.append((ymin, ymax, s))
            if dy > 0.8:
                full_height_strokes.append(s)
            if len(s) >= 4 and ymax < 0.72:
                upper_loop_strokes.append(s)
            if ymin > 0.35 and ymax > 0.85 and dy > 0.35:
                lower_leg_strokes.append(s)
        if len(horiz_strokes) == 2 and len(full_height_strokes) == 1:
            return "I"
        if len(horiz_strokes) == 1 and len(full_height_strokes) == 2 and 0.35 <= horiz_strokes[0][0] <= 0.78:
            return "A"
        if len(upper_loop_strokes) >= 1 and len(lower_leg_strokes) >= 1:
            return "R"
        if len(full_height_strokes) == 3:
            return "N"
        return "A"

    return "E"


def _recognize_strokes_vector_benchmark(strokes: List[Dict[str, Any]]) -> Tuple[str, List[Dict[str, Any]], float]:
    """
    Standalone vector-stroke heuristic recognizer used ONLY for benchmarking
    stroke-based recognition against image-based OCR (Amazon Textract / PaddleOCR).
    """
    active_strokes = []
    for st in strokes:
        pts = st.get("points") or []
        if not pts:
            continue
        is_eraser = bool(st.get("isEraser")) or str(st.get("color") or "").lower() in (
            "#ffffff", "#fff", "white", "#fcfeff", "#f8fafc",
        )
        if is_eraser:
            continue
        xs = [float(p.get("x", 0.0)) for p in pts]
        ys = [float(p.get("y", 0.0)) for p in pts]
        active_strokes.append({
            "stroke": st,
            "xmin": min(xs), "xmax": max(xs),
            "ymin": min(ys), "ymax": max(ys),
            "ycenter": (min(ys) + max(ys)) / 2.0,
        })

    if not active_strokes:
        return "", [], 0.0

    active_strokes.sort(key=lambda s: (s["ymin"], s["xmin"]))
    line_bands: List[List[Dict[str, Any]]] = []
    for item in active_strokes:
        placed = False
        for band in line_bands:
            if item["ycenter"] >= min(b["ymin"] for b in band) - 25 and item["ycenter"] <= max(b["ymax"] for b in band) + 25:
                band.append(item)
                placed = True
                break
        if not placed:
            line_bands.append([item])

    lines_out: List[Dict[str, Any]] = []
    full_lines: List[str] = []
    for band in line_bands:
        band.sort(key=lambda s: s["xmin"])
        clusters: List[Dict[str, Any]] = []
        for s in band:
            if not clusters or s["xmin"] > clusters[-1]["xmax"] + 4.0:
                clusters.append({"strokes": [s["stroke"]], "xmin": s["xmin"], "xmax": s["xmax"], "ymin": s["ymin"], "ymax": s["ymax"]})
            else:
                prev = clusters[-1]
                prev["strokes"].append(s["stroke"])
                prev["xmin"] = min(prev["xmin"], s["xmin"])
                prev["xmax"] = max(prev["xmax"], s["xmax"])
                prev["ymin"] = min(prev["ymin"], s["ymin"])
                prev["ymax"] = max(prev["ymax"], s["ymax"])

        gaps = [clusters[i + 1]["xmin"] - clusters[i]["xmax"] for i in range(len(clusters) - 1)]
        space_threshold = max((sum(gaps) / len(gaps)) * 1.45 if gaps else 15.0, 22.0)
        chars: List[str] = []
        for idx, cl in enumerate(clusters):
            chars.append(_classify_character_cluster_benchmark(cl["strokes"]))
            if idx + 1 < len(clusters) and (clusters[idx + 1]["xmin"] - cl["xmax"]) >= space_threshold:
                chars.append(" ")
        line_txt = "".join(chars).strip()
        bbox = [[min(c["xmin"] for c in clusters), min(c["ymin"] for c in clusters)],
                [max(c["xmax"] for c in clusters), min(c["ymin"] for c in clusters)],
                [max(c["xmax"] for c in clusters), max(c["ymax"] for c in clusters)],
                [min(c["xmin"] for c in clusters), max(c["ymax"] for c in clusters)]]
        lines_out.append({"text": line_txt, "confidence": 0.55, "boundingBox": bbox})
        full_lines.append(line_txt)

    return "\n".join(full_lines), lines_out, 0.55


def _recognize_single_page_strokes(
    page_strokes: List[Dict[str, Any]],
    page_image_data_url: Optional[str],
    page_num: int,
    question_id: Optional[str],
    question_text: Optional[str],
    active_provider: str,
    start_ts: float,
) -> Dict[str, Any]:
    """Recognizes a single Digital Pad page via high-res image export -> real OCR pipeline (no fake text)."""
    from extract_file_text import _call_textract_sigv4
    try:
        from app.services.hwr_postprocessor import contextual_correct_ocr
    except Exception:
        def contextual_correct_ocr(text, word_confidences=None, question_context=None):
            return (text or "", {"corrections_applied": 0, "changes": []})

    # 1. Try full OpenCV + HandwritingRecognitionService (Textract default, PaddleOCR secondary)
    try:
        import cv2
        import numpy as np
        from app.routers.pipeline_router import render_strokes_to_high_res_image, encode_to_base64
        from app.services.hwr_service import HandwritingRecognitionService

        exported_bytes = _decode_data_url_image(page_image_data_url)
        orig_1x, meta_1x = render_strokes_to_high_res_image(page_strokes, scale_factor=1.0)
        orig_uri = page_image_data_url if exported_bytes else f"data:image/png;base64,{encode_to_base64(orig_1x)}"

        if meta_1x.get("empty") and not exported_bytes:
            return {
                "success": True,
                "data": {
                    "text": "",
                    "raw_text": "",
                    "processed_text": "",
                    "original_ocr_text": "",
                    "suggested_corrected_text": "",
                    "confidence": 1.0,
                    "lines": [],
                    "word_confidence": [],
                    "bounding_boxes": [],
                    "provider": active_provider,
                    "page_number": page_num,
                    "question_id": question_id,
                    "source_image_reference": orig_uri,
                    "generated_ocr_image_reference": orig_uri,
                    "review_status": "AUTO_VERIFIED",
                    "manual_correction_status": "UNMODIFIED",
                    "execution_time": round(time.time() - start_ts, 4),
                },
            }

        if not meta_1x.get("empty"):
            img_2x, _ = render_strokes_to_high_res_image(page_strokes, scale_factor=2.5)
            ocr_uri = f"data:image/png;base64,{encode_to_base64(img_2x)}"
        else:
            arr = np.frombuffer(exported_bytes, np.uint8)
            img_2x = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            ocr_uri = orig_uri

        try:
            hwr_res = HandwritingRecognitionService.recognize_handwriting(
                img_2x,
                page_num=page_num,
                provider_override=active_provider,
                question_id=question_id,
                question_context=question_text,
                use_hybrid=True,
            )
        except Exception as primary_err:
            try:
                hwr_res = HandwritingRecognitionService.recognize_handwriting(
                    img_2x,
                    page_num=page_num,
                    provider_override="paddle",
                    question_id=question_id,
                    question_context=question_text,
                    use_hybrid=False,
                )
            except Exception:
                try:
                    hwr_res = HandwritingRecognitionService.recognize_handwriting(
                        img_2x,
                        page_num=page_num,
                        provider_override="easyocr",
                        question_id=question_id,
                        question_context=question_text,
                        use_hybrid=False,
                    )
                except Exception:
                    raise primary_err

        hwr_res.source_image_reference = orig_uri
        hwr_res.generated_ocr_image_reference = ocr_uri
        data_dict = hwr_res.model_dump()
        data_dict.setdefault("manual_correction_status", "UNMODIFIED")
        return {"success": True, "data": data_dict}
    except ImportError:
        pass
    except Exception as exc:
        return {"success": False, "error": str(exc)}

    # 2. Pure-Python high-res Bezier rendering + real Amazon Textract SigV4 OCR
    exported_bytes = _decode_data_url_image(page_image_data_url)
    orig_uri, orig_bytes, meta_1x = _render_strokes_pure_python(page_strokes, scale=1.0)
    if meta_1x.get("empty") and not exported_bytes:
        return {
            "success": True,
            "data": {
                "text": "",
                "raw_text": "",
                "processed_text": "",
                "original_ocr_text": "",
                "suggested_corrected_text": "",
                "confidence": 1.0,
                "lines": [],
                "word_confidence": [],
                "bounding_boxes": [],
                "provider": active_provider,
                "page_number": page_num,
                "question_id": question_id,
                "source_image_reference": orig_uri,
                "generated_ocr_image_reference": orig_uri,
                "review_status": "AUTO_VERIFIED",
                "manual_correction_status": "UNMODIFIED",
                "execution_time": round(time.time() - start_ts, 4),
            },
        }

    if not meta_1x.get("empty"):
        ocr_uri, ocr_png_bytes, _ = _render_strokes_pure_python(page_strokes, scale=2.5)
    else:
        ocr_uri = page_image_data_url or orig_uri
        ocr_png_bytes = exported_bytes or orig_bytes

    # Prefer browser high-res PNG export if strokes were empty or browser exported larger crisp canvas
    image_for_ocr = exported_bytes if (exported_bytes and len(exported_bytes) > len(ocr_png_bytes)) else ocr_png_bytes
    src_ref = page_image_data_url if exported_bytes else orig_uri

    tx_res = _call_textract_sigv4(image_for_ocr)
    if tx_res.get("success"):
        tx_lines = tx_res.get("lines") or []
        raw_text = "\n".join(tx_lines).strip()
        word_conf = tx_res.get("word_confidence") or []
        bboxes = tx_res.get("bounding_boxes") or []
        conf = float(tx_res.get("confidence") or 0.0)
        suggested_text, corr_meta = contextual_correct_ocr(
            raw_text,
            word_confidences=word_conf,
            question_context=question_text,
        )
        suggested_text = (suggested_text or raw_text).strip()
        lines_out = [
            {
                "text": ln,
                "confidence": conf,
                "boundingBox": bboxes[idx] if idx < len(bboxes) else None,
            }
            for idx, ln in enumerate(tx_lines)
        ]
        return {
            "success": True,
            "data": {
                "text": suggested_text,
                "raw_text": raw_text,
                "processed_text": suggested_text,
                "original_ocr_text": raw_text,
                "suggested_corrected_text": suggested_text,
                "confidence": conf,
                "lines": lines_out,
                "word_confidence": word_conf,
                "bounding_boxes": bboxes,
                "provider": "textract",
                "page_number": page_num,
                "question_id": question_id,
                "source_image_reference": src_ref,
                "generated_ocr_image_reference": ocr_uri,
                "review_status": "AUTO_VERIFIED" if conf >= 0.85 else "PENDING_REVIEW",
                "manual_correction_status": "UNMODIFIED",
                "metadata": {"contextual_correction": corr_meta},
                "execution_time": round(time.time() - start_ts, 4),
            },
        }

    # Real OCR failed (e.g. missing/expired/invalid AWS credentials): fail honestly without generating fake text!
    err_msg = tx_res.get("error") or (
        "Digital Pad handwriting OCR failed: Amazon Textract credentials are unavailable or invalid."
    )
    return {
        "success": False,
        "error": err_msg,
        "source_image_reference": src_ref,
        "generated_ocr_image_reference": ocr_uri,
        "page_number": page_num,
        "question_id": question_id,
    }


def recognize_strokes_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    start_ts = time.time()
    strokes = payload.get("strokes") or []
    pages_payload = payload.get("pages")
    image_data_url = payload.get("imageDataUrl") or payload.get("sourceImageReference")
    page_num = int(payload.get("page_num") or 1)
    question_id = payload.get("question_id")
    question_text = payload.get("question_text")
    provider_override = payload.get("provider")

    try:
        active_provider = _get_configured_provider(provider_override)
    except ValueError as ve:
        return {"success": False, "error": str(ve)}

    # Multi-page Digital Pad support: process each page individually and combine in page order
    if isinstance(pages_payload, list) and len(pages_payload) > 0:
        page_results = []
        raw_parts = []
        sugg_parts = []
        all_lines = []
        all_words = []
        all_bboxes = []
        confs = []
        page_errors = []
        first_src_ref = ""
        first_ocr_ref = ""
        resolved_prov = active_provider

        for idx, pg in enumerate(pages_payload):
            p_no = int(pg.get("pageNumber") or pg.get("page_number") or (idx + 1))
            p_strokes = pg.get("strokes") or []
            p_img = pg.get("imageDataUrl") or pg.get("sourceImageReference")
            if not p_strokes and not p_img:
                continue
            p_res = _recognize_single_page_strokes(
                p_strokes, p_img, p_no, question_id, question_text, active_provider, start_ts
            )
            if p_res.get("success") and p_res.get("data"):
                d = p_res["data"]
                resolved_prov = d.get("provider") or resolved_prov
                if not first_src_ref and d.get("source_image_reference"):
                    first_src_ref = d["source_image_reference"]
                if not first_ocr_ref and d.get("generated_ocr_image_reference"):
                    first_ocr_ref = d["generated_ocr_image_reference"]
                if d.get("original_ocr_text"):
                    raw_parts.append(d["original_ocr_text"])
                if d.get("suggested_corrected_text") or d.get("text"):
                    sugg_parts.append(d.get("suggested_corrected_text") or d.get("text"))
                all_lines.extend(d.get("lines") or [])
                all_words.extend(d.get("word_confidence") or [])
                all_bboxes.extend(d.get("bounding_boxes") or [])
                if d.get("original_ocr_text") or d.get("text"):
                    confs.append(float(d.get("confidence") or 0.0))
                page_results.append({
                    "page_number": p_no,
                    "original_ocr_text": d.get("original_ocr_text", ""),
                    "suggested_corrected_text": d.get("suggested_corrected_text", ""),
                    "text": d.get("text", ""),
                    "confidence": d.get("confidence", 0.0),
                    "word_confidence": d.get("word_confidence", []),
                    "bounding_boxes": d.get("bounding_boxes", []),
                    "source_image_reference": d.get("source_image_reference", ""),
                    "generated_ocr_image_reference": d.get("generated_ocr_image_reference", ""),
                    "provider": resolved_prov,
                })
            else:
                if not first_src_ref and p_res.get("source_image_reference"):
                    first_src_ref = p_res["source_image_reference"]
                if not first_ocr_ref and p_res.get("generated_ocr_image_reference"):
                    first_ocr_ref = p_res["generated_ocr_image_reference"]
                page_errors.append(f"Page {p_no}: {p_res.get('error', 'OCR failed')}")

        if page_errors and not page_results:
            return {
                "success": False,
                "error": "; ".join(page_errors),
                "source_image_reference": first_src_ref,
                "generated_ocr_image_reference": first_ocr_ref,
            }

        combined_raw = "\n\n".join(raw_parts).strip()
        combined_sugg = "\n\n".join(sugg_parts).strip() or combined_raw
        avg_conf = round(sum(confs) / len(confs), 4) if confs else (1.0 if not page_results else 0.0)
        return {
            "success": True,
            "data": {
                "text": combined_sugg,
                "raw_text": combined_raw,
                "processed_text": combined_sugg,
                "original_ocr_text": combined_raw,
                "suggested_corrected_text": combined_sugg,
                "confidence": avg_conf,
                "lines": all_lines,
                "word_confidence": all_words,
                "bounding_boxes": all_bboxes,
                "pages": page_results,
                "provider": resolved_prov,
                "page_number": page_num,
                "question_id": question_id,
                "source_image_reference": first_src_ref,
                "generated_ocr_image_reference": first_ocr_ref,
                "review_status": "AUTO_VERIFIED" if avg_conf >= 0.85 else "PENDING_REVIEW",
                "manual_correction_status": "UNMODIFIED",
                "execution_time": round(time.time() - start_ts, 4),
            },
        }

    return _recognize_single_page_strokes(
        strokes, image_data_url, page_num, question_id, question_text, active_provider, start_ts
    )


if __name__ == "__main__":
    raw_in = ""
    if len(sys.argv) >= 2 and os.path.exists(sys.argv[1]):
        with open(sys.argv[1], "r", encoding="utf-8") as f:
            raw_in = f.read()
    else:
        raw_in = sys.stdin.read()
    try:
        payload = json.loads(raw_in or "{}")
        result = recognize_strokes_payload(payload)
        print(json.dumps(result))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
        sys.exit(0)

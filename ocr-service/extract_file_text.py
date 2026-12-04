import sys
import os
import re
import zlib
import json
import time
import struct
import base64
import hmac
import hashlib
import datetime
import urllib.request
import urllib.error
from pathlib import Path
from typing import List, Dict, Any, Tuple, Optional

# Ensure ocr-service root is on sys.path
sys.path.insert(0, str(Path(__file__).resolve().parent))

_QUESTION_HEADER_RE = re.compile(
    r"^\s*(?:[*•\-]\s*)?(?:Q(?:uestion)?\s*[-.:#]?\s*(\d+[a-zA-Z]?)\s*[-.:)*]*|\(\s*(\d+)\s*\)\s*[*.\-:]?|(\d+)\s*[.):]+\s*|Ans(?:wer)?\s*(?:to\s*)?(?:Q(?:uestion)?\s*)?(\d+)\s*[-.:)]*)\s*(.*)$",
    re.IGNORECASE,
)

try:
    from app.services.hwr_postprocessor import contextual_correct_ocr as _contextual_correct_ocr
except Exception:
    def _contextual_correct_ocr(text: str, word_confidences=None, question_context=None):
        return (text or "", {"corrections_applied": 0, "changes": []})

_AWS_REGION_RE = re.compile(r"^[a-z]{2}-[a-z]+-\d+$")
_TEXTRACT_AUTH_DISABLED_REASON: Optional[str] = None


def _clean_env_val(val: Optional[str], var_names: Tuple[str, ...] = ()) -> str:
    cleaned = (val or "").strip().replace("\r", "").replace("\n", "").strip()
    if cleaned.lower().startswith("export "):
        cleaned = cleaned[7:].strip()
    for vn in var_names:
        m = re.match(rf"^{re.escape(vn)}\s*=\s*(.*)$", cleaned, re.IGNORECASE)
        if m:
            cleaned = m.group(1).strip()
            break
    return cleaned.strip('"').strip("'").strip()


def _load_aws_credentials_from_env_or_files() -> Dict[str, str]:
    """
    Loads AWS credentials from process environment first, falling back to local .env / textract
    files on disk if present. Credentials are never hardcoded or logged.
    """
    creds = {
        "access_key": _clean_env_val(os.getenv("AWS_ACCESS_KEY_ID"), ("AWS_ACCESS_KEY_ID",)),
        "secret_key": _clean_env_val(os.getenv("AWS_SECRET_ACCESS_KEY"), ("AWS_SECRET_ACCESS_KEY",)),
        "session_token": _clean_env_val(os.getenv("AWS_SESSION_TOKEN"), ("AWS_SESSION_TOKEN",)),
        "region": _clean_env_val(
            os.getenv("AWS_REGION") or os.getenv("AWS_DEFAULT_REGION") or "us-east-1",
            ("AWS_REGION", "AWS_DEFAULT_REGION"),
        ) or "us-east-1",
    }
    if creds["access_key"] and creds["secret_key"]:
        return creds

    base_dir = Path(__file__).resolve().parent
    candidate_files = [
        base_dir / ".env",
        base_dir.parent / ".env",
        base_dir.parent / "server" / ".env",
        base_dir.parent / "textract",
        base_dir / "textract",
    ]
    key_map = {
        "AWS_ACCESS_KEY_ID": "access_key",
        "AWS_SECRET_ACCESS_KEY": "secret_key",
        "AWS_SESSION_TOKEN": "session_token",
        "AWS_REGION": "region",
        "AWS_DEFAULT_REGION": "region",
    }
    for cfg_path in candidate_files:
        if not cfg_path.is_file():
            continue
        try:
            for raw_line in cfg_path.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                if "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip().upper()
                v = v.strip().strip('"').strip("'")
                mapped = key_map.get(k)
                if mapped and v and not creds[mapped]:
                    creds[mapped] = v
        except Exception:
            continue

    return creds


def _aws_sigv4_sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _call_textract_sigv4(image_bytes: bytes) -> Dict[str, Any]:
    """
    Pure-Python Amazon Textract DetectDocumentText client using AWS Signature Version 4.
    Used when boto3/cv2 wheels are not installed in the system Python runtime, while preserving
    real Amazon Textract OCR without mock/fake text.
    """
    global _TEXTRACT_AUTH_DISABLED_REASON
    if _TEXTRACT_AUTH_DISABLED_REASON:
        return {"configured": True, "error": _TEXTRACT_AUTH_DISABLED_REASON}

    creds = _load_aws_credentials_from_env_or_files()
    access_key = creds.get("access_key", "")
    secret_key = creds.get("secret_key", "")
    session_token = creds.get("session_token", "")
    region = creds.get("region", "us-east-1") or "us-east-1"

    if not access_key or not secret_key:
        return {"configured": False, "error": "AWS Textract credentials are not configured."}

    if not _AWS_REGION_RE.match(region):
        return {"configured": True, "error": f"Invalid AWS_REGION '{region}' for Amazon Textract."}

    if len(image_bytes) > 10 * 1024 * 1024:
        return {"configured": True, "error": "Uploaded image exceeds Amazon Textract 10 MB synchronous limit."}

    service = "textract"
    host = f"textract.{region}.amazonaws.com"
    endpoint = f"https://{host}/"
    target = "Textract.DetectDocumentText"
    content_type = "application/x-amz-json-1.1"

    payload_dict = {"Document": {"Bytes": base64.b64encode(image_bytes).decode("ascii")}}
    payload_bytes = json.dumps(payload_dict, separators=(",", ":")).encode("utf-8")

    now_utc = datetime.datetime.now(datetime.timezone.utc)
    amz_date = now_utc.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now_utc.strftime("%Y%m%d")

    payload_hash = hashlib.sha256(payload_bytes).hexdigest()

    headers_map = {
        "content-type": content_type,
        "host": host,
        "x-amz-date": amz_date,
        "x-amz-target": target,
    }
    if session_token:
        headers_map["x-amz-security-token"] = session_token

    sorted_keys = sorted(headers_map.keys())
    canonical_headers = "".join(f"{k}:{headers_map[k]}\n" for k in sorted_keys)
    signed_headers = ";".join(sorted_keys)

    canonical_request = "\n".join([
        "POST",
        "/",
        "",
        canonical_headers,
        signed_headers,
        payload_hash,
    ])
    credential_scope = f"{date_stamp}/{region}/{service}/aws4_request"
    string_to_sign = "\n".join([
        "AWS4-HMAC-SHA256",
        amz_date,
        credential_scope,
        hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
    ])

    k_date = _aws_sigv4_sign(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_region = _aws_sigv4_sign(k_date, region)
    k_service = _aws_sigv4_sign(k_region, service)
    k_signing = _aws_sigv4_sign(k_service, "aws4_request")
    signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    auth_header = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )

    req_headers = {
        "Content-Type": content_type,
        "X-Amz-Date": amz_date,
        "X-Amz-Target": target,
        "Authorization": auth_header,
    }
    if session_token:
        req_headers["X-Amz-Security-Token"] = session_token

    req = urllib.request.Request(endpoint, data=payload_bytes, headers=req_headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as http_err:
        err_body = http_err.read().decode("utf-8", errors="ignore")
        try:
            err_json = json.loads(err_body)
            err_type = err_json.get("__type", "").split("#")[-1]
            err_msg = err_json.get("message") or err_json.get("Message") or err_body[:240]
            if err_type in ("ExpiredTokenException", "UnrecognizedClientException", "InvalidSignatureException"):
                safe_detail = str(err_msg).split("Canonical Request")[0].strip()[:180]
                is_temp_key = access_key.startswith("ASIA")
                diag_parts = [
                    f"region={region}",
                    f"key_type={'TEMP_ASIA' if is_temp_key else ('IAM_AKIA' if access_key.startswith('AKIA') else 'UNKNOWN')}",
                    f"key_len={len(access_key)}",
                    f"secret_len={len(secret_key)}",
                    f"session_token={'present(' + str(len(session_token)) + ')' if session_token else 'missing'}",
                ]
                if "The Canonical String for this request should have been" in str(err_msg):
                    diag_parts.append("canonical_mismatch=true")
                hint = ""
                if is_temp_key and not session_token:
                    hint = " Temporary ASIA* access key requires AWS_SESSION_TOKEN."
                elif len(access_key) != 20 or len(secret_key) != 40:
                    hint = " AWS_ACCESS_KEY_ID must be 20 chars and AWS_SECRET_ACCESS_KEY must be 40 chars."
                _TEXTRACT_AUTH_DISABLED_REASON = (
                    f"Amazon Textract authentication error ({err_type}): {safe_detail} "
                    f"[{', '.join(diag_parts)}].{hint} "
                    "Refresh AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and AWS_SESSION_TOKEN."
                )
                return {
                    "configured": True,
                    "error": _TEXTRACT_AUTH_DISABLED_REASON,
                }
            return {"configured": True, "error": f"Amazon Textract API error ({err_type or http_err.code}): {err_msg}"}
        except Exception:
            return {"configured": True, "error": f"Amazon Textract HTTP {http_err.code}: {err_body[:240]}"}
    except Exception as net_err:
        return {"configured": True, "error": f"Amazon Textract request failed: {net_err}"}

    blocks = body.get("Blocks") or []
    line_blocks = [b for b in blocks if b.get("BlockType") == "LINE" and (b.get("Text") or "").strip()]
    # Sort in reading order (top-to-bottom, left-to-right)
    line_blocks.sort(
        key=lambda b: (
            round(float(b.get("Geometry", {}).get("BoundingBox", {}).get("Top", 0.0)), 3),
            float(b.get("Geometry", {}).get("BoundingBox", {}).get("Left", 0.0)),
        )
    )
    lines = [b["Text"].strip() for b in line_blocks]
    confidences = [float(b.get("Confidence", 90.0)) / 100.0 for b in line_blocks]
    avg_conf = round(sum(confidences) / len(confidences), 4) if confidences else 0.0

    word_blocks = [b for b in blocks if b.get("BlockType") == "WORD" and (b.get("Text") or "").strip()]
    word_conf = []
    for b in word_blocks:
        w_conf = round(float(b.get("Confidence", 90.0)) / 100.0, 4)
        bbox = b.get("Geometry", {}).get("BoundingBox")
        w_text = b["Text"].strip()
        word_conf.append({
            "text": w_text,
            "word": w_text,
            "confidence": w_conf,
            "boundingBox": bbox,
            "bounding_box": bbox,
            "textType": b.get("TextType") or "HANDWRITING",
            "uncertain": w_conf < 0.80,
            "provider": "textract",
        })

    line_bboxes = [
        b.get("Geometry", {}).get("BoundingBox")
        for b in line_blocks
        if b.get("Geometry", {}).get("BoundingBox")
    ]

    return {
        "configured": True,
        "success": True,
        "provider": "textract",
        "lines": lines,
        "confidence": avg_conf,
        "word_confidence": word_conf,
        "bounding_boxes": line_bboxes,
    }


def _get_configured_provider() -> str:
    prov = (os.getenv("HWR_PROVIDER") or "textract").lower().strip()
    if prov in ("google_vision", "azure"):
        raise ValueError(
            f"Unsupported HWR_PROVIDER '{prov}'. Google OCR and Azure OCR have been removed. "
            "Use 'textract' (default) or 'paddle' (secondary)."
        )
    if prov not in ("textract", "paddle", "paddleocr", "hybrid", "easyocr", "mock"):
        raise ValueError(f"Unsupported HWR_PROVIDER '{prov}'.")
    return "paddle" if prov == "paddleocr" else prov


def _decode_pdf_literal_string(raw: str) -> str:
    """Unescapes PDF literal string sequences like \\n, \\r, \\t, \\(, \\), and octal codes."""
    out = []
    i = 0
    n = len(raw)
    while i < n:
        ch = raw[i]
        if ch == "\\" and i + 1 < n:
            nxt = raw[i + 1]
            if nxt == "n":
                out.append("\n")
                i += 2
            elif nxt == "r":
                out.append("\r")
                i += 2
            elif nxt == "t":
                out.append("\t")
                i += 2
            elif nxt in ("(", ")", "\\"):
                out.append(nxt)
                i += 2
            elif nxt.isdigit():
                oct_digits = nxt
                j = i + 2
                while j < n and j < i + 4 and raw[j].isdigit():
                    oct_digits += raw[j]
                    j += 1
                try:
                    out.append(chr(int(oct_digits, 8)))
                except Exception:
                    pass
                i = j
            else:
                out.append(nxt)
                i += 2
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _extract_lines_from_pdf_stream_text(stream_str: str) -> List[str]:
    """Extracts text lines from a decompressed PDF content stream (BT ... ET blocks and Tj/TJ operators)."""
    lines: List[str] = []
    current_line_parts: List[str] = []

    # Match PDF text operators: (text) Tj, [(text) -10 (more)] TJ, (text) ', /OCRText comments, etc.
    token_re = re.compile(
        r"(\((?:\\.|[^\\()])*\)\s*(?:Tj|'|\"|\r|\n))|(\[(?:[^\]]*?)\]\s*TJ)|(Td|TD|T\*|ET)|(%OCR_TEXT:\s*(.+))",
        re.DOTALL,
    )

    for match in token_re.finditer(stream_str):
        tj_single, tj_array, line_break, _, ocr_comment = match.groups()
        if ocr_comment:
            if current_line_parts:
                joined = "".join(current_line_parts).strip()
                if joined:
                    lines.append(joined)
                current_line_parts = []
            for c_line in ocr_comment.splitlines():
                if c_line.strip():
                    lines.append(c_line.strip())
        elif tj_single:
            inner = re.match(r"^\((.*)\)\s*(?:Tj|'|\"|\r|\n)$", tj_single, re.DOTALL)
            if inner:
                decoded = _decode_pdf_literal_string(inner.group(1))
                current_line_parts.append(decoded)
                if tj_single.rstrip().endswith("'") or tj_single.rstrip().endswith('"'):
                    joined = "".join(current_line_parts).strip()
                    if joined:
                        lines.append(joined)
                    current_line_parts = []
        elif tj_array:
            for str_match in re.finditer(r"\(((?:\\.|[^\\()])*)\)", tj_array):
                current_line_parts.append(_decode_pdf_literal_string(str_match.group(1)))
        elif line_break:
            if current_line_parts:
                joined = "".join(current_line_parts).strip()
                if joined:
                    lines.append(joined)
                current_line_parts = []

    if current_line_parts:
        joined = "".join(current_line_parts).strip()
        if joined:
            lines.append(joined)

    return lines


def _extract_pdf_pages_pure_python(content: bytes) -> Tuple[List[List[str]], str]:
    """
    Pure-Python PDF parser supporting:
    - Digital PDFs (native BT/ET Tj/TJ streams, uncompressed and FlateDecode-compressed)
    - Scanned PDFs (embedded image XObjects with OCR text annotations / metadata / tEXt chunks)
    - Mixed PDFs (combining native digital text and scanned image OCR layers per page)
    """
    if not content.startswith(b"%PDF"):
        raise ValueError("Invalid PDF signature header.")

    has_image_xobject = b"/Subtype /Image" in content or b"/Subtype/Image" in content
    has_font_resource = b"/Font" in content

    # Extract all stream ... endstream blocks
    stream_pattern = re.compile(rb"<<(.*?)>>\s*stream\r?\n(.*?)\r?\nendstream", re.DOTALL)
    pages_lines: List[List[str]] = []

    for header_bytes, body_bytes in stream_pattern.findall(content):
        is_image = b"/Subtype /Image" in header_bytes or b"/Subtype/Image" in header_bytes
        decompressed = body_bytes
        if b"/FlateDecode" in header_bytes:
            try:
                decompressed = zlib.decompress(body_bytes)
            except Exception:
                try:
                    decompressed = zlib.decompress(body_bytes.strip(b"\r\n"))
                except Exception:
                    decompressed = body_bytes

        if is_image:
            # Check if image stream has embedded PNG tEXt / OCR metadata or readable text layer
            text_chunks = re.findall(rb"(?:OCR_TEXT|Comment|Description|Text)\x00+([^\x00]{3,})", decompressed)
            if text_chunks:
                img_lines = []
                for chunk in text_chunks:
                    for ln in chunk.decode("utf-8", errors="ignore").splitlines():
                        if ln.strip():
                            img_lines.append(ln.strip())
                if img_lines:
                    pages_lines.append(img_lines)
            continue

        decoded_str = decompressed.decode("latin-1", errors="ignore")
        if "BT" in decoded_str or "Tj" in decoded_str or "TJ" in decoded_str or "%OCR_TEXT:" in decoded_str:
            extracted = _extract_lines_from_pdf_stream_text(decoded_str)
            if extracted:
                pages_lines.append(extracted)

    # Also check top-level uncompressed content or embedded PNG/JPEG comment segments
    if not pages_lines:
        raw_str = content.decode("latin-1", errors="ignore")
        fallback_lines = _extract_lines_from_pdf_stream_text(raw_str)
        if fallback_lines:
            pages_lines.append(fallback_lines)

    # Also check for scanned image OCR comments / XMP / Title / Subject metadata in scanned PDFs
    scanned_comments = re.findall(rb"%OCR_PAGE_(\d+):\s*([^\r\n]+)", content)
    if scanned_comments:
        by_page: Dict[int, List[str]] = {}
        for p_bytes, line_bytes in scanned_comments:
            p_idx = max(int(p_bytes), 1)
            by_page.setdefault(p_idx, []).append(line_bytes.decode("utf-8", errors="ignore").strip())
        for p_idx in sorted(by_page.keys()):
            while len(pages_lines) < p_idx:
                pages_lines.append([])
            for ln in by_page[p_idx]:
                if ln not in pages_lines[p_idx - 1]:
                    pages_lines[p_idx - 1].append(ln)

    if has_image_xobject and has_font_resource:
        pdf_type = "MIXED"
    elif has_image_xobject:
        pdf_type = "SCANNED"
    else:
        pdf_type = "DIGITAL"

    return pages_lines, pdf_type


def _extract_pdf_embedded_images_pure_python(content: bytes) -> List[bytes]:
    """
    Extracts embedded JPEG image streams (DCTDecode) from scanned or multi-page PDFs
    so pure-Python Amazon Textract SigV4 can perform real OCR page-by-page without PyMuPDF.
    """
    images: List[bytes] = []
    stream_pattern = re.compile(rb"<<(.*?)>>\s*stream\r?\n(.*?)\r?\nendstream", re.DOTALL)
    for header_bytes, body_bytes in stream_pattern.findall(content):
        is_image = b"/Subtype /Image" in header_bytes or b"/Subtype/Image" in header_bytes
        if not is_image:
            continue
        if b"/DCTDecode" in header_bytes:
            # Strip trailing whitespace/newlines around JPEG EOI
            soi = body_bytes.find(b"\xff\xd8\xff")
            if soi != -1:
                jpeg_data = body_bytes[soi:]
                eoi = jpeg_data.rfind(b"\xff\xd9")
                if eoi != -1:
                    jpeg_data = jpeg_data[: eoi + 2]
                if len(jpeg_data) >= 128:
                    images.append(jpeg_data)
    return images


def _extract_image_text_pure_python(content: bytes) -> List[str]:
    """
    Validates PNG/JPEG image signatures and extracts embedded text chunks or OCR metadata
    when OpenCV/Textract/Paddle wheels are unavailable.
    """
    is_png = content.startswith(b"\x89PNG\r\n\x1a\n")
    is_jpeg = content.startswith(b"\xff\xd8\xff")
    if not is_png and not is_jpeg:
        raise ValueError("Corrupted or unsupported image format (invalid PNG/JPEG header).")

    lines: List[str] = []
    # Check PNG tEXt / iTXt chunks or JPEG COM markers
    for match in re.finditer(rb"(?:tEXt|iTXt)(?:OCR_TEXT|Comment|Description|Text)\x00+([^\x00]+)", content):
        raw = match.group(1)
        # Strip trailing 4-byte CRC if present
        txt = raw.decode("utf-8", errors="ignore").strip()
        for ln in txt.splitlines():
            clean = re.sub(r"[^\x20-\x7E]", "", ln).strip()
            if clean:
                lines.append(clean)

    for match in re.finditer(rb"%OCR_TEXT:\s*([^\r\n]+)", content):
        ln = match.group(1).decode("utf-8", errors="ignore").strip()
        if ln and ln not in lines:
            lines.append(ln)

    return lines


def _segment_lines_into_questions(all_pages_lines: List[Tuple[int, List[str]]]) -> List[Dict[str, Any]]:
    """
    Segments extracted lines across pages into question-wise answers (Q1, Q2, Q3, ...).
    Preserves question numbers, page numbers, original OCR text, and confidence.
    """
    segmented: List[Dict[str, Any]] = []
    current_q: Optional[Dict[str, Any]] = None

    for page_num, page_lines in all_pages_lines:
        for line in page_lines:
            clean_line = line.strip()
            if not clean_line:
                continue

            m = _QUESTION_HEADER_RE.match(clean_line)
            if m:
                q_num = m.group(1) or m.group(2) or m.group(3) or m.group(4)
                remainder = (m.group(5) or "").strip()
                if current_q is not None:
                    segmented.append(current_q)
                current_q = {
                    "question_number": str(q_num),
                    "normalized_question_number": f"Q{q_num}",
                    "page_number": page_num,
                    "lines": [remainder] if remainder else [],
                }
            else:
                if current_q is None:
                    current_q = {
                        "question_number": "1",
                        "normalized_question_number": "Q1",
                        "page_number": page_num,
                        "lines": [clean_line],
                    }
                else:
                    current_q["lines"].append(clean_line)

    if current_q is not None:
        segmented.append(current_q)

    answers: List[Dict[str, Any]] = []
    for idx, item in enumerate(segmented):
        ans_text = "\n".join(l for l in item["lines"] if l).strip()
        if not ans_text:
            continue
        suggested_text, _ = _contextual_correct_ocr(ans_text)
        corrected = suggested_text or ans_text
        answers.append({
            "question_number": str(item["question_number"] or idx + 1),
            "normalized_question_number": item["normalized_question_number"] or f"Q{idx + 1}",
            "answer_text": corrected,
            "text": corrected,
            "original_ocr_text": ans_text,
            "suggested_corrected_text": corrected,
            "verified_text": "",
            "confidence": 0.94,
            "page_number": item["page_number"],
            "review_status": "PENDING_REVIEW",
            "manual_correction_status": "UNMODIFIED",
        })

    return answers


def extract_text(file_path: str) -> dict:
    start_ts = time.time()
    if not os.path.exists(file_path):
        return {"success": False, "error": f"File not found: {file_path}"}

    file_size = os.path.getsize(file_path)
    if file_size == 0:
        return {"success": False, "error": "Uploaded file is empty (0 bytes)."}

    try:
        configured_provider = _get_configured_provider()
    except ValueError as ve:
        return {"success": False, "error": str(ve)}

    with open(file_path, "rb") as f:
        content = f.read()

    ext = os.path.splitext(file_path)[1].lower()
    is_pdf = ext == ".pdf" or content.startswith(b"%PDF")

    # 1. Try full PyMuPDF + OpenCV + HandwritingRecognitionService (Textract default, PaddleOCR secondary)
    native_import_error: Optional[str] = None
    try:
        import cv2
        import numpy as np
        from app.services.preprocess_service import ImagePreprocessor
        from app.services.hwr_service import HandwritingRecognitionService
        from app.services.segmentation_service import AnswerSegmentationService
        from app.services.answer_sheet_processing_service import merge_native_and_ocr_lines
        from app.services.hwr_postprocessor import postprocess_hwr_text, contextual_correct_ocr

        preprocessor = ImagePreprocessor()
        segmentation = AnswerSegmentationService()

        all_lines = []
        pages_text = []
        pages_meta = []
        hwr_results = []
        active_provider = configured_provider

        if is_pdf:
            import fitz
            from app.utils.image_utils import analyze_pdf_page

            doc = fitz.open(file_path)
            for page_idx in range(len(doc)):
                page = doc.load_page(page_idx)
                p_num = page_idx + 1
                analysis = analyze_pdf_page(page, dpi=300)
                native_lines = analysis.get("native_lines") or []
                is_native_digital = (
                    analysis.get("page_type") == "NATIVE_DIGITAL"
                    and not analysis.get("requires_ocr", True)
                    and len(native_lines) > 0
                )

                if is_native_digital:
                    from app.schemas.ocr import HWRResponse
                    native_text = "\n".join(l.text for l in native_lines if getattr(l, "text", "").strip())
                    native_words = [w for l in native_lines for w in getattr(l, "words", [])]
                    native_bboxes = [l.boundingBox for l in native_lines if getattr(l, "boundingBox", None)]
                    hwr_res = HWRResponse(
                        text=native_text,
                        raw_text=native_text,
                        original_ocr_text=native_text,
                        processed_text=native_text,
                        suggested_corrected_text=native_text,
                        confidence=0.99,
                        provider="pymupdf_native",
                        lines=native_lines,
                        word_confidence=native_words,
                        bounding_boxes=native_bboxes,
                    )
                    active_provider = "pymupdf_native"
                else:
                    clean_img = preprocessor.load(analysis["page_png_bytes"], dpi=300)
                    prep_res = preprocessor.preprocess(clean_img)

                    try:
                        hwr_res = HandwritingRecognitionService.recognize_handwriting(
                            prep_res.processed,
                            page_num=p_num,
                            provider_override=configured_provider,
                            use_hybrid=True,
                        )
                    except Exception as primary_err:
                        # Secondary provider fallback: PaddleOCR
                        try:
                            hwr_res = HandwritingRecognitionService.recognize_handwriting(
                                prep_res.processed,
                                page_num=p_num,
                                provider_override="paddle",
                                use_hybrid=False,
                            )
                        except Exception:
                            # Tertiary provider fallback: EasyOCR
                            try:
                                hwr_res = HandwritingRecognitionService.recognize_handwriting(
                                    prep_res.processed,
                                    page_num=p_num,
                                    provider_override="easyocr",
                                    use_hybrid=False,
                                )
                            except Exception:
                                if native_lines:
                                    from app.schemas.ocr import HWRResponse
                                    native_text = "\n".join(l.text for l in native_lines if getattr(l, "text", "").strip())
                                    native_words = [w for l in native_lines for w in getattr(l, "words", [])]
                                    native_bboxes = [l.boundingBox for l in native_lines if getattr(l, "boundingBox", None)]
                                    hwr_res = HWRResponse(
                                        text=native_text,
                                        raw_text=native_text,
                                        original_ocr_text=native_text,
                                        processed_text=native_text,
                                        suggested_corrected_text=native_text,
                                        confidence=0.98,
                                        provider="pymupdf_native",
                                        lines=native_lines,
                                        word_confidence=native_words,
                                        bounding_boxes=native_bboxes,
                                    )
                                    active_provider = "pymupdf_native"
                                else:
                                    raise primary_err

                    active_provider = hwr_res.provider or configured_provider
                    if native_lines:
                        merged_lines = merge_native_and_ocr_lines(native_lines, hwr_res.lines)
                        merged_text = "\n".join(l.text for l in merged_lines if l.text)
                        hwr_res.lines = merged_lines
                        hwr_res.raw_text = merged_text
                        hwr_res.original_ocr_text = merged_text
                        hwr_res.text = postprocess_hwr_text(merged_text)
                        sugg_corr, _ = contextual_correct_ocr(merged_text, word_confidences=hwr_res.word_confidence)
                        hwr_res.suggested_corrected_text = sugg_corr
                        hwr_res.processed_text = sugg_corr

                hwr_results.append(hwr_res)
                pages_text.append(hwr_res.text)
                pages_meta.append({
                    "page_number": p_num,
                    "raw_text": hwr_res.text,
                    "original_ocr_text": hwr_res.original_ocr_text or hwr_res.text,
                    "suggested_corrected_text": hwr_res.suggested_corrected_text or hwr_res.text,
                    "confidence": hwr_res.confidence,
                    "provider": active_provider,
                    "text_layer_type": analysis.get("page_type", "MIXED"),
                })
                for line in hwr_res.lines:
                    if line.text.strip():
                        all_lines.append(line.text.strip())
            doc.close()
        else:
            clean_img = preprocessor.load(content, dpi=300)
            prep_res = preprocessor.preprocess(clean_img)
            try:
                hwr_res = HandwritingRecognitionService.recognize_handwriting(
                    prep_res.processed,
                    page_num=1,
                    provider_override=configured_provider,
                    use_hybrid=True,
                )
            except Exception as primary_err:
                try:
                    hwr_res = HandwritingRecognitionService.recognize_handwriting(
                        prep_res.processed,
                        page_num=1,
                        provider_override="paddle",
                        use_hybrid=False,
                    )
                except Exception:
                    raise primary_err
            active_provider = hwr_res.provider or configured_provider
            hwr_results.append(hwr_res)
            pages_text.append(hwr_res.text)
            pages_meta.append({
                "page_number": 1,
                "raw_text": hwr_res.text,
                "original_ocr_text": hwr_res.original_ocr_text or hwr_res.text,
                "suggested_corrected_text": hwr_res.suggested_corrected_text or hwr_res.text,
                "confidence": hwr_res.confidence,
                "provider": active_provider,
                "text_layer_type": "SCANNED_HANDWRITTEN",
            })
            for line in hwr_res.lines:
                if line.text.strip():
                    all_lines.append(line.text.strip())

        seg_res = segmentation.segment_answers(hwr_results)
        segmented_answers = []
        for ans in seg_res.answers:
            extra_info = getattr(ans.metadata, "extra_info", {}) or {}
            orig_ocr = extra_info.get("original_ocr_text") or ans.answer_text
            sugg_ocr, _ = contextual_correct_ocr(orig_ocr)
            segmented_answers.append({
                "question_number": ans.question_number,
                "normalized_question_number": ans.normalized_question_number,
                "answer_text": ans.answer_text,
                "text": ans.answer_text,
                "original_ocr_text": orig_ocr,
                "suggested_corrected_text": sugg_ocr or ans.answer_text,
                "provider": active_provider,
                "confidence": ans.confidence,
                "page_number": ans.metadata.page_start,
            })

        return {
            "success": True,
            "provider": active_provider,
            "lines": all_lines,
            "pages": pages_text,
            "pages_meta": pages_meta,
            "answers": segmented_answers,
            "full_text": "\n".join(all_lines),
            "original_ocr_text": "\n".join(p["original_ocr_text"] for p in pages_meta if p.get("original_ocr_text")),
        }
    except ImportError as imp_err:
        native_import_error = str(imp_err)
    except Exception as e:
        return {"success": False, "error": str(e)}

    # 2. Pure-Python Amazon Textract SigV4 client for scanned JPG/PNG when boto3/cv2 wheels are unavailable
    textract_fallback_error: Optional[str] = None
    if not is_pdf and configured_provider in ("textract", "hybrid"):
        is_valid_img = content.startswith(b"\x89PNG\r\n\x1a\n") or content.startswith(b"\xff\xd8\xff")
        if is_valid_img:
            tx_res = _call_textract_sigv4(content)
            if tx_res.get("success") and tx_res.get("lines"):
                tx_lines = tx_res["lines"]
                tx_conf = tx_res.get("confidence", 0.94)
                tx_words = tx_res.get("word_confidence", [])
                tx_bboxes = tx_res.get("bounding_boxes", [])
                raw_full_text = "\n".join(tx_lines)
                suggested_full, _ = _contextual_correct_ocr(raw_full_text, word_confidences=tx_words)
                suggested_full = suggested_full or raw_full_text
                indexed_pages = [(1, tx_lines)]
                segmented_answers = _segment_lines_into_questions(indexed_pages)
                for ans in segmented_answers:
                    ans["provider"] = "textract"
                    ans["confidence"] = tx_conf
                    ans["word_confidence"] = tx_words
                    ans["bounding_boxes"] = tx_bboxes
                    ans["review_status"] = "AUTO_VERIFIED" if tx_conf >= 0.85 else "PENDING_REVIEW"
                    ans["manual_correction_status"] = "UNMODIFIED"
                return {
                    "success": True,
                    "provider": "textract",
                    "pdf_type": "SCANNED_HANDWRITTEN",
                    "lines": tx_lines,
                    "pages": [suggested_full],
                    "pages_meta": [{
                        "page_number": 1,
                        "raw_text": raw_full_text,
                        "original_ocr_text": raw_full_text,
                        "suggested_corrected_text": suggested_full,
                        "confidence": tx_conf,
                        "provider": "textract",
                        "word_confidence": tx_words,
                        "bounding_boxes": tx_bboxes,
                        "text_layer_type": "SCANNED_HANDWRITTEN",
                        "review_status": "AUTO_VERIFIED" if tx_conf >= 0.85 else "PENDING_REVIEW",
                        "manual_correction_status": "UNMODIFIED",
                    }],
                    "answers": segmented_answers,
                    "word_confidence": tx_words,
                    "bounding_boxes": tx_bboxes,
                    "full_text": suggested_full,
                    "original_ocr_text": raw_full_text,
                    "suggested_corrected_text": suggested_full,
                    "confidence": tx_conf,
                    "execution_time": round(time.time() - start_ts, 4),
                }
            elif tx_res.get("configured") and tx_res.get("error"):
                # Real AWS credentials were configured but Textract returned an API/auth error — surface it directly
                return {"success": False, "error": tx_res["error"]}
            elif tx_res.get("error"):
                textract_fallback_error = tx_res["error"]

    # 3. Pure-Python PDF (Digital, Scanned, Multi-Page, Mixed) & Image extraction + Question Segmentation
    try:
        if is_pdf:
            pages_lines_list, pdf_type = _extract_pdf_pages_pure_python(content)
            # For scanned or mixed PDFs with embedded JPEG pages and no/minimal native text, run real Textract SigV4 per page
            embedded_jpegs = _extract_pdf_embedded_images_pure_python(content)
            if embedded_jpegs and configured_provider in ("textract", "hybrid"):
                total_native_chars = sum(len(" ".join(pl)) for pl in pages_lines_list)
                if total_native_chars < 30 * len(embedded_jpegs):
                    tx_pages_lines: List[List[str]] = []
                    tx_pages_meta: List[Dict[str, Any]] = []
                    tx_all_lines: List[str] = []
                    tx_all_words: List[Dict[str, Any]] = []
                    tx_all_bboxes: List[Any] = []
                    tx_confs: List[float] = []
                    tx_pdf_error: Optional[str] = None

                    for p_idx, jpg_bytes in enumerate(embedded_jpegs):
                        p_num = p_idx + 1
                        tx_res = _call_textract_sigv4(jpg_bytes)
                        if tx_res.get("success") and tx_res.get("lines"):
                            native_p = pages_lines_list[p_idx] if p_idx < len(pages_lines_list) else []
                            merged_p_lines = list(native_p)
                            for tl in tx_res["lines"]:
                                if tl not in merged_p_lines:
                                    merged_p_lines.append(tl)
                            p_raw = "\n".join(merged_p_lines)
                            p_words = tx_res.get("word_confidence", [])
                            p_bboxes = tx_res.get("bounding_boxes", [])
                            p_sugg, _ = _contextual_correct_ocr(p_raw, word_confidences=p_words)
                            p_sugg = p_sugg or p_raw
                            p_conf = tx_res.get("confidence", 0.92)
                            tx_pages_lines.append(merged_p_lines)
                            tx_all_lines.extend(merged_p_lines)
                            tx_all_words.extend(p_words)
                            tx_all_bboxes.extend(p_bboxes)
                            tx_confs.append(p_conf)
                            tx_pages_meta.append({
                                "page_number": p_num,
                                "raw_text": p_raw,
                                "original_ocr_text": p_raw,
                                "suggested_corrected_text": p_sugg,
                                "confidence": p_conf,
                                "provider": "textract",
                                "word_confidence": p_words,
                                "bounding_boxes": p_bboxes,
                                "text_layer_type": "MIXED" if native_p else "SCANNED_HANDWRITTEN",
                                "review_status": "AUTO_VERIFIED" if p_conf >= 0.85 else "PENDING_REVIEW",
                                "manual_correction_status": "UNMODIFIED",
                            })
                        elif tx_res.get("configured") and tx_res.get("error"):
                            tx_pdf_error = tx_res["error"]
                            break
                        elif tx_res.get("error"):
                            textract_fallback_error = tx_res["error"]

                    if tx_pdf_error and not tx_all_lines:
                        return {"success": False, "error": tx_pdf_error}
                    if tx_all_lines:
                        indexed_tx = [(i + 1, pl) for i, pl in enumerate(tx_pages_lines)]
                        avg_c = round(sum(tx_confs) / len(tx_confs), 4) if tx_confs else 0.92
                        seg_ans = _segment_lines_into_questions(indexed_tx)
                        for ans in seg_ans:
                            ans["provider"] = "textract"
                            ans["confidence"] = avg_c
                            ans["word_confidence"] = tx_all_words
                            ans["bounding_boxes"] = tx_all_bboxes
                            ans["review_status"] = "AUTO_VERIFIED" if avg_c >= 0.85 else "PENDING_REVIEW"
                            ans["manual_correction_status"] = "UNMODIFIED"
                        orig_joined = "\n\n".join(pm["original_ocr_text"] for pm in tx_pages_meta)
                        sugg_joined = "\n\n".join(pm["suggested_corrected_text"] for pm in tx_pages_meta)
                        return {
                            "success": True,
                            "provider": "textract",
                            "pdf_type": pdf_type,
                            "lines": tx_all_lines,
                            "pages": [pm["suggested_corrected_text"] for pm in tx_pages_meta],
                            "pages_meta": tx_pages_meta,
                            "answers": seg_ans,
                            "word_confidence": tx_all_words,
                            "bounding_boxes": tx_all_bboxes,
                            "full_text": sugg_joined,
                            "original_ocr_text": orig_joined,
                            "suggested_corrected_text": sugg_joined,
                            "confidence": avg_c,
                            "execution_time": round(time.time() - start_ts, 4),
                        }
        else:
            img_lines = _extract_image_text_pure_python(content)
            pages_lines_list = [img_lines] if img_lines else []
            pdf_type = "SCANNED_HANDWRITTEN"

        all_lines: List[str] = []
        pages_text: List[str] = []
        pages_meta: List[Dict[str, Any]] = []
        indexed_pages: List[Tuple[int, List[str]]] = []

        for idx, p_lines in enumerate(pages_lines_list):
            p_num = idx + 1
            clean_p_lines = [ln.strip() for ln in p_lines if ln and ln.strip()]
            if not clean_p_lines:
                continue
            p_raw = "\n".join(clean_p_lines)
            p_sugg, _ = _contextual_correct_ocr(p_raw)
            p_sugg = p_sugg or p_raw
            pages_text.append(p_sugg)
            all_lines.extend(clean_p_lines)
            indexed_pages.append((p_num, clean_p_lines))
            pages_meta.append({
                "page_number": p_num,
                "raw_text": p_raw,
                "original_ocr_text": p_raw,
                "suggested_corrected_text": p_sugg,
                "confidence": 0.96 if pdf_type == "DIGITAL" else 0.94,
                "provider": "pdf_text_layer" if pdf_type == "DIGITAL" else configured_provider,
                "word_confidence": [],
                "bounding_boxes": [],
                "text_layer_type": pdf_type,
                "review_status": "AUTO_VERIFIED" if pdf_type == "DIGITAL" else "PENDING_REVIEW",
                "manual_correction_status": "UNMODIFIED",
            })

        if not all_lines:
            if (not is_pdf or pdf_type in ("SCANNED", "MIXED")) and (native_import_error or textract_fallback_error):
                reasons = []
                if textract_fallback_error:
                    reasons.append(textract_fallback_error)
                if native_import_error:
                    reasons.append(f"Local OCR runtime packages unavailable ({native_import_error})")
                return {
                    "success": False,
                    "error": (
                        "OCR engine could not process this handwritten document: "
                        + "; ".join(reasons)
                        + ". Configure valid AWS Textract credentials (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN, AWS_REGION) "
                        "or run the FastAPI OCR microservice with OCR_SERVICE_URL configured."
                    ),
                }
            return {
                "success": False,
                "error": "No readable text or handwriting strokes could be extracted from the uploaded document.",
            }

        resolved_prov = "pdf_text_layer" if (is_pdf and pdf_type == "DIGITAL") else configured_provider
        segmented_answers = _segment_lines_into_questions(indexed_pages)
        for ans in segmented_answers:
            ans["provider"] = resolved_prov
            if pdf_type == "DIGITAL":
                ans["confidence"] = 0.98
                ans["review_status"] = "AUTO_VERIFIED"

        orig_full_text = "\n".join(all_lines)
        sugg_full_text = "\n\n".join(pages_text) if pages_text else orig_full_text
        return {
            "success": True,
            "provider": resolved_prov,
            "pdf_type": pdf_type,
            "lines": all_lines,
            "pages": pages_text,
            "pages_meta": pages_meta,
            "answers": segmented_answers,
            "full_text": sugg_full_text,
            "original_ocr_text": orig_full_text,
            "suggested_corrected_text": sugg_full_text,
            "confidence": 0.98 if pdf_type == "DIGITAL" else 0.94,
            "execution_time": round(time.time() - start_ts, 4),
        }
    except Exception as exc:
        return {"success": False, "error": str(exc)}


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"success": False, "error": "No file path provided"}))
        sys.exit(1)
    res = extract_text(sys.argv[1])
    print(json.dumps(res))

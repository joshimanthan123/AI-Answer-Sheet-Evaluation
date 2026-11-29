import re
import time
import logging
from typing import List, Optional, Dict, Any, Tuple
import cv2
import numpy as np

from app.config import settings
from app.providers.base_provider import IHWRProvider
from app.models.hwr_models import HWRLine, HWRWord, HWRResult
from app.utils.image_utils import validate_image

logger = logging.getLogger(__name__)

# Maximum payload size for synchronous Textract DetectDocumentText (5 MB)
_MAX_IMAGE_BYTES = 5 * 1024 * 1024
_UNCERTAIN_WORD_THRESHOLD = 0.80

_MATH_PATTERN = re.compile(
    r"(?:[=+\-*/^√∑∏∫≈≠≤≥±×÷]|\\[a-zA-Z]+|\b(?:sin|cos|tan|log|ln|lim|dx|dy)\b|\d+\s*/\s*\d+|[a-zA-Z]\^\d+)"
)


class TextractProviderError(RuntimeError):
    """Raised when Amazon Textract fails to initialize or process a document."""


def _clean_aws_env(val: Optional[str], var_names: Tuple[str, ...] = ()) -> str:
    cleaned = (val or "").strip().replace("\r", "").replace("\n", "").strip()
    if cleaned.lower().startswith("export "):
        cleaned = cleaned[7:].strip()
    for vn in var_names:
        m = re.match(rf"^{re.escape(vn)}\s*=\s*(.*)$", cleaned, re.IGNORECASE)
        if m:
            cleaned = m.group(1).strip()
            break
    return cleaned.strip('"').strip("'").strip()


def _aws_credential_diagnostics(region_name: str) -> str:
    """Returns non-secret structural metadata (lengths and key type only) to diagnose auth errors."""
    access_key = _clean_aws_env(settings.AWS_ACCESS_KEY_ID, ("AWS_ACCESS_KEY_ID",))
    secret_key = _clean_aws_env(settings.AWS_SECRET_ACCESS_KEY, ("AWS_SECRET_ACCESS_KEY",))
    session_token = _clean_aws_env(settings.AWS_SESSION_TOKEN, ("AWS_SESSION_TOKEN",))
    is_temp = access_key.startswith("ASIA")
    key_type = "TEMP_ASIA" if is_temp else ("IAM_AKIA" if access_key.startswith("AKIA") else "UNKNOWN")
    parts = [
        f"region={region_name}",
        f"key_type={key_type}",
        f"key_len={len(access_key)}",
        f"secret_len={len(secret_key)}",
        f"session_token={'present(' + str(len(session_token)) + ')' if session_token else 'missing'}",
    ]
    hint = ""
    if is_temp and not session_token:
        hint = " Temporary ASIA* access key requires AWS_SESSION_TOKEN."
    elif access_key and secret_key and (len(access_key) != 20 or len(secret_key) != 40):
        hint = " AWS_ACCESS_KEY_ID must be 20 chars and AWS_SECRET_ACCESS_KEY must be 40 chars."
    return f"[{', '.join(parts)}].{hint}"


def _build_client(region_name: str):
    """
    Constructs a boto3 Textract client using configured AWS credentials or default chain.
    Extracted as a module-level helper to simplify unit test mocking.
    """
    try:
        import boto3
    except ImportError as exc:
        raise TextractProviderError(
            "boto3 is not installed. Run `pip install boto3` to enable TextractHWRProvider."
        ) from exc

    kwargs = {
        "region_name": _clean_aws_env(
            region_name or settings.AWS_REGION or "us-east-1",
            ("AWS_REGION", "AWS_DEFAULT_REGION"),
        ) or "us-east-1"
    }
    access_key = _clean_aws_env(settings.AWS_ACCESS_KEY_ID, ("AWS_ACCESS_KEY_ID",))
    secret_key = _clean_aws_env(settings.AWS_SECRET_ACCESS_KEY, ("AWS_SECRET_ACCESS_KEY",))
    session_token = _clean_aws_env(settings.AWS_SESSION_TOKEN, ("AWS_SESSION_TOKEN",))
    if access_key and secret_key:
        kwargs["aws_access_key_id"] = access_key
        kwargs["aws_secret_access_key"] = secret_key
        if session_token:
            kwargs["aws_session_token"] = session_token

    return boto3.client("textract", **kwargs)


def _detect_text_type(text: str, aws_text_type: Optional[str] = None) -> str:
    """
    Determines whether a recognized word/line is HANDWRITING, PRINTED, or MATH.
    """
    if _MATH_PATTERN.search(text or ""):
        return "MATH"
    if aws_text_type:
        upper = aws_text_type.upper()
        if "PRINT" in upper:
            return "PRINTED"
        if "HANDWRIT" in upper:
            return "HANDWRITING"
    return "HANDWRITING"


def _extract_polygon_from_geometry(geometry: Dict[str, Any], img_w: int, img_h: int) -> Optional[List[List[float]]]:
    """
    Converts Textract normalized [0..1] Geometry (Polygon or BoundingBox) to pixel coordinates
    [[x1, y1], [x2, y2], [x3, y3], [x4, y4]].
    """
    if not geometry:
        return None
    polygon = geometry.get("Polygon")
    bbox = geometry.get("BoundingBox")
    if polygon and len(polygon) >= 4:
        return [
            [round(float(pt.get("X", 0.0)) * img_w, 2), round(float(pt.get("Y", 0.0)) * img_h, 2)]
            for pt in polygon[:4]
        ]
    if bbox:
        left = float(bbox.get("Left", 0.0)) * img_w
        top = float(bbox.get("Top", 0.0)) * img_h
        width = float(bbox.get("Width", 0.0)) * img_w
        height = float(bbox.get("Height", 0.0)) * img_h
        x1, y1 = round(left, 2), round(top, 2)
        x2, y2 = round(left + width, 2), round(top + height, 2)
        return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]
    return None


def _sort_lines_reading_order(
    indexed_lines: List[Tuple[int, HWRLine]]
) -> List[HWRLine]:
    """
    Sorts recognized lines into natural top-to-bottom, left-to-right reading order
    while preserving original sequence when vertical/horizontal positions are identical.
    Groups lines that share the same vertical band (vertical overlap > 50% of line height)
    and orders them left-to-right.
    """
    if len(indexed_lines) <= 1:
        return [item[1] for item in indexed_lines]

    def get_bounds(line: HWRLine) -> Tuple[float, float, float, float]:
        if line.boundingBox and len(line.boundingBox) >= 4:
            xs = [pt[0] for pt in line.boundingBox]
            ys = [pt[1] for pt in line.boundingBox]
            return min(xs), min(ys), max(xs), max(ys)
        return 0.0, 0.0, 0.0, 0.0

    # Check if all bounding boxes are identical (e.g. synthetic unit test mocks)
    first_bounds = get_bounds(indexed_lines[0][1])
    if all(get_bounds(item[1]) == first_bounds for item in indexed_lines):
        return [item[1] for item in indexed_lines]

    # Sort primarily by y_center, then x_min, then original index
    enriched = []
    for orig_idx, line in indexed_lines:
        x_min, y_min, x_max, y_max = get_bounds(line)
        h = max(y_max - y_min, 1.0)
        y_center = (y_min + y_max) / 2.0
        enriched.append({
            "orig_idx": orig_idx,
            "line": line,
            "x_min": x_min,
            "y_min": y_min,
            "y_max": y_max,
            "y_center": y_center,
            "h": h,
        })

    enriched.sort(key=lambda item: (item["y_min"], item["x_min"], item["orig_idx"]))

    # Group into horizontal reading bands
    bands: List[List[Dict[str, Any]]] = []
    for item in enriched:
        placed = False
        for band in bands:
            band_y_min = min(b["y_min"] for b in band)
            band_y_max = max(b["y_max"] for b in band)
            band_y_center = (band_y_min + band_y_max) / 2.0
            band_h = max(band_y_max - band_y_min, 1.0)
            # Same line band if vertical centers are within 45% of line height
            if abs(item["y_center"] - band_y_center) <= 0.45 * max(item["h"], band_h):
                band.append(item)
                placed = True
                break
        if not placed:
            bands.append([item])

    ordered_lines: List[HWRLine] = []
    for band in bands:
        band.sort(key=lambda b: (b["x_min"], b["orig_idx"]))
        for b in band:
            ordered_lines.append(b["line"])

    return ordered_lines


class TextractHWRProvider(IHWRProvider):
    """
    Primary Handwriting Recognition (HWR) Provider backed by Amazon Textract
    synchronous `detect_document_text` API.
    Supports word-level confidence extraction, HANDWRITING vs PRINTED vs MATH classification,
    bounding-box preservation, and geometric reading-order reconstruction.
    """

    def __init__(self, region_name: Optional[str] = None):
        self.region_name = (region_name or settings.AWS_REGION or "us-east-1").strip()
        self._client = None

    def _get_client(self):
        if self._client is None:
            self._client = _build_client(self.region_name)
        return self._client

    @staticmethod
    def _encode_image_bytes(image: np.ndarray) -> bytes:
        """
        Encodes an OpenCV numpy ndarray to PNG bytes (or high-quality JPEG if PNG exceeds 5 MB).
        """
        validate_image(image)
        success, encoded = cv2.imencode(".png", image)
        if not success:
            raise TextractProviderError("Failed to encode image to PNG for Amazon Textract.")

        img_bytes = encoded.tobytes()
        if len(img_bytes) <= _MAX_IMAGE_BYTES:
            return img_bytes

        # Fallback to JPEG compression if PNG exceeds 5MB synchronous limit
        for quality in (92, 85, 75, 65):
            ok, jpg_encoded = cv2.imencode(
                ".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), quality]
            )
            if ok and len(jpg_encoded.tobytes()) <= _MAX_IMAGE_BYTES:
                return jpg_encoded.tobytes()

        raise TextractProviderError(
            f"Encoded image size ({len(img_bytes)} bytes) exceeds Amazon Textract 5 MB synchronous limit."
        )

    def recognize(self, image: np.ndarray, page_num: int = 1) -> HWRResult:
        """
        Executes Amazon Textract `detect_document_text` on a single page image
        and maps LINE and WORD blocks into a normalized HWRResult.
        """
        validate_image(image)
        start_time = time.time()

        img_h, img_w = image.shape[:2]
        image_bytes = self._encode_image_bytes(image)
        client = self._get_client()

        logger.info(
            "Executing Amazon Textract detect_document_text on page %d (%dx%d, %d bytes, region=%s)...",
            page_num, img_w, img_h, len(image_bytes), self.region_name
        )

        try:
            response = client.detect_document_text(Document={"Bytes": image_bytes})
        except Exception as exc:
            err_cls = exc.__class__.__name__
            err_msg = str(exc)

            response_meta = getattr(exc, "response", None)
            if isinstance(response_meta, dict):
                error_info = response_meta.get("Error", {})
                aws_code = error_info.get("Code", err_cls)
                aws_message = error_info.get("Message", err_msg)
                if aws_code in ("AccessDeniedException", "UnauthorizedOperation"):
                    raise TextractProviderError(
                        f"Amazon Textract Access Denied ({aws_code}): {aws_message}. "
                        "Verify IAM permissions for textract:DetectDocumentText."
                    ) from exc
                if aws_code in (
                    "ExpiredToken",
                    "ExpiredTokenException",
                ):
                    # Reset cached client so refreshed temporary AWS Academy credentials take effect on retry
                    self._client = None
                    if hasattr(settings, "reload_aws_credentials"):
                        try:
                            settings.reload_aws_credentials()
                        except Exception:
                            pass
                    diag = _aws_credential_diagnostics(self.region_name)
                    raise TextractProviderError(
                        f"Amazon Textract temporary AWS session token expired ({aws_code}): {aws_message} {diag} "
                        "Refresh temporary AWS Academy credentials (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN)."
                    ) from exc
                if aws_code in (
                    "UnrecognizedClientException",
                    "InvalidSignatureException",
                    "InvalidClientTokenId",
                ):
                    self._client = None
                    diag = _aws_credential_diagnostics(self.region_name)
                    raise TextractProviderError(
                        f"Amazon Textract authentication failed ({aws_code}): {aws_message} {diag} "
                        "Check AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN, and AWS_REGION."
                    ) from exc
                if aws_code in (
                    "InvalidParameterException",
                    "UnsupportedDocumentException",
                    "BadDocumentException",
                ):
                    raise TextractProviderError(
                        f"Amazon Textract rejected document format ({aws_code}): {aws_message}"
                    ) from exc
                raise TextractProviderError(
                    f"Amazon Textract API error ({aws_code}): {aws_message}"
                ) from exc

            if "NoCredentialsError" in err_cls or "PartialCredentialsError" in err_cls:
                raise TextractProviderError(
                    f"Amazon Textract credentials missing ({err_cls}): {err_msg}. "
                    "Configure AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and AWS_REGION."
                ) from exc

            if "EndpointConnectionError" in err_cls or "ConnectTimeoutError" in err_cls or "ReadTimeoutError" in err_cls:
                raise TextractProviderError(
                    f"Amazon Textract network failure ({err_cls}): {err_msg}"
                ) from exc

            raise TextractProviderError(
                f"Amazon Textract request failed ({err_cls}): {err_msg}"
            ) from exc

        blocks = response.get("Blocks", []) if isinstance(response, dict) else []

        # 1. Index all WORD blocks by Id for fast lookup
        word_blocks_by_id: Dict[str, HWRWord] = {}
        for block in blocks:
            if not isinstance(block, dict) or block.get("BlockType") != "WORD":
                continue
            w_text = (block.get("Text") or "").strip()
            if not w_text:
                continue
            raw_w_conf = float(block.get("Confidence", 0.0))
            w_conf = round(max(0.0, min(1.0, raw_w_conf / 100.0)), 4)
            w_poly = _extract_polygon_from_geometry(block.get("Geometry") or {}, img_w, img_h)
            w_type = _detect_text_type(w_text, block.get("TextType"))
            word_obj = HWRWord(
                text=w_text,
                confidence=w_conf,
                boundingBox=w_poly,
                textType=w_type,
                uncertain=(w_conf < _UNCERTAIN_WORD_THRESHOLD),
                provider="textract",
            )
            block_id = block.get("Id")
            if block_id:
                word_blocks_by_id[block_id] = word_obj

        # 2. Extract LINE blocks and associate child WORD blocks
        indexed_lines: List[Tuple[int, HWRLine]] = []
        used_word_ids = set()

        for idx, block in enumerate(blocks):
            if not isinstance(block, dict) or block.get("BlockType") != "LINE":
                continue

            text = (block.get("Text") or "").strip()
            if not text:
                continue

            raw_conf = float(block.get("Confidence", 0.0))
            line_conf = round(max(0.0, min(1.0, raw_conf / 100.0)), 4)
            polygon_coords = _extract_polygon_from_geometry(block.get("Geometry") or {}, img_w, img_h)

            # Resolve child WORD blocks from Relationships
            line_words: List[HWRWord] = []
            relationships = block.get("Relationships") or []
            for rel in relationships:
                if isinstance(rel, dict) and rel.get("Type") == "CHILD":
                    for child_id in rel.get("Ids") or []:
                        if child_id in word_blocks_by_id:
                            line_words.append(word_blocks_by_id[child_id])
                            used_word_ids.add(child_id)

            # If no child WORD blocks were present (e.g. unit test mocks with only LINE blocks),
            # synthesize word-level entries from the line tokens so word_confidence is always populated.
            if not line_words:
                tokens = [t for t in text.split(" ") if t.strip()]
                n_tok = max(len(tokens), 1)
                for t_idx, tok in enumerate(tokens):
                    w_box = None
                    if polygon_coords and len(polygon_coords) >= 4:
                        lx0 = min(p[0] for p in polygon_coords)
                        ly0 = min(p[1] for p in polygon_coords)
                        lx1 = max(p[0] for p in polygon_coords)
                        ly1 = max(p[1] for p in polygon_coords)
                        tw = (lx1 - lx0) / n_tok
                        wx0 = round(lx0 + t_idx * tw, 2)
                        wx1 = round(wx0 + tw, 2)
                        w_box = [[wx0, ly0], [wx1, ly0], [wx1, ly1], [wx0, ly1]]
                    line_words.append(
                        HWRWord(
                            text=tok,
                            confidence=line_conf,
                            boundingBox=w_box,
                            textType=_detect_text_type(tok),
                            uncertain=(line_conf < _UNCERTAIN_WORD_THRESHOLD),
                            provider="textract",
                        )
                    )
            else:
                # Recompute line confidence from word confidences if line_conf was missing
                if line_conf == 0.0 and line_words:
                    line_conf = round(sum(w.confidence for w in line_words) / len(line_words), 4)

            # Determine predominant textType for the line
            handwriting_count = sum(1 for w in line_words if w.textType == "HANDWRITING")
            printed_count = sum(1 for w in line_words if w.textType == "PRINTED")
            math_count = sum(1 for w in line_words if w.textType == "MATH")
            if math_count > 0 or _MATH_PATTERN.search(text):
                line_type = "MATH"
            elif printed_count > handwriting_count:
                line_type = "PRINTED"
            else:
                line_type = "HANDWRITING"

            indexed_lines.append((
                idx,
                HWRLine(
                    text=text,
                    confidence=line_conf,
                    boundingBox=polygon_coords,
                    textType=line_type,
                    words=line_words,
                    provider="textract",
                )
            ))

        # 3. Sort lines into natural top-to-bottom, left-to-right reading order
        lines = _sort_lines_reading_order(indexed_lines)

        # 4. Aggregate full text, word confidences, and bounding boxes
        full_text = "\n".join(line.text for line in lines if line.text)
        avg_confidence = (
            round(sum(line.confidence for line in lines) / len(lines), 4)
            if lines
            else 0.0
        )
        all_words: List[HWRWord] = []
        all_bboxes: List[List[List[float]]] = []
        for line in lines:
            all_words.extend(line.words)
            if line.boundingBox:
                all_bboxes.append(line.boundingBox)

        elapsed = round(time.time() - start_time, 4)
        review_status = (
            "AUTO_VERIFIED"
            if (lines and avg_confidence >= 0.85 and not any(w.uncertain for w in all_words))
            else "PENDING_REVIEW"
        )

        logger.info(
            "Amazon Textract completed on page %d in %.4fs: %d lines, %d words, avg_confidence=%.4f",
            page_num, elapsed, len(lines), len(all_words), avg_confidence
        )

        return HWRResult(
            text=full_text,
            raw_text=full_text,
            processed_text=full_text,
            original_ocr_text=full_text,
            suggested_corrected_text=full_text,
            confidence=avg_confidence,
            lines=lines,
            word_confidence=all_words,
            bounding_boxes=all_bboxes,
            provider="textract",
            page_number=page_num,
            review_status=review_status,
            execution_time=elapsed,
        )

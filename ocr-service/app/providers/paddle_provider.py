import os

# Disable OneDNN / MKLDNN CPU instructions prior to importing paddle to prevent
# CPU execution errors (NotImplementedError: ConvertPirAttr) on PaddlePaddle 3.x
os.environ["FLAGS_use_onednn"] = "0"
os.environ["FLAGS_use_mkldnn"] = "0"

import time
import logging
from typing import List, Optional, Tuple
import numpy as np

from app.config import settings
from app.providers.base_provider import IHWRProvider
from app.models.hwr_models import HWRLine, HWRWord, HWRResult
from app.utils.image_utils import validate_image

logger = logging.getLogger(__name__)

_ocr_engine = None
_UNCERTAIN_WORD_THRESHOLD = 0.80


class PaddleProviderError(RuntimeError):
    """Raised when PaddleOCR fails to initialize or process an image."""


def _get_ocr_engine():
    """
    Lazy singleton initializer for the PaddleOCR engine.
    Loads models once into memory and reuses them across requests.
    """
    global _ocr_engine
    if _ocr_engine is not None:
        return _ocr_engine

    try:
        from paddleocr import PaddleOCR
    except ImportError as exc:
        raise PaddleProviderError(
            "PaddleOCR is not installed. Run `pip install paddlepaddle paddleocr` to use PaddleHWRProvider."
        ) from exc

    lang = getattr(settings, "PADDLE_LANG", "en") or "en"
    use_angle_cls = getattr(settings, "PADDLE_USE_ANGLE_CLS", True)

    logger.info("Initializing PaddleOCR engine (lang=%s, use_angle_cls=%s)...", lang, use_angle_cls)
    try:
        try:
            _ocr_engine = PaddleOCR(
                use_doc_orientation_classify=False,
                use_doc_unwarping=False,
                use_textline_orientation=False,
                lang=lang,
                enable_mkldnn=False,
            )
        except (TypeError, ValueError):
            try:
                _ocr_engine = PaddleOCR(
                    use_angle_cls=False,
                    lang=lang,
                    enable_mkldnn=False,
                )
            except (TypeError, ValueError):
                _ocr_engine = PaddleOCR(
                    lang=lang,
                    enable_mkldnn=False
                )
    except Exception as exc:
        raise PaddleProviderError(f"Failed to initialize PaddleOCR engine: {exc}") from exc

    return _ocr_engine


class PaddleHWRProvider(IHWRProvider):
    """
    Secondary Handwriting & Printed Text Recognition Provider using PaddleOCR.
    Used both standalone and selectively in Hybrid OCR mode for printed content,
    low-confidence regions, and recognition disagreement resolution.
    """

    def __init__(self):
        self.engine = None

    def _get_ocr(self):
        if self.engine is None:
            self.engine = _get_ocr_engine()
        return self.engine

    @staticmethod
    def _ensure_three_channel(image: np.ndarray) -> np.ndarray:
        """
        Ensures the input image is a 3-channel BGR numpy array as expected by PaddleOCR.
        """
        if len(image.shape) == 2:
            return np.stack([image] * 3, axis=-1)
        if len(image.shape) == 3 and image.shape[2] == 1:
            return np.concatenate([image] * 3, axis=-1)
        if len(image.shape) == 3 and image.shape[2] == 4:
            import cv2
            return cv2.cvtColor(image, cv2.COLOR_BGRA2BGR)
        return image

    @staticmethod
    def _group_and_sort_boxes(
        raw_detections: List[Tuple[List[List[float]], str, float]]
    ) -> List[HWRLine]:
        """
        Sorts detected text boxes top-to-bottom and groups horizontally aligned boxes
        into cohesive lines, preserving word-level confidence and bounding boxes.
        """
        if not raw_detections:
            return []

        enriched = []
        for box, text, conf in raw_detections:
            if not text or not text.strip():
                continue
            ys = [pt[1] for pt in box]
            xs = [pt[0] for pt in box]
            y_min, y_max = min(ys), max(ys)
            x_min, x_max = min(xs), max(xs)
            y_center = (y_min + y_max) / 2.0
            height = max(y_max - y_min, 1.0)
            enriched.append({
                "box": [[float(pt[0]), float(pt[1])] for pt in box],
                "text": text.strip(),
                "conf": float(conf),
                "y_center": y_center,
                "height": height,
                "x_min": x_min,
                "y_min": y_min,
                "x_max": x_max,
                "y_max": y_max
            })

        if not enriched:
            return []

        enriched.sort(key=lambda item: item["y_center"])

        line_groups: List[List[dict]] = []
        for item in enriched:
            if not line_groups:
                line_groups.append([item])
                continue

            current_group = line_groups[-1]
            avg_y_center = sum(x["y_center"] for x in current_group) / len(current_group)
            avg_height = sum(x["height"] for x in current_group) / len(current_group)

            if abs(item["y_center"] - avg_y_center) <= 0.5 * avg_height:
                current_group.append(item)
            else:
                line_groups.append([item])

        lines: List[HWRLine] = []
        for group in line_groups:
            group.sort(key=lambda x: x["x_min"])
            merged_text = " ".join(x["text"] for x in group)
            avg_conf = sum(x["conf"] for x in group) / len(group)

            x_min = min(x["x_min"] for x in group)
            y_min = min(x["y_min"] for x in group)
            x_max = max(x["x_max"] for x in group)
            y_max = max(x["y_max"] for x in group)
            merged_box = [
                [x_min, y_min],
                [x_max, y_min],
                [x_max, y_max],
                [x_min, y_max]
            ]

            line_words: List[HWRWord] = []
            for seg in group:
                seg_tokens = [t for t in seg["text"].split(" ") if t.strip()]
                n_tok = max(len(seg_tokens), 1)
                seg_w = (seg["x_max"] - seg["x_min"]) / n_tok
                for tidx, tok in enumerate(seg_tokens):
                    wx0 = round(seg["x_min"] + tidx * seg_w, 2)
                    wx1 = round(wx0 + seg_w, 2)
                    w_conf = round(max(0.0, min(1.0, seg["conf"])), 4)
                    line_words.append(
                        HWRWord(
                            text=tok,
                            confidence=w_conf,
                            boundingBox=[[wx0, seg["y_min"]], [wx1, seg["y_min"]], [wx1, seg["y_max"]], [wx0, seg["y_max"]]],
                            textType="PRINTED",
                            uncertain=(w_conf < _UNCERTAIN_WORD_THRESHOLD),
                            provider="paddle",
                        )
                    )

            lines.append(
                HWRLine(
                    text=merged_text,
                    confidence=round(max(0.0, min(1.0, avg_conf)), 4),
                    boundingBox=merged_box,
                    textType="PRINTED",
                    words=line_words,
                    provider="paddle",
                )
            )

        return lines

    def recognize(self, image: np.ndarray, page_num: int = 1) -> HWRResult:
        """
        Executes PaddleOCR on the provided image and converts results into HWRResult.
        Supports both PaddleOCR v2 (`ocr()`) and PaddleOCR v3 (`predict()`).
        """
        validate_image(image)
        start_time = time.time()

        img_3c = self._ensure_three_channel(image)

        logger.info("Executing PaddleOCR on page %d...", page_num)
        try:
            if self.engine is None:
                self.engine = _get_ocr_engine()
            try:
                raw_result = self.engine.ocr(img_3c, cls=getattr(settings, "PADDLE_USE_ANGLE_CLS", True))
            except TypeError:
                raw_result = self.engine.ocr(img_3c)
        except PaddleProviderError:
            raise
        except Exception as exc:
            raise PaddleProviderError(f"PaddleOCR failed to analyze page {page_num}: {exc}") from exc

        detections: List[Tuple[List[List[float]], str, float]] = []

        if raw_result and isinstance(raw_result, list):
            first_item = raw_result[0]
            if isinstance(first_item, dict) or hasattr(first_item, "keys"):
                item_dict = first_item if isinstance(first_item, dict) else dict(first_item)
                rec_texts = item_dict.get("rec_texts", [])
                rec_scores = item_dict.get("rec_scores", [])
                dt_polys = item_dict.get("dt_polys", item_dict.get("rec_polys", []))

                for idx, text in enumerate(rec_texts):
                    score = float(rec_scores[idx]) if idx < len(rec_scores) else 0.0
                    poly = dt_polys[idx] if idx < len(dt_polys) else [[0, 0], [10, 0], [10, 10], [0, 10]]
                    if hasattr(poly, "tolist"):
                        poly = poly.tolist()
                    box = [[float(pt[0]), float(pt[1])] for pt in poly]
                    detections.append((box, str(text), score))

            elif isinstance(first_item, list):
                for item in first_item:
                    if not item or len(item) < 2:
                        continue
                    box = item[0]
                    text_info = item[1]
                    if isinstance(text_info, (list, tuple)) and len(text_info) >= 2:
                        text, conf = text_info[0], text_info[1]
                        detections.append((box, str(text), float(conf)))

        lines = self._group_and_sort_boxes(detections)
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
            provider="paddle",
            page_number=page_num,
            execution_time=elapsed
        )

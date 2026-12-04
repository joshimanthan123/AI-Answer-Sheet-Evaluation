import logging
import difflib
from typing import Union, List, Optional, Tuple
import cv2
import numpy as np

from app.config import settings
from app.models.hwr_models import HWRLine, HWRWord, HWRResult
from app.providers.base_provider import IHWRProvider
from app.providers.mock_provider import MockHWRProvider
from app.providers.paddle_provider import PaddleHWRProvider, PaddleProviderError
from app.providers.easyocr_provider import EasyOCRHWRProvider, EasyOCRProviderError
from app.providers.textract_provider import TextractHWRProvider, TextractProviderError
from app.services.hwr_postprocessor import postprocess_hwr_text, contextual_correct_ocr
from app.utils.image_utils import validate_image, ensure_bgr_image

logger = logging.getLogger(__name__)
_TEXTRACT_AUTH_FAILED_REASON: Optional[str] = None
_TEXTRACT_AUTH_ERROR_MARKERS = (
    "ExpiredTokenException",
    "UnrecognizedClientException",
    "InvalidSignatureException",
    "InvalidClientTokenId",
    "credentials are not configured",
)

_LOW_CONFIDENCE_LINE_THRESHOLD = 0.78


class HWRServiceError(Exception):
    """Custom exception raised when Handwriting Recognition fails."""


def compare_ocr_candidates(
    primary_line: HWRLine,
    secondary_line: Optional[HWRLine],
) -> Tuple[HWRLine, str]:
    """
    Compares a primary OCR line (e.g. Amazon Textract) with a secondary OCR line
    (e.g. PaddleOCR or alternate preprocessing variant) and selects the superior
    transcription using confidence + text completeness without fabricating content.
    """
    if secondary_line is None or not (secondary_line.text or "").strip():
        return primary_line, primary_line.provider or "textract"
    if not (primary_line.text or "").strip():
        return secondary_line, secondary_line.provider or "paddle"

    p_has_uncertain = any(getattr(w, "uncertain", False) for w in (primary_line.words or []))
    s_has_uncertain = any(getattr(w, "uncertain", False) for w in (secondary_line.words or []))
    p_score = float(primary_line.confidence or 0.0) - (0.04 if p_has_uncertain else 0.0)
    s_score = float(secondary_line.confidence or 0.0) - (0.04 if s_has_uncertain else 0.0)

    if s_score > p_score + 0.03:
        return secondary_line, secondary_line.provider or "paddle"
    return primary_line, primary_line.provider or "textract"


def _reconcile_primary_and_secondary_lines(
    primary_res: HWRResult,
    secondary_res: Optional[HWRResult],
) -> Tuple[List[HWRLine], str]:
    """
    Hybrid OCR reconciliation between Amazon Textract (primary) and PaddleOCR (secondary):
    - Keeps Textract lines when confidence >= _LOW_CONFIDENCE_LINE_THRESHOLD.
    - When a Textract line has low confidence or uncertain words, compares it against
      spatially aligned or textually similar PaddleOCR lines and adopts the higher-confidence
      transcription while preserving word-level metadata.
    - If Textract returned 0 lines on a page where PaddleOCR detected lines, uses PaddleOCR lines.
    """
    if secondary_res is None or not secondary_res.lines:
        return list(primary_res.lines), primary_res.provider

    if not primary_res.lines:
        return list(secondary_res.lines), "hybrid(textract+paddle)"

    reconciled: List[HWRLine] = []
    used_hybrid = False

    for p_line in primary_res.lines:
        has_uncertain = any(w.uncertain for w in p_line.words)
        if p_line.confidence >= _LOW_CONFIDENCE_LINE_THRESHOLD and not has_uncertain:
            reconciled.append(p_line)
            continue

        best_match: Optional[HWRLine] = None
        best_score = 0.0
        p_text = (p_line.text or "").strip().lower()

        for s_line in secondary_res.lines:
            s_text = (s_line.text or "").strip().lower()
            if not s_text:
                continue
            sim = difflib.SequenceMatcher(None, p_text, s_text).ratio()
            vert_overlap = 0.0
            if p_line.boundingBox and s_line.boundingBox:
                p_ys = [pt[1] for pt in p_line.boundingBox]
                s_ys = [pt[1] for pt in s_line.boundingBox]
                p_ymin, p_ymax = min(p_ys), max(p_ys)
                s_ymin, s_ymax = min(s_ys), max(s_ys)
                inter = max(0.0, min(p_ymax, s_ymax) - max(p_ymin, s_ymin))
                union_h = max(p_ymax - p_ymin, s_ymax - s_ymin, 1.0)
                vert_overlap = inter / union_h

            combined = max(sim, vert_overlap * 0.85 + sim * 0.35)
            if combined > best_score:
                best_score = combined
                best_match = s_line

        if (
            best_match is not None
            and best_score >= 0.45
            and best_match.confidence > p_line.confidence + 0.05
        ):
            reconciled.append(best_match)
            used_hybrid = True
        else:
            reconciled.append(p_line)

    provider_label = "hybrid(textract+paddle)" if used_hybrid else primary_res.provider
    return reconciled, provider_label


class HandwritingRecognitionService:
    """
    Core business service orchestrating Handwriting Recognition (HWR).
    Primary default provider: Amazon Textract (`textract`).
    Secondary provider: PaddleOCR (`paddle` / `paddleocr`) used standalone or in Hybrid mode.
    Google OCR and Azure OCR have been removed.
    """

    @staticmethod
    def get_provider(provider_name: Optional[str] = None) -> IHWRProvider:
        """
        Factory method to instantiate the configured HWR provider.
        Defaults to Amazon Textract ('textract'), with PaddleOCR ('paddle' / 'paddleocr') as secondary.
        """
        raw = provider_name if provider_name is not None else settings.HWR_PROVIDER
        selected = (raw or "textract").lower().strip()

        logger.debug("Instantiating HWR provider: %s", selected)

        if selected in ("textract", "hybrid"):
            return TextractHWRProvider()
        if selected in ("paddle", "paddleocr"):
            return PaddleHWRProvider()
        if selected == "easyocr":
            return EasyOCRHWRProvider()
        if selected == "mock":
            return MockHWRProvider()

        raise HWRServiceError(
            f"Unsupported HWR provider configured: '{selected}'. "
            "Supported providers: 'textract' (default), 'paddle' / 'paddleocr' (secondary), 'hybrid', 'easyocr', 'mock'."
        )

    @staticmethod
    def get_secondary_provider() -> Optional[IHWRProvider]:
        """
        Returns the secondary PaddleOCR provider for hybrid verification / low-confidence regions.
        Returns None gracefully if PaddleOCR is not installed in the current environment.
        """
        try:
            return PaddleHWRProvider()
        except Exception as exc:
            logger.debug("Secondary PaddleHWRProvider unavailable: %s", exc)
            return None

    @classmethod
    def validate_configuration(cls, provider_name: Optional[str] = None) -> IHWRProvider:
        """
        Fail-fast configuration validator invoked at service startup.
        Default configuration ('textract' with 'paddle' secondary) does not require Google or Azure credentials.
        """
        raw = provider_name if provider_name is not None else settings.HWR_PROVIDER
        selected = (raw or "textract").lower().strip()

        try:
            provider = cls.get_provider(selected)
            if selected in ("textract", "hybrid"):
                try:
                    import boto3  # noqa: F401
                except ImportError as exc:
                    raise TextractProviderError(
                        "boto3 is required when HWR_PROVIDER=textract."
                    ) from exc
            elif selected in ("paddle", "paddleocr"):
                if hasattr(provider, "_get_ocr"):
                    provider._get_ocr()
            elif selected == "easyocr":
                if hasattr(provider, "_get_reader"):
                    provider._get_reader()
            return provider
        except (
            TextractProviderError,
            PaddleProviderError,
            EasyOCRProviderError,
        ) as exc:
            raise HWRServiceError(str(exc)) from exc

    @classmethod
    def recognize_handwriting(
        cls,
        image: np.ndarray,
        page_num: int = 1,
        provider_override: Optional[str] = None,
        provider_name: Optional[str] = None,
        question_id: Optional[str] = None,
        question_context: Optional[str] = None,
        use_hybrid: bool = True,
    ) -> HWRResult:
        """
        Recognizes handwritten, printed, and mathematical text on a single page image.
        - Executes primary provider (Amazon Textract by default, or PaddleOCR when configured).
        - Runs secondary PaddleOCR reconciliation in Hybrid mode when Textract confidence is low
          (< 0.78) or when uncertain words exist.
        - Preserves both `original_ocr_text` and `suggested_corrected_text` without overwriting
          raw OCR output.
        """
        try:
            validate_image(image)
        except ValueError as ve:
            logger.error("Image validation failed prior to HWR on page %d: %s", page_num, str(ve))
            raise HWRServiceError(f"Invalid input image on page {page_num}: {str(ve)}") from ve

        img_ready = ensure_bgr_image(image)
        resolved_provider_name = (
            provider_override or provider_name or settings.HWR_PROVIDER or "textract"
        ).lower().strip()

        global _TEXTRACT_AUTH_FAILED_REASON
        try:
            if (
                resolved_provider_name in ("textract", "hybrid")
                and _TEXTRACT_AUTH_FAILED_REASON is not None
                and not provider_override
            ):
                logger.warning(
                    "Skipping Textract on page %d (%s); using PaddleOCR fallback.",
                    page_num,
                    _TEXTRACT_AUTH_FAILED_REASON,
                )
                provider = cls.get_provider("paddle")
                result = provider.recognize(img_ready, page_num=page_num)
            else:
                provider = cls.get_provider(resolved_provider_name)
                logger.info(
                    "Starting HWR recognition on page %d using provider '%s'...",
                    page_num,
                    provider.__class__.__name__,
                )
                try:
                    result = provider.recognize(img_ready, page_num=page_num)
                except TextractProviderError as pe:
                    err_str = str(pe)
                    is_auth_err = any(m in err_str for m in _TEXTRACT_AUTH_ERROR_MARKERS)
                    if is_auth_err:
                        _TEXTRACT_AUTH_FAILED_REASON = err_str.split("[")[0].strip()
                    if resolved_provider_name in ("textract", "hybrid") and not provider_override:
                        logger.warning(
                            "Textract failed on page %d (%s); falling back to PaddleOCR.",
                            page_num,
                            err_str,
                        )
                        fallback_provider = cls.get_provider("paddle")
                        result = fallback_provider.recognize(img_ready, page_num=page_num)
                        if result.metadata is None:
                            result.metadata = {}
                        result.metadata["fallback_from"] = "textract"
                        result.metadata["fallback_reason"] = err_str
                    else:
                        raise

            # Hybrid OCR verification with secondary PaddleOCR when primary is Textract
            # and confidence is below threshold or uncertain words exist
            if (
                use_hybrid
                and resolved_provider_name in ("textract", "hybrid")
                and (
                    not result.lines
                    or result.confidence < _LOW_CONFIDENCE_LINE_THRESHOLD
                    or any(w.uncertain for w in result.word_confidence)
                )
            ):
                secondary = cls.get_secondary_provider()
                if secondary is not None:
                    try:
                        sec_res = secondary.recognize(img_ready, page_num=page_num)
                        reconciled_lines, prov_label = _reconcile_primary_and_secondary_lines(
                            result, sec_res
                        )
                        if reconciled_lines != result.lines:
                            result.lines = reconciled_lines
                            result.provider = prov_label
                            result.text = "\n".join(l.text for l in reconciled_lines if l.text)
                            result.confidence = (
                                round(
                                    sum(l.confidence for l in reconciled_lines) / len(reconciled_lines),
                                    4,
                                )
                                if reconciled_lines
                                else result.confidence
                            )
                            result.word_confidence = [
                                w for l in reconciled_lines for w in (l.words or [])
                            ]
                            result.bounding_boxes = [
                                l.boundingBox for l in reconciled_lines if l.boundingBox
                            ]
                    except Exception as sec_err:
                        logger.debug(
                            "Secondary PaddleOCR hybrid verification skipped on page %d: %s",
                            page_num,
                            sec_err,
                        )

            raw_ocr_text = result.original_ocr_text or result.raw_text or result.text or ""
            cleaned_text = postprocess_hwr_text(raw_ocr_text) if result.provider != "mock" else raw_ocr_text
            suggested_text, correction_meta = contextual_correct_ocr(
                raw_ocr_text,
                word_confidences=result.word_confidence,
                question_context=question_context,
            )

            result.raw_text = raw_ocr_text
            result.original_ocr_text = raw_ocr_text
            result.text = cleaned_text if result.provider != "mock" else result.text
            result.processed_text = suggested_text or cleaned_text
            result.suggested_corrected_text = suggested_text or cleaned_text
            if question_id:
                result.question_id = question_id
            if result.metadata is None:
                result.metadata = {}
            result.metadata["contextual_correction"] = correction_meta

            logger.info(
                "HWR recognition completed on page %d using '%s' in %.4fs. Lines: %d, Confidence: %.2f",
                page_num,
                result.provider,
                result.execution_time,
                len(result.lines),
                result.confidence,
            )
            return result

        except HWRServiceError:
            raise
        except TextractProviderError as pe:
            logger.error("Textract HWR provider error on page %d: %s", page_num, str(pe))
            raise HWRServiceError(
                f"Textract HWR Engine failure on page {page_num}: {str(pe)}"
            ) from pe
        except (
            PaddleProviderError,
            EasyOCRProviderError,
        ) as pe:
            logger.error("HWR provider error on page %d: %s", page_num, str(pe))
            raise HWRServiceError(
                f"Failed to recognize handwriting on page {page_num}: {str(pe)}"
            ) from pe
        except Exception as e:
            logger.exception("Unexpected error during HWR recognition on page %d", page_num)
            raise HWRServiceError(
                f"Failed to recognize handwriting on page {page_num}: {str(e)}"
            ) from e

    @classmethod
    def recognize_multiple_pages(
        cls,
        images: List[np.ndarray],
        provider_override: Optional[str] = None,
        provider_name: Optional[str] = None,
    ) -> List[HWRResult]:
        """
        Sequentially processes a list of preprocessed page images.
        """
        if not images:
            logger.warning("recognize_multiple_pages called with an empty images list.")
            return []

        logger.info("Starting multi-page HWR recognition for %d pages...", len(images))
        results: List[HWRResult] = []
        for idx, img in enumerate(images):
            page_num = idx + 1
            res = cls.recognize_handwriting(
                image=img,
                page_num=page_num,
                provider_override=provider_override or provider_name,
            )
            results.append(res)

        logger.info("Successfully completed multi-page HWR recognition for %d pages.", len(results))
        return results

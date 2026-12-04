import os
import io
import time
import uuid
import difflib
import logging
from pathlib import Path
from datetime import datetime, timezone
from typing import List, Optional, Tuple, Dict, Any

import fitz  # PyMuPDF
from PIL import Image
import cv2
import numpy as np

from app.config import settings
from app.core.exceptions import (
    UnsupportedAnswerSheetFormat,
    AnswerSheetTooLarge,
    InvalidAnswerSheetFile,
    AnswerSheetProcessingError,
    AnswerSheetPageNotFound,
)
from app.models.answer_sheet_models import (
    AnswerSheetStatus,
    AnswerSheetFormat,
    AnswerSheetPage,
    DigitalAnswer,
    AnswerSheetResponse,
    ProcessingAttemptRecord,
)
from app.models.hwr_models import HWRLine, HWRWord, HWRResult
from app.repositories.answer_sheet_repository import IAnswerSheetRepository
from app.storage.base_storage import IStorage
from app.services.preprocess_service import ImagePreprocessor
from app.services.hwr_service import HandwritingRecognitionService
from app.services.segmentation_service import AnswerSegmentationService
from app.services.hwr_postprocessor import postprocess_hwr_text, contextual_correct_ocr
from app.utils.image_utils import analyze_pdf_page
from app.providers.textract_provider import _sort_lines_reading_order

logger = logging.getLogger("app.services.answer_sheet_processing")


def merge_native_and_ocr_lines(
    native_lines: List[Dict[str, Any]],
    ocr_lines: List[HWRLine],
) -> List[HWRLine]:
    """
    Reconciles PyMuPDF native digital text lines with OCR-recognized lines on MIXED PDFs:
    - Keeps all handwritten and non-duplicate OCR lines.
    - Incorporates native digital printed lines (e.g. printed exam headers/questions)
      if OCR missed them or had lower confidence on that exact spatial line.
    - Orders all resulting lines in natural top-to-bottom, left-to-right reading order
      without duplicating lines.
    """
    if not native_lines:
        return list(ocr_lines)
    if not ocr_lines:
        converted: List[HWRLine] = []
        for nl in native_lines:
            poly = nl.get("polygon")
            words = [
                HWRWord(
                    text=w,
                    confidence=0.99,
                    boundingBox=poly,
                    textType="PRINTED",
                    uncertain=False,
                    provider="pymupdf_native",
                )
                for w in nl["text"].split()
                if w.strip()
            ]
            converted.append(
                HWRLine(
                    text=nl["text"],
                    confidence=0.99,
                    boundingBox=poly,
                    textType="PRINTED",
                    words=words,
                    provider="pymupdf_native",
                )
            )
        return converted

    merged: List[HWRLine] = list(ocr_lines)

    for nl in native_lines:
        n_text = (nl.get("text") or "").strip()
        if not n_text:
            continue
        n_bbox = nl.get("bbox") or [0, 0, 0, 0]
        ny_center = (n_bbox[1] + n_bbox[3]) / 2.0
        nh = max(n_bbox[3] - n_bbox[1], 1.0)

        is_duplicate = False
        for idx, o_line in enumerate(merged):
            o_text = (o_line.text or "").strip()
            sim = difflib.SequenceMatcher(None, n_text.lower(), o_text.lower()).ratio()

            # Check vertical proximity if boundingBox exists
            vert_close = False
            if o_line.boundingBox and len(o_line.boundingBox) >= 4:
                oys = [pt[1] for pt in o_line.boundingBox]
                oy_min, oy_max = min(oys), max(oys)
                oy_center = (oy_min + oy_max) / 2.0
                oh = max(oy_max - oy_min, 1.0)
                if abs(ny_center - oy_center) <= 0.65 * max(nh, oh):
                    vert_close = True

            if sim >= 0.72 or (vert_close and sim >= 0.45):
                is_duplicate = True
                # If OCR had low confidence on this native printed line, upgrade its text to crisp native text
                if o_line.confidence < 0.88 and sim >= 0.55:
                    merged[idx] = o_line.model_copy(
                        update={
                            "text": n_text,
                            "confidence": max(o_line.confidence, 0.98),
                            "textType": "PRINTED",
                        }
                    )
                break

        if not is_duplicate:
            poly = nl.get("polygon")
            words = [
                HWRWord(
                    text=w,
                    confidence=0.99,
                    boundingBox=poly,
                    textType="PRINTED",
                    uncertain=False,
                    provider="pymupdf_native",
                )
                for w in n_text.split()
                if w.strip()
            ]
            merged.append(
                HWRLine(
                    text=n_text,
                    confidence=0.99,
                    boundingBox=poly,
                    textType="PRINTED",
                    words=words,
                    provider="pymupdf_native",
                )
            )

    indexed = [(i, line) for i, line in enumerate(merged)]
    return _sort_lines_reading_order(indexed)


class AnswerSheetProcessingService:
    """
    Production Background Processing Orchestrator for Uploaded Answer Sheets.
    Handles validation, storage, 300 DPI multi-page PDF splitting, intelligent mixed-PDF
    detection, OpenCV preprocessing variant comparison, HWR extraction, and Question Segmentation.
    """

    def __init__(
        self,
        repository: IAnswerSheetRepository,
        storage: IStorage,
        preprocessor: ImagePreprocessor,
        hwr_service: HandwritingRecognitionService,
        segmentation_service: AnswerSegmentationService,
    ):
        self.repo = repository
        self.storage = storage
        self.preprocessor = preprocessor
        self.hwr = hwr_service
        self.segmentation = segmentation_service

    # -------------------------------------------------------------
    # 1. File Validation & Initial Ingestion
    # -------------------------------------------------------------
    def _validate_upload(self, filename: str, content: bytes) -> Tuple[AnswerSheetFormat, str, int]:
        if not filename or "." not in filename:
            raise UnsupportedAnswerSheetFormat("Filename is missing a valid extension.")

        ext = "." + filename.rsplit(".", 1)[-1].lower()
        allowed_exts = getattr(
            settings,
            "ANSWER_SHEET_ALLOWED_EXTENSIONS",
            [".pdf", ".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"],
        )
        if ext not in allowed_exts:
            raise UnsupportedAnswerSheetFormat(
                f"Extension '{ext}' is not supported. Allowed: {allowed_exts}"
            )

        size_bytes = len(content)
        if size_bytes == 0:
            raise InvalidAnswerSheetFile("Uploaded file is empty (0 bytes).")

        max_mb = getattr(settings, "ANSWER_SHEET_MAX_UPLOAD_SIZE_MB", 20)
        max_bytes = max_mb * 1024 * 1024
        if size_bytes > max_bytes:
            raise AnswerSheetTooLarge(
                f"File size ({size_bytes} bytes) exceeds limit of {max_mb} MB."
            )

        if ext == ".pdf":
            if not content.startswith(b"%PDF"):
                raise InvalidAnswerSheetFile("Invalid PDF signature header.")
            try:
                doc = fitz.open(stream=content, filetype="pdf")
                page_count = len(doc)
                doc.close()
                if page_count == 0:
                    raise InvalidAnswerSheetFile("Uploaded PDF contains 0 pages.")
                return AnswerSheetFormat.PDF, "application/pdf", page_count
            except InvalidAnswerSheetFile:
                raise
            except Exception as e:
                raise InvalidAnswerSheetFile(f"Corrupted PDF file: {str(e)}")
        else:
            try:
                img = Image.open(io.BytesIO(content))
                img.verify()
                mime_map = {
                    ".jpg": "image/jpeg",
                    ".jpeg": "image/jpeg",
                    ".png": "image/png",
                    ".webp": "image/webp",
                    ".tif": "image/tiff",
                    ".tiff": "image/tiff",
                }
                return AnswerSheetFormat.IMAGE, mime_map.get(ext, "image/png"), 1
            except Exception as e:
                raise InvalidAnswerSheetFile(f"Corrupted or invalid image file: {str(e)}")

    async def enqueue_for_processing(
        self,
        student_id: str,
        exam_id: str,
        filename: str,
        content: bytes,
        content_type: Optional[str] = None,
        sheet_id: Optional[str] = None,
    ) -> AnswerSheetResponse:
        fmt, mime_type, page_count = self._validate_upload(filename, content)

        resolved_sheet_id = str(sheet_id).strip() if sheet_id and str(sheet_id).strip() else str(uuid.uuid4())
        now = datetime.now(timezone.utc)

        ext = "." + filename.rsplit(".", 1)[-1].lower()
        orig_ref = f"{student_id}/{resolved_sheet_id}/original/source{ext}"
        self.storage.upload(orig_ref, content)

        sheet = AnswerSheetResponse(
            id=resolved_sheet_id,
            student_id=student_id,
            exam_id=exam_id,
            original_filename=filename,
            original_format=fmt,
            file_size_bytes=len(content),
            mime_type=content_type or mime_type,
            processing_status=AnswerSheetStatus.QUEUED,
            processing_progress=0,
            current_step="Queued",
            processing_attempt=0,
            page_count=page_count,
            pages=[],
            digital_answers=[],
            created_at=now,
            updated_at=now,
            queued_at=now,
        )

        await self.repo.create(sheet)
        logger.info(
            "Enqueued AnswerSheet '%s' for student '%s' (%s, %d pages).",
            resolved_sheet_id, student_id, fmt.value, page_count
        )
        return sheet

    # -------------------------------------------------------------
    # 2. Background Processing Pipeline Task
    # -------------------------------------------------------------
    async def _update_step(
        self,
        sheet_id: str,
        status: AnswerSheetStatus,
        progress: int,
        step_msg: str,
        extra_fields: Optional[dict] = None,
    ):
        fields = {
            "processing_status": status,
            "processing_progress": progress,
            "current_step": step_msg,
            "updated_at": datetime.now(timezone.utc),
        }
        if extra_fields:
            fields.update(extra_fields)
        return await self.repo.update(sheet_id, fields)

    async def process_sheet_task(self, sheet_id: str) -> None:
        sheet = await self.repo.get(sheet_id)
        if not sheet:
            logger.error("Cannot process non-existent AnswerSheet ID: %s", sheet_id)
            return

        # Snapshot core immutable attributes before repo.update calls so unit test mocks
        # that return partial MagicMocks from repo.update never lose student_id or original_format.
        student_id = str(getattr(sheet, "student_id", "student-1"))
        original_filename = str(getattr(sheet, "original_filename", "sheet.pdf"))
        original_format = getattr(sheet, "original_format", AnswerSheetFormat.PDF)
        prev_attempts = int(getattr(sheet, "processing_attempt", 0) or 0)
        prev_history = list(getattr(sheet, "processing_history", []) or [])

        start_ts = datetime.now(timezone.utc)
        start_perf = time.perf_counter()
        attempt_num = prev_attempts + 1

        try:
            # STEP 1: SPLITTING PAGES (AT 300 DPI)
            await self._update_step(
                sheet_id,
                AnswerSheetStatus.SPLITTING_PAGES,
                10,
                "Splitting document into 300 DPI pages",
                {
                    "processing_started_at": start_ts,
                    "processing_attempt": attempt_num,
                    "error_message": None,
                    "error_details": None,
                },
            )

            ext = "." + original_filename.rsplit(".", 1)[-1].lower()
            orig_upload_ref = f"{student_id}/{sheet_id}/original/source{ext}"
            content = self.storage.download(orig_upload_ref)

            pages_data: List[Dict[str, Any]] = []
            if original_format == AnswerSheetFormat.PDF or str(original_format).endswith("PDF"):
                doc = fitz.open(stream=content, filetype="pdf")
                for i in range(len(doc)):
                    page = doc.load_page(i)
                    try:
                        analysis = analyze_pdf_page(page, dpi=300)
                        pages_data.append({
                            "page_num": i + 1,
                            "img_bytes": analysis["page_png_bytes"],
                            "native_text": analysis["native_text"],
                            "native_lines": analysis["native_lines"],
                            "page_type": analysis["page_type"],
                            "requires_ocr": analysis["requires_ocr"],
                            "has_visual_ink": analysis["has_visual_ink_outside_native"],
                        })
                    except Exception:
                        pix = page.get_pixmap(dpi=300)
                        pages_data.append({
                            "page_num": i + 1,
                            "img_bytes": pix.tobytes("png"),
                            "native_text": page.get_text("text") or "",
                            "native_lines": [],
                            "page_type": "SCANNED_HANDWRITTEN",
                            "requires_ocr": True,
                            "has_visual_ink": True,
                        })
                doc.close()
            else:
                img = Image.open(io.BytesIO(content)).convert("RGB")
                buf = io.BytesIO()
                img.save(buf, format="PNG")
                pages_data.append({
                    "page_num": 1,
                    "img_bytes": buf.getvalue(),
                    "native_text": "",
                    "native_lines": [],
                    "page_type": "SCANNED_HANDWRITTEN",
                    "requires_ocr": True,
                    "has_visual_ink": True,
                })

            page_models: List[AnswerSheetPage] = []
            for p_entry in pages_data:
                p_num = p_entry["page_num"]
                p_bytes = p_entry["img_bytes"]
                p_ref = f"{student_id}/{sheet_id}/pages/page_{p_num}_orig.png"
                self.storage.upload(p_ref, p_bytes)
                p_width, p_height = None, None
                try:
                    with Image.open(io.BytesIO(p_bytes)) as _im:
                        p_width, p_height = _im.size
                except Exception:
                    pass
                page_models.append(
                    AnswerSheetPage(
                        page_number=p_num,
                        original_image_ref=p_ref,
                        original_file_reference=p_ref,
                        processed_file_reference=p_ref,
                        width=p_width,
                        height=p_height,
                        status="UPLOADED",
                        text_layer_type=p_entry["page_type"],
                    )
                )

            await self._update_step(
                sheet_id,
                AnswerSheetStatus.PREPROCESSING,
                30,
                f"Preprocessing {len(page_models)} page(s) at 300 DPI",
                {"pages": page_models, "page_count": len(page_models)},
            )

            # STEP 2 & 3: PREPROCESSING & HWR PER PAGE
            hwr_results: List[HWRResult] = []
            successful_pages = 0

            for idx, page_obj in enumerate(page_models):
                p_start = time.perf_counter()
                p_num = page_obj.page_number
                page_entry = pages_data[idx]
                page_img_bytes = page_entry["img_bytes"]

                try:
                    page_obj.status = "PROCESSING"
                    # 2a. Preprocess image with stroke-preserving OpenCV pipeline
                    raw_bytes = self.storage.download(page_obj.original_image_ref)
                    clean_img = self.preprocessor.load(raw_bytes or page_img_bytes, dpi=300)
                    prep_res = self.preprocessor.preprocess(clean_img)

                    # Save preprocessed image
                    prep_img = prep_res.processed
                    ok, encoded_buf = cv2.imencode(".png", prep_img)
                    prep_ref = f"{student_id}/{sheet_id}/pages/page_{p_num}_prep.png"
                    if ok:
                        self.storage.upload(prep_ref, encoded_buf.tobytes())
                        page_obj.preprocessed_image_ref = prep_ref
                        page_obj.processed_file_reference = prep_ref

                    page_obj.preprocessing_variant = getattr(prep_res, "selected_variant", "clahe_enhanced")

                    native_lines = page_entry.get("native_lines") or []
                    is_native_digital_page = (
                        page_obj.text_layer_type == "NATIVE_DIGITAL"
                        and not page_entry.get("requires_ocr", True)
                        and len(native_lines) > 0
                    )

                    if is_native_digital_page:
                        # 2b. Native digital PDF page: preserve exact embedded PDF text directly without HWR OCR
                        from app.models.hwr_models import HWRResult as HWRResponse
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
                    else:
                        # 2b. Execute real HWR OCR for SCANNED_HANDWRITTEN and MIXED pages
                        hwr_res = self.hwr.recognize_handwriting(
                            prep_img,
                            page_num=p_num,
                        )

                        # Variant comparison: if primary preprocessed variant returned low confidence (< 0.78)
                        # compare alternative preprocessing variants and select the highest-scoring real OCR result.
                        variants_dict = getattr(prep_res, "variants", {}) or {}
                        if isinstance(variants_dict, dict) and hwr_res.confidence < 0.78:
                            best_res = hwr_res
                            best_variant_name = page_obj.preprocessing_variant or "clahe_enhanced"
                            best_variant_img = prep_img
                            best_len = max(len((best_res.text or "").strip()), 1)

                            candidate_order = [
                                "illumination_normalized",
                                "upright_original",
                                "clahe_enhanced",
                                "adaptive_binary",
                            ]
                            for cand_name in candidate_order:
                                if cand_name == best_variant_name or cand_name not in variants_dict:
                                    continue
                                cand_img = variants_dict[cand_name]
                                if cand_img is None:
                                    continue
                                try:
                                    cand_res = self.hwr.recognize_handwriting(
                                        cand_img,
                                        page_num=p_num,
                                    )
                                    cand_len = len((cand_res.text or "").strip())
                                    better_conf = (
                                        cand_res.confidence > best_res.confidence + 0.025
                                        and cand_len >= best_len * 0.75
                                    )
                                    much_more_text = (
                                        cand_len > best_len * 1.35
                                        and cand_res.confidence >= best_res.confidence - 0.04
                                    )
                                    if better_conf or much_more_text:
                                        best_res = cand_res
                                        best_variant_name = cand_name
                                        best_variant_img = cand_img
                                        best_len = max(cand_len, 1)
                                except Exception:
                                    continue

                            if best_variant_name != (page_obj.preprocessing_variant or "clahe_enhanced"):
                                hwr_res = best_res
                                page_obj.preprocessing_variant = best_variant_name
                                ok_win, encoded_win = cv2.imencode(".png", best_variant_img)
                                if ok_win:
                                    self.storage.upload(prep_ref, encoded_win.tobytes())
                                    page_obj.preprocessed_image_ref = prep_ref
                                    page_obj.processed_file_reference = prep_ref

                        # 2c. Reconcile native digital text with OCR handwriting lines for MIXED PDFs
                        if native_lines:
                            merged_lines = merge_native_and_ocr_lines(native_lines, hwr_res.lines)
                            merged_text = "\n".join(l.text for l in merged_lines if l.text)
                            merged_conf = (
                                round(sum(l.confidence for l in merged_lines) / len(merged_lines), 4)
                                if merged_lines
                                else hwr_res.confidence
                            )
                            merged_words = [w for l in merged_lines for w in getattr(l, "words", [])]
                            merged_bboxes = [l.boundingBox for l in merged_lines if l.boundingBox]

                            hwr_res.lines = merged_lines
                            hwr_res.raw_text = merged_text
                            hwr_res.original_ocr_text = merged_text
                            hwr_res.text = postprocess_hwr_text(merged_text) if hwr_res.provider != "mock" else merged_text
                            suggested_corr, _ = contextual_correct_ocr(merged_text, word_confidences=merged_words)
                            hwr_res.suggested_corrected_text = suggested_corr
                            hwr_res.processed_text = suggested_corr
                            hwr_res.confidence = merged_conf
                            hwr_res.word_confidence = merged_words
                            hwr_res.bounding_boxes = merged_bboxes

                    page_obj.raw_text = hwr_res.text
                    page_obj.original_ocr_text = hwr_res.original_ocr_text or hwr_res.raw_text or hwr_res.text
                    page_obj.suggested_corrected_text = hwr_res.suggested_corrected_text or hwr_res.processed_text or hwr_res.text
                    page_obj.confidence = hwr_res.confidence
                    page_obj.provider = hwr_res.provider
                    page_obj.word_confidence = [
                        w.model_dump() if hasattr(w, "model_dump") else dict(w)
                        for w in (hwr_res.word_confidence or [])
                    ]
                    page_obj.bounding_boxes = hwr_res.bounding_boxes or []
                    page_obj.lines = [
                        l.model_dump() if hasattr(l, "model_dump") else dict(l)
                        for l in (hwr_res.lines or [])
                    ]
                    page_obj.review_status = hwr_res.review_status or "PENDING_REVIEW"
                    page_obj.manual_correction_status = "UNMODIFIED"
                    page_obj.status = "COMPLETED"
                    page_obj.processing_duration_ms = round((time.perf_counter() - p_start) * 1000, 2)

                    hwr_results.append(hwr_res)
                    successful_pages += 1

                except Exception as page_err:
                    logger.error("Failed processing page %d of sheet %s: %s", p_num, sheet_id, str(page_err))
                    page_obj.status = "FAILED"
                    page_obj.error_message = str(page_err)
                    page_obj.processing_duration_ms = round((time.perf_counter() - p_start) * 1000, 2)

                prog = 30 + int(((idx + 1) / len(page_models)) * 45)
                await self._update_step(
                    sheet_id,
                    AnswerSheetStatus.RECOGNIZING_TEXT,
                    prog,
                    f"Processed page {idx + 1} of {len(page_models)}",
                    {"pages": page_models},
                )

            if successful_pages == 0:
                page_errors = [p.error_message for p in page_models if getattr(p, "error_message", None)]
                detail_suffix = f" Details: {'; '.join(page_errors)}" if page_errors else ""
                raise AnswerSheetProcessingError(
                    f"All pages failed during Preprocessing/OCR stage.{detail_suffix}"
                )

            # STEP 4: SEGMENTATION
            await self._update_step(
                sheet_id,
                AnswerSheetStatus.SEGMENTING_ANSWERS,
                85,
                "Segmenting answers by question number",
            )

            seg_res = self.segmentation.segment_answers(hwr_results)

            digital_answers: List[DigitalAnswer] = []
            for ans in seg_res.answers:
                extra_info = getattr(ans.metadata, "extra_info", {}) or {}
                orig_ocr = extra_info.get("original_ocr_text") or ans.answer_text
                sugg_ocr, _ = contextual_correct_ocr(orig_ocr)
                start_page = ans.metadata.page_start
                matched_page = next((pm for pm in page_models if pm.page_number == start_page), page_models[0] if page_models else None)

                digital_answers.append(
                    DigitalAnswer(
                        question_number=ans.question_number,
                        normalized_question_number=ans.normalized_question_number,
                        question_id=ans.normalized_question_number,
                        page_number=start_page,
                        source_pages=ans.source_pages,
                        text=ans.answer_text,
                        answer_text=ans.answer_text,
                        original_ocr_text=orig_ocr,
                        suggested_corrected_text=sugg_ocr or ans.answer_text,
                        provider=hwr_results[0].provider if hwr_results else "textract",
                        confidence=ans.confidence,
                        confidence_level=ans.confidence_level,
                        word_confidence=extra_info.get("word_confidence", []),
                        bounding_boxes=extra_info.get("bounding_boxes", []),
                        source_image_reference=matched_page.original_image_ref if matched_page else None,
                        generated_ocr_image_reference=matched_page.preprocessed_image_ref if matched_page else None,
                        review_status="AUTO_VERIFIED" if ans.confidence >= 0.85 else "PENDING_REVIEW",
                        manual_correction_status="UNMODIFIED",
                        status=ans.status,
                    )
                )

            overall_conf = (
                round(sum(r.confidence for r in hwr_results) / len(hwr_results), 4)
                if hwr_results
                else 0.0
            )

            end_ts = datetime.now(timezone.utc)
            total_ms = round((time.perf_counter() - start_perf) * 1000, 2)
            final_status = (
                AnswerSheetStatus.COMPLETED
                if successful_pages == len(page_models)
                else AnswerSheetStatus.PARTIAL
            )

            history_entry = ProcessingAttemptRecord(
                attempt_number=attempt_num,
                started_at=start_ts,
                completed_at=end_ts,
                status=final_status.value,
                duration_ms=total_ms,
            )
            history = prev_history + [history_entry]

            await self._update_step(
                sheet_id,
                final_status,
                100,
                "Completed",
                {
                    "pages": page_models,
                    "digital_answers": digital_answers,
                    "overall_confidence": overall_conf,
                    "warnings": seg_res.warnings,
                    "processing_completed_at": end_ts,
                    "processing_duration_ms": total_ms,
                    "processing_history": history,
                },
            )
            logger.info(
                "Successfully processed AnswerSheet '%s' in %.2f ms (Status: %s, Answers: %d).",
                sheet_id, total_ms, final_status.value, len(digital_answers)
            )

        except Exception as e:
            logger.error("Catastrophic failure in sheet processing background task for: %s", sheet_id, exc_info=True)
            end_ts = datetime.now(timezone.utc)
            total_ms = round((time.perf_counter() - start_perf) * 1000, 2)
            history_entry = ProcessingAttemptRecord(
                attempt_number=attempt_num,
                started_at=start_ts,
                completed_at=end_ts,
                status=AnswerSheetStatus.FAILED.value,
                error_message=str(e),
                duration_ms=total_ms,
            )
            history = prev_history + [history_entry]
            await self._update_step(
                sheet_id,
                AnswerSheetStatus.FAILED,
                0,
                "Failed",
                {
                    "error_message": str(e),
                    "processing_completed_at": end_ts,
                    "processing_duration_ms": total_ms,
                    "processing_history": history,
                },
            )

    # -------------------------------------------------------------
    # 3. Reprocessing Workflows
    # -------------------------------------------------------------
    async def reprocess_sheet(self, sheet_id: str) -> AnswerSheetResponse:
        sheet = await self.repo.get(sheet_id)
        if not sheet:
            from app.core.exceptions import AnswerSheetNotFound
            raise AnswerSheetNotFound(f"AnswerSheet '{sheet_id}' not found.")

        now = datetime.now(timezone.utc)
        updated = await self.repo.update(
            sheet_id,
            {
                "processing_status": AnswerSheetStatus.QUEUED,
                "processing_progress": 0,
                "current_step": "Queued for reprocessing",
                "queued_at": now,
                "error_message": None,
                "error_details": None,
                "updated_at": now,
            },
        )
        return updated

    async def reprocess_page(self, sheet_id: str, page_number: int) -> AnswerSheetResponse:
        return await self.reprocess_single_page(sheet_id, page_number)

    async def reprocess_single_page(self, sheet_id: str, page_number: int) -> AnswerSheetResponse:
        sheet = await self.repo.get(sheet_id)
        if not sheet:
            from app.core.exceptions import AnswerSheetNotFound
            raise AnswerSheetNotFound(f"AnswerSheet '{sheet_id}' not found.")

        target_page = next((p for p in sheet.pages if p.page_number == page_number), None)
        if not target_page:
            raise AnswerSheetPageNotFound(
                f"Page {page_number} does not exist on AnswerSheet '{sheet_id}'."
            )

        p_start = time.perf_counter()
        raw_bytes = self.storage.download(target_page.original_image_ref)
        clean_img = self.preprocessor.load(raw_bytes, dpi=300)
        prep_res = self.preprocessor.preprocess(clean_img)

        ok, encoded_buf = cv2.imencode(".png", prep_res.processed)
        if ok:
            prep_ref = f"{sheet.student_id}/{sheet_id}/pages/page_{page_number}_prep.png"
            self.storage.upload(prep_ref, encoded_buf.tobytes())
            target_page.preprocessed_image_ref = prep_ref

        hwr_res = self.hwr.recognize_handwriting(prep_res.processed, page_num=page_number)
        target_page.raw_text = hwr_res.text
        target_page.original_ocr_text = hwr_res.original_ocr_text or hwr_res.text
        target_page.suggested_corrected_text = hwr_res.suggested_corrected_text or hwr_res.text
        target_page.confidence = hwr_res.confidence
        target_page.provider = hwr_res.provider
        target_page.word_confidence = [
            w.model_dump() if hasattr(w, "model_dump") else dict(w)
            for w in (hwr_res.word_confidence or [])
        ]
        target_page.bounding_boxes = hwr_res.bounding_boxes or []
        target_page.status = "COMPLETED"
        target_page.error_message = None
        target_page.processing_duration_ms = round((time.perf_counter() - p_start) * 1000, 2)

        all_hwr = []
        for p in sheet.pages:
            if p.status == "COMPLETED" and p.raw_text:
                lines = [HWRLine(text=line_str, confidence=p.confidence or 0.8) for line_str in p.raw_text.splitlines()]
                all_hwr.append(
                    HWRResult(
                        text=p.raw_text,
                        confidence=p.confidence or 0.8,
                        lines=lines,
                        provider=p.provider or "textract",
                        page_number=p.page_number,
                        execution_time=0.01,
                    )
                )

        seg_res = self.segmentation.segment_answers(all_hwr) if all_hwr else None
        digital_answers = []
        if seg_res:
            for ans in seg_res.answers:
                digital_answers.append(
                    DigitalAnswer(
                        question_number=ans.question_number,
                        normalized_question_number=ans.normalized_question_number,
                        question_id=ans.normalized_question_number,
                        page_number=ans.metadata.page_start,
                        source_pages=ans.source_pages,
                        text=ans.answer_text,
                        answer_text=ans.answer_text,
                        original_ocr_text=ans.answer_text,
                        suggested_corrected_text=ans.answer_text,
                        provider=target_page.provider or "textract",
                        confidence=ans.confidence,
                        confidence_level=ans.confidence_level,
                        status=ans.status,
                    )
                )

        updated = await self.repo.update(
            sheet_id,
            {
                "pages": sheet.pages,
                "digital_answers": digital_answers,
                "updated_at": datetime.now(timezone.utc),
            },
        )
        return updated

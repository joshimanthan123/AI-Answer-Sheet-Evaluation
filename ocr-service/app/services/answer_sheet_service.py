import os
import uuid
import logging
from datetime import datetime, timezone
from uuid import UUID
import fitz # PyMuPDF
import cv2
import numpy as np

from app.config import settings
from app.core.exceptions import (
    AnswerSheetNotFound,
    UnsupportedAnswerSheetFormat,
    AnswerSheetTooLarge,
    AnswerSheetProcessingError,
    AnswerSheetAccessDenied,
    AnswerSheetPageNotFound,
    InvalidAnswerSheetFile
)
from app.models.answer_sheet_models import (
    AnswerSheetResponse,
    AnswerSheetPage,
    DigitalAnswer,
    AnswerSheetStatus
)
from app.repositories.answer_sheet_repository import IAnswerSheetRepository
from app.storage.base_storage import IStorage
from app.services.preprocess_service import ImagePreprocessor, PreprocessConfig
from app.services.hwr_service import HandwritingRecognitionService
from app.services.segmentation_service import AnswerSegmentationService

logger = logging.getLogger("app.services.answer_sheet_service")

class AnswerSheetService:
    """
    Service layer orchestrator for answer sheets uploads, file conversions, 
    preprocessing steps, HWR recognition, and question boundary segmentation.
    """
    def __init__(
        self,
        repository: IAnswerSheetRepository,
        storage: IStorage,
        preprocessor: ImagePreprocessor,
        hwr_service: HandwritingRecognitionService,
        segmentation_service: AnswerSegmentationService
    ) -> None:
        self.repository = repository
        self.storage = storage
        self.preprocessor = preprocessor
        self.hwr_service = hwr_service
        self.segmentation_service = segmentation_service

    def validate_file(self, filename: str, content: bytes, content_type: str | None = None) -> str:
        """Validates filename extension, MIME type, structure and file size limitations."""
        if not filename or len(content) == 0:
            raise InvalidAnswerSheetFile("Uploaded file context is empty.")

        # 1. Size check
        size_mb = len(content) / (1024 * 1024)
        if size_mb > settings.ANSWER_SHEET_MAX_UPLOAD_SIZE_MB:
            raise AnswerSheetTooLarge(
                f"File size {size_mb:.2f} MB exceeds maximum of {settings.ANSWER_SHEET_MAX_UPLOAD_SIZE_MB} MB."
            )

        # 2. Extension check
        ext = os.path.splitext(filename.lower())[1]
        if ext not in settings.ANSWER_SHEET_ALLOWED_EXTENSIONS:
            raise UnsupportedAnswerSheetFormat(f"Extension '{ext}' is not supported.")

        if not content_type:
            if ext == ".pdf":
                content_type = "application/pdf"
            elif ext in (".jpg", ".jpeg"):
                content_type = "image/jpeg"
            elif ext == ".png":
                content_type = "image/png"
            elif ext == ".webp":
                content_type = "image/webp"
            elif ext in (".tif", ".tiff"):
                content_type = "image/tiff"

        # 3. Content type and Magic Bytes Check
        is_pdf = content.startswith(b"%PDF")
        is_jpeg = content.startswith(b"\xff\xd8\xff")
        is_png = content.startswith(b"\x89PNG\r\n\x1a\n")
        is_webp = content.startswith(b"RIFF") and content[8:12] == b"WEBP"
        is_tiff = content.startswith(b"II*\x00") or content.startswith(b"MM\x00*")

        if ext == ".pdf":
            if not is_pdf:
                raise InvalidAnswerSheetFile("Invalid PDF signature.")
            if content_type != "application/pdf":
                raise UnsupportedAnswerSheetFormat("MIME type mismatch for PDF.")
        elif ext in (".jpg", ".jpeg"):
            if not is_jpeg:
                raise InvalidAnswerSheetFile("Invalid JPEG signature.")
            if content_type not in ("image/jpeg", "image/jpg"):
                raise UnsupportedAnswerSheetFormat("MIME type mismatch for JPEG.")
        elif ext == ".png":
            if not is_png:
                raise InvalidAnswerSheetFile("Invalid PNG signature.")
            if content_type != "image/png":
                raise UnsupportedAnswerSheetFormat("MIME type mismatch for PNG.")
        elif ext == ".webp":
            if not is_webp:
                raise InvalidAnswerSheetFile("Invalid WEBP signature.")
            if content_type != "image/webp":
                raise UnsupportedAnswerSheetFormat("MIME type mismatch for WEBP.")
        elif ext in (".tif", ".tiff"):
            if not is_tiff:
                raise InvalidAnswerSheetFile("Invalid TIFF signature.")
            if content_type not in ("image/tiff", "image/x-tiff"):
                raise UnsupportedAnswerSheetFormat("MIME type mismatch for TIFF.")
        else:
            raise UnsupportedAnswerSheetFormat("Unsupported format.")
            
        return ext

    async def process_answer_sheet(
        self,
        student_id: str,
        exam_id: str,
        filename: str,
        content: bytes,
        content_type: str | None = None,
        sheet_id: str | None = None
    ) -> AnswerSheetResponse:
        """Executes full files ingestion: renders pdf pages, runs image preprocess, HWR, and splits text blocks."""
        # Sanitize path keys against traversal payloads
        student_id = "".join([c for c in student_id if c.isalnum() or c in ("-", "_")])
        exam_id = "".join([c for c in exam_id if c.isalnum() or c in ("-", "_")])
        safe_filename = os.path.basename(filename)
        
        if not student_id or not exam_id or not safe_filename:
            raise InvalidAnswerSheetFile("Invalid fields provided for answer sheet.")
            
        ext = self.validate_file(safe_filename, content, content_type)
        
        if not sheet_id:
            sheet_id = str(uuid.uuid4())
        else:
            sheet_id = str(sheet_id)
        now = datetime.now(timezone.utc)

        # Build target file path paths
        orig_upload_ref = f"{student_id}/{sheet_id}/original/source{ext}"

        # Initialize base record
        sheet_res = AnswerSheetResponse(
            id=sheet_id,
            student_id=student_id,
            exam_id=exam_id,
            original_filename=safe_filename,
            original_format=ext.lstrip('.').upper(),
            file_size=len(content),
            page_count=0,
            processing_status=AnswerSheetStatus.PROCESSING,
            pages=[],
            digital_answers=[],
            uploaded_at=now,
            updated_at=now
        )
        await self.repository.create(sheet_res)

        # Save the original file untouched
        try:
            self.storage.upload(orig_upload_ref, content)
        except Exception as e:
            logger.error("Failed to upload original answer sheet: %s", str(e))
            await self.repository.update(sheet_id, {
                "processing_status": AnswerSheetStatus.FAILED,
                "updated_at": datetime.now(timezone.utc)
            })
            raise AnswerSheetProcessingError(f"Storage upload failed: {str(e)}")

        pages_data = []

        try:
            if ext == ".pdf":
                try:
                    pdf_doc = fitz.open(stream=content, filetype="pdf")
                    page_count = len(pdf_doc)
                    if page_count == 0:
                        raise ValueError("PDF content holds no pages.")
                    for page_num in range(page_count):
                        page = pdf_doc.load_page(page_num)
                        pix = page.get_pixmap(dpi=300)
                        png_bytes = pix.tobytes("png")
                        
                        pdf_raw = page.get_text() or ""
                        # Keep raw text if it contains legible text content
                        clean_raw = pdf_raw.strip() if any(c.isalnum() for c in pdf_raw) else ""
                        
                        orig_cv_img = self.preprocessor.load(png_bytes, dpi=300)
                        if orig_cv_img is None:
                            raise ValueError(f"Failed to load PDF page {page_num + 1} as OpenCV image.")
                        h, w = orig_cv_img.shape[:2]
                        pages_data.append((page_num + 1, png_bytes, w, h, clean_raw))
                except Exception as e:
                    logger.error("PyMuPDF extraction failed: %s", str(e))
                    raise AnswerSheetProcessingError(f"PDF extraction failed: {str(e)}")
            else:
                try:
                    orig_cv_img = self.preprocessor.load(content, dpi=300)
                    if orig_cv_img is None:
                        raise ValueError("Failed to parse image bytes.")
                    h, w = orig_cv_img.shape[:2]
                    
                    # Convert to normalized original page PNG representation
                    _, png_buffer = cv2.imencode(".png", orig_cv_img)
                    png_bytes = png_buffer.tobytes()
                    
                    pages_data.append((1, png_bytes, w, h, ""))
                except Exception as e:
                    logger.error("Image loading failed: %s", str(e))
                    raise AnswerSheetProcessingError(f"Image parsing failed: {str(e)}")

            await self.repository.update(sheet_id, {
                "page_count": len(pages_data),
                "processing_status": AnswerSheetStatus.PROCESSING
            })

            hwr_results_by_page = []
            final_pages = []

            for page_entry in pages_data:
                page_num, img_bytes, w, h, raw_text = page_entry
                # Store original page PNG representation
                orig_page_ref = f"{student_id}/{sheet_id}/original/page-{page_num:03d}.png"
                processed_page_ref = f"{student_id}/{sheet_id}/processed/page-{page_num:03d}.png"
                
                # Assert storage isolation path matches
                assert orig_page_ref != processed_page_ref, "Original and processed references overlap."
                
                self.storage.upload(orig_page_ref, img_bytes)

                # Preprocess image copy
                orig_cv_img = self.preprocessor.load(img_bytes, dpi=300)
                preprocess_result = self.preprocessor.preprocess(orig_cv_img, PreprocessConfig())

                _, processed_buffer = cv2.imencode(".png", preprocess_result.processed)
                processed_bytes = processed_buffer.tobytes()

                self.storage.upload(processed_page_ref, processed_bytes)

                # Run HWR recognition
                hwr_result = self.hwr_service.recognize_handwriting(orig_cv_img, page_num=page_num, raw_text=raw_text)
                logger.info(
                    "AnswerSheet %s. Page %d: HWR recognized lines count = %d",
                    str(sheet_id),
                    page_num,
                    len(hwr_result.lines)
                )

                page_obj = AnswerSheetPage(
                    page_number=page_num,
                    original_image_ref=orig_page_ref,
                    preprocessed_image_ref=processed_page_ref,
                    original_file_reference=orig_page_ref,
                    processed_file_reference=processed_page_ref,
                    width=w,
                    height=h,
                    processing_status="PROCESSED",
                    extracted_text=hwr_result.text or (raw_text if raw_text else None),
                    raw_text=hwr_result.text,
                    original_ocr_text=getattr(hwr_result, "original_ocr_text", hwr_result.text),
                    suggested_corrected_text=getattr(hwr_result, "suggested_corrected_text", hwr_result.text),
                    confidence=hwr_result.confidence,
                    provider=hwr_result.provider,
                    word_confidence=[
                        w_item.model_dump() if hasattr(w_item, "model_dump") else dict(w_item)
                        for w_item in (getattr(hwr_result, "word_confidence", None) or [])
                    ],
                    bounding_boxes=getattr(hwr_result, "bounding_boxes", None) or [],
                )
                final_pages.append(page_obj)
                hwr_results_by_page.append((page_num, hwr_result))

            await self.repository.update(sheet_id, {
                "pages": final_pages,
                "processing_status": AnswerSheetStatus.OCR_COMPLETED
            })

            # Run Question Segmentation
            segmentation_input = []
            for _, hwr_res in hwr_results_by_page:
                segmentation_input.append(hwr_res)

            logger.info("AnswerSheet %s: Running segmentation on %d pages", str(sheet_id), len(segmentation_input))
            segmentation_result = self.segmentation_service.segment_answers(segmentation_input)
            logger.info("AnswerSheet %s: Segmentation returned %d answers", str(sheet_id), len(segmentation_result.answers))

            await self.repository.update(sheet_id, {
                "processing_status": AnswerSheetStatus.SEGMENTED
            })

            # Collate digital answers map using the correct original page number
            digital_answers = []
            for segmented_ans in segmentation_result.answers:
                page_start = segmented_ans.metadata.page_start
                extra_info = getattr(segmented_ans.metadata, "extra_info", {}) or {}
                digital_ans = DigitalAnswer(
                    question_number=segmented_ans.normalized_question_number,
                    normalized_question_number=segmented_ans.normalized_question_number,
                    question_id=segmented_ans.normalized_question_number,
                    text=segmented_ans.answer_text,
                    answer_text=segmented_ans.answer_text,
                    original_ocr_text=extra_info.get("original_ocr_text") or segmented_ans.answer_text,
                    suggested_corrected_text=segmented_ans.answer_text,
                    provider=hwr_results_by_page[0][1].provider if hwr_results_by_page else "textract",
                    page_number=page_start,
                    confidence=segmented_ans.confidence,
                    word_confidence=extra_info.get("word_confidence", []),
                    bounding_boxes=extra_info.get("bounding_boxes", []),
                    source_pages=segmented_ans.source_pages,
                    confidence_level=segmented_ans.confidence_level,
                    status=segmented_ans.status
                )
                digital_answers.append(digital_ans)
                logger.info(
                    "AnswerSheet %s: Created DigitalAnswer for %s (mapped starting page = %d)",
                    str(sheet_id),
                    segmented_ans.normalized_question_number,
                    page_start
                )

            logger.info("AnswerSheet %s: Total compiled DigitalAnswers count = %d", str(sheet_id), len(digital_answers))

            updated_sheet = await self.repository.update(sheet_id, {
                "digital_answers": digital_answers,
                "processing_status": AnswerSheetStatus.COMPLETED,
                "updated_at": datetime.now(timezone.utc)
            })
            return updated_sheet

        except Exception as e:
            logger.exception("Failed executing sheet processing.")
            await self.repository.update(sheet_id, {
                "processing_status": AnswerSheetStatus.FAILED,
                "updated_at": datetime.now(timezone.utc)
            })
            raise AnswerSheetProcessingError(f"Answer sheet processing pipeline failed: {str(e)}")

    async def get_answer_sheet(self, sheet_id: str) -> AnswerSheetResponse:
        sheet = await self.repository.get(sheet_id)
        if not sheet:
            raise AnswerSheetNotFound(f"Answer sheet '{sheet_id}' not found.")
        return sheet

    async def list_answer_sheets(self, student_id: str = None, exam_id: str = None) -> list[AnswerSheetResponse]:
        sheets = await self.repository.list()
        if student_id:
            sheets = [s for s in sheets if s.student_id == student_id]
        if exam_id:
            sheets = [s for s in sheets if s.exam_id == exam_id]
        return sheets

    async def delete_answer_sheet(self, sheet_id: str) -> bool:
        sheet = await self.repository.get(sheet_id)
        if not sheet:
            raise AnswerSheetNotFound(f"Answer sheet '{sheet_id}' was not found.")
        
        ext = os.path.splitext(sheet.original_filename)[1]
        orig_upload_ref = f"{sheet.student_id}/{sheet_id}/original/source{ext}"
        self.storage.delete(orig_upload_ref)

        for page in sheet.pages:
            orig_ref = getattr(page, "original_file_reference", None) or getattr(page, "original_image_ref", None)
            proc_ref = getattr(page, "processed_file_reference", None) or getattr(page, "preprocessed_image_ref", None)
            if orig_ref:
                self.storage.delete(orig_ref)
            if proc_ref and proc_ref != orig_ref:
                self.storage.delete(proc_ref)

        return await self.repository.delete(sheet_id)

    def get_page_file(self, sheet: AnswerSheetResponse, page_number: int, type_str: str) -> bytes:
        """Downloads page binary image from storage, with fallback to original uploaded source."""
        target_page = None
        for page in sheet.pages:
            if page.page_number == page_number:
                target_page = page
                break

        ref = None
        if target_page:
            if type_str == "original":
                ref = (
                    getattr(target_page, "original_file_reference", None)
                    or getattr(target_page, "original_image_ref", None)
                )
            else:
                ref = (
                    getattr(target_page, "processed_file_reference", None)
                    or getattr(target_page, "preprocessed_image_ref", None)
                    or getattr(target_page, "original_file_reference", None)
                    or getattr(target_page, "original_image_ref", None)
                )

        if not ref and page_number == 1 and getattr(sheet, "original_filename", None):
            ext = os.path.splitext(sheet.original_filename)[1].lower()
            if ext in (".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"):
                ref = f"{sheet.student_id}/{sheet.id}/original/source{ext}"

        if not ref:
            raise AnswerSheetPageNotFound(f"Page {page_number} not found in sheet {sheet.id}.")

        return self.storage.download(ref)

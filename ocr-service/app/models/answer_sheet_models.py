from enum import Enum
from datetime import datetime, timezone
from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field


class AnswerSheetStatus(str, Enum):
    UPLOADED = "UPLOADED"
    QUEUED = "QUEUED"
    SPLITTING_PAGES = "SPLITTING_PAGES"
    PREPROCESSING = "PREPROCESSING"
    RECOGNIZING_TEXT = "RECOGNIZING_TEXT"
    OCR_COMPLETED = "OCR_COMPLETED"
    SEGMENTING_ANSWERS = "SEGMENTING_ANSWERS"
    SEGMENTED = "SEGMENTED"
    COMPLETED = "COMPLETED"
    PARTIAL = "PARTIAL"
    FAILED = "FAILED"
    PROCESSING = "PROCESSING"


class AnswerSheetFormat(str, Enum):
    PDF = "PDF"
    IMAGE = "IMAGE"
    PNG = "PNG"
    JPG = "JPG"
    JPEG = "JPEG"
    WEBP = "WEBP"
    TIF = "TIF"
    TIFF = "TIFF"


class ProcessingAttemptRecord(BaseModel):
    attempt_number: int
    started_at: datetime
    completed_at: Optional[datetime] = None
    status: str
    error_message: Optional[str] = None
    duration_ms: Optional[float] = None


class AnswerSheetPage(BaseModel):
    page_number: int
    original_image_ref: Optional[str] = None
    preprocessed_image_ref: Optional[str] = None
    original_file_reference: Optional[str] = None
    processed_file_reference: Optional[str] = None
    width: Optional[int] = None
    height: Optional[int] = None
    processing_status: Optional[str] = None
    extracted_text: Optional[str] = None
    raw_text: Optional[str] = None
    original_ocr_text: Optional[str] = None
    suggested_corrected_text: Optional[str] = None
    confidence: Optional[float] = None
    provider: Optional[str] = None
    word_confidence: List[Dict[str, Any]] = Field(default_factory=list)
    bounding_boxes: List[Any] = Field(default_factory=list)
    lines: List[Dict[str, Any]] = Field(default_factory=list)
    status: str = "UPLOADED"  # UPLOADED, PROCESSING, COMPLETED, FAILED
    review_status: str = "PENDING_REVIEW"
    manual_correction_status: str = "UNMODIFIED"
    text_layer_type: Optional[str] = None  # NATIVE_DIGITAL, SCANNED_HANDWRITTEN, PRINTED, MIXED
    preprocessing_variant: Optional[str] = None
    error_message: Optional[str] = None
    processing_duration_ms: Optional[float] = None


class DigitalAnswer(BaseModel):
    question_number: str
    normalized_question_number: Optional[str] = None
    question_id: Optional[str] = None
    page_number: int = 1
    source_pages: List[int] = Field(default_factory=list)
    text: str = ""
    answer_text: Optional[str] = None
    original_ocr_text: Optional[str] = None
    suggested_corrected_text: Optional[str] = None
    verified_text: Optional[str] = None
    provider: Optional[str] = None
    confidence: float = 0.0
    confidence_level: Optional[str] = None
    word_confidence: List[Dict[str, Any]] = Field(default_factory=list)
    bounding_boxes: List[Any] = Field(default_factory=list)
    bounding_box: Optional[Dict[str, float]] = None
    source_image_reference: Optional[str] = None
    generated_ocr_image_reference: Optional[str] = None
    review_status: str = "PENDING_REVIEW"
    manual_correction_status: str = "UNMODIFIED"
    status: Optional[str] = None
    warnings: List[str] = Field(default_factory=list)


class AnswerSheetUploadResponse(BaseModel):
    id: str
    student_id: str
    exam_id: str
    original_filename: str
    original_format: str
    processing_status: AnswerSheetStatus
    processing_progress: int = 0
    current_step: str = "Uploaded"
    page_count: int = 0
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class AnswerSheetResponse(BaseModel):
    id: str
    student_id: str
    exam_id: str
    original_filename: str
    original_format: str
    file_size_bytes: int = 0
    file_size: int = 0
    mime_type: str = "application/pdf"

    # Processing Lifecycle
    processing_status: AnswerSheetStatus = AnswerSheetStatus.UPLOADED
    processing_progress: int = 0
    current_step: str = "Uploaded"
    processing_attempt: int = 0

    page_count: int = 0
    pages: List[AnswerSheetPage] = Field(default_factory=list)
    digital_answers: List[DigitalAnswer] = Field(default_factory=list)
    overall_confidence: Optional[float] = None

    # Audit Timestamps
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    uploaded_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    queued_at: Optional[datetime] = None
    processing_started_at: Optional[datetime] = None
    processing_completed_at: Optional[datetime] = None
    processing_duration_ms: Optional[float] = None

    # Failure & History Tracking
    error_message: Optional[str] = None
    error_details: Optional[str] = None
    warnings: List[str] = Field(default_factory=list)
    processing_history: List[ProcessingAttemptRecord] = Field(default_factory=list)


class AnswerSheetStatusResponse(BaseModel):
    id: str
    processing_status: AnswerSheetStatus
    processing_progress: int = 0
    current_step: str = "Uploaded"
    processing_attempt: int = 0
    page_count: int = 0
    overall_confidence: Optional[float] = None
    error_message: Optional[str] = None
    warnings: List[str] = Field(default_factory=list)
    queued_at: Optional[datetime] = None
    processing_started_at: Optional[datetime] = None
    processing_completed_at: Optional[datetime] = None
    processing_duration_ms: Optional[float] = None

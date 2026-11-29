from typing import List, Optional, Any, Dict
from pydantic import BaseModel, Field


class HWRWord(BaseModel):
    """
    Represents a single word recognized from a handwritten or printed line.
    Includes word-level confidence, pixel bounding box, text type, and uncertainty flag.
    """
    text: str = Field(..., description="Recognized text of the single word.")
    confidence: float = Field(
        default=0.0,
        ge=0.0,
        le=1.0,
        description="Word recognition confidence score between 0.0 and 1.0."
    )
    boundingBox: Optional[List[List[float]]] = Field(
        default=None,
        description="4-point polygon bounding box [[x1,y1], [x2,y2], [x3,y3], [x4,y4]] in pixel coordinates."
    )
    textType: Optional[str] = Field(
        default="HANDWRITING",
        description="Detected text type: HANDWRITING, PRINTED, or MATH."
    )
    uncertain: bool = Field(
        default=False,
        description="True when word confidence is below the uncertainty threshold (< 0.80)."
    )
    provider: Optional[str] = Field(
        default=None,
        description="OCR provider that produced this word recognition."
    )


class HWRLine(BaseModel):
    """
    Represents a single line of text recognized from a handwritten document.
    """
    text: str = Field(..., description="Recognized text content of the line.")
    confidence: float = Field(
        ...,
        ge=0.0,
        le=1.0,
        description="Confidence score of the recognition between 0.0 and 1.0."
    )
    boundingBox: Optional[List[List[float]]] = Field(
        default=None,
        description="Optional 4-point polygon bounding box [[x1,y1], [x2,y2], [x3,y3], [x4,y4]]."
    )
    textType: Optional[str] = Field(
        default="HANDWRITING",
        description="Primary text type of the line: HANDWRITING, PRINTED, or MATH."
    )
    words: List[HWRWord] = Field(
        default_factory=list,
        description="Ordered word-level recognitions within this line."
    )
    provider: Optional[str] = Field(
        default=None,
        description="Provider that produced or refined this line."
    )


class HWRResult(BaseModel):
    """
    Standardized output returned by any Handwriting Recognition (HWR) Provider.
    Provides the Part C common normalized validation structure for both PDF and digital pipelines.
    """
    text: str = Field(default="", description="Full combined text of the recognized page or region.")
    raw_text: Optional[str] = Field(default="", description="Unmodified raw text directly from OCR provider.")
    processed_text: Optional[str] = Field(default="", description="Cleaned and normalized text after post-processing.")
    original_ocr_text: Optional[str] = Field(
        default="",
        description="Original unmodified OCR transcription prior to contextual correction."
    )
    suggested_corrected_text: Optional[str] = Field(
        default="",
        description="Suggested contextually corrected text (preserving student meaning)."
    )
    confidence: float = Field(
        default=0.0,
        ge=0.0,
        le=1.0,
        description="Overall average confidence score across all lines."
    )
    lines: List[HWRLine] = Field(
        default_factory=list,
        description="Ordered list of individual recognized lines."
    )
    word_confidence: List[HWRWord] = Field(
        default_factory=list,
        description="Flattened list of word-level confidence and bounding box entries."
    )
    bounding_boxes: List[List[List[float]]] = Field(
        default_factory=list,
        description="List of line/word 4-point bounding boxes in pixel coordinates."
    )
    provider: str = Field(..., description="Identifier of the HWR engine used (e.g., 'textract', 'paddle', 'hybrid').")
    secondary_provider: Optional[str] = Field(
        default=None,
        description="Secondary OCR provider used for hybrid verification (e.g., 'paddle')."
    )
    hybrid_comparisons: int = Field(
        default=0,
        description="Number of regions/lines compared with secondary OCR provider."
    )
    page_number: int = Field(default=1, description="1-based page number.")
    question_id: Optional[str] = Field(default=None, description="Associated question identifier when applicable.")
    source_image_reference: Optional[str] = Field(
        default=None,
        description="Reference or data URI to the source page or original canvas image."
    )
    generated_ocr_image_reference: Optional[str] = Field(
        default=None,
        description="Reference or data URI to the preprocessed page or high-res rendered stroke image."
    )
    review_status: str = Field(
        default="PENDING_REVIEW",
        description="OCR review status: AUTO_VERIFIED, PENDING_REVIEW, FACULTY_CORRECTED, NEEDS_MANUAL_REVIEW."
    )
    preprocessing_variant: Optional[str] = Field(
        default="original",
        description="Which image preprocessing variant produced the best recognition result."
    )
    execution_time: float = Field(
        default=0.0,
        ge=0.0,
        description="Time taken in seconds to complete the recognition."
    )
    ocrQualityStatus: Optional[str] = Field(
        default="HIGH",
        description="Quality assessment status: HIGH, MEDIUM, LOW, FAILED."
    )
    needsReview: Optional[bool] = Field(
        default=False,
        description="True if OCR quality is low and requires manual faculty review."
    )
    qualityReason: Optional[str] = Field(
        default="",
        description="Reason why quality gate flagged or passed the result."
    )
    metadata: Optional[Dict[str, Any]] = Field(
        default_factory=dict,
        description="Additional diagnostic metadata (e.g., variant comparisons, native text ratio)."
    )

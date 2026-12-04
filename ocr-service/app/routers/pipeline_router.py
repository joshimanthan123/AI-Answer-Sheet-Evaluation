import os
import math
import asyncio
import base64
import logging
from typing import List, Union, Optional, Dict, Any, Tuple
import cv2
import numpy as np
from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, UploadFile, File, Request

from app.config import Settings
from app.dependencies import get_settings, get_preprocessor, get_hwr_service, get_segmentation_service
from app.services.preprocess_service import ImagePreprocessor, PreprocessConfig
from app.services.hwr_service import HandwritingRecognitionService, HWRServiceError
from app.services.segmentation_service import AnswerSegmentationService
from app.services.hwr_postprocessor import postprocess_hwr_text, contextual_correct_ocr
from app.services.ocr_quality_gate import quality_gate
from app.models.response_models import ApiResponse
from app.models.hwr_models import HWRResult
from app.models.segmentation_models import SegmentationResult
from app.models.api_models import (
    PreprocessAPIResponse,
    OCRPipelineMetrics,
    OCRPipelineResponse,
)
from app.exception_handlers import (
    InvalidImageTypeException,
    FileTooLargeException,
    CorruptedImageException,
    OCRProviderFailureException,
    OCRTimeoutException,
    SegmentationFailureException,
    OCRServiceException,
)

logger = logging.getLogger("app.routers.pipeline_router")

router = APIRouter(prefix="/api/v1/ocr")


def encode_to_base64(img_array: np.ndarray) -> str:
    """Encodes OpenCV image array to lossless PNG base64 string."""
    try:
        _, buffer = cv2.imencode(".png", img_array)
        return base64.b64encode(buffer).decode("utf-8")
    except Exception as e:
        logger.exception("Failed to base64 encode processed image matrix.")
        raise CorruptedImageException("Failed to decode processed image matrix.") from e


async def validate_uploaded_image(file: UploadFile, settings: Settings) -> bytes:
    """Validates parameters of uploaded file (format, size limits)."""
    if not file.filename:
        raise OCRServiceException("Empty files upload detected.", "EMPTY_UPLOAD", 400)

    content = await file.read()
    if len(content) == 0:
        raise OCRServiceException("Empty files upload detected.", "EMPTY_UPLOAD", 400)

    is_pdf = (file.filename and file.filename.lower().endswith(".pdf")) or (
        file.content_type in ["application/pdf", "application/x-pdf", "image/pdf", "application/octet-stream"]
    )
    if not is_pdf and file.content_type not in settings.OCR_ALLOWED_IMAGE_TYPES:
        raise InvalidImageTypeException(
            f"Unsupported image type. Allowed: {settings.OCR_ALLOWED_IMAGE_TYPES}"
        )

    size_mb = len(content) / (1024 * 1024)
    if size_mb > settings.OCR_MAX_UPLOAD_SIZE_MB:
        raise FileTooLargeException(
            f"Uploaded image is {size_mb:.2f} MB, which exceeds {settings.OCR_MAX_UPLOAD_SIZE_MB} MB limit."
        )

    return content


def run_image_read_and_size_validation(content: bytes, preprocessor: ImagePreprocessor):
    """Loads image at 300 DPI and validates spatial boundaries."""
    try:
        img = preprocessor.load(content, dpi=300)
    except Exception as e:
        raise CorruptedImageException("The uploaded file could not be parsed as an image.") from e

    h, w = img.shape[:2]
    if h > 8000 or w > 8000:
        raise OCRServiceException(
            f"Image dimensions ({w}x{h}) exceed the maximum allowed limit of 8000x8000 pixels.",
            "DIMENSIONS_TOO_LARGE",
            400,
        )
    return img


@router.post("/preprocess", response_model=ApiResponse, tags=["Preprocessing"])
async def preprocess_image(
    file: UploadFile = File(..., description="Binary image file to process."),
    settings: Settings = Depends(get_settings),
    preprocessor: ImagePreprocessor = Depends(get_preprocessor),
):
    """
    Runs the OpenCV cleanup operations and returns Base64 representations.
    """
    logger.info("OCR PREPROCESS: Request received - filename=%s", file.filename)
    content = await validate_uploaded_image(file, settings)
    img = run_image_read_and_size_validation(content, preprocessor)

    preprocess_result = await asyncio.to_thread(preprocessor.preprocess, img, PreprocessConfig())

    orig_b64 = encode_to_base64(preprocess_result.original)
    proc_b64 = encode_to_base64(preprocess_result.processed)
    gray_b64 = (
        encode_to_base64(preprocess_result.grayscale)
        if preprocess_result.grayscale is not None
        else None
    )

    data = PreprocessAPIResponse(
        original=orig_b64,
        grayscale=gray_b64,
        processed=proc_b64,
        metadata=preprocess_result.metadata,
    )

    return ApiResponse(
        success=True,
        message="Image preprocessing completed successfully.",
        data=data.model_dump(),
    )


@router.post("/recognize", response_model=ApiResponse, tags=["Recognition"])
async def recognize_image(
    file: UploadFile = File(..., description="Handwritten image sheet to process."),
    settings: Settings = Depends(get_settings),
    preprocessor: ImagePreprocessor = Depends(get_preprocessor),
    hwr_service: HandwritingRecognitionService = Depends(get_hwr_service),
):
    """
    Preprocess image and transcribe handwritten text lines.
    """
    logger.info("OCR RECOGNIZE: Request received - filename=%s", file.filename)
    content = await validate_uploaded_image(file, settings)
    img = run_image_read_and_size_validation(content, preprocessor)

    preprocess_result = await asyncio.to_thread(preprocessor.preprocess, img, PreprocessConfig())

    try:
        hwr_result = await asyncio.to_thread(
            hwr_service.recognize_handwriting,
            preprocess_result.processed,
            use_hybrid=True,
        )
    except HWRServiceError as hse:
        logger.error("OCR RECOGNIZE: HWR service failure: %s", str(hse))
        if "timeout" in str(hse).lower() or "gate" in str(hse).lower():
            raise OCRTimeoutException(str(hse))
        raise OCRProviderFailureException(str(hse))

    return ApiResponse(
        success=True,
        message="Handwriting recognition completed successfully.",
        data=hwr_result.model_dump(),
    )


@router.post("/segment", response_model=ApiResponse, tags=["Segmentation"])
def segment_transcripts(
    hwr_input: Union[HWRResult, List[HWRResult]],
    segmentation_service: AnswerSegmentationService = Depends(get_segmentation_service),
):
    """
    Detect question boundaries and compile answer blocks.
    """
    if isinstance(hwr_input, list):
        if not hwr_input:
            raise OCRServiceException("Payload list cannot be empty.", "INVALID_PAYLOAD", 400)
        for item in hwr_input:
            if not item.lines:
                raise OCRServiceException("Input HWR result page contains no lines lists.", "INVALID_PAYLOAD", 400)
    else:
        if not hwr_input.lines:
            raise OCRServiceException("Input HWR result contains no lines lists.", "INVALID_PAYLOAD", 400)

    try:
        result = segmentation_service.segment_answers(hwr_input)
    except Exception as e:
        raise SegmentationFailureException(f"Segmentation failed during boundary parse: {str(e)}")

    return ApiResponse(
        success=True,
        message="Answer segmentation completed successfully.",
        data=result.model_dump(),
    )


@router.post("/pipeline", response_model=ApiResponse, tags=["Pipeline"])
async def run_pipeline(
    request: Request,
    file: UploadFile = File(..., description="Answer sheet image to parse."),
    settings: Settings = Depends(get_settings),
    preprocessor: ImagePreprocessor = Depends(get_preprocessor),
    hwr_service: HandwritingRecognitionService = Depends(get_hwr_service),
    segmentation_service: AnswerSegmentationService = Depends(get_segmentation_service),
):
    """
    Executes Preprocessing -> Recognition -> Segmentation.
    """
    req_id = getattr(request.state, "request_id", "N/A")

    content = await validate_uploaded_image(file, settings)
    img = run_image_read_and_size_validation(content, preprocessor)

    preprocess_result = await asyncio.to_thread(preprocessor.preprocess, img, PreprocessConfig())
    prep_time = preprocess_result.metadata["processing_time"]

    try:
        hwr_result = await asyncio.to_thread(
            hwr_service.recognize_handwriting,
            preprocess_result.processed,
            use_hybrid=True,
        )
    except HWRServiceError as hse:
        if "timeout" in str(hse).lower() or "gate" in str(hse).lower():
            raise OCRTimeoutException(str(hse))
        raise OCRProviderFailureException(str(hse))
    hwr_time = hwr_result.execution_time

    try:
        segment_result = await asyncio.to_thread(segmentation_service.segment_answers, hwr_result)
    except Exception as e:
        raise SegmentationFailureException(f"Answer segmentation failed in pipeline: {str(e)}")
    seg_time = segment_result.execution_time

    total_time = prep_time + hwr_time + seg_time
    total_lines = len(hwr_result.lines)
    total_answers = len(segment_result.answers)

    if segment_result.answers:
        avg_conf = sum(a.confidence for a in segment_result.answers) / len(segment_result.answers)
    else:
        avg_conf = hwr_result.confidence

    metrics = OCRPipelineMetrics(
        total_pages=1,
        total_lines=total_lines,
        total_answers=total_answers,
        average_confidence=round(avg_conf, 4),
    )

    orig_b64 = encode_to_base64(preprocess_result.original)
    proc_b64 = encode_to_base64(preprocess_result.processed)
    gray_b64 = (
        encode_to_base64(preprocess_result.grayscale)
        if preprocess_result.grayscale is not None
        else None
    )

    prep_api = PreprocessAPIResponse(
        original=orig_b64,
        grayscale=gray_b64,
        processed=proc_b64,
        metadata=preprocess_result.metadata,
    )

    pipeline_res = OCRPipelineResponse(
        request_id=req_id,
        preprocessing_time=prep_time,
        hwr_time=hwr_time,
        segmentation_time=seg_time,
        total_execution_time=round(total_time, 4),
        metrics=metrics,
        preprocessing=prep_api,
        recognition=hwr_result,
        segmentation=segment_result,
    )

    return ApiResponse(
        success=True,
        message="OCR pipeline processing completed successfully.",
        data=pipeline_res.model_dump(),
    )


class StrokePoint(BaseModel):
    x: float
    y: float
    pressure: Optional[float] = 0.5
    time: Optional[float] = None
    t: Optional[float] = None


class Stroke(BaseModel):
    points: List[StrokePoint]
    color: str = "#0000FF"
    width: float = 3.0
    order: Optional[int] = None
    isEraser: Optional[bool] = False


class PadPagePayload(BaseModel):
    pageNumber: int = 1
    strokes: List[Stroke] = Field(default_factory=list)
    imageDataUrl: Optional[str] = None


class StrokesPayload(BaseModel):
    strokes: List[Stroke] = Field(default_factory=list)
    pages: Optional[List[PadPagePayload]] = None
    imageDataUrl: Optional[str] = None
    width: Optional[int] = Field(default=800, alias="canvasWidth")
    height: Optional[int] = Field(default=600, alias="canvasHeight")
    page_num: int = 1
    question_id: Optional[str] = None
    question_text: Optional[str] = None
    scale_factor: Optional[float] = None
    compare_scales: Optional[bool] = False

    class Config:
        populate_by_name = True


def _is_eraser_stroke(stroke: Union[Stroke, Dict[str, Any]]) -> bool:
    if isinstance(stroke, dict):
        if stroke.get("isEraser"):
            return True
        color = str(stroke.get("color") or "").strip().lower()
    else:
        if getattr(stroke, "isEraser", False):
            return True
        color = str(getattr(stroke, "color", "") or "").strip().lower()
    return color in ("#fcfeff", "#ffffff", "#fff", "white", "#f8fafc")


def render_strokes_to_high_res_image(
    strokes: List[Union[Stroke, Dict[str, Any]]],
    scale_factor: float = 2.0,
    min_target_height: int = 180,
    padding_base: int = 48,
    max_dimension: int = 3200,
) -> Tuple[np.ndarray, Dict[str, Any]]:
    """
    Part B.2 High-Resolution Digital Handwriting Canvas Renderer:
    - White background (255, 255, 255).
    - Correct stroke thickness with smooth anti-aliased lines and round vertex caps.
    - Supports 1x, 2x, and 3x high-resolution rendering while strictly preserving aspect ratio.
    - Generous white margins (`padding >= 48 * scale`) to prevent any character cropping.
    - Properly renders eraser strokes in white (255, 255, 255) instead of black.
    """
    pen_x: List[float] = []
    pen_y: List[float] = []
    total_points = 0

    for st in strokes:
        pts = st.get("points", []) if isinstance(st, dict) else (st.points or [])
        if not pts:
            continue
        is_eraser = _is_eraser_stroke(st)
        for pt in pts:
            px = float(pt.get("x", 0.0) if isinstance(pt, dict) else pt.x)
            py = float(pt.get("y", 0.0) if isinstance(pt, dict) else pt.y)
            total_points += 1
            if not is_eraser:
                pen_x.append(px)
                pen_y.append(py)

    if not pen_x or not pen_y:
        blank = np.ones((240, 600, 3), dtype=np.uint8) * 255
        return blank, {
            "empty": True,
            "scale": scale_factor,
            "canvas_width": 600,
            "canvas_height": 240,
            "stroke_count": len(strokes),
            "point_count": total_points,
        }

    min_x, max_x = min(pen_x), max(pen_x)
    min_y, max_y = min(pen_y), max(pen_y)
    bbox_w = max(max_x - min_x, 12.0)
    bbox_h = max(max_y - min_y, 12.0)

    # Compute effective scale factor:
    # For 1x comparison, keep scale=1.0; for 2x/3x OCR, ensure small handwriting is scaled up
    if scale_factor <= 1.05:
        scale = 1.0
    else:
        min_scale_for_height = min_target_height / bbox_h if bbox_h < min_target_height else 1.0
        scale = max(float(scale_factor), min_scale_for_height)

    pad = max(int(round(padding_base * max(scale * 0.65, 1.0))), 40)

    # Prevent any character cropping by ensuring scaled bounding box + margins fit within max_dimension
    raw_canvas_w = bbox_w * scale + pad * 2
    raw_canvas_h = bbox_h * scale + pad * 2
    if max(raw_canvas_w, raw_canvas_h) > max_dimension:
        fit_ratio = (max_dimension - pad * 2) / max(bbox_w, bbox_h, 1.0)
        scale = max(fit_ratio, 0.5)
        raw_canvas_w = bbox_w * scale + pad * 2
        raw_canvas_h = bbox_h * scale + pad * 2

    canvas_w = max(int(math.ceil(raw_canvas_w)), 360)
    canvas_h = max(int(math.ceil(raw_canvas_h)), 160)

    img = np.ones((canvas_h, canvas_w, 3), dtype=np.uint8) * 255

    for st in strokes:
        pts = st.get("points", []) if isinstance(st, dict) else (st.points or [])
        if not pts:
            continue
        is_eraser = _is_eraser_stroke(st)
        raw_w = float((st.get("width", 3.0) if isinstance(st, dict) else st.width) or 3.0)

        if is_eraser:
            draw_color = (255, 255, 255)
            base_thickness = max(int(round(raw_w * scale)), 6)
        else:
            draw_color = (0, 0, 0)
            # Calibrated stroke thickness that preserves character loops without bleeding
            base_thickness = max(int(round(raw_w * (scale ** 0.65))), 3 if scale <= 1.2 else 4)
            base_thickness = min(base_thickness, 12)

        scaled_pts: List[Tuple[int, int, float]] = []
        for p in pts:
            px = float(p.get("x", 0.0) if isinstance(p, dict) else p.x)
            py = float(p.get("y", 0.0) if isinstance(p, dict) else p.y)
            press = float((p.get("pressure", 0.5) if isinstance(p, dict) else getattr(p, "pressure", 0.5)) or 0.5)
            sx = int(round((px - min_x) * scale + pad))
            sy = int(round((py - min_y) * scale + pad))
            scaled_pts.append((sx, sy, press))

        if len(scaled_pts) == 1:
            sx, sy, _ = scaled_pts[0]
            cv2.circle(img, (sx, sy), max(base_thickness // 2, 2), draw_color, -1, lineType=cv2.LINE_AA)
            continue

        if len(scaled_pts) == 2:
            x1, y1, pr1 = scaled_pts[0]
            x2, y2, pr2 = scaled_pts[1]
            avg_press = max(0.2, min(1.0, (pr1 + pr2) * 0.5))
            seg_thickness = base_thickness if is_eraser else max(int(round(base_thickness * (0.8 + 0.4 * avg_press))), 3)
            cv2.line(img, (x1, y1), (x2, y2), draw_color, seg_thickness, lineType=cv2.LINE_AA)
            cv2.circle(img, (x1, y1), max(seg_thickness // 2, 1), draw_color, -1, lineType=cv2.LINE_AA)
        else:
            prev_mid = (float(scaled_pts[0][0]), float(scaled_pts[0][1]), scaled_pts[0][2])
            for i in range(1, len(scaled_pts) - 1):
                ctrl = (float(scaled_pts[i][0]), float(scaled_pts[i][1]), scaled_pts[i][2])
                nxt = (float(scaled_pts[i + 1][0]), float(scaled_pts[i + 1][1]), scaled_pts[i + 1][2])
                mid = ((ctrl[0] + nxt[0]) * 0.5, (ctrl[1] + nxt[1]) * 0.5, (ctrl[2] + nxt[2]) * 0.5)
                steps = 6
                last_c = prev_mid
                for s in range(1, steps + 1):
                    t = s / steps
                    mt = 1.0 - t
                    cx = mt * mt * prev_mid[0] + 2.0 * mt * t * ctrl[0] + t * t * mid[0]
                    cy = mt * mt * prev_mid[1] + 2.0 * mt * t * ctrl[1] + t * t * mid[1]
                    cpr = mt * mt * prev_mid[2] + 2.0 * mt * t * ctrl[2] + t * t * mid[2]
                    avg_press = max(0.2, min(1.0, (last_c[2] + cpr) * 0.5))
                    seg_thickness = base_thickness if is_eraser else max(int(round(base_thickness * (0.8 + 0.4 * avg_press))), 3)
                    cv2.line(img, (int(round(last_c[0])), int(round(last_c[1]))), (int(round(cx)), int(round(cy))), draw_color, seg_thickness, lineType=cv2.LINE_AA)
                    last_c = (cx, cy, cpr)
                prev_mid = mid
            last_pt = scaled_pts[-1]
            avg_press = max(0.2, min(1.0, (prev_mid[2] + last_pt[2]) * 0.5))
            seg_thickness = base_thickness if is_eraser else max(int(round(base_thickness * (0.8 + 0.4 * avg_press))), 3)
            cv2.line(img, (int(round(prev_mid[0])), int(round(prev_mid[1]))), (last_pt[0], last_pt[1]), draw_color, seg_thickness, lineType=cv2.LINE_AA)

        last_x, last_y, _ = scaled_pts[-1]
        cv2.circle(img, (last_x, last_y), max(base_thickness // 2, 1), draw_color, -1, lineType=cv2.LINE_AA)

    return img, {
        "empty": False,
        "scale": round(scale, 3),
        "canvas_width": canvas_w,
        "canvas_height": canvas_h,
        "bbox": [round(min_x, 1), round(min_y, 1), round(max_x, 1), round(max_y, 1)],
        "stroke_count": len(strokes),
        "point_count": total_points,
    }


@router.post("/recognize-strokes", response_model=ApiResponse, tags=["Recognition"])
async def recognize_strokes(
    payload: StrokesPayload,
    hwr_service: HandwritingRecognitionService = Depends(get_hwr_service),
):
    """
    Part B Digital Handwriting Recognition Pipeline:
    - Preserves original stroke coordinates, stroke order, dimensions, pressure, and timing.
    - Renders both 1x original canvas image and high-resolution (2x / 3x) OCR image with white background,
      smooth stroke thickness, generous margins, and zero cropped characters.
    - Processes each question separately (`question_id` / `page_num`) and handles empty answers cleanly.
    """
    debug_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "debug")
    os.makedirs(debug_dir, exist_ok=True)

    q_tag = str(payload.question_id or f"q{payload.page_num}").replace("/", "_").replace("\\", "_")

    # Flatten multi-page strokes vertically if multi-page payload is submitted directly to FastAPI
    effective_strokes: List[Union[Stroke, Dict[str, Any]]] = list(payload.strokes or [])
    if not effective_strokes and payload.pages:
        y_offset = 0.0
        for pg in payload.pages:
            pg_max_y = 0.0
            for st in pg.strokes:
                shifted_pts = []
                for p in st.points:
                    shifted_pts.append(
                        StrokePoint(x=p.x, y=p.y + y_offset, pressure=p.pressure, time=p.time, t=p.t)
                    )
                    if p.y > pg_max_y:
                        pg_max_y = p.y
                effective_strokes.append(
                    Stroke(points=shifted_pts, color=st.color, width=st.width, order=st.order, isEraser=st.isEraser)
                )
            y_offset += max(pg_max_y + 120.0, 720.0)

    # 1. Render 1x original canvas image for comparison and frontend display
    orig_1x_img, meta_1x = render_strokes_to_high_res_image(
        effective_strokes,
        scale_factor=1.0,
        min_target_height=100,
        padding_base=36,
    )

    # Handle empty digital answer immediately without calling external OCR
    if meta_1x.get("empty"):
        orig_b64_uri = f"data:image/png;base64,{encode_to_base64(orig_1x_img)}"
        empty_result = HWRResult(
            text="",
            raw_text="",
            processed_text="",
            original_ocr_text="",
            suggested_corrected_text="",
            confidence=1.0,
            lines=[],
            word_confidence=[],
            bounding_boxes=[],
            provider=getattr(get_settings(), "HWR_PROVIDER", "textract") or "textract",
            page_number=payload.page_num,
            question_id=payload.question_id,
            source_image_reference=orig_b64_uri,
            generated_ocr_image_reference=orig_b64_uri,
            review_status="AUTO_VERIFIED",
            ocrQualityStatus="HIGH",
            needsReview=False,
            qualityReason="Empty answer (no handwriting strokes).",
            metadata={"empty_answer": True, "render_1x": meta_1x},
        )
        return ApiResponse(
            success=True,
            message="Empty digital answer processed cleanly.",
            data=empty_result.model_dump(),
        )

    # 2. Render 2x and 3x high-resolution handwriting images for OCR
    bbox = meta_1x.get("bbox", [0, 0, 100, 100])
    bbox_h = max(bbox[3] - bbox[1], 10.0)
    # Choose 3x automatically for small handwriting (bbox_h < 90px) or when requested
    preferred_scale = payload.scale_factor or (3.0 if bbox_h < 90.0 else 2.0)

    img_2x, meta_2x = render_strokes_to_high_res_image(
        effective_strokes,
        scale_factor=2.0,
        min_target_height=200,
        padding_base=52,
    )
    img_3x, meta_3x = render_strokes_to_high_res_image(
        effective_strokes,
        scale_factor=3.0,
        min_target_height=260,
        padding_base=64,
    )

    final_img = img_3x if preferred_scale >= 2.5 else img_2x
    final_meta = meta_3x if preferred_scale >= 2.5 else meta_2x
    gray_img = cv2.cvtColor(final_img, cv2.COLOR_BGR2GRAY)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    contrast_img = clahe.apply(gray_img)

    # Save question-isolated diagnostic images only when explicitly enabled
    if os.getenv("OCR_DEBUG_SAVE_IMAGES", "false").lower() == "true":
        cv2.imwrite(os.path.join(debug_dir, "01_original_canvas_render.png"), orig_1x_img)
        cv2.imwrite(os.path.join(debug_dir, "02_upscaled.png"), img_2x)
        cv2.imwrite(os.path.join(debug_dir, "02_upscaled_3x.png"), img_3x)
        cv2.imwrite(os.path.join(debug_dir, "03_grayscale.png"), gray_img)
        cv2.imwrite(os.path.join(debug_dir, "04_contrast_enhanced.png"), contrast_img)
        cv2.imwrite(os.path.join(debug_dir, "05_final_ocr_input.png"), final_img)
        cv2.imwrite(os.path.join(debug_dir, "generated_student_handwriting.png"), final_img)
        cv2.imwrite(os.path.join(debug_dir, f"generated_student_handwriting_{q_tag}.png"), final_img)

    orig_b64_uri = f"data:image/png;base64,{encode_to_base64(orig_1x_img)}"
    ocr_b64_uri = f"data:image/png;base64,{encode_to_base64(final_img)}"

    # 3. Transcribe handwriting (and optionally compare 2x vs 3x if confidence is low)
    try:
        hwr_result = await asyncio.to_thread(
            hwr_service.recognize_handwriting,
            final_img,
            page_num=payload.page_num,
            question_id=payload.question_id,
            question_context=payload.question_text,
            use_hybrid=True,
        )

        # If 2x was used and returned low confidence (< 0.75) or empty text, test 3x rendering
        if (preferred_scale < 2.5 or payload.compare_scales) and (
            not hwr_result.text.strip() or hwr_result.confidence < 0.75
        ):
            try:
                alt_img = img_3x if preferred_scale < 2.5 else img_2x
                alt_res = await asyncio.to_thread(
                    hwr_service.recognize_handwriting,
                    alt_img,
                    page_num=payload.page_num,
                    question_id=payload.question_id,
                    question_context=payload.question_text,
                    use_hybrid=True,
                )
                if (
                    len(alt_res.text.strip()) > len(hwr_result.text.strip())
                    or alt_res.confidence > hwr_result.confidence + 0.03
                ):
                    hwr_result = alt_res
                    ocr_b64_uri = f"data:image/png;base64,{encode_to_base64(alt_img)}"
                    final_meta = meta_3x if preferred_scale < 2.5 else meta_2x
            except Exception:
                pass

        raw_text = hwr_result.original_ocr_text or hwr_result.raw_text or hwr_result.text
        proc_text = postprocess_hwr_text(raw_text)
        sugg_text, corr_meta = contextual_correct_ocr(
            raw_text,
            word_confidences=hwr_result.word_confidence,
            question_context=payload.question_text,
        )

        hwr_result.raw_text = raw_text
        hwr_result.original_ocr_text = raw_text
        hwr_result.processed_text = sugg_text or proc_text
        hwr_result.suggested_corrected_text = sugg_text or proc_text
        hwr_result.text = proc_text
        hwr_result.question_id = payload.question_id
        hwr_result.page_number = payload.page_num
        hwr_result.source_image_reference = orig_b64_uri
        hwr_result.generated_ocr_image_reference = ocr_b64_uri
        hwr_result.preprocessing_variant = f"high_res_{int(round(final_meta.get('scale', 2.0)))}x"

        # 4. Evaluate quality gate
        qg_result = quality_gate.evaluate(proc_text, hwr_result.confidence, hwr_result.lines)
        hwr_result.ocrQualityStatus = qg_result.ocrQualityStatus
        hwr_result.needsReview = qg_result.needsReview
        hwr_result.qualityReason = qg_result.reason
        hwr_result.review_status = (
            "NEEDS_MANUAL_REVIEW"
            if qg_result.needsReview
            else ("AUTO_VERIFIED" if hwr_result.confidence >= 0.85 else "PENDING_REVIEW")
        )
        if hwr_result.metadata is None:
            hwr_result.metadata = {}
        hwr_result.metadata["render_1x"] = meta_1x
        hwr_result.metadata["render_2x"] = meta_2x
        hwr_result.metadata["render_3x"] = meta_3x
        hwr_result.metadata["selected_render"] = final_meta
        hwr_result.metadata["contextual_correction"] = corr_meta

    except HWRServiceError as hse:
        if "timeout" in str(hse).lower() or "gate" in str(hse).lower():
            raise OCRTimeoutException(str(hse))
        raise OCRProviderFailureException(str(hse))

    return ApiResponse(
        success=True,
        message="Handwriting strokes recognized successfully.",
        data=hwr_result.model_dump(),
    )

import io
import math
from typing import Tuple, Optional, List, Dict, Any
import cv2
import numpy as np
from PIL import Image
import fitz  # PyMuPDF


def validate_image(image: np.ndarray) -> None:
    """
    Validates that the input is a proper, non-empty numpy array representing an image.
    """
    if image is None or not isinstance(image, np.ndarray):
        raise ValueError("Invalid image: Input must be a numpy ndarray.")
    if image.size == 0 or len(image.shape) < 2:
        raise ValueError("Invalid image: Image array is empty or has invalid dimensions.")


def ensure_bgr_image(image: np.ndarray) -> np.ndarray:
    """Ensures an image ndarray is 3-channel uint8 BGR for downstream OCR providers."""
    validate_image(image)
    img = image
    if img.dtype != np.uint8:
        img = np.clip(img, 0, 255).astype(np.uint8)
    if len(img.shape) == 2:
        return cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    if img.shape[2] == 1:
        return cv2.cvtColor(img[:, :, 0], cv2.COLOR_GRAY2BGR)
    if img.shape[2] == 4:
        return cv2.cvtColor(img, cv2.COLOR_BGRA2BGR)
    return img


def _decode_with_exif_orientation(file_bytes: bytes) -> Optional[np.ndarray]:
    """Decodes camera-captured JPEG/PNG bytes honoring EXIF Orientation tags via Pillow."""
    try:
        from PIL import ImageOps
        with Image.open(io.BytesIO(file_bytes)) as pil_img:
            pil_img = ImageOps.exif_transpose(pil_img)
            rgb = pil_img.convert("RGB")
            return cv2.cvtColor(np.array(rgb), cv2.COLOR_RGB2BGR)
    except Exception:
        return None


def load_image_from_path(path: str, dpi: int = 300) -> np.ndarray:
    """
    Loads an image or the first page of a PDF from a local filesystem path into a BGR numpy ndarray.
    Honors EXIF orientation for camera-captured photos and renders PDFs at 300 DPI by default.
    """
    with open(path, "rb") as f:
        raw_bytes = f.read()
    if str(path).lower().endswith(".pdf") or raw_bytes.startswith(b"%PDF"):
        return load_image_from_bytes(raw_bytes, dpi=dpi)

    exif_img = _decode_with_exif_orientation(raw_bytes)
    if exif_img is not None:
        return exif_img

    image = cv2.imread(path, cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError(f"Failed to load image from path: {path}")
    return image


def load_image_from_bytes(file_bytes: bytes, dpi: int = 300) -> np.ndarray:
    """
    Loads an image from raw bytes into a BGR numpy ndarray.
    Supports standard image formats (PNG, JPEG, TIFF, WEBP) as well as PDF documents
    (renders the first page at 300 DPI using PyMuPDF).
    """
    if not file_bytes:
        raise ValueError("Empty bytes provided for image loading.")

    # 1. Check for PDF magic header (%PDF)
    if file_bytes.startswith(b"%PDF"):
        try:
            doc = fitz.open(stream=file_bytes, filetype="pdf")
            if len(doc) == 0:
                raise ValueError("Uploaded PDF document contains 0 pages.")
            page = doc.load_page(0)
            pix = page.get_pixmap(dpi=dpi)
            img_bytes = pix.tobytes("png")
            doc.close()
            file_bytes = img_bytes
        except Exception as e:
            raise ValueError(f"Failed to rasterize PDF bytes via PyMuPDF: {str(e)}")

    # 2. Prefer EXIF-aware Pillow decode for camera-captured JPEGs/PNGs so portrait photos stay upright
    if file_bytes.startswith(b"\xff\xd8\xff"):
        exif_img = _decode_with_exif_orientation(file_bytes)
        if exif_img is not None:
            return exif_img

    # 3. Try OpenCV imdecode
    nparr = np.frombuffer(file_bytes, np.uint8)
    image = cv2.imdecode(nparr, cv2.IMREAD_COLOR)

    if image is not None:
        return image

    # 4. Fallback to Pillow for additional formats
    try:
        pil_img = Image.open(io.BytesIO(file_bytes))
        pil_img = pil_img.convert("RGB")
        open_cv_image = np.array(pil_img)
        return cv2.cvtColor(open_cv_image, cv2.COLOR_RGB2BGR)
    except Exception as e:
        raise ValueError(f"Failed to decode image from bytes: {str(e)}")


def analyze_pdf_page(page: fitz.Page, dpi: int = 300) -> Dict[str, Any]:
    """
    Intelligently inspects a PyMuPDF page to support:
    - Digital PDFs
    - Scanned handwritten PDFs
    - Printed PDFs
    - Mixed PDFs containing printed questions and handwritten answers
    - Multi-page PDFs

    Never skips OCR simply because a PDF contains some digital text.
    Detects scanned images, freehand drawings, and handwritten ink regions
    even on pages with an existing native text layer.
    """
    scale = dpi / 72.0
    pix = page.get_pixmap(dpi=dpi)
    img_bytes = pix.tobytes("png")
    page_img = load_image_from_bytes(img_bytes, dpi=dpi)
    img_h, img_w = page_img.shape[:2]

    # Extract native digital text blocks with coordinates: (x0, y0, x1, y1, "text", block_no, block_type)
    raw_blocks = page.get_text("blocks") or []
    native_text_blocks: List[Dict[str, Any]] = []
    native_lines: List[Dict[str, Any]] = []

    for b in raw_blocks:
        if len(b) >= 7 and b[6] == 0:  # block_type 0 == text
            x0, y0, x1, y1, text_content, block_no, _ = b[:7]
            cleaned = (text_content or "").strip()
            if cleaned:
                px0 = max(0, int(x0 * scale))
                py0 = max(0, int(y0 * scale))
                px1 = min(img_w, int(x1 * scale))
                py1 = min(img_h, int(y1 * scale))
                native_text_blocks.append({
                    "bbox": [px0, py0, px1, py1],
                    "polygon": [[float(px0), float(py0)], [float(px1), float(py0)], [float(px1), float(py1)], [float(px0), float(py1)]],
                    "text": cleaned,
                    "block_no": block_no,
                })
                for sub_idx, line_str in enumerate(cleaned.splitlines()):
                    line_clean = line_str.strip()
                    if line_clean:
                        n_sub = max(len(cleaned.splitlines()), 1)
                        lh = max((py1 - py0) / n_sub, 1.0)
                        ly0 = py0 + sub_idx * lh
                        ly1 = ly0 + lh
                        native_lines.append({
                            "text": line_clean,
                            "bbox": [px0, int(ly0), px1, int(ly1)],
                            "polygon": [
                                [float(px0), float(ly0)],
                                [float(px1), float(ly0)],
                                [float(px1), float(ly1)],
                                [float(px0), float(ly1)],
                            ],
                            "confidence": 0.99,
                            "textType": "PRINTED",
                        })

    native_text = (page.get_text("text") or "").strip()
    has_native_text = len(native_text) > 0

    # Check embedded raster images and vector drawings
    embedded_images = page.get_images(full=True) or []
    has_embedded_images = len(embedded_images) > 0
    drawings = page.get_drawings() or []
    has_vector_drawings = len(drawings) > 3

    # Detect visual ink outside native text bounding boxes
    gray = to_grayscale(page_img)
    masked_gray = gray.copy()
    pad = max(int(6 * (dpi / 300.0)), 3)
    for tb in native_text_blocks:
        bx0, by0, bx1, by1 = tb["bbox"]
        mx0 = max(0, bx0 - pad)
        my0 = max(0, by0 - pad)
        mx1 = min(img_w, bx1 + pad)
        my1 = min(img_h, by1 + pad)
        masked_gray[my0:my1, mx0:mx1] = 255

    # Count non-background dark ink pixels outside native text boxes
    dark_mask = masked_gray < 210
    outside_ink_pixels = int(np.count_nonzero(dark_mask))
    total_pixels = max(img_h * img_w, 1)
    outside_ink_ratio = outside_ink_pixels / float(total_pixels)

    # Determine if non-native visual content (handwriting or scanned text) is present
    has_visual_ink_outside_native = outside_ink_ratio > 0.0004 or has_embedded_images or has_vector_drawings

    # Classify page type
    if has_native_text and has_visual_ink_outside_native:
        page_type = "MIXED"
        requires_ocr = True
    elif not has_native_text and (outside_ink_ratio > 0.0002 or has_embedded_images):
        page_type = "SCANNED_HANDWRITTEN"
        requires_ocr = True
    elif has_native_text and not has_visual_ink_outside_native:
        page_type = "NATIVE_DIGITAL"
        # Even for NATIVE_DIGITAL, we still run OCR or hybrid verification so no subtle ink is missed
        requires_ocr = True
    else:
        page_type = "EMPTY_OR_BLANK"
        requires_ocr = False

    return {
        "page_image": page_img,
        "page_png_bytes": img_bytes,
        "dpi": dpi,
        "width": img_w,
        "height": img_h,
        "page_type": page_type,
        "requires_ocr": requires_ocr,
        "has_native_text": has_native_text,
        "has_embedded_images": has_embedded_images,
        "has_visual_ink_outside_native": has_visual_ink_outside_native,
        "outside_ink_ratio": round(outside_ink_ratio, 6),
        "native_text": native_text,
        "native_text_blocks": native_text_blocks,
        "native_lines": native_lines,
    }


def resize_image(image: np.ndarray, max_width: int = 3508, max_height: int = 3508) -> np.ndarray:
    """
    Resizes an image proportionally so that its dimensions do not exceed max_width or max_height.
    Defaults to 3508px (300 DPI A4) to preserve thin handwriting strokes.
    """
    validate_image(image)
    h, w = image.shape[:2]

    if w <= max_width and h <= max_height:
        return image

    scale = min(max_width / float(w), max_height / float(h))
    new_w = max(int(w * scale), 1)
    new_h = max(int(h * scale), 1)

    return cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_AREA)


def optimize_resolution(image: np.ndarray, min_short_side: int = 1000, max_long_side: int = 3508) -> np.ndarray:
    """
    Optimizes image resolution for OCR:
    - Upsamples low-resolution images (< min_short_side) using bicubic interpolation so small handwriting is legible.
    - Caps oversized images at max_long_side (300 DPI A4 = 3508px) using area interpolation.
    """
    validate_image(image)
    h, w = image.shape[:2]
    short_side = min(h, w)
    long_side = max(h, w)

    if short_side < min_short_side and long_side * (min_short_side / max(short_side, 1)) <= max_long_side:
        scale = min(min_short_side / float(max(short_side, 1)), 2.5)
        if scale > 1.15:
            new_w = int(round(w * scale))
            new_h = int(round(h * scale))
            return cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_CUBIC)

    if long_side > max_long_side:
        return resize_image(image, max_width=max_long_side, max_height=max_long_side)

    return image


def to_grayscale(image: np.ndarray) -> np.ndarray:
    """
    Converts a BGR/BGRA image to single-channel grayscale.
    If already single-channel, returns a copy.
    """
    validate_image(image)
    if len(image.shape) == 2:
        return image.copy()
    if image.shape[2] == 1:
        return image[:, :, 0].copy()
    if image.shape[2] == 4:
        return cv2.cvtColor(image, cv2.COLOR_BGRA2GRAY)
    return cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)


def _order_quad_points(pts: np.ndarray) -> np.ndarray:
    """Orders 4 contour corner points into [top-left, top-right, bottom-right, bottom-left]."""
    rect = np.zeros((4, 2), dtype="float32")
    s = pts.sum(axis=1)
    rect[0] = pts[np.argmin(s)]
    rect[2] = pts[np.argmax(s)]
    diff = np.diff(pts, axis=1)
    rect[1] = pts[np.argmin(diff)]
    rect[3] = pts[np.argmax(diff)]
    return rect


def correct_perspective(image: np.ndarray) -> Tuple[np.ndarray, bool]:
    """
    Detects a camera-captured quadrilateral answer sheet boundary against a desk/table
    background and applies a 4-point perspective warp to produce a flat top-down scan.
    Safely returns the original image untouched when the image is already a full-bleed
    flat scan or when no clean high-confidence page quadrilateral is present.
    """
    validate_image(image)
    h, w = image.shape[:2]
    if h < 200 or w < 200:
        return image, False

    scale = 800.0 / float(max(h, w)) if max(h, w) > 800 else 1.0
    small = cv2.resize(image, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA) if scale < 1.0 else image.copy()
    sh, sw = small.shape[:2]
    small_area = float(sh * sw)

    gray = to_grayscale(small)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blurred, 50, 150)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    edges = cv2.dilate(edges, kernel, iterations=1)

    contours, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    contours = sorted(contours, key=cv2.contourArea, reverse=True)[:5]

    best_quad = None
    for cnt in contours:
        area = cv2.contourArea(cnt)
        # Document sheet in a camera capture should occupy 35%–93% of frame area
        if area < small_area * 0.35 or area > small_area * 0.93:
            continue
        peri = cv2.arcLength(cnt, True)
        approx = cv2.approxPolyDP(cnt, 0.02 * peri, True)
        if len(approx) == 4 and cv2.isContourConvex(approx):
            best_quad = approx.reshape(4, 2).astype("float32") / scale
            break

    if best_quad is None:
        return image, False

    rect = _order_quad_points(best_quad)
    tl, tr, br, bl = rect

    # Verify non-trivial perspective distortion (skip if already near axis-aligned full frame)
    width_top = float(np.linalg.norm(tr - tl))
    width_bot = float(np.linalg.norm(br - bl))
    height_left = float(np.linalg.norm(bl - tl))
    height_right = float(np.linalg.norm(br - tr))

    max_w = max(int(round(max(width_top, width_bot))), 1)
    max_h = max(int(round(max(height_left, height_right))), 1)
    if max_w < w * 0.45 or max_h < h * 0.45:
        return image, False

    # Check if skew/perspective tilt is meaningful (edge ratio difference or margin inset)
    width_skew = abs(width_top - width_bot) / max(width_top, width_bot, 1.0)
    height_skew = abs(height_left - height_right) / max(height_left, height_right, 1.0)
    if width_skew < 0.03 and height_skew < 0.03 and (max_w > w * 0.94 and max_h > h * 0.94):
        return image, False

    dst = np.array(
        [[0, 0], [max_w - 1, 0], [max_w - 1, max_h - 1], [0, max_h - 1]],
        dtype="float32",
    )
    M = cv2.getPerspectiveTransform(rect, dst)
    warped = cv2.warpPerspective(
        image,
        M,
        (max_w, max_h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )
    return warped, True


def normalize_illumination_and_sharpen(image: np.ndarray) -> np.ndarray:
    """
    Removes uneven camera lighting/shadows via morphological background division
    and applies a gentle stroke-preserving unsharp mask to improve low-contrast handwriting.
    """
    gray = to_grayscale(image)
    h, w = gray.shape[:2]
    bg_k = max(21, (min(h, w) // 25) | 1)
    bg_k = min(bg_k, 81)
    dilated_bg = cv2.dilate(gray, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (bg_k, bg_k)))
    smooth_bg = cv2.medianBlur(dilated_bg, min(bg_k, 31) | 1)
    # Divide foreground by estimated illumination field to flatten shadows
    norm = cv2.divide(gray, np.maximum(smooth_bg, 1), scale=255)
    norm = np.clip(norm, 0, 255).astype(np.uint8)
    # Gentle unsharp mask to crisp thin pen strokes without magnifying noise
    blurred = cv2.GaussianBlur(norm, (0, 0), sigmaX=1.2)
    sharpened = cv2.addWeighted(norm, 1.35, blurred, -0.35, 0)
    return sharpened


def detect_and_correct_rotation(image: np.ndarray) -> Tuple[np.ndarray, int]:
    """
    Detects 90°/270° page rotation errors using horizontal vs. vertical
    text-line projection profile variance and upper-vs-lower margin mass cues,
    correcting orientation while preserving upright pages.
    Returns (corrected_image, rotation_degrees_applied).
    """
    validate_image(image)
    gray = to_grayscale(image)
    h, w = gray.shape[:2]
    if h < 64 or w < 64:
        return image, 0

    # Binarize inverted (ink = 1, background = 0)
    _, thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    ink_count = np.count_nonzero(thresh)
    if ink_count < 50:
        return image, 0

    # Compare horizontal vs vertical projection profile gradient energy
    horiz_proj = np.sum(thresh, axis=1).astype(np.float64) / max(w, 1)
    vert_proj = np.sum(thresh, axis=0).astype(np.float64) / max(h, 1)

    horiz_var = float(np.var(np.diff(horiz_proj)))
    vert_var = float(np.var(np.diff(vert_proj)))

    # If vertical variance is significantly stronger than horizontal variance, text lines run vertically (90/270 deg)
    if vert_var > horiz_var * 2.5 and vert_var > 10.0:
        # Decide 90 CW vs 270 CW by checking where header/left-margin text concentrates
        left_mass = float(np.sum(thresh[:, : w // 2]))
        right_mass = float(np.sum(thresh[:, w // 2 :]))
        if right_mass > left_mass * 1.15:
            rotated = cv2.rotate(image, cv2.ROTATE_90_COUNTERCLOCKWISE)
            return rotated, 270
        rotated = cv2.rotate(image, cv2.ROTATE_90_CLOCKWISE)
        return rotated, 90

    return image, 0


def denoise(image: np.ndarray, kernel_size: int = 3) -> np.ndarray:
    """
    Applies mild, stroke-preserving denoising.
    Uses bilateral filtering or a small 3x3 kernel so thin handwriting strokes are never blurred away.
    """
    validate_image(image)
    if kernel_size <= 1:
        return image

    if kernel_size % 2 == 0:
        kernel_size += 1

    # For kernel_size <= 3, use edge-preserving bilateral filter + light Gaussian blend
    # to remove scanner speckle while keeping thin pen edges crisp.
    if kernel_size <= 3:
        if len(image.shape) == 2:
            return cv2.bilateralFilter(image, d=5, sigmaColor=35, sigmaSpace=35)
        return cv2.bilateralFilter(image, d=5, sigmaColor=35, sigmaSpace=35)

    return cv2.GaussianBlur(image, (kernel_size, kernel_size), 0)


def enhance_contrast(
    image: np.ndarray,
    clip_limit: float = 2.0,
    grid_size: Tuple[int, int] = (8, 8)
) -> np.ndarray:
    """
    Enhances local contrast using CLAHE (Contrast Limited Adaptive Histogram Equalization).
    Expects a grayscale image; if color is passed, converts to grayscale first.
    """
    gray = to_grayscale(image)
    clahe = cv2.createCLAHE(clipLimit=clip_limit, tileGridSize=grid_size)
    return clahe.apply(gray)


def deskew(image: np.ndarray) -> Tuple[np.ndarray, float]:
    """
    Detects and corrects document skew angle (-30 to +30 degrees) while expanding canvas bounds
    so rotated corners and edge handwriting strokes are never cropped.
    Returns (deskewed_image, angle_in_degrees).
    """
    validate_image(image)
    gray = to_grayscale(image)

    # Invert colors: text becomes white (255), background becomes black (0)
    _, thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)

    # Connect horizontal text characters into line blocks for reliable line angle estimation
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (25, 3))
    dilated = cv2.dilate(thresh, kernel, iterations=1)

    contours, _ = cv2.findContours(dilated, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    angles: List[float] = []

    for cnt in contours:
        if cv2.contourArea(cnt) < 100:
            continue
        rect = cv2.minAreaRect(cnt)
        (_, _), (rw, rh), angle = rect
        if rw < 1 or rh < 1:
            continue
        # Normalize angle from OpenCV minAreaRect convention
        if rw < rh:
            angle = angle + 90.0
        if angle > 45.0:
            angle -= 90.0
        elif angle < -45.0:
            angle += 90.0
        if 0.2 <= abs(angle) <= 25.0:
            angles.append(angle)

    if not angles:
        # Fallback to overall point cloud minAreaRect
        coords = np.column_stack(np.where(thresh > 0))
        if len(coords) < 50:
            return image, 0.0
        angle = cv2.minAreaRect(coords)[-1]
        if angle < -45:
            angle = -(90 + angle)
        else:
            angle = -angle
        if abs(angle) < 0.3 or abs(angle) > 25.0:
            return image, 0.0
        median_angle = float(angle)
    else:
        median_angle = float(np.median(angles))

    if abs(median_angle) < 0.3:
        return image, 0.0

    # Rotate image to deskew while expanding canvas dimensions to prevent any corner cropping
    h, w = image.shape[:2]
    center = (w // 2, h // 2)
    M = cv2.getRotationMatrix2D(center, median_angle, 1.0)

    abs_cos = abs(M[0, 0])
    abs_sin = abs(M[0, 1])
    new_w = int(h * abs_sin + w * abs_cos)
    new_h = int(h * abs_cos + w * abs_sin)

    M[0, 2] += new_w / 2.0 - center[0]
    M[1, 2] += new_h / 2.0 - center[1]

    border_val = (255, 255, 255) if len(image.shape) == 3 else 255
    rotated = cv2.warpAffine(
        image,
        M,
        (new_w, new_h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=border_val
    )

    return rotated, round(median_angle, 2)


def adaptive_threshold(
    image: np.ndarray,
    block_size: int = 15,
    c: int = 4
) -> np.ndarray:
    """
    Applies Gaussian Adaptive Thresholding to convert grayscale image to crisp binary image
    while preserving thin handwriting strokes.
    """
    gray = to_grayscale(image)
    if block_size % 2 == 0:
        block_size += 1
    if block_size <= 1:
        block_size = 3

    return cv2.adaptiveThreshold(
        gray,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY,
        block_size,
        c
    )


def morphological_cleanup(
    image: np.ndarray,
    op: str = "close",
    kernel_size: Tuple[int, int] = (2, 2)
) -> np.ndarray:
    """
    Applies gentle morphological operations that preserve thin handwriting strokes.
    """
    validate_image(image)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, kernel_size)

    # Invert so foreground text is white (255)
    inverted = cv2.bitwise_not(image)

    if op == "open":
        processed = cv2.morphologyEx(inverted, cv2.MORPH_OPEN, kernel)
    elif op == "close":
        processed = cv2.morphologyEx(inverted, cv2.MORPH_CLOSE, kernel)
    elif op == "dilate":
        processed = cv2.dilate(inverted, kernel, iterations=1)
    elif op == "erode":
        processed = cv2.erode(inverted, kernel, iterations=1)
    else:
        return image

    return cv2.bitwise_not(processed)


def compute_image_quality_metrics(image: np.ndarray) -> Dict[str, float]:
    """
    Computes sharpness (Laplacian variance), contrast (std dev), and ink density
    to compare preprocessing variants objectively.
    """
    gray = to_grayscale(image)
    laplacian_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    contrast_std = float(np.std(gray))
    dark_ratio = float(np.count_nonzero(gray < 200)) / float(max(gray.size, 1))
    return {
        "sharpness": round(laplacian_var, 2),
        "contrast": round(contrast_std, 2),
        "ink_ratio": round(dark_ratio, 5),
    }


def save_image(image: np.ndarray, output_path: str) -> str:
    """
    Saves a numpy ndarray image to disk at output_path.
    """
    validate_image(image)
    success = cv2.imwrite(output_path, image)
    if not success:
        raise IOError(f"Failed to write image to path: {output_path}")
    return output_path


def image_to_bytes(image: np.ndarray, ext: str = ".png") -> bytes:
    """
    Encodes a numpy ndarray image to raw bytes (e.g. .png or .jpg).
    """
    validate_image(image)
    success, encoded = cv2.imencode(ext, image)
    if not success:
        raise ValueError(f"Failed to encode image to format: {ext}")
    return encoded.tobytes()

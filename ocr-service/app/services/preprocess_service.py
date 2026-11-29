import time
import logging
from dataclasses import dataclass, field
from typing import Optional, Tuple, Dict, Any, Union
import numpy as np

from app.utils import image_utils

logger = logging.getLogger(__name__)


@dataclass
class PreprocessConfig:
    """
    Configuration parameters for the OpenCV Image Preprocessing pipeline.
    Optimized for 300 DPI answer sheets while preserving thin handwriting strokes.
    """
    dpi: int = 300
    resize: bool = True
    max_width: int = 3508
    max_height: int = 3508
    rotate_correct: bool = True
    perspective_correct: bool = True
    grayscale: bool = True
    denoise: bool = True
    blur_kernel_size: int = 3
    contrast: bool = True
    illumination_normalize: bool = True
    clahe_clip_limit: float = 2.0
    clahe_grid_size: Tuple[int, int] = (8, 8)
    deskew: bool = True
    threshold: bool = False
    adaptive_block_size: int = 15
    adaptive_c: int = 4
    morphology: bool = False
    morphology_op: str = "close"
    morphology_kernel: Tuple[int, int] = (2, 2)
    generate_variants: bool = True


@dataclass
class PreprocessResult:
    """
    Structured container holding the output of the preprocessing pipeline
    along with original/intermediate comparison variants and execution metadata.
    """
    original: np.ndarray
    processed: np.ndarray
    grayscale: Optional[np.ndarray] = None
    variants: Dict[str, np.ndarray] = field(default_factory=dict)
    selected_variant: str = "clahe_enhanced"
    metadata: Dict[str, Any] = field(default_factory=dict)


class ImagePreprocessor:
    """
    Service class responsible for executing the OpenCV document image preprocessing pipeline.
    Maintains the original image and generates comparison variants ('original', 'clahe_enhanced',
    'adaptive_binary') to maximize OCR accuracy on both clear and degraded handwriting.
    """

    def __init__(self, default_config: Optional[PreprocessConfig] = None):
        self.default_config = default_config or PreprocessConfig()

    def load(self, source: Union[str, bytes, np.ndarray], dpi: int = 300) -> np.ndarray:
        """
        Loads an image from a file path, raw bytes, or validates an existing numpy array.
        """
        if isinstance(source, np.ndarray):
            image_utils.validate_image(source)
            return source.copy()
        elif isinstance(source, str):
            logger.info("Loading image from path: %s", source)
            return image_utils.load_image_from_path(source, dpi=dpi)
        elif isinstance(source, (bytes, bytearray)):
            logger.info("Loading image from byte stream (%d bytes) at %d DPI", len(source), dpi)
            return image_utils.load_image_from_bytes(bytes(source), dpi=dpi)
        else:
            raise ValueError(f"Unsupported image source type: {type(source)}")

    def preprocess(
        self,
        image: np.ndarray,
        config: Optional[PreprocessConfig] = None
    ) -> PreprocessResult:
        """
        Executes the configured preprocessing steps sequentially on the input image,
        preserving thin handwriting strokes and keeping comparison variants.
        """
        start_time = time.perf_counter()
        cfg = config or self.default_config

        image_utils.validate_image(image)
        original_copy = image.copy()
        current = image.copy()

        orig_h, orig_w = current.shape[:2]
        steps_executed = []
        deskew_angle = 0.0
        rotation_angle = 0
        perspective_applied = False
        gray_snapshot = None
        variants: Dict[str, np.ndarray] = {"original": original_copy}

        logger.info("Starting image preprocessing. Original size: %dx%d", orig_w, orig_h)

        # 1. Perspective Correction for camera-captured answer sheets
        if cfg.perspective_correct:
            current, perspective_applied = image_utils.correct_perspective(current)
            if perspective_applied:
                variants["perspective_corrected"] = current.copy()
                steps_executed.append("perspective_correction")

        # 2. Resolution Optimization / Resize
        if cfg.resize:
            current = image_utils.optimize_resolution(
                current,
                min_short_side=1000,
                max_long_side=max(cfg.max_width, cfg.max_height)
            )
            if current.shape[:2] != (orig_h, orig_w):
                steps_executed.append(f"resize({current.shape[1]}x{current.shape[0]})")

        # 3. Automatic Rotation Correction (0/90/270)
        if cfg.rotate_correct:
            current, rotation_angle = image_utils.detect_and_correct_rotation(current)
            if rotation_angle != 0:
                steps_executed.append(f"rotate({rotation_angle}deg)")

        # 4. Deskewing (applied before cropping/binarizing so all variants share upright geometry)
        if cfg.deskew:
            current, deskew_angle = image_utils.deskew(current)
            steps_executed.append(f"deskew({deskew_angle}deg)")

        variants["upright_original"] = current.copy()

        # 5. Grayscale Conversion
        if cfg.grayscale:
            current = image_utils.to_grayscale(current)
            gray_snapshot = current.copy()
            variants["grayscale"] = gray_snapshot
            steps_executed.append("grayscale")

        # 6. Mild Edge-Preserving Denoising
        if cfg.denoise:
            current = image_utils.denoise(current, cfg.blur_kernel_size)
            steps_executed.append(f"denoise(k={cfg.blur_kernel_size})")

        # 7. CLAHE Contrast Enhancement
        if cfg.contrast:
            current = image_utils.enhance_contrast(
                current, cfg.clahe_clip_limit, cfg.clahe_grid_size
            )
            steps_executed.append("clahe_contrast")

        clahe_variant = current.copy()
        variants["clahe_enhanced"] = clahe_variant

        # 8. Illumination Normalization + Stroke-Preserving Sharpening (for shadowed camera captures)
        illum_variant = None
        if cfg.illumination_normalize or cfg.generate_variants:
            illum_variant = image_utils.normalize_illumination_and_sharpen(
                gray_snapshot if gray_snapshot is not None else variants["upright_original"]
            )
            variants["illumination_normalized"] = illum_variant
            steps_executed.append("illumination_normalize")

        # 9. Adaptive Thresholding variant for comparison & degraded scans
        if cfg.generate_variants or cfg.threshold:
            binary_source = illum_variant if illum_variant is not None else clahe_variant
            binary_variant = image_utils.adaptive_threshold(
                binary_source, cfg.adaptive_block_size, cfg.adaptive_c
            )
            if cfg.morphology:
                binary_variant = image_utils.morphological_cleanup(
                    binary_variant, cfg.morphology_op, cfg.morphology_kernel
                )
            variants["adaptive_binary"] = binary_variant

        # Select optimal variant objectively from image quality metrics
        selected_variant = "clahe_enhanced"
        if cfg.threshold:
            current = variants["adaptive_binary"]
            selected_variant = "adaptive_binary"
            steps_executed.append("adaptive_threshold")
            if cfg.morphology:
                steps_executed.append(f"morphology({cfg.morphology_op})")
        else:
            orig_metrics = image_utils.compute_image_quality_metrics(variants["upright_original"])
            clahe_metrics = image_utils.compute_image_quality_metrics(clahe_variant)
            illum_metrics = (
                image_utils.compute_image_quality_metrics(illum_variant)
                if illum_variant is not None
                else None
            )
            # Dark/shadowed camera captures benefit strongly from illumination normalization
            if (
                illum_variant is not None
                and illum_metrics is not None
                and orig_metrics["contrast"] < 38.0
                and illum_metrics["sharpness"] >= clahe_metrics["sharpness"] * 0.9
            ):
                current = illum_variant
                selected_variant = "illumination_normalized"
            elif orig_metrics["contrast"] >= 58.0 and orig_metrics["sharpness"] > clahe_metrics["sharpness"] * 1.15:
                current = variants["upright_original"]
                selected_variant = "upright_original"
            else:
                current = clahe_variant
                selected_variant = "clahe_enhanced"

        elapsed = time.perf_counter() - start_time
        final_h, final_w = current.shape[:2]

        variant_metrics = {
            name: image_utils.compute_image_quality_metrics(v_img)
            for name, v_img in variants.items()
        }

        metadata = {
            "original_size": (orig_w, orig_h),
            "processed_size": (final_w, final_h),
            "perspective_applied": perspective_applied,
            "rotation_angle": rotation_angle,
            "deskew_angle": deskew_angle,
            "steps_executed": steps_executed,
            "selected_variant": selected_variant,
            "available_variants": list(variants.keys()),
            "variant_metrics": variant_metrics,
            "processing_time": round(elapsed, 4),
        }

        logger.info(
            "Preprocessing complete in %.4fs. Steps: %s | Selected variant: %s",
            elapsed,
            ", ".join(steps_executed),
            selected_variant,
        )

        return PreprocessResult(
            original=original_copy,
            processed=current,
            grayscale=gray_snapshot,
            variants=variants,
            selected_variant=selected_variant,
            metadata=metadata,
        )

    def save(self, image: np.ndarray, output_path: str) -> str:
        """
        Saves a processed image to the specified file path.
        """
        logger.info("Saving image to: %s", output_path)
        return image_utils.save_image(image, output_path)

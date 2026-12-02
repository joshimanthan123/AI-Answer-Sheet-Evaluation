import time
import logging
import numpy as np
from typing import List, Optional
from app.providers.base_provider import IHWRProvider
from app.models.hwr_models import HWRLine, HWRWord, HWRResult
from app.utils.image_utils import validate_image

logger = logging.getLogger("app.providers.mock_provider")


class MockProvider(IHWRProvider):
    """
    Deterministic offline HWR provider used exclusively by unit tests
    when `provider_name="mock"` is explicitly requested.
    Never used as a fallback by production OCR pipelines.
    """

    _SAMPLE_PAGES = {
        1: [
            ("Q1. What is Artificial Intelligence?", 0.96),
            ("Artificial Intelligence is the simulation of human intelligence", 0.94),
            ("processes by computer systems and neural architectures.", 0.93),
            ("It includes learning, reasoning, and self-correction.", 0.95),
        ],
        2: [
            ("Q2. Define Machine Learning.", 0.95),
            ("Machine Learning is a subset of AI that enables systems", 0.93),
            ("to learn patterns from data without explicit programming.", 0.94),
        ],
        3: [
            ("Q3. Explain Deep Learning.", 0.96),
            ("Deep Learning uses multi-layered artificial neural networks", 0.94),
            ("to model high-level abstractions in complex data.", 0.92),
        ],
    }

    def recognize(self, image: np.ndarray, page_num: int = 1, raw_text: Optional[str] = None) -> HWRResult:
        validate_image(image)
        start_time = time.time()

        lines: List[HWRLine] = []

        if raw_text and raw_text.strip():
            for idx, line_str in enumerate([l.strip() for l in raw_text.splitlines() if l.strip()]):
                y0 = float(10 + idx * 25)
                y1 = y0 + 18.0
                box = [[10.0, y0], [300.0, y0], [300.0, y1], [10.0, y1]]
                words = [
                    HWRWord(text=w, confidence=0.95, boundingBox=box, textType="HANDWRITING", uncertain=False, provider="mock")
                    for w in line_str.split()
                ]
                lines.append(HWRLine(text=line_str, confidence=0.95, boundingBox=box, words=words, provider="mock"))
        else:
            page_template = self._SAMPLE_PAGES.get(page_num, self._SAMPLE_PAGES[1])
            for idx, (line_str, conf) in enumerate(page_template):
                y0 = float(10 + idx * 25)
                y1 = y0 + 18.0
                box = [[10.0, y0], [300.0, y0], [300.0, y1], [10.0, y1]]
                words = [
                    HWRWord(text=w, confidence=conf, boundingBox=box, textType="HANDWRITING", uncertain=False, provider="mock")
                    for w in line_str.split()
                ]
                lines.append(HWRLine(text=line_str, confidence=conf, boundingBox=box, words=words, provider="mock"))

        full_text = "\n".join(line.text for line in lines if line.text)
        avg_confidence = sum(line.confidence for line in lines) / len(lines) if lines else 0.0
        all_words = [w for line in lines for w in line.words]
        all_bboxes = [line.boundingBox for line in lines if line.boundingBox]
        elapsed_time = max(time.time() - start_time, 0.0001)

        return HWRResult(
            text=full_text,
            raw_text=full_text,
            processed_text=full_text,
            original_ocr_text=full_text,
            suggested_corrected_text=full_text,
            confidence=round(avg_confidence, 4),
            lines=lines,
            word_confidence=all_words,
            bounding_boxes=all_bboxes,
            provider="mock",
            page_number=page_num,
            execution_time=round(elapsed_time, 4),
        )


import json
from app.providers.base_provider import ILLMProvider
from app.models.llm_models import LLMRequest, LLMResponse, ProviderHealthResponse


class MockLLMProvider(ILLMProvider):
    """
    Mock LLM Provider for offline local testing and development.
    """
    async def generate(self, request: LLMRequest) -> LLMResponse:
        mock_data = {
            "marks": 4,
            "feedback": "The answer correctly explains the main concepts but misses one important point.",
            "missing_points": ["Important concept"],
            "strengths": ["Correct definition", "Good explanation"],
            "confidence": 0.92,
        }
        return LLMResponse(
            content=json.dumps(mock_data),
            provider="mock",
            model="mock-model",
            finish_reason="stop",
            input_tokens=15,
            output_tokens=35,
            total_tokens=50,
            latency_ms=5.0,
        )

    async def health_check(self) -> ProviderHealthResponse:
        return ProviderHealthResponse(
            provider="mock",
            available=True,
            model="mock-model",
            message="Mock LLM provider is online and healthy.",
        )


MockHWRProvider = MockProvider

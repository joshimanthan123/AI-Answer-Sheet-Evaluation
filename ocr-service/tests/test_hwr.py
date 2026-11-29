import unittest
from unittest.mock import patch, MagicMock
import numpy as np

from app.models.hwr_models import HWRLine, HWRResult
from app.providers.base_provider import IHWRProvider
from app.providers.mock_provider import MockHWRProvider
from app.providers.textract_provider import TextractHWRProvider, TextractProviderError
from app.providers.paddle_provider import PaddleHWRProvider, PaddleProviderError
from app.services.hwr_service import HandwritingRecognitionService, HWRServiceError
from app.utils.image_utils import validate_image, ensure_bgr_image


class TestHWRModule(unittest.TestCase):

    def setUp(self):
        self.valid_gray_img = np.zeros((100, 200), dtype=np.uint8)
        self.valid_bgr_img = np.zeros((100, 200, 3), dtype=np.uint8)
        self.valid_bgra_img = np.zeros((100, 200, 4), dtype=np.uint8)

    # 1. Image Utils Tests
    def test_validate_image_valid(self):
        validate_image(self.valid_gray_img)
        validate_image(self.valid_bgr_img)

    def test_validate_image_invalid_none(self):
        with self.assertRaises(ValueError) as ctx:
            validate_image(None)
        self.assertIn("cannot be None", str(ctx.exception))

    def test_validate_image_invalid_type(self):
        with self.assertRaises(ValueError) as ctx:
            validate_image([1, 2, 3])
        self.assertIn("must be a numpy.ndarray", str(ctx.exception))

    def test_validate_image_empty(self):
        empty = np.array([])
        with self.assertRaises(ValueError) as ctx:
            validate_image(empty)
        self.assertIn("empty", str(ctx.exception))

    def test_validate_image_bad_dimensions(self):
        tiny = np.zeros((5, 5), dtype=np.uint8)
        with self.assertRaises(ValueError) as ctx:
            validate_image(tiny)
        self.assertIn("dimensions are too small", str(ctx.exception))

    def test_ensure_bgr_conversion(self):
        bgr_from_gray = ensure_bgr_image(self.valid_gray_img)
        self.assertEqual(len(bgr_from_gray.shape), 3)
        self.assertEqual(bgr_from_gray.shape[2], 3)

        bgr_from_bgra = ensure_bgr_image(self.valid_bgra_img)
        self.assertEqual(len(bgr_from_bgra.shape), 3)
        self.assertEqual(bgr_from_bgra.shape[2], 3)

    # 2. Mock Provider Tests
    def test_mock_provider_deterministic(self):
        provider = MockHWRProvider()
        res = provider.recognize(self.valid_gray_img, page_num=2)

        self.assertIsInstance(res, HWRResult)
        self.assertEqual(res.provider, "mock")
        self.assertEqual(res.page_number, 2)
        self.assertGreater(len(res.lines), 0)
        self.assertGreater(res.confidence, 0.8)
        self.assertIn("Q1.", res.text)
        self.assertGreaterEqual(res.execution_time, 0.0)

    # 3. Default & Secondary Provider Factory Tests (Amazon Textract default, PaddleOCR secondary)
    def test_default_provider_is_textract(self):
        provider_default = HandwritingRecognitionService.get_provider()
        self.assertIsInstance(provider_default, TextractHWRProvider)

        provider_textract = HandwritingRecognitionService.get_provider("textract")
        self.assertIsInstance(provider_textract, TextractHWRProvider)

    def test_secondary_provider_is_paddle(self):
        provider_paddle = HandwritingRecognitionService.get_provider("paddle")
        self.assertIsInstance(provider_paddle, PaddleHWRProvider)

        provider_paddleocr = HandwritingRecognitionService.get_provider("paddleocr")
        self.assertIsInstance(provider_paddleocr, PaddleHWRProvider)

        secondary = HandwritingRecognitionService.get_secondary_provider()
        self.assertIsInstance(secondary, PaddleHWRProvider)

    def test_removed_providers_google_and_azure_raise_error(self):
        for removed in ("google_vision", "azure", "unknown_provider"):
            with self.assertRaises(HWRServiceError) as ctx:
                HandwritingRecognitionService.get_provider(removed)
            self.assertIn("Unsupported HWR provider", str(ctx.exception))

    def test_recognize_handwriting_mock_override(self):
        res = HandwritingRecognitionService.recognize_handwriting(
            image=self.valid_gray_img,
            page_num=1,
            provider_override="mock",
        )
        self.assertEqual(res.provider, "mock")
        self.assertEqual(res.page_number, 1)
        self.assertTrue(len(res.text) > 0)

    @patch("app.providers.textract_provider._build_client")
    def test_recognize_handwriting_textract_default(self, mock_build_client):
        fake_client = MagicMock()
        fake_client.detect_document_text.return_value = {
            "Blocks": [
                {
                    "BlockType": "LINE",
                    "Id": "line-1",
                    "Text": "Q1: Merge sort runs in O(n log n) time.",
                    "Confidence": 96.5,
                    "Geometry": {
                        "Polygon": [
                            {"X": 0.1, "Y": 0.1},
                            {"X": 0.8, "Y": 0.1},
                            {"X": 0.8, "Y": 0.2},
                            {"X": 0.1, "Y": 0.2},
                        ]
                    },
                }
            ]
        }
        mock_build_client.return_value = fake_client

        res = HandwritingRecognitionService.recognize_handwriting(
            image=self.valid_bgr_img,
            page_num=1,
            provider_override="textract",
            use_hybrid=False,
        )
        self.assertEqual(res.provider, "textract")
        self.assertIn("Merge sort", res.text)
        self.assertGreater(res.confidence, 0.9)

    def test_recognize_multiple_pages(self):
        pages = [self.valid_gray_img, self.valid_bgr_img]
        results = HandwritingRecognitionService.recognize_multiple_pages(
            images=pages,
            provider_override="mock",
        )
        self.assertEqual(len(results), 2)
        self.assertEqual(results[0].page_number, 1)
        self.assertEqual(results[1].page_number, 2)

    def test_recognize_multiple_pages_empty(self):
        results = HandwritingRecognitionService.recognize_multiple_pages(
            images=[],
            provider_override="mock",
        )
        self.assertEqual(results, [])


if __name__ == "__main__":
    unittest.main()

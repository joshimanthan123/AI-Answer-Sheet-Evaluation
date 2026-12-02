import os
from pathlib import Path
from dotenv import load_dotenv
from pydantic import BaseModel, field_validator

# Locate the root folder of the ocr-service
BASE_DIR = Path(__file__).resolve().parent.parent

# Load environment variables from .env file if it exists
load_dotenv(dotenv_path=BASE_DIR / ".env")
if (BASE_DIR.parent / ".env").exists():
    load_dotenv(dotenv_path=BASE_DIR.parent / ".env")

# Auto-detect AWS credentials from .env and textract credential file if present
def _load_textract_file(overwrite: bool = False) -> None:
    for candidate in [
        BASE_DIR / "textract",
        BASE_DIR.parent / "textract",
        BASE_DIR / ".env",
        BASE_DIR.parent / ".env",
    ]:
        if candidate.exists() and candidate.is_file():
            try:
                is_textract_file = candidate.name == "textract"
                for line in candidate.read_text(encoding="utf-8", errors="ignore").splitlines():
                    line = line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    k, v = line.split("=", 1)
                    norm_k = k.strip().upper()
                    norm_v = v.strip().strip('"').strip("'")
                    if norm_k in (
                        "AWS_ACCESS_KEY_ID",
                        "AWS_SECRET_ACCESS_KEY",
                        "AWS_SESSION_TOKEN",
                        "AWS_REGION",
                        "AWS_DEFAULT_REGION",
                    ):
                        if norm_v and (overwrite or is_textract_file or not os.environ.get(norm_k)):
                            os.environ[norm_k] = norm_v
            except Exception:
                pass

_load_textract_file(overwrite=False)

class Settings(BaseModel):
    """
    Application settings model using Pydantic for validation and type enforcement.
    Loads configurations from environment variables or defaults.
    """
    def reload_aws_credentials(self) -> None:
        """
        Refreshes temporary AWS Academy credentials (including AWS_SESSION_TOKEN)
        from environment and credential files without hardcoding or logging secret values.
        """
        _load_textract_file(overwrite=True)
        self.AWS_ACCESS_KEY_ID = (os.getenv("AWS_ACCESS_KEY_ID") or os.getenv("aws_access_key_id") or "").strip() or None
        self.AWS_SECRET_ACCESS_KEY = (os.getenv("AWS_SECRET_ACCESS_KEY") or os.getenv("aws_secret_access_key") or "").strip() or None
        self.AWS_SESSION_TOKEN = (os.getenv("AWS_SESSION_TOKEN") or os.getenv("aws_session_token") or "").strip() or None
        self.AWS_REGION = (
            os.getenv("AWS_REGION")
            or os.getenv("AWS_DEFAULT_REGION")
            or self.AWS_REGION
            or "us-east-1"
        ).strip()
    SERVICE_NAME: str = "OCR Service"
    VERSION: str = "1.0.0"
    
    # Answer Key Management Settings
    ANSWER_KEY_STORAGE: str = os.getenv("ANSWER_KEY_STORAGE", "memory")
    MAX_MODEL_ANSWER_LENGTH: int = int(os.getenv("MAX_MODEL_ANSWER_LENGTH", "10000"))
    MAX_KEYWORDS: int = int(os.getenv("MAX_KEYWORDS", "50"))
    MAX_QUESTION_MARKS: float = float(os.getenv("MAX_QUESTION_MARKS", "100.0"))

    # Prompt Builder Module Configurations
    PROMPT_TEMPLATE_DIR: str = os.getenv("PROMPT_TEMPLATE_DIR", "app/prompts")
    PROMPT_LANGUAGE: str = os.getenv("PROMPT_LANGUAGE", "en")
    PROMPT_STRICT_JSON: bool = os.getenv("PROMPT_STRICT_JSON", "True").lower() in ("true", "1", "t", "yes")
    PROMPT_MAX_OUTPUT_TOKENS: int = int(os.getenv("PROMPT_MAX_OUTPUT_TOKENS", "2048"))


    HOST: str = os.getenv("HOST", "127.0.0.1")
    PORT: int = int(os.getenv("PORT", 8000))
    DEBUG: bool = os.getenv("DEBUG", "False").lower() in ("true", "1", "t", "yes")

    # Directory Paths
    UPLOAD_DIR: Path = BASE_DIR / "uploads"
    OUTPUT_DIR: Path = BASE_DIR / "outputs"
    LOG_DIR: Path = BASE_DIR / "logs"

    # Handwriting Recognition Settings (Amazon Textract default, PaddleOCR secondary)
    HWR_PROVIDER: str = os.getenv("HWR_PROVIDER", "textract")
    HWR_SECONDARY_PROVIDER: str = os.getenv("HWR_SECONDARY_PROVIDER", "paddle")
    PADDLE_MODEL: str = os.getenv("PADDLE_MODEL", "en_PP-OCRv5_mobile_rec")
    PADDLE_LANG: str = os.getenv("PADDLE_LANG", "en")
    PADDLE_USE_ANGLE_CLS: bool = os.getenv("PADDLE_USE_ANGLE_CLS", "True").lower() in ("true", "1", "t", "yes")
    PADDLE_USE_GPU: bool = os.getenv("PADDLE_USE_GPU", "False").lower() in ("true", "1", "t", "yes")

    # Amazon Textract Handwriting Recognition Settings
    AWS_REGION: str = os.getenv("AWS_REGION", os.getenv("AWS_DEFAULT_REGION", "us-east-1"))
    AWS_ACCESS_KEY_ID: str | None = os.getenv("AWS_ACCESS_KEY_ID", os.getenv("aws_access_key_id", None))
    AWS_SECRET_ACCESS_KEY: str | None = os.getenv("AWS_SECRET_ACCESS_KEY", os.getenv("aws_secret_access_key", None))
    AWS_SESSION_TOKEN: str | None = os.getenv("AWS_SESSION_TOKEN", os.getenv("aws_session_token", None))

    # AI Evaluation Settings
    LLM_PROVIDER: str = os.getenv("LLM_PROVIDER", "mock")
    LLM_MODEL: str = os.getenv("LLM_MODEL", "gpt-4.1")
    LLM_TIMEOUT: float = float(os.getenv("LLM_TIMEOUT", "60.0"))
    LLM_MAX_RETRIES: int = int(os.getenv("LLM_MAX_RETRIES", "3"))
    SIMILARITY_THRESHOLD: float = float(os.getenv("SIMILARITY_THRESHOLD", "0.70"))
    ENABLE_KEYWORD_SCORING: bool = os.getenv("ENABLE_KEYWORD_SCORING", "True").lower() in ("true", "1", "t", "yes")
    ENABLE_PARTIAL_MARKING: bool = os.getenv("ENABLE_PARTIAL_MARKING", "True").lower() in ("true", "1", "t", "yes")
    ENABLE_FEEDBACK_GENERATION: bool = os.getenv("ENABLE_FEEDBACK_GENERATION", "True").lower() in ("true", "1", "t", "yes")
    ENABLE_REASONING: bool = os.getenv("ENABLE_REASONING", "True").lower() in ("true", "1", "t", "yes")
    MAX_PROMPT_TOKENS: int = int(os.getenv("MAX_PROMPT_TOKENS", "6000"))
    PROMPT_VERSION: str = os.getenv("PROMPT_VERSION", "v1")

    # Phase 3D Specific Settings
    ENABLE_KEYWORD_ANALYSIS: bool = os.getenv("ENABLE_KEYWORD_ANALYSIS", "True").lower() in ("true", "1", "t", "yes")
    ENABLE_PARTIAL_MARKS: bool = os.getenv("ENABLE_PARTIAL_MARKS", "True").lower() in ("true", "1", "t", "yes")
    MIN_CONFIDENCE: float = float(os.getenv("MIN_CONFIDENCE", "0.0"))
    MAX_CONFIDENCE: float = float(os.getenv("MAX_CONFIDENCE", "1.0"))
    EVALUATION_MAX_FEEDBACK_LENGTH: int = int(os.getenv("EVALUATION_MAX_FEEDBACK_LENGTH", "2000"))

    # OpenAI / Azure OpenAI / Gemini Credentials & Settings
    OPENAI_API_KEY: str | None = os.getenv("OPENAI_API_KEY", None)
    OPENAI_MODEL: str = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
    OPENAI_BASE_URL: str | None = os.getenv("OPENAI_BASE_URL", None)

    GEMINI_API_KEY: str | None = os.getenv("GEMINI_API_KEY", None)
    GEMINI_MODEL: str = os.getenv("GEMINI_MODEL", "gemini-2.0-flash")

    LLM_TIMEOUT_SECONDS: float = float(os.getenv("LLM_TIMEOUT_SECONDS", "30.0"))
    LLM_TEMPERATURE: float = float(os.getenv("LLM_TEMPERATURE", "0.0"))
    LLM_MAX_OUTPUT_TOKENS: int = int(os.getenv("LLM_MAX_OUTPUT_TOKENS", "2048"))

    AZURE_OPENAI_ENDPOINT: str | None = os.getenv("AZURE_OPENAI_ENDPOINT", None)
    AZURE_OPENAI_API_KEY: str | None = os.getenv("AZURE_OPENAI_API_KEY", None)
    AZURE_OPENAI_DEPLOYMENT: str | None = os.getenv("AZURE_OPENAI_DEPLOYMENT", None)
    AZURE_OPENAI_API_VERSION: str | None = os.getenv("AZURE_OPENAI_API_VERSION", "2023-05-15")

    # Answer Segmentation Settings
    SEGMENTATION_MIN_CONFIDENCE: float = float(os.getenv("SEGMENTATION_MIN_CONFIDENCE", "0.50"))
    SEGMENTATION_ALLOW_ROMAN: bool = os.getenv("SEGMENTATION_ALLOW_ROMAN", "True").lower() in ("true", "1", "t", "yes")
    SEGMENTATION_ALLOW_SUBQUESTIONS: bool = os.getenv("SEGMENTATION_ALLOW_SUBQUESTIONS", "True").lower() in ("true", "1", "t", "yes")
    SEGMENTATION_MAX_UNKNOWN_LINES: int = int(os.getenv("SEGMENTATION_MAX_UNKNOWN_LINES", "5"))
    SEGMENTATION_VALIDATE_ORDER: bool = os.getenv("SEGMENTATION_VALIDATE_ORDER", "True").lower() in ("true", "1", "t", "yes")
    SEGMENTATION_LONG_ANSWER_THRESHOLD: int = int(os.getenv("SEGMENTATION_LONG_ANSWER_THRESHOLD", "100"))

    # OCR API Settings
    OCR_MAX_UPLOAD_SIZE_MB: int = int(os.getenv("OCR_MAX_UPLOAD_SIZE_MB", "20"))
    OCR_ALLOWED_IMAGE_TYPES: list[str] = ["image/jpeg", "image/png", "image/webp", "application/pdf"]
    OCR_REQUEST_TIMEOUT: float = float(os.getenv("OCR_REQUEST_TIMEOUT", "60.0"))
    ENABLE_PIPELINE_METRICS: bool = os.getenv("ENABLE_PIPELINE_METRICS", "True").lower() in ("true", "1", "t", "yes")

    # Phase 4A Settings
    ANSWER_SHEET_STORAGE: str = os.getenv("ANSWER_SHEET_STORAGE", "local")
    ANSWER_SHEET_STORAGE_DIR: Path = BASE_DIR / "storage" / "answer-sheets"
    ANSWER_SHEET_MAX_UPLOAD_SIZE_MB: int = int(os.getenv("ANSWER_SHEET_MAX_UPLOAD_SIZE_MB", "20"))
    ANSWER_SHEET_ALLOWED_EXTENSIONS: list[str] = [
        ".pdf",
        ".jpg",
        ".jpeg",
        ".png",
        ".webp",
        ".tif",
        ".tiff",
    ]

    @field_validator("HWR_PROVIDER")
    @classmethod
    def validate_provider(cls, v: str | None) -> str:
        if not v:
            return "textract"
        prov = v.lower().strip()
        if prov not in ("textract", "paddle", "paddleocr", "hybrid", "easyocr", "mock"):
            raise ValueError(
                f"Unsupported OCR provider: {v}. Must be 'textract' (default) or 'paddle' / 'paddleocr' (secondary)."
            )
        return prov

    @field_validator("LLM_PROVIDER")
    @classmethod
    def validate_llm_provider(cls, v: str) -> str:
        prov = v.lower().strip()
        if prov not in ("mock", "openai", "azure", "gemini"):
            raise ValueError(f"Unsupported LLM provider: {v}. Must be 'mock', 'openai', 'azure', or 'gemini'")
        return prov

    @field_validator("SIMILARITY_THRESHOLD")
    @classmethod
    def validate_similarity_threshold(cls, v: float) -> float:
        if not (0.0 <= v <= 1.0):
            raise ValueError("SIMILARITY_THRESHOLD must be between 0.0 and 1.0")
        return v

    @field_validator("MIN_CONFIDENCE")
    @classmethod
    def validate_min_confidence(cls, v: float) -> float:
        if not (0.0 <= v <= 1.0):
            raise ValueError("MIN_CONFIDENCE must be between 0.0 and 1.0")
        return v

    @field_validator("MAX_CONFIDENCE")
    @classmethod
    def validate_max_confidence(cls, v: float) -> float:
        if not (0.0 <= v <= 1.0):
            raise ValueError("MAX_CONFIDENCE must be between 0.0 and 1.0")
        return v

    class Config:
        arbitrary_types_allowed = True

settings = Settings()

# Ensure directories exist
settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
settings.OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
settings.LOG_DIR.mkdir(parents=True, exist_ok=True)
settings.ANSWER_SHEET_STORAGE_DIR.mkdir(parents=True, exist_ok=True)

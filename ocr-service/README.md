# OCR Handwriting Recognition Microservice

This repository hosts the standalone **OCR Handwriting Recognition Microservice**, built using **FastAPI** as part of the **AI-Based Automated Answer Sheet Evaluation System**. 

The microservice runs independently and allows integration with the Node.js backend via clean, RESTful API endpoints.

---

## Technical Stack

* **Python 3.11+**
* **FastAPI** (Web Framework)
* **Uvicorn** (ASGI Web Server)
* **Pydantic** (Data Modeling & Configurations)
* **Standard Python Logging**

---

## Directory Structure

```text
ocr-service/
│
├── app/
│   ├── __init__.py         # Package indicator
│   ├── main.py             # FastAPI App instance and logging setup
│   ├── config.py           # Configuration management & directory provision
│   ├── routes/
│   │   ├── __init__.py     # Routes package indicator
│   │   └── health.py       # Health check API route
│   ├── services/           # Placeholder for OCR recognition logic (future phases)
│   ├── utils/              # Placeholder for helper utilities
│   └── models/             # Placeholder for data schemas
│
├── uploads/                # Local cache directory for temporary image uploads (gitignored)
├── outputs/                # Local cache directory for OCR evaluation summaries (gitignored)
├── logs/                   # Local logs repository for rotating files (gitignored)
├── tests/                  # Directory for automated pytest checks (future phases)
│
├── requirements.txt        # Managed dependency checklist
├── .gitignore              # Configured Git tracking rules
├── README.md               # Setup and development handbook
└── run.py                  # Module launcher script
```

---

## Installation & Setup

Ensure you have **Python 3.11+** installed on your operating system.

### 1. Initialize Python Virtual Environment
Navigate to the `ocr-service/` directory and execute:

```bash
# Windows
python -m venv venv

# Activate Virtual Environment
# PowerShell
.\venv\Scripts\Activate.ps1
# CMD
.\venv\Scripts\activate.bat
# Linux/macOS
source venv/bin/activate
```

### 2. Install Project Dependencies
Run `pip` to sync packages:

```bash
pip install -r requirements.txt
```

---

## Running the Application

Execute the standard launch wrapper to initialize the Uvicorn web server:

```bash
python run.py
```

By default, the server runs on `http://127.0.0.1:8000`.

---

## Core API Endpoints

### 1. Health Status
Verify that the service is running correctly:

* **Endpoint**: `GET http://127.0.0.1:8000/health`
* **Sample Response**:
  ```json
  {
    "success": true,
    "service": "OCR Service",
    "status": "Running"
  }
  ```

---

## Interactive API Documentation

FastAPI automatically compiles schema definitions into visual API testing dashboards:

* **Swagger UI (Interactive Docs)**: [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs)
* **ReDoc (Detailed Spec)**: [http://127.0.0.1:8000/redoc](http://127.0.0.1:8000/redoc)

---

## Handwriting Recognition (HWR) Providers

The service recognizes handwriting through a pluggable provider architecture
(`app/providers/`), selected at runtime by the `HWR_PROVIDER` environment
variable:

| `HWR_PROVIDER` | Provider | Use |
| --- | --- | --- |
| `textract` (default) | `TextractHWRProvider` | Primary default OCR via **Amazon Textract** (`detect_document_text`). Extracts printed and handwritten text lines, bounding boxes, and confidence scores. |
| `paddleocr` / `paddle` | `PaddleHWRProvider` | Secondary OCR provider via **PaddleOCR**. Used standalone or in Hybrid mode without requiring cloud credentials. |
| `mock` | `MockHWRProvider` | Offline, deterministic text for unit tests. |

### Amazon Textract Setup (Default Provider)

Amazon Textract provides state-of-the-art optical character recognition, extracting printed text, forms, and handwriting from student answer sheets.

**1. AWS Configuration & Credentials**
Amazon Textract uses `boto3` and the standard AWS credential resolution chain:
- Environment variables (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`)
- AWS credentials file (`~/.aws/credentials`)
- IAM instance profile or container role

**2. Configure Environment Variables**
Set `HWR_PROVIDER=textract` in `.env`:
```bash
HWR_PROVIDER=textract
HWR_SECONDARY_PROVIDER=paddle
AWS_REGION=us-east-1
```

### PaddleOCR Setup (Secondary Provider)

PaddleOCR is available as the secondary OCR provider (`HWR_PROVIDER=paddle` or `HWR_SECONDARY_PROVIDER=paddle`):
```bash
HWR_PROVIDER=paddle
PADDLE_MODEL=en_PP-OCRv5_mobile_rec
PADDLE_LANG=en
PADDLE_USE_ANGLE_CLS=true
PADDLE_USE_GPU=false
```

---

## Testing

Run the backend test suite from the `ocr-service/` directory:

```bash
python3 -m unittest discover -s tests -p "test_*.py"
```

- `tests/test_hwr.py` — Provider factory verification (Amazon Textract default, PaddleOCR secondary, removal of Google Vision and Azure OCR).
- `tests/test_textract_provider.py` — Amazon Textract result mapping, confidence normalization, reading order, and error handling.
- `tests/test_paddle_provider.py` — PaddleOCR engine initialization, bounding box grouping, and result mapping.



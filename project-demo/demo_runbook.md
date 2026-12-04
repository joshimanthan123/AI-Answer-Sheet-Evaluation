# Demo Runbook
## How to Reproduce the Complete Demonstration

### Prerequisites
- Node.js 18+ (`v24.13.0` verified)
- Python 3.11+ with `ocr-service\.venv` installed
- MongoDB 8.x (`mongod.exe`)

### 1. Start Isolated MongoDB Instance
```powershell
New-Item -ItemType Directory -Force -Path "tmp\demo-mongodb"
& "C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe" --dbpath "tmp\demo-mongodb" --port 27017 --bind_ip 127.0.0.1
```

### 2. Generate Demo PDFs & Seed Isolated Database
```powershell
& "ocr-service\.venv\Scripts\python.exe" scripts\generate_demo_pdfs.py
node server\seed_demo_db.js
```

### 3. Start All Three Application Services
1. **OCR Service (`127.0.0.1:8000`)**:
```powershell
$env:HWR_PROVIDER="paddle"
$env:OCR_DEBUG_SAVE_IMAGES="false"
cd ocr-service
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```
2. **Backend API (`127.0.0.1:5000`)**:
```powershell
$env:MONGODB_URI="mongodb://127.0.0.1:27017/ai_evaluation_demo_db"
$env:COMPETITION_DEMO_MODE="true"
$env:DISABLE_AUTO_AGENT="true"
$env:HWR_PROVIDER="paddle"
$env:OCR_SERVICE_URL="http://127.0.0.1:8000"
$env:PORT="5000"
node server\server.js
```
3. **Frontend (`http://127.0.0.1:5173`)**:
```powershell
cd client
npx vite --port 5173 --host 127.0.0.1
```

### 4. Run Automated E2E + Recording Script
```powershell
node scripts\demo_e2e_and_record.mjs
```


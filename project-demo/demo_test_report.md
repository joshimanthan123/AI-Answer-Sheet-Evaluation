# Demo Test Report
## AI-Based Automated Answer Sheet Evaluation System

**Date:** 2026-12-04  
**Environment:** Windows 11, Node.js v24.13.0, Python 3.11.9 (OCR venv), MongoDB 8.2 (isolated `ai_evaluation_demo_db`), Playwright 1.63.0  
**Mode:** `COMPETITION_DEMO_MODE=true` (Live Local PaddleOCR + Prepared Demo AI Evaluation)

---

## 1. End-to-End Browser Workflow Results (Playwright)

| # | Tested Workflow Step | Status | Observed Result |
|---|---|---|---|
| 1 | Faculty Login & Demo Mode Banner | PASS | Authenticated `faculty.demo@gradeai.edu`; `DEMO MODE – PREPARED SAMPLE DATA` banner rendered across layouts |
| 2 | Exam Selection & Auto-load Sheets + Counts | PASS | Selecting `CS301 - Computer Networks Mid-Semester Exam` auto-loaded 5 sheets and Total/Pending/Processing/Completed/Failed counts |
| 3 | Model Answer Key & Multi-Select References | PASS | Selected approved `cn_model_answer_key.pdf` and multi-selected 2025, 2024, 2023 previous-year reference sheets |
| 4 | Evaluation Task Creation | PASS | `POST /api/v1/faculty/ai-agent/exams/:examId/batch-evaluate` returned HTTP 201 |
| 5 | Handwritten OCR Processing (Live PaddleOCR) | PASS | Live PaddleOCR extracted text from `cn_student_diya_22CE002.pdf` and displayed digitized text |
| 6 | AI Evaluation (Partial Marks & Unanswered Detection) | PASS | Rubric-based partial marks on Q1–Q3 and unanswered Q4 (`0/10`) verified on Rohan Verma's sheet |
| 7 | Faculty Review & Final Approval | PASS | Reviewed and finalized Aarav Patel's evaluation |
| 8 | Student Result Portal | PASS | Logged in as `priya.nair@gradeai.edu`, opened `/student/results` and detailed question-wise report |
| 9 | Admin Dashboard, Users & Audit Logs | PASS | Logged in as `admin.demo@gradeai.edu`, verified Admin Dashboard, real MongoDB User list, and Audit Logs |

---

## 2. Critical Bugs Repaired

1. **OCR Service `ModuleNotFoundError` (`app.schemas.ocr`)**: Fixed `ocr-service/app/services/answer_sheet_processing_service.py` to import `HWRResult` from `app.models.hwr_models`.
2. **PaddleOCR Startup Preloading & Redundant Fallback**: Fixed `ocr-service/app/providers/paddle_provider.py` (removed invalid `use_gpu` kwarg for PaddleOCR 3.x that caused fallback to slow doc-orientation/unwarping models, and added `_get_ocr()` for startup preloading).
3. **Sync Debug Disk I/O in Stroke OCR**: Gated 8 synchronous `cv2.imwrite` calls in `ocr-service/app/routers/pipeline_router.py` behind `OCR_DEBUG_SAVE_IMAGES=true`.
4. **Exam Projection & Selected Key/Reference Wiring**: Fixed `server/src/services/aiAgent.service.js` (`subject` populate, `examStatus`) and wired `answerKeyId` + `previousYearAnswerSheetIds` into `server/src/services/ai/evaluationPipeline.service.js`.
5. **Dual-Agent Race Condition**: Added `skipAutoEnqueue` option in `answerSheet.service.js` and `DISABLE_AUTO_AGENT=true` support in `server/server.js` so `AiAgent` and `AutoAgent` do not race on the same sheet.
6. **Frontend Bugs & Polling Loops**:
   - Fixed missing `/v1` prefix in `client/src/pages/Faculty/EvaluationQueue.tsx`.
   - Fixed null-safety guards in `AIEvaluationReviewDashboard.tsx` and `ManualEvaluation.tsx`.
   - Fixed `useEffect` polling loop in `AIAgent.tsx` using `useMemo`.
   - Wired `admin.service.ts` to real `/api/v1/admin/users`, `/api/v1/admin/users/:id/role`, and `/api/v1/admin/logs` endpoints.

---

## 3. Performance Optimizations Applied

- **MongoDB Compound Indexes**: Added compound indexes on `AnswerSheet`, `Evaluation`, `Exam`, and `AnswerKey`.
- **N+1 Query Elimination**: Batched `Evaluation.find({ answerSheet: { $in: ... } })` lookups in `resultPublication.service.js` and `studentResult.service.js`.
- **Bounded Batch Concurrency**: Bounded `AiAgent` batch execution in `aiAgent.service.js` to `MAX_BATCH_CONCURRENCY = 2` for 16 GB RAM laptops.
- **Frontend Build**: Verified `npm run build:frontend` (`tsc -b && vite build`) passes cleanly with 0 errors.


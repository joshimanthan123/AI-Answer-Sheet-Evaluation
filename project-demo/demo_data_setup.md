# Competition Demo Data Setup Guide

## Isolation Guarantee
All demo data is stored in an **isolated MongoDB database** (`ai_evaluation_demo_db` in `tmp/demo-mongodb`) and isolated PDF directory (`uploads/demo/`). Real project databases are never modified or overwritten.

## Demo Accounts (Password: `DemoPass@123`)
| Role | Name | Email | Roll No | Purpose in Demo |
|---|---|---|---|---|
| Faculty | Dr. Aarav Sharma | `faculty.demo@gradeai.edu` | — | Runs evaluation workflow, reviews & approves marks |
| Admin | System Administrator | `admin.demo@gradeai.edu` | — | Views Admin Dashboard, Users, and Audit Logs |
| Student | Aarav Patel | `aarav.patel@gradeai.edu` | `22CE001` | Evaluated (36/40), pending faculty review & approval |
| Student | Diya Mehta | `diya.mehta@gradeai.edu` | `22CE002` | Pending OCR — processed live by PaddleOCR in demo |
| Student | Rohan Verma | `rohan.verma@gradeai.edu` | `22CE003` | Partial marks (Q1–Q3) + Unanswered Q4 detection |
| Student | Priya Nair | `priya.nair@gradeai.edu` | `22CE004` | Finalized & Published (34/40, 85%, Grade A) |
| Student | Kabir Joshi | `kabir.joshi@gradeai.edu` | `22CE005` | Failed OCR sample for status breakdown |

## Examination & Reference Materials
- **Examination:** `CS301 - Computer Networks Mid-Semester Exam` (4 Questions × 10 Marks = 40 Marks)
- **Model Answer Key:** `uploads/demo/cn_model_answer_key.pdf` (`Approved`, `isActive: true`)
- **Previous-Year Reference Sheets:** `cn_prev_ref_2025.pdf`, `cn_prev_ref_2024.pdf`, `cn_prev_ref_2023.pdf`

## Live Mode vs. Competition Demo Mode
- **Live Mode (`COMPETITION_DEMO_MODE` unset/false):** Requires a valid `OPENAI_API_KEY`; returns HTTP 503 if unconfigured (never silently falls back to mock results).
- **Competition Demo Mode (`COMPETITION_DEMO_MODE=true`):** Displays a visible `DEMO MODE – PREPARED SAMPLE DATA` banner across all portals, runs **live local PaddleOCR** on handwritten PDFs, and uses rubric-concept overlap scoring for prepared demo AI evaluation.


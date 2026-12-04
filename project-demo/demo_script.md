# Demo Narration Script
## AI-Based Automated Answer Sheet Evaluation System

**Total Video Duration:** ~5 minutes 02 seconds (302.45s)  
**Resolution:** 1920 × 1080 (16:9), 30 FPS  
**Demo Dataset:** CS301 – Computer Networks Mid-Semester Exam (Isolated `ai_evaluation_demo_db`)  
**Mode Indicator:** `DEMO MODE – PREPARED SAMPLE DATA` (Live PaddleOCR + Prepared Demo AI Evaluation)

---

### Scene 1: Faculty Login & Dashboard (`00:00 – 00:27`)
> "Welcome to the AI-Based Automated Answer Sheet Evaluation System. We begin by logging into the Faculty Portal as Dr. Aarav Sharma. Immediately on the dashboard, notice the clear `DEMO MODE – PREPARED SAMPLE DATA` banner indicating that we are running on an isolated competition dataset using live local PaddleOCR and prepared demo AI evaluation. The Faculty Dashboard gives an instant overview of pending submissions, active processing, evaluations awaiting faculty review, approved results, and mark distribution analytics."

### Scene 2: Examination Selection & Answer-Sheet Dashboard (`00:27 – 01:01`)
> "Next, we open the AI Evaluation Agent and click **New Evaluation Task**. Selecting **CS301 – Computer Networks Mid-Semester Exam** automatically loads all five associated student answer sheets along with real-time status breakdown cards: Total (5), Pending (2), Processing (0), Completed (2), and Failed (1). Faculty do not need to manually hunt for sheets one by one—everything belonging to the examination is loaded and categorized automatically."

### Scene 3: Model Answer Key & Multiple Previous-Year References (`01:01 – 01:22`)
> "Below the sheet list, faculty select the approved **Official Model Answer Key** (`cn_model_answer_key.pdf`) and can multi-select multiple **Previous-Year Reference Answer Sheets** (2025, 2024, and 2023 benchmarks) to calibrate rubric interpretation and partial-marking consistency."

### Scene 4: Evaluation Task Creation (`01:22 – 01:36`)
> "With the answer key, previous-year references, and auto-OCR options configured, clicking **Start AI Evaluation** dispatches a bounded-concurrency batch evaluation task (`POST /api/v1/faculty/ai-agent/exams/:examId/batch-evaluate`, HTTP 201) for the pending answer sheets."

### Scene 5: Handwritten OCR Processing (`01:36 – 03:42`)
> "Switching to the **Live Task Queue**, we observe live PaddleOCR extracting handwritten text from Diya Mehta's scanned PDF (`cn_student_diya_22CE002.pdf`) and feeding it into the evaluation pipeline. Once complete, opening the review view displays the extracted handwritten text side-by-side with the digitized answer and confidence metrics."

### Scene 6: AI-Based Answer Evaluation (`03:42 – 03:48`)
> "Inspecting Rohan Verma's evaluated answer sheet highlights two critical capabilities: **partial marking** per rubric criterion on Questions 1–3, and automatic **unanswered-question detection** on Question 4, where zero marks are awarded with clear feedback and matched/missing concept tags."

### Scene 7: Faculty Review & Final Approval (`03:48 – 03:59`)
> "Faculty retain full human-in-the-loop control. Reviewing Aarav Patel's sheet, faculty can inspect every question's AI score, override marks with a justification if needed, and click **Finalize** to lock and approve the final evaluation."

### Scene 8: Student Result Portal (`03:59 – 04:33`)
> "Logging in as student **Priya Nair** (`priya.nair@gradeai.edu`), the Student Portal shows her published **CS301 – Computer Networks** result: total score (34/40, 85%, Grade A), along with the detailed question-wise breakdown, matched concepts, and AI feedback."

### Scene 9: Admin Dashboard (`04:33 – 05:02`)
> "Finally, logging in as the **System Administrator** (`admin.demo@gradeai.edu`), the Admin Portal provides real-time user management backed by MongoDB, role controls, and system audit logs tracking exam creation, answer key approvals, and result publications."


import fs from "fs";
import path from "path";
import assert from "assert";
import mongoose from "mongoose";
import http from "http";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../..");

import env from "../config/env.js";
import app from "../../app.js";
import User from "../models/User.js";
import Department from "../models/Department.js";
import Course from "../models/Course.js";
import Subject from "../models/Subject.js";
import Exam from "../models/Exam.js";
import AnswerKey from "../models/AnswerKey.js";
import AnswerSheet from "../models/AnswerSheet.js";
import Evaluation from "../models/Evaluation.js";
import { recoverAndStartAutoAgent, enqueueAutoEvaluation } from "../services/workAgent.service.js";
import { resolveCanonicalSubmissionStatus, CANONICAL_STATUSES } from "../utils/submissionStatus.js";

const RESULTS = [];
function record(name, passed, detail = "") {
  RESULTS.push({ name, passed, detail });
  console.log(`[${passed ? "PASS" : "FAIL"}] ${name}${detail ? ` — ${detail}` : ""}`);
}

async function apiJson(baseUrl, method, urlPath, token, body = null) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function waitForCondition(fn, timeoutMs = 60000, intervalMs = 1000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

async function main() {
  console.log("=== AI Evaluation Agent End-to-End & Reliability Test Suite ===");
  await mongoose.connect(env.MONGODB_URI);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  console.log(`Test Express server listening at ${baseUrl}`);

  await recoverAndStartAutoAgent();

  const ts = Date.now();
  const createdIds = { users: [], exams: [], sheets: [], keys: [], subjects: [], courses: [], depts: [] };

  try {
    // 1. Setup test Department, Course, Subject, Faculty, 2 Students, Exam, AnswerKey
    const dept = await Department.create({ name: `Test Dept ${ts}`, code: `TD${ts % 10000}`, isActive: true });
    createdIds.depts.push(dept._id);

    const course = await Course.create({ name: `Test Course ${ts}`, code: `TC${ts % 10000}`, department: dept._id, totalSemesters: 8, durationYears: 4, isActive: true });
    createdIds.courses.push(course._id);

    const facultyEmail = `e2e_faculty_${ts}@test.com`;
    const student1Email = `e2e_student1_${ts}@test.com`;
    const student2Email = `e2e_student2_${ts}@test.com`;

    const regFac = await apiJson(baseUrl, "POST", "/auth/register", null, {
      name: "E2E Faculty",
      email: facultyEmail,
      password: "Password123!",
      role: "faculty",
      lecturerId: `LEC-${ts}`,
    });
    assert(regFac.status === 201 || regFac.status === 200, `Faculty register failed: ${JSON.stringify(regFac.json)}`);
    const facUser = await User.findOne({ email: facultyEmail });
    createdIds.users.push(facUser._id);
    await User.updateOne({ _id: facUser._id }, { $set: { department: dept._id } });

    const regS1 = await apiJson(baseUrl, "POST", "/auth/register", null, {
      name: "E2E Student One",
      email: student1Email,
      password: "Password123!",
      role: "student",
      studentId: `STU-${ts}-1`,
      rollNo: `ENR-${ts}-1`,
    });
    assert(regS1.status === 201 || regS1.status === 200, `Student1 register failed: ${JSON.stringify(regS1.json)}`);
    const s1User = await User.findOne({ email: student1Email });
    createdIds.users.push(s1User._id);

    const regS2 = await apiJson(baseUrl, "POST", "/auth/register", null, {
      name: "E2E Student Two",
      email: student2Email,
      password: "Password123!",
      role: "student",
      studentId: `STU-${ts}-2`,
      rollNo: `ENR-${ts}-2`,
    });
    assert(regS2.status === 201 || regS2.status === 200, `Student2 register failed: ${JSON.stringify(regS2.json)}`);
    const s2User = await User.findOne({ email: student2Email });
    createdIds.users.push(s2User._id);

    await User.updateMany(
      { _id: { $in: [s1User._id, s2User._id] } },
      { $set: { department: dept._id, course: course._id, semester: 5 } }
    );

    const subject = await Subject.create({
      name: `AI Eval Test Subject ${ts}`,
      code: `AI${ts % 10000}`,
      department: dept._id,
      course: course._id,
      semester: 5,
      credits: 4,
      faculty: facUser._id,
      isActive: true,
    });
    createdIds.subjects.push(subject._id);

    const exam = await Exam.create({
      title: `E2E Auto Agent Exam ${ts}`,
      examCode: `EX${ts % 10000}`,
      examType: "Midterm",
      subject: subject._id,
      department: dept._id,
      course: course._id,
      semester: 5,
      createdBy: facUser._id,
      examDate: new Date(),
      duration: 60,
      totalMarks: 20,
      passingMarks: 8,
      isPublished: true,
      examStatus: "Active",
      questions: [
        {
          questionNumber: 1,
          questionText: "Explain operating system process scheduling and its objectives.",
          maximumMarks: 10,
          modelAnswer: "Process scheduling selects which ready process runs on the CPU to maximize CPU utilization, throughput, and fairness while minimizing turnaround and waiting time.",
          rubric: [
            { criterion: "Definition of process scheduling", maxMarks: 5 },
            { criterion: "Scheduling objectives (throughput, turnaround, CPU utilization)", maxMarks: 5 },
          ],
          evaluationConfig: {
            version: 1,
            modelAnswer: "Process scheduling selects which ready process runs on the CPU to maximize CPU utilization, throughput, and fairness while minimizing turnaround and waiting time.",
            keywords: ["CPU", "scheduling", "throughput", "turnaround", "ready"],
          },
        },
        {
          questionNumber: 2,
          questionText: "What is virtual memory?",
          maximumMarks: 10,
          modelAnswer: "Virtual memory separates logical memory from physical memory using paging and page tables, allowing execution of processes larger than RAM.",
          rubric: [
            { criterion: "Logical vs physical memory separation", maxMarks: 5 },
            { criterion: "Paging / page tables", maxMarks: 5 },
          ],
          evaluationConfig: {
            version: 1,
            modelAnswer: "Virtual memory separates logical memory from physical memory using paging and page tables, allowing execution of processes larger than RAM.",
            keywords: ["virtual", "paging", "physical", "logical"],
          },
        },
      ],
    });
    createdIds.exams.push(exam._id);

    const ak = await AnswerKey.create({
      examId: exam._id,
      subjectId: subject._id,
      title: `Answer Key ${ts}`,
      fileUrl: `/uploads/test-key-${ts}.pdf`,
      fileName: `test-key-${ts}.pdf`,
      uploadStatus: "Approved",
      isActive: true,
      uploadedBy: facUser._id,
      approvedBy: facUser._id,
      createdBy: facUser._id,
      questions: exam.questions.map((q) => ({
        questionNumber: q.questionNumber,
        questionText: q.questionText,
        modelAnswer: q.modelAnswer,
        maxMarks: q.maximumMarks,
        keywords: q.evaluationConfig.keywords,
      })),
    });
    createdIds.keys.push(ak._id);

    // Login Faculty and Students
    const loginFac = await apiJson(baseUrl, "POST", "/auth/login", null, { email: facultyEmail, password: "Password123!" });
    const facToken = loginFac.json?.data?.token || loginFac.json?.data?.accessToken || loginFac.json?.data?.tokens?.accessToken;
    assert(facToken, "Faculty login failed");

    const loginS1 = await apiJson(baseUrl, "POST", "/auth/login", null, { email: student1Email, password: "Password123!" });
    const s1Token = loginS1.json?.data?.token || loginS1.json?.data?.accessToken || loginS1.json?.data?.tokens?.accessToken;
    assert(s1Token, "Student 1 login failed");

    const loginS2 = await apiJson(baseUrl, "POST", "/auth/login", null, { email: student2Email, password: "Password123!" });
    const s2Token = loginS2.json?.data?.token || loginS2.json?.data?.accessToken || loginS2.json?.data?.tokens?.accessToken;
    assert(s2Token, "Student 2 login failed");

    // Test A: Invalid / empty file upload rejected (never processed)
    const emptyForm = new FormData();
    emptyForm.append("examId", String(exam._id));
    emptyForm.append("answerSheetFile", new Blob([], { type: "application/pdf" }), "empty.pdf");
    const emptyRes = await apiJson(baseUrl, "POST", "/student/answer-sheet/upload", s1Token, emptyForm);
    record("Invalid/empty upload rejected", emptyRes.status === 400, `HTTP ${emptyRes.status}: ${emptyRes.json?.message}`);

    // Test B: SSE real-time connection check
    let sseConnected = false;
    const sseEvents = [];
    const sseReq = http.get(`${baseUrl}/faculty/events?token=${encodeURIComponent(facToken)}`, (res) => {
      res.on("data", (chunk) => {
        const str = chunk.toString();
        if (str.includes("event: connected")) sseConnected = true;
        if (str.includes("event: submission_update")) sseEvents.push(str);
      });
    });
    await new Promise((r) => setTimeout(r, 500));
    record("Faculty SSE stream connected", sseConnected);

    // Test C: Check if FastAPI OCR service is running at http://127.0.0.1:8000
    let fastApiUp = false;
    try {
      const h = await fetch("http://127.0.0.1:8000/health");
      fastApiUp = h.ok;
    } catch {
      fastApiUp = false;
    }
    console.log(`FastAPI OCR service status at http://127.0.0.1:8000: ${fastApiUp ? "UP" : "DOWN"}`);

    // Test D: Simultaneous real file uploads by Student 1 & Student 2
    const sampleImgPath = path.join(ROOT_DIR, "test-data", "student-answer-sheet.png");
    assert(fs.existsSync(sampleImgPath), `Missing sample file at ${sampleImgPath}`);
    const sampleBuf = fs.readFileSync(sampleImgPath);

    const form1 = new FormData();
    form1.append("examId", String(exam._id));
    form1.append("answerSheetFile", new Blob([sampleBuf], { type: "image/png" }), "student1-sheet.png");

    const form2 = new FormData();
    form2.append("examId", String(exam._id));
    form2.append("answerSheetFile", new Blob([sampleBuf], { type: "image/png" }), "student2-sheet.png");

    const [up1, up2] = await Promise.all([
      apiJson(baseUrl, "POST", "/student/answer-sheet/upload", s1Token, form1),
      apiJson(baseUrl, "POST", "/student/answer-sheet/upload", s2Token, form2),
    ]);
    assert(up1.status === 201, `Upload 1 failed: ${JSON.stringify(up1.json)}`);
    assert(up2.status === 201, `Upload 2 failed: ${JSON.stringify(up2.json)}`);
    const sheet1Id = up1.json.data._id;
    const sheet2Id = up2.json.data._id;
    createdIds.sheets.push(sheet1Id, sheet2Id);
    record("Simultaneous student uploads persisted", true, `sheet1=${sheet1Id}, sheet2=${sheet2Id}`);

    // Test E: Duplicate submission prevention
    const dupForm = new FormData();
    dupForm.append("examId", String(exam._id));
    dupForm.append("answerSheetFile", new Blob([sampleBuf], { type: "image/png" }), "dup.png");
    const dupRes = await apiJson(baseUrl, "POST", "/student/answer-sheet/upload", s1Token, dupForm);
    record("Duplicate submission prevented", dupRes.status === 409, `HTTP ${dupRes.status}: ${dupRes.json?.message}`);

    // Test F: Wait for Automatic Agent to process both sheets (either Awaiting Faculty Review or OCR Failed if Textract token expired)
    const finalSheets = await waitForCondition(async () => {
      const [s1, s2] = await Promise.all([
        AnswerSheet.findById(sheet1Id).lean(),
        AnswerSheet.findById(sheet2Id).lean(),
      ]);
      const c1 = resolveCanonicalSubmissionStatus(s1);
      const c2 = resolveCanonicalSubmissionStatus(s2);
      const terminal1 = [CANONICAL_STATUSES.AWAITING_FACULTY_REVIEW, CANONICAL_STATUSES.OCR_FAILED, CANONICAL_STATUSES.EVALUATION_FAILED].includes(c1);
      const terminal2 = [CANONICAL_STATUSES.AWAITING_FACULTY_REVIEW, CANONICAL_STATUSES.OCR_FAILED, CANONICAL_STATUSES.EVALUATION_FAILED].includes(c2);
      if (terminal1 && terminal2) return { s1, s2, c1, c2 };
      return null;
    }, 180000, 1500);

    assert(finalSheets, "Timed out waiting for Automatic Agent to process sheets");
    record("Automatic Agent processed both submissions", true, `sheet1=${finalSheets.c1}, sheet2=${finalSheets.c2}`);
    record("Real-time SSE events emitted during processing", sseEvents.length > 0, `received ${sseEvents.length} event chunk(s)`);

    // Test G: Check no duplicate Evaluation records
    const evalCount1 = await Evaluation.countDocuments({ answerSheet: sheet1Id, isDeleted: false });
    assert(evalCount1 <= 1, `Duplicate evaluations found: ${evalCount1}`);
    record("No duplicate Evaluation records created", evalCount1 <= 1, `count=${evalCount1}`);

    // Test H: If OCR failed (e.g. Textract token expired), verify OCR Failed status & error message, then test AI Evaluation + Faculty Review flow on a verified OCR sheet
    if (finalSheets.c1 === CANONICAL_STATUSES.OCR_FAILED) {
      record("OCR failure properly detected & logged", Boolean(finalSheets.s1.errorMessage), finalSheets.s1.errorMessage);
      // Simulate faculty OCR correction on sheet1 to test AI evaluation -> Faculty Review -> Reject -> Approve end-to-end
      await AnswerSheet.findByIdAndUpdate(sheet1Id, {
        $set: {
          ocrStatus: "completed",
          processingStatus: "completed",
          hasLowConfidenceOcr: true,
          lowConfidenceQuestions: [2],
          answers: [
            {
              questionId: exam.questions[0]._id,
              recognizedText: "Process scheduling selects ready processes for CPU execution to maximize CPU utilization and throughput and minimize turnaround time.",
              originalOcrText: "Process scheduling selects ready processes for CPU execution.",
              confidence: 0.92,
              hwrStatus: "Completed",
            },
            {
              questionId: exam.questions[1]._id,
              recognizedText: "Virtual memory separates logical memory from physical memory.",
              originalOcrText: "Virtual memory separates logical memory.",
              confidence: 0.65,
              needsReview: true,
              hwrStatus: "LowConfidence",
            },
          ],
        },
      });
      enqueueAutoEvaluation(sheet1Id);
      const evaluated = await waitForCondition(async () => {
        const s = await AnswerSheet.findById(sheet1Id).lean();
        const cs = resolveCanonicalSubmissionStatus(s);
        return cs === CANONICAL_STATUSES.AWAITING_FACULTY_REVIEW ? s : null;
      }, 30000, 500);
      record("AI Evaluation completed after OCR", Boolean(evaluated), `marks=${evaluated?.evaluationSummary?.totalAwardedMarks}/${evaluated?.evaluationSummary?.totalMaximumMarks}`);
    } else if (finalSheets.c1 === CANONICAL_STATUSES.AWAITING_FACULTY_REVIEW) {
      record("Live FastAPI + Textract OCR + AI Evaluation succeeded", true, `marks=${finalSheets.s1.evaluationSummary?.totalAwardedMarks}/${finalSheets.s1.evaluationSummary?.totalMaximumMarks}`);
    } else {
      record("Live FastAPI OCR + AI Evaluation succeeded", false, `unexpected status=${finalSheets.c1}, err=${finalSheets.s1.evaluationError || finalSheets.s1.errorMessage}`);
    }

    // Test I: Faculty Dashboard counters & Review Queue
    const dashRes = await apiJson(baseUrl, "GET", "/faculty/dashboard", facToken);
    assert(dashRes.status === 200, "Faculty dashboard failed");
    const stats = dashRes.json?.data?.statistics || {};
    record("Faculty Dashboard counters populated", typeof stats.awaitingFacultyReview === "number" && typeof stats.approvedEvaluations === "number", JSON.stringify({
      pendingSubmissions: stats.pendingSubmissions,
      currentlyProcessing: stats.currentlyProcessing,
      awaitingFacultyReview: stats.awaitingFacultyReview,
      approvedEvaluations: stats.approvedEvaluations,
      failedEvaluations: stats.failedEvaluations,
    }));

    const queueRes = await apiJson(baseUrl, "GET", "/faculty/review-queue?status=ALL&limit=20", facToken);
    const queueItem = (queueRes.json?.data || []).find((q) => String(q.answerSheetId) === String(sheet1Id));
    record("Submission visible in Faculty Review Queue with enrollment & canonicalStatus", Boolean(queueItem && queueItem.enrollmentNumber && queueItem.canonicalStatus), `${queueItem?.enrollmentNumber} -> ${queueItem?.canonicalStatus}`);

    // Test J: Faculty OCR correction, mark modification, reject, and approve
    const corrRes = await apiJson(baseUrl, "PATCH", `/answer-sheets/${sheet1Id}/ocr-correction`, facToken, {
      questionNumber: 1,
      correctedText: "Process scheduling selects ready processes for CPU execution to maximize CPU utilization, throughput, and fairness while minimizing turnaround time.",
      reEvaluate: false,
    });
    record("Faculty OCR text correction saved", corrRes.status === 200);

    const modRes = await apiJson(baseUrl, "PATCH", `/faculty/answer-sheets/${sheet1Id}/questions/1/review`, facToken, {
      facultyMarks: 9,
      overrideReason: "Correct concept with different wording",
      comment: "Verified by faculty",
    });
    record("Faculty mark modification saved", modRes.status === 200, modRes.status !== 200 ? JSON.stringify(modRes.json) : "");

    const rejRes = await apiJson(baseUrl, "POST", `/faculty/answer-sheets/${sheet1Id}/reject-review`, facToken, {
      reason: "Needs double check on Q2",
    });
    record("Faculty reject evaluation works", rejRes.status === 200, rejRes.status !== 200 ? JSON.stringify(rejRes.json) : "");

    // Re-start review / approve
    await AnswerSheet.findByIdAndUpdate(sheet1Id, { $set: { reviewStatus: "READY_FOR_FACULTY_REVIEW" } });
    const appRes = await apiJson(baseUrl, "POST", `/faculty/answer-sheets/${sheet1Id}/approve-review`, facToken);
    record("Faculty approve evaluation works", appRes.status === 200);

    // Test K: OCR downtime handling & Reprocess
    const prevOcrUrl = process.env.OCR_SERVICE_URL;
    process.env.OCR_SERVICE_URL = "http://127.0.0.1:59999";
    await AnswerSheet.findByIdAndUpdate(sheet2Id, {
      $set: {
        ocrStatus: "pending",
        processingStatus: "uploaded",
        evaluationStatus: "READY_FOR_EVALUATION",
        reviewStatus: "NOT_READY",
        "agentLock.lockedAt": null,
        "agentLock.attempts": 2,
      },
    });
    const { processAnswerSheetBackground } = await import("../services/answerSheet.service.js");
    await processAnswerSheetBackground(sheet2Id, null, "image/png", "student2-sheet.png", exam._id, s2User._id, s2User._id, { skipAutoEvalQueue: true });
    const downSheet = await AnswerSheet.findById(sheet2Id).lean();
    if (prevOcrUrl === undefined) delete process.env.OCR_SERVICE_URL;
    else process.env.OCR_SERVICE_URL = prevOcrUrl;
    record("OCR service downtime transitions to OCR Failed", resolveCanonicalSubmissionStatus(downSheet) === CANONICAL_STATUSES.OCR_FAILED, downSheet.errorMessage);

    // Test L: Faculty Reprocess failed submission
    const reprocRes = await apiJson(baseUrl, "POST", `/answer-sheets/${sheet2Id}/retry`, facToken);
    record("Faculty reprocess failed submission accepted", reprocRes.status === 200);

    // Test M: LLM failure handling
    const { default: LlmProviderFactory } = await import("../services/ai/providers/providerFactory.js");
    const origGetProvider = LlmProviderFactory.getProvider;
    LlmProviderFactory.getProvider = () => ({
      evaluate: async () => {
        throw new Error("401 invalid_api_key: Simulated LLM API failure");
      },
    });
    await AnswerSheet.findByIdAndUpdate(sheet2Id, {
      $set: {
        ocrStatus: "completed",
        processingStatus: "completed",
        evaluationStatus: "READY_FOR_EVALUATION",
        evaluationStartedAt: null,
        "agentLock.lockedAt": null,
      },
    });
    const { default: evalPipeline } = await import("../services/ai/evaluationPipeline.service.js");
    await evalPipeline.queueEvaluation(sheet2Id, facUser._id, { reEvaluate: true });
    const llmFailed = await waitForCondition(async () => {
      const s = await AnswerSheet.findById(sheet2Id).lean();
      return resolveCanonicalSubmissionStatus(s) === CANONICAL_STATUSES.EVALUATION_FAILED ? s : null;
    }, 15000, 500);
    LlmProviderFactory.getProvider = origGetProvider;
    record("LLM API failure transitions to Evaluation Failed", Boolean(llmFailed), llmFailed?.evaluationError || "");

    // Test N: Server restart recovery simulation
    await AnswerSheet.findByIdAndUpdate(sheet2Id, {
      $set: {
        ocrStatus: "processing",
        processingStatus: "processing",
        "agentLock.lockedBy": "dead-pid",
        "agentLock.lockedAt": new Date(),
      },
    });
    const recovered = await recoverAndStartAutoAgent();
    const afterRec = await AnswerSheet.findById(sheet2Id).lean();
    record("Server restart recovery resets & re-queues interrupted jobs", recovered >= 1 && afterRec.ocrStatus !== "processing", `recovered=${recovered}, ocrStatus=${afterRec.ocrStatus}`);

    sseReq.destroy();
  } finally {
    // Cleanup test records
    if (createdIds.sheets.length) {
      await Evaluation.deleteMany({ answerSheet: { $in: createdIds.sheets } });
      await AnswerSheet.deleteMany({ _id: { $in: createdIds.sheets } });
    }
    if (createdIds.keys.length) await AnswerKey.deleteMany({ _id: { $in: createdIds.keys } });
    if (createdIds.exams.length) await Exam.deleteMany({ _id: { $in: createdIds.exams } });
    if (createdIds.subjects.length) await Subject.deleteMany({ _id: { $in: createdIds.subjects } });
    if (createdIds.courses.length) await Course.deleteMany({ _id: { $in: createdIds.courses } });
    if (createdIds.depts.length) await Department.deleteMany({ _id: { $in: createdIds.depts } });
    if (createdIds.users.length) await User.deleteMany({ _id: { $in: createdIds.users } });

    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
  }

  const failed = RESULTS.filter((r) => !r.passed);
  console.log(`\n=== SUMMARY: ${RESULTS.length - failed.length}/${RESULTS.length} PASSED ===`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("E2E Test Suite Error:", err);
  process.exit(1);
});

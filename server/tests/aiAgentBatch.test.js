import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

import AiAgentTask from "../src/models/AiAgentTask.js";
import AiAgentSettings from "../src/models/AiAgentSettings.js";
import AnswerSheet from "../src/models/AnswerSheet.js";
import AnswerKey from "../src/models/AnswerKey.js";
import ReferenceAnswer from "../src/models/ReferenceAnswer.js";
import Exam from "../src/models/Exam.js";
import Evaluation from "../src/models/Evaluation.js";
import Subject from "../src/models/Subject.js";
import Course from "../src/models/Course.js";
import Department from "../src/models/Department.js";
import User from "../src/models/User.js";
import aiAgentService from "../src/services/aiAgent.service.js";

const oid = () => new mongoose.Types.ObjectId();

function chainable(value) {
  const q = {
    select() { return q; },
    populate() { return q; },
    sort() { return q; },
    skip() { return q; },
    limit() { return q; },
    lean() { return Promise.resolve(value); },
    then(resolve, reject) {
      return Promise.resolve(value).then(resolve, reject);
    },
  };
  return q;
}

test("AiAgentTask schema stores examId, answerKeyId, previousYearAnswerSheetIds, and batchId", () => {
  const facultyId = oid();
  const examId = oid();
  const answerSheetId = oid();
  const answerKeyId = oid();
  const prev1 = oid();
  const prev2 = oid();

  const doc = new AiAgentTask({
    facultyId,
    examId,
    answerSheetId,
    answerKeyId,
    previousYearAnswerSheetIds: [prev1, prev2],
    batchId: "batch_abc123",
  });

  const err = doc.validateSync();
  assert.equal(err, undefined);
  assert.equal(String(doc.examId), String(examId));
  assert.equal(String(doc.answerKeyId), String(answerKeyId));
  assert.deepEqual(doc.previousYearAnswerSheetIds.map(String), [String(prev1), String(prev2)]);
  assert.equal(doc.batchId, "batch_abc123");
});

test("Examination-wise workspace & batch evaluation scenarios", async (t) => {
  const facultyId = oid();
  const otherFacultyId = oid();
  const subjectId = oid();
  const exam1Id = oid();
  const exam2Id = oid();
  const key1Id = oid();
  const key2Id = oid();
  const unapprovedKeyId = oid();
  const prevSheet1Id = oid();
  const prevSheet2Id = oid();

  const student1 = { _id: oid(), name: "Alice", email: "alice@test.com", rollNumber: "CS101" };
  const student2 = { _id: oid(), name: "Bob", email: "bob@test.com", rollNumber: "CS102" };
  const student3 = { _id: oid(), name: "Charlie", email: "charlie@test.com", rollNumber: "CS103" };
  const student4 = { _id: oid(), name: "Diana", email: "diana@test.com", rollNumber: "CS104" };
  const student5 = { _id: oid(), name: "Evan", email: "evan@test.com", rollNumber: "CS105" };
  const student6 = { _id: oid(), name: "Fiona", email: "fiona@test.com", rollNumber: "CS106" };

  const exam1Sheets = [
    // 1. Pending (eligible)
    {
      _id: oid(),
      exam: exam1Id,
      student: student1,
      uploadedFileName: "alice_exam1.pdf",
      ocrStatus: "completed",
      processingStatus: "completed",
      evaluationStatus: "READY_FOR_EVALUATION",
      answers: [{ questionId: oid(), recognizedText: "Answer 1", confidence: 0.92 }],
      submittedAt: new Date("2026-12-01T10:00:00Z"),
    },
    // 2. Duplicate older submission by student1 (should be skipped in batch)
    {
      _id: oid(),
      exam: exam1Id,
      student: student1,
      uploadedFileName: "alice_exam1_old.pdf",
      ocrStatus: "completed",
      processingStatus: "completed",
      evaluationStatus: "READY_FOR_EVALUATION",
      answers: [{ questionId: oid(), recognizedText: "Old Answer", confidence: 0.9 }],
      submittedAt: new Date("2026-12-01T09:00:00Z"),
    },
    // 3. Completed (must NOT be re-evaluated by default)
    {
      _id: oid(),
      exam: exam1Id,
      student: student2,
      uploadedFileName: "bob_exam1.pdf",
      ocrStatus: "completed",
      processingStatus: "completed",
      evaluationStatus: "EVALUATION_COMPLETED",
      evaluationSummary: { evaluatedQuestions: 2, totalAwardedMarks: 18, totalMaximumMarks: 20 },
      answers: [{ questionId: oid(), recognizedText: "Answer 2", confidence: 0.95 }],
      submittedAt: new Date("2026-12-01T10:05:00Z"),
    },
    // 4. Review Required (must NOT be re-evaluated by default)
    {
      _id: oid(),
      exam: exam1Id,
      student: student3,
      uploadedFileName: "charlie_exam1.pdf",
      ocrStatus: "completed",
      processingStatus: "completed",
      evaluationStatus: "READY_FOR_FACULTY_REVIEW",
      evaluationSummary: { evaluatedQuestions: 2, totalAwardedMarks: 14, totalMaximumMarks: 20 },
      answers: [{ questionId: oid(), recognizedText: "Answer 3", confidence: 0.61 }],
      submittedAt: new Date("2026-12-01T10:10:00Z"),
    },
    // 5. Failed evaluation
    {
      _id: oid(),
      exam: exam1Id,
      student: student4,
      uploadedFileName: "diana_exam1.pdf",
      ocrStatus: "completed",
      processingStatus: "completed",
      evaluationStatus: "EVALUATION_FAILED",
      answers: [{ questionId: oid(), recognizedText: "Answer 4", confidence: 0.88 }],
      submittedAt: new Date("2026-12-01T10:15:00Z"),
    },
    // 6. Failed OCR (Pending eval, must be skipped with reason)
    {
      _id: oid(),
      exam: exam1Id,
      student: student5,
      uploadedFileName: "evan_exam1.pdf",
      ocrStatus: "failed",
      processingStatus: "failed",
      evaluationStatus: "READY_FOR_EVALUATION",
      answers: [],
      submittedAt: new Date("2026-12-01T10:20:00Z"),
    },
    // 7. Processing
    {
      _id: oid(),
      exam: exam1Id,
      student: student6,
      uploadedFileName: "fiona_exam1.pdf",
      ocrStatus: "completed",
      processingStatus: "completed",
      evaluationStatus: "AI_EVALUATING",
      answers: [{ questionId: oid(), recognizedText: "Answer 6", confidence: 0.91 }],
      submittedAt: new Date("2026-12-01T10:25:00Z"),
    },
  ];

  const exam2Sheets = [
    {
      _id: oid(),
      exam: exam2Id,
      student: student2,
      uploadedFileName: "bob_exam2.pdf",
      ocrStatus: "completed",
      processingStatus: "completed",
      evaluationStatus: "READY_FOR_EVALUATION",
      answers: [{ questionId: oid(), recognizedText: "Exam2 Answer", confidence: 0.9 }],
      submittedAt: new Date("2026-12-02T10:00:00Z"),
    },
  ];

  const createdTasks = [];
  const activeTaskSheetIds = new Set();

  // Stub Mongoose models using t.mock.method
  t.mock.method(User, "findById", (id) =>
    chainable({
      _id: id,
      role: "faculty",
      department: null,
    })
  );
  t.mock.method(Subject, "find", (filter) => {
    if (String(filter?.faculty) === String(facultyId)) {
      return chainable([{ _id: subjectId }]);
    }
    return chainable([]);
  });
  t.mock.method(Course, "find", () => chainable([]));
  t.mock.method(Department, "find", () => chainable([]));
  t.mock.method(Exam, "find", (filter) => {
    const subjIds = filter?.$or?.[1]?.subject?.$in || filter?.subject?.$in || [];
    if (subjIds.some((s) => String(s) === String(subjectId))) {
      return chainable([{ _id: exam1Id }, { _id: exam2Id }]);
    }
    return chainable([]);
  });
  t.mock.method(Exam, "findOne", (filter) => {
    if (String(filter?._id) === String(exam1Id)) {
      return chainable({
        _id: exam1Id,
        title: "Midterm CS",
        subject: subjectId,
        subjectName: "Computer Science",
        totalMarks: 20,
        questions: [{ _id: oid(), questionNumber: 1, maximumMarks: 20 }],
        status: "Published",
      });
    }
    if (String(filter?._id) === String(exam2Id)) {
      return chainable({
        _id: exam2Id,
        title: "Final CS",
        subject: subjectId,
        subjectName: "Computer Science",
        totalMarks: 50,
        questions: [{ _id: oid(), questionNumber: 1, maximumMarks: 50 }],
        status: "Published",
      });
    }
    return chainable(null);
  });

  t.mock.method(AnswerSheet, "find", (filter) => {
    if (String(filter?.exam) === String(exam1Id)) return chainable(exam1Sheets);
    if (String(filter?.exam) === String(exam2Id)) return chainable(exam2Sheets);
    return chainable([]);
  });

  t.mock.method(AnswerKey, "find", (filter) => {
    if (String(filter?.examId) === String(exam1Id)) {
      return chainable([
        { _id: key1Id, examId: exam1Id, fileName: "CS_Midterm_Key.pdf", version: 1, uploadStatus: "Approved", isActive: true },
        { _id: unapprovedKeyId, examId: exam1Id, fileName: "Draft_Key.pdf", version: 2, uploadStatus: "Ready for Review", isActive: false },
      ]);
    }
    if (String(filter?.examId) === String(exam2Id)) {
      return chainable([
        { _id: key2Id, examId: exam2Id, fileName: "CS_Final_Key.pdf", version: 1, uploadStatus: "Approved", isActive: true },
      ]);
    }
    return chainable([]);
  });

  t.mock.method(AnswerKey, "findById", (id) => {
    if (String(id) === String(key1Id)) {
      return chainable({ _id: key1Id, examId: exam1Id, uploadStatus: "Approved", isActive: true });
    }
    if (String(id) === String(key2Id)) {
      return chainable({ _id: key2Id, examId: exam2Id, uploadStatus: "Approved", isActive: true });
    }
    if (String(id) === String(unapprovedKeyId)) {
      return chainable({ _id: unapprovedKeyId, examId: exam1Id, uploadStatus: "Ready for Review", isActive: false });
    }
    return chainable(null);
  });

  t.mock.method(ReferenceAnswer, "find", () =>
    chainable([
      {
        _id: prevSheet1Id,
        examId: exam1Id,
        subjectId,
        academicYear: "2024-25",
        sourceFile: { filename: "prev_year_topper_2024.pdf" },
        verificationStatus: "APPROVED",
        processingStatus: "APPROVED",
        questions: [{ questionNumber: 1 }],
      },
      {
        _id: prevSheet2Id,
        examId: exam1Id,
        subjectId,
        academicYear: "2023-24",
        sourceFile: { filename: "prev_year_sample_2023.pdf" },
        verificationStatus: "APPROVED",
        processingStatus: "APPROVED",
        questions: [{ questionNumber: 1 }],
      },
    ])
  );
  t.mock.method(ReferenceAnswer, "countDocuments", (filter) => {
    const ids = filter?._id?.$in || [];
    return Promise.resolve(ids.length);
  });

  t.mock.method(Evaluation, "find", () => chainable([]));

  t.mock.method(AiAgentSettings, "findOne", () =>
    chainable({
      facultyId,
      autoRunOcr: true,
      confidenceThreshold: 0.75,
      autoRetryOnFailure: false,
      maxRetries: 2,
      strictness: "balanced",
      useReferenceAnswers: true,
    })
  );

  t.mock.method(AiAgentTask, "find", (filter) => {
    const matching = createdTasks.filter((task) => String(task.examId) === String(filter?.examId));
    return chainable(matching);
  });

  t.mock.method(AiAgentTask, "create", async (payload) => {
    const sheetKey = String(payload.answerSheetId);
    if (activeTaskSheetIds.has(sheetKey)) {
      const dupErr = new Error("E11000 duplicate key error");
      dupErr.code = 11000;
      throw dupErr;
    }
    activeTaskSheetIds.add(sheetKey);
    const created = {
      ...payload,
      _id: oid(),
      createdAt: new Date(),
    };
    createdTasks.push(created);
    return created;
  });

  // Prevent background executeTask from hitting real DB after creation
  t.mock.method(AiAgentTask, "findOneAndUpdate", async () => null);

  const facultyUser = { _id: facultyId, role: "faculty" };
  const unauthorizedUser = { _id: otherFacultyId, role: "faculty" };

  // 1 & 3. Selecting exam1 loads all its sheets & accurate counts
  const ws1 = await aiAgentService.getExamWorkspace(String(exam1Id), facultyUser);
  assert.equal(ws1.answerSheets.length, 7);
  assert.equal(ws1.counts.total, 7);
  assert.equal(ws1.counts.pending, 3); // student1 newest, student1 old dup, student5 (failed OCR, pending eval)
  assert.equal(ws1.counts.processing, 1); // student6
  assert.equal(ws1.counts.completed, 1); // student2
  assert.equal(ws1.counts.failed, 1); // student4
  assert.equal(ws1.counts.reviewRequired, 1); // student3
  assert.equal(
    ws1.counts.pending +
      ws1.counts.processing +
      ws1.counts.completed +
      ws1.counts.failed +
      ws1.counts.reviewRequired,
    ws1.counts.total
  );
  assert.equal(ws1.answerKeys.length, 2);
  assert.equal(ws1.previousYearSheets.length, 2);

  // 2. Switching to exam2 refreshes list and counts
  const ws2 = await aiAgentService.getExamWorkspace(String(exam2Id), facultyUser);
  assert.equal(ws2.answerSheets.length, 1);
  assert.equal(ws2.counts.total, 1);
  assert.equal(ws2.counts.pending, 1);
  assert.equal(ws2.counts.completed, 0);

  // 5b. Validate answerKeyId against examId & approval status
  await assert.rejects(
    () =>
      aiAgentService.startBatchEvaluation(
        { examId: String(exam1Id), answerKeyId: String(key2Id) },
        facultyUser
      ),
    (err) => err.statusCode === 400 && /does not belong/i.test(err.message)
  );
  await assert.rejects(
    () =>
      aiAgentService.startBatchEvaluation(
        { examId: String(exam1Id), answerKeyId: String(unapprovedKeyId) },
        facultyUser
      ),
    (err) => err.statusCode === 400 && /Approved/i.test(err.message)
  );

  // 4 & 5. Batch evaluation processes only eligible pending sheets & stores IDs
  const batch1 = await aiAgentService.startBatchEvaluation(
    {
      examId: String(exam1Id),
      answerKeyId: String(key1Id),
      previousYearAnswerSheetIds: [String(prevSheet1Id), String(prevSheet2Id)],
    },
    facultyUser
  );

  assert.equal(batch1.summary.totalExamSheets, 7);
  assert.equal(batch1.summary.queuedCount, 1); // Only student1 newest pending sheet!
  assert.equal(batch1.summary.skippedCount, 6);
  assert.equal(batch1.summary.duplicateCount, 1); // student1 old duplicate
  assert.equal(batch1.summary.alreadyCompletedCount, 2); // student2 completed + student3 review required
  assert.equal(batch1.summary.invalidOrFailedOcrCount, 1); // student5 failed OCR
  assert.equal(batch1.summary.alreadyProcessingCount, 1); // student6 processing

  assert.equal(batch1.queuedTasks.length, 1);
  const queuedTask = batch1.queuedTasks[0];
  assert.equal(String(queuedTask.examId), String(exam1Id));
  assert.equal(String(queuedTask.answerKeyId), String(key1Id));
  assert.deepEqual(
    queuedTask.previousYearAnswerSheetIds.map(String),
    [String(prevSheet1Id), String(prevSheet2Id)]
  );
  assert.equal(queuedTask.options.reEvaluate, false);

  // 7. Duplicate batch request does NOT create duplicate evaluations
  const batch2 = await aiAgentService.startBatchEvaluation(
    {
      examId: String(exam1Id),
      answerKeyId: String(key1Id),
      previousYearAnswerSheetIds: [String(prevSheet1Id)],
    },
    facultyUser
  );
  assert.equal(batch2.summary.queuedCount, 0);
  assert.equal(batch2.summary.skippedCount, 7);

  // 8. Unauthorized user cannot access workspace or start batch evaluation
  await assert.rejects(
    () => aiAgentService.getExamWorkspace(String(exam1Id), unauthorizedUser),
    (err) => err.statusCode === 403
  );
  await assert.rejects(
    () =>
      aiAgentService.startBatchEvaluation(
        { examId: String(exam1Id), answerKeyId: String(key1Id) },
        unauthorizedUser
      ),
    (err) => err.statusCode === 403
  );

  // Flush setImmediate background callbacks while mocks are active
  await new Promise((r) => setImmediate(r));
});

test("retryTask re-queues a Failed task and prevents duplicate active retry", async (t) => {
  const facultyId = oid();
  const taskId = oid();
  const sheetId = oid();

  const failedTaskDoc = {
    _id: taskId,
    facultyId,
    answerSheetId: sheetId,
    status: "Failed",
    currentStage: "failed",
    progress: 40,
    lastError: "OCR timeout",
    failedStage: "ocr_retrieval",
    completedAt: new Date(),
    lockedAt: null,
    logs: [],
    async save() {
      return this;
    },
  };

  t.mock.method(AiAgentTask, "findById", () => chainable(failedTaskDoc));
  t.mock.method(AiAgentTask, "findOne", () => chainable(null));
  t.mock.method(AiAgentTask, "findOneAndUpdate", async () => null);

  const retried = await aiAgentService.retryTask(String(taskId), { _id: facultyId, role: "faculty" });
  assert.equal(retried.status, "Pending");
  assert.equal(retried.currentStage, "queued");
  assert.equal(retried.progress, 0);
  assert.equal(retried.lastError, null);
  assert.ok(retried.logs.some((l) => /Manual retry requested/i.test(l.message)));

  // Calling retry again while Pending should throw 409 Conflict
  await assert.rejects(
    () => aiAgentService.retryTask(String(taskId), { _id: facultyId, role: "faculty" }),
    (err) => err.statusCode === 409
  );

  await new Promise((r) => setImmediate(r));
});

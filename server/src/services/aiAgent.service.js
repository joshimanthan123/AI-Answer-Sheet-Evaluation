import mongoose from "mongoose";
import crypto from "crypto";
import AiAgentTask from "../models/AiAgentTask.js";
import AiAgentSettings from "../models/AiAgentSettings.js";
import AnswerSheet from "../models/AnswerSheet.js";
import AnswerKey from "../models/AnswerKey.js";
import ReferenceAnswer from "../models/ReferenceAnswer.js";
import Exam from "../models/Exam.js";
import Evaluation from "../models/Evaluation.js";
import answerSheetService from "./answerSheet.service.js";
import evaluationPipelineService from "./ai/evaluationPipeline.service.js";
import facultyReviewService from "./facultyReview.service.js";
import { emitSubmissionUpdate } from "./realtimeEvents.service.js";
import {
  getFacultyAccessibleExamAndSubjectIds,
  isFacultyAuthorizedForAnswerSheet,
} from "../utils/facultyAccess.js";
import ApiError from "../utils/ApiError.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import logger from "../utils/logger.js";

const OCR_DONE_STATUSES = new Set(["completed", "COMPLETED", "Digital (Direct)"]);
const EVAL_PROCESSING_STATUSES = new Set([
  "QUEUED_FOR_EVALUATION",
  "LOADING_ANSWER_KEY",
  "BUILDING_PROMPT",
  "AI_EVALUATING",
  "VALIDATING_RESULT",
]);
const EVAL_REVIEW_STATUSES = new Set([
  "PARTIALLY_EVALUATED",
  "READY_FOR_FACULTY_REVIEW",
  "ready_for_finalization",
]);
const REVIEW_ACTION_STATUSES = new Set([
  "READY_FOR_FACULTY_REVIEW",
  "FACULTY_REVIEW_IN_PROGRESS",
  "REVISION_REQUIRED",
]);
const EVAL_COMPLETED_STATUSES = new Set([
  "AI_COMPLETED",
  "AI_EVALUATED",
  "EVALUATION_COMPLETED",
  "FINALIZED",
  "PUBLISHED",
  "completed",
  "finalized",
]);
const EVAL_DONE_STATUSES = new Set([
  ...EVAL_COMPLETED_STATUSES,
  ...EVAL_REVIEW_STATUSES,
]);
const EVAL_FAILED_STATUSES = new Set(["FAILED", "failed", "EVALUATION_FAILED", "ERROR"]);

function normalizeOcrStatus(sheet) {
  const ocrLower = String(sheet?.ocrStatus || "").toLowerCase();
  const procLower = String(sheet?.processingStatus || "").toLowerCase();

  if (
    OCR_DONE_STATUSES.has(sheet?.ocrStatus) ||
    procLower === "completed" ||
    procLower === "ready_for_evaluation"
  ) {
    return "Completed";
  }
  if (ocrLower === "failed" || procLower === "failed") {
    return "Failed";
  }
  if (ocrLower === "processing" || procLower === "processing") {
    return "Processing";
  }
  return "Pending";
}

function normalizeEvaluationStatus(sheet, activeTask, latestTask) {
  const evalStatus = sheet?.evaluationStatus || "";
  const reviewStatus = sheet?.reviewStatus || "";

  if (activeTask?.status === "Processing" || EVAL_PROCESSING_STATUSES.has(evalStatus)) {
    return "Processing";
  }
  if (
    EVAL_REVIEW_STATUSES.has(evalStatus) ||
    REVIEW_ACTION_STATUSES.has(reviewStatus) ||
    (latestTask?.status === "Review Required" && latestTask?.facultyApproval?.status !== "approved")
  ) {
    return "Review Required";
  }
  if (EVAL_COMPLETED_STATUSES.has(evalStatus) || latestTask?.status === "Completed") {
    return "Completed";
  }
  if (EVAL_FAILED_STATUSES.has(evalStatus) || latestTask?.status === "Failed") {
    return "Failed";
  }
  return "Pending";
}

function resolveSheetMarks(sheet, evaluation, latestTask, examTotalMarks = 0) {
  const normStatus = normalizeEvaluationStatus(sheet, null, latestTask);
  if (evaluation && (normStatus === "Completed" || normStatus === "Review Required" || evaluation.obtainedMarks > 0)) {
    return {
      obtainedMarks: Number(evaluation.obtainedMarks ?? 0),
      totalMarks: Number(evaluation.totalMarks ?? examTotalMarks ?? 0),
    };
  }
  if (sheet?.evaluationSummary?.evaluatedQuestions > 0) {
    return {
      obtainedMarks: Number(sheet.evaluationSummary.totalAwardedMarks ?? 0),
      totalMarks: Number(sheet.evaluationSummary.totalMaximumMarks ?? examTotalMarks ?? 0),
    };
  }
  if (latestTask?.resultSummary?.questionsEvaluated > 0) {
    return {
      obtainedMarks: Number(latestTask.resultSummary.totalMarksAwarded ?? 0),
      totalMarks: Number(latestTask.resultSummary.totalMaxMarks ?? examTotalMarks ?? 0),
    };
  }
  return null;
}

const inFlightTasks = new Set();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isAdminUser = (user) => user?.role === "admin";

async function appendLog(taskId, level, stage, message, details = null) {
  await AiAgentTask.updateOne(
    { _id: taskId },
    {
      $push: {
        logs: {
          timestamp: new Date(),
          level,
          stage,
          message,
          details,
        },
      },
    }
  );
}

async function ensureFacultyScopeFilter(user) {
  if (isAdminUser(user)) return {};
  return { facultyId: user._id };
}

async function getOrCreateSettings(facultyId) {
  let settings = await AiAgentSettings.findOne({ facultyId }).lean();
  if (!settings) {
    const created = await AiAgentSettings.create({ facultyId });
    settings = created.toObject();
  }
  return settings;
}

async function waitForOcrCompletion(answerSheetId, taskId, timeoutMs = 10 * 60 * 1000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const sheet = await AnswerSheet.findById(answerSheetId)
      .select("ocrStatus processingStatus errorMessage answers digital_answers")
      .lean();
    if (!sheet) {
      throw new Error("Answer sheet no longer exists.");
    }
    const ocrLower = String(sheet.ocrStatus || "").toLowerCase();
    const procLower = String(sheet.processingStatus || "").toLowerCase();

    if (OCR_DONE_STATUSES.has(sheet.ocrStatus) || procLower === "completed" || procLower === "ready_for_evaluation") {
      return sheet;
    }
    if (ocrLower === "failed" || procLower === "failed") {
      throw new Error(sheet.errorMessage || "OCR processing failed for this answer sheet.");
    }
    await sleep(2000);
  }
  throw new Error("Timed out waiting for OCR extraction to complete.");
}

async function waitForEvaluationCompletion(answerSheetId, timeoutMs = 10 * 60 * 1000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const sheet = await AnswerSheet.findById(answerSheetId)
      .select("evaluationStatus evaluationError evaluationProgress evaluationCurrentStep evaluationId")
      .lean();
    if (!sheet) {
      throw new Error("Answer sheet no longer exists.");
    }
    if (EVAL_DONE_STATUSES.has(sheet.evaluationStatus)) {
      return sheet;
    }
    if (EVAL_FAILED_STATUSES.has(sheet.evaluationStatus)) {
      throw new Error(sheet.evaluationError || "AI evaluation pipeline failed.");
    }
    await sleep(2000);
  }
  throw new Error("Timed out waiting for AI evaluation pipeline to finish.");
}

function extractAnswersCount(sheet) {
  const structured = Array.isArray(sheet?.answers)
    ? sheet.answers.filter((a) => a.recognizedText || a.verifiedText || a.handwrittenData)
    : [];
  if (structured.length > 0) {
    const confs = structured
      .map((a) => Number(a.confidence))
      .filter((n) => Number.isFinite(n) && n > 0);
    const avg = confs.length ? Number((confs.reduce((s, v) => s + v, 0) / confs.length).toFixed(3)) : 0;
    return { count: structured.length, avgConfidence: avg };
  }
  const digital = Array.isArray(sheet?.digital_answers)
    ? sheet.digital_answers.filter((a) => a.text || a.answer_text || a.recognizedText)
    : [];
  const confs = digital
    .map((a) => Number(a.confidence))
    .filter((n) => Number.isFinite(n) && n > 0);
  const avg = confs.length ? Number((confs.reduce((s, v) => s + v, 0) / confs.length).toFixed(3)) : 0;
  return { count: digital.length, avgConfidence: avg };
}

function buildResultSummary(evaluation, confidenceThreshold) {
  const qEvals = Array.isArray(evaluation?.questions)
    ? evaluation.questions
    : Array.isArray(evaluation?.questionEvaluations)
      ? evaluation.questionEvaluations
      : [];
  const sumAwarded = qEvals.reduce((sum, q) => sum + Number(q.facultyMarks ?? q.aiMarks ?? q.aiAwardedMarks ?? 0), 0);
  const sumMax = qEvals.reduce((sum, q) => sum + Number(q.maximumMarks || 0), 0);
  const totalMarksAwarded = Number(
    evaluation?.obtainedMarks ?? evaluation?.totalAiMarks ?? evaluation?.finalMarks ?? sumAwarded
  );
  const totalMaxMarks = Number(evaluation?.totalMarks ?? evaluation?.totalMaxMarks ?? sumMax);
  const percentage =
    evaluation?.percentage !== undefined
      ? Number(evaluation.percentage)
      : totalMaxMarks > 0
        ? Number(((totalMarksAwarded / totalMaxMarks) * 100).toFixed(2))
        : 0;

  const confValues = qEvals
    .map((q) => {
      const c = Number(q.confidence ?? q.aiEvaluation?.confidence);
      if (!Number.isFinite(c)) return null;
      return c > 1 ? c / 100 : c;
    })
    .filter((v) => v !== null);

  const averageConfidence = confValues.length
    ? Number((confValues.reduce((sum, v) => sum + v, 0) / confValues.length).toFixed(3))
    : 0;

  const missingConceptsCount = qEvals.reduce((sum, q) => {
    const mc = Array.isArray(q.missingConcepts) && q.missingConcepts.length
      ? q.missingConcepts
      : Array.isArray(q.aiEvaluation?.missingConcepts)
        ? q.aiEvaluation.missingConcepts
        : [];
    return sum + mc.length;
  }, 0);

  const reviewReasons = [];
  if (averageConfidence > 0 && averageConfidence < confidenceThreshold) {
    reviewReasons.push(
      `Average evaluation confidence (${Math.round(averageConfidence * 100)}%) is below threshold (${Math.round(confidenceThreshold * 100)}%).`
    );
  }
  const borderlineQs = qEvals.filter((q) => q.borderlineEvaluation?.isBorderline);
  if (borderlineQs.length > 0) {
    reviewReasons.push(`${borderlineQs.length} question(s) flagged as borderline for faculty review.`);
  }
  const failedQs = qEvals.filter((q) => q.status === "failed");
  if (failedQs.length > 0) {
    reviewReasons.push(`${failedQs.length} question(s) had partial evaluation warnings.`);
  }

  return {
    totalMarksAwarded,
    totalMaxMarks,
    percentage,
    averageConfidence,
    questionsEvaluated: qEvals.length,
    missingConceptsCount,
    requiresReview: reviewReasons.length > 0,
    reviewReasons,
  };
}

export async function executeTask(taskId) {
  const key = String(taskId);
  if (inFlightTasks.has(key)) return;
  inFlightTasks.add(key);

  let currentStage = "queued";

  try {
    const claimed = await AiAgentTask.findOneAndUpdate(
      { _id: taskId, status: "Pending" },
      {
        $set: {
          status: "Processing",
          currentStage: "ocr_retrieval",
          progress: 10,
          startedAt: new Date(),
          lockedAt: new Date(),
          lastError: null,
          failedStage: null,
        },
        $inc: { attempts: 1 },
      },
      { new: true }
    );

    if (!claimed) {
      return;
    }

    await appendLog(taskId, "info", "queued", `Task started (attempt #${claimed.attempts}).`);

    // Stage 1: Retrieve OCR-extracted answers
    currentStage = "ocr_retrieval";
    await AiAgentTask.updateOne({ _id: taskId }, { $set: { currentStage, progress: 20 } });
    await appendLog(taskId, "info", currentStage, "Checking OCR status and retrieving extracted student answers.");

    let sheet = await AnswerSheet.findOne({ _id: claimed.answerSheetId, isDeleted: false }).lean();
    if (!sheet) {
      throw new Error("Answer sheet not found.");
    }

    const ocrDone =
      OCR_DONE_STATUSES.has(sheet.ocrStatus) ||
      ["completed", "ready_for_evaluation"].includes(String(sheet.processingStatus || "").toLowerCase());

    if (!ocrDone) {
      if (!claimed.options?.autoRunOcr) {
        throw new Error("OCR is not completed for this answer sheet and auto-run OCR is disabled.");
      }
      const procLower = String(sheet.processingStatus || "").toLowerCase();
      const ocrLower = String(sheet.ocrStatus || "").toLowerCase();
      if (procLower !== "processing" && ocrLower !== "processing") {
        await appendLog(taskId, "info", currentStage, "Triggering OCR extraction pipeline for answer sheet.");
        await answerSheetService.retryAnswerSheet(sheet._id, claimed.facultyId, { skipAutoEnqueue: true });
      } else {
        await appendLog(taskId, "info", currentStage, "OCR extraction is already in progress; waiting for completion.");
      }
      sheet = await waitForOcrCompletion(sheet._id, taskId);
    }

    const ocrStats = extractAnswersCount(sheet);
    await AiAgentTask.updateOne(
      { _id: taskId },
      {
        $set: {
          "ocrSummary.ocrStatus": sheet.ocrStatus || "completed",
          "ocrSummary.extractedQuestionCount": ocrStats.count,
          "ocrSummary.averageOcrConfidence": ocrStats.avgConfidence,
          progress: 35,
        },
      }
    );

    if (ocrStats.count === 0) {
      await appendLog(taskId, "warn", currentStage, "OCR completed but no question-wise answers were extracted.");
      await AiAgentTask.updateOne(
        { _id: taskId },
        {
          $set: {
            status: "Review Required",
            currentStage: "completed",
            progress: 100,
            completedAt: new Date(),
            lockedAt: null,
            "resultSummary.requiresReview": true,
            "resultSummary.reviewReasons": ["No usable OCR-extracted answers were found on this answer sheet."],
          },
        }
      );
      return;
    }

    await appendLog(
      taskId,
      "success",
      currentStage,
      `Retrieved ${ocrStats.count} OCR-extracted answer(s) (avg confidence ${Math.round(ocrStats.avgConfidence * 100)}%).`
    );

    // Stage 2: Retrieve reference answers and marking rubrics
    currentStage = "rubric_retrieval";
    await AiAgentTask.updateOne({ _id: taskId }, { $set: { currentStage, progress: 45 } });
    await appendLog(taskId, "info", currentStage, "Loading exam questions, approved answer key, and marking rubrics.");

    const exam = await Exam.findById(claimed.examId).lean();
    if (!exam) {
      throw new Error("Associated examination not found.");
    }

    const [answerKey, refAnswers] = await Promise.all([
      claimed.answerKeyId
        ? AnswerKey.findOne({ _id: claimed.answerKeyId, examId: exam._id }).lean()
        : AnswerKey.findOne({ examId: exam._id, isActive: true, uploadStatus: "Approved" }).lean(),
      Array.isArray(claimed.previousYearAnswerSheetIds) && claimed.previousYearAnswerSheetIds.length > 0
        ? ReferenceAnswer.find({ _id: { $in: claimed.previousYearAnswerSheetIds }, isDeleted: false }).lean()
        : ReferenceAnswer.find({ examId: exam._id, isDeleted: false }).lean(),
    ]);

    const hasExamModelAnswers = Array.isArray(exam.questions) && exam.questions.some((q) => q.modelAnswer || q.evaluationConfig?.modelAnswer);
    if (!answerKey && !hasExamModelAnswers) {
      throw new Error("No approved Answer Key or question model answers found for this exam.");
    }

    const totalMaxMarks = (exam.questions || []).reduce(
      (sum, q) => sum + Number(q.maximumMarks ?? q.marks ?? 0),
      0
    );
    const refSource = answerKey
      ? refAnswers.length > 0
        ? "Approved Answer Key + Reference Answers"
        : "Approved Answer Key"
      : "Exam Question Rubrics";

    await AiAgentTask.updateOne(
      { _id: taskId },
      {
        $set: {
          "rubricSummary.referenceSource": refSource,
          "rubricSummary.questionCount": (exam.questions || []).length,
          "rubricSummary.totalMaxMarks": totalMaxMarks,
          progress: 55,
        },
      }
    );

    await appendLog(
      taskId,
      "success",
      currentStage,
      `Loaded ${refSource} covering ${(exam.questions || []).length} question(s) (${totalMaxMarks} max marks).`
    );

    // Stage 3: Execute question-by-question AI evaluation via existing pipeline
    currentStage = "ai_evaluation";
    await AiAgentTask.updateOne({ _id: taskId }, { $set: { currentStage, progress: 65 } });
    await appendLog(taskId, "info", currentStage, "Running question-by-question AI evaluation pipeline.");

    await evaluationPipelineService.queueEvaluation(claimed.answerSheetId, claimed.facultyId, {
      scope: "FULL_SHEET",
      reEvaluate: Boolean(claimed.options?.reEvaluate),
      answerKeyId: claimed.answerKeyId || null,
      previousYearAnswerSheetIds: claimed.previousYearAnswerSheetIds || [],
    });

    const completedSheet = await waitForEvaluationCompletion(claimed.answerSheetId);

    // Stage 4: Persist and summarize results
    currentStage = "persisting";
    await AiAgentTask.updateOne({ _id: taskId }, { $set: { currentStage, progress: 90 } });

    const evaluation = await Evaluation.findOne({
      $or: [
        ...(completedSheet.evaluationId ? [{ _id: completedSheet.evaluationId }] : []),
        { answerSheet: claimed.answerSheetId },
      ],
    })
      .sort({ updatedAt: -1 })
      .lean();

    if (!evaluation) {
      throw new Error("Evaluation record could not be retrieved after AI pipeline completion.");
    }

    const threshold = Number(claimed.options?.confidenceThreshold ?? 0.75);
    const summary = buildResultSummary(evaluation, threshold);
    const finalStatus = summary.requiresReview ? "Review Required" : "Completed";

    await AiAgentTask.updateOne(
      { _id: taskId },
      {
        $set: {
          evaluationId: evaluation._id,
          status: finalStatus,
          currentStage: "completed",
          progress: 100,
          resultSummary: summary,
          completedAt: new Date(),
          lockedAt: null,
        },
      }
    );

    await appendLog(
      taskId,
      finalStatus === "Review Required" ? "warn" : "success",
      "completed",
      `Evaluation ${finalStatus}: ${summary.totalMarksAwarded}/${summary.totalMaxMarks} marks (${summary.percentage}%), avg confidence ${Math.round(summary.averageConfidence * 100)}%, ${summary.missingConceptsCount} missing concept(s).`
    );

    try {
      emitSubmissionUpdate({
        facultyId: claimed.facultyId,
        answerSheetId: claimed.answerSheetId,
        examId: claimed.examId,
        type: "ai_agent_task_updated",
        status: finalStatus,
      });
    } catch {
      // Non-fatal SSE notification
    }
  } catch (error) {
    const errMsg = error?.message || "Unexpected error during AI Agent evaluation.";
    logger.error(`[AiAgent] Task ${taskId} failed at stage ${currentStage}: ${errMsg}`);

    const taskDoc = await AiAgentTask.findById(taskId).lean();
    const settings = taskDoc ? await AiAgentSettings.findOne({ facultyId: taskDoc.facultyId }).lean() : null;
    const canAutoRetry =
      Boolean(settings?.autoRetryOnFailure) &&
      taskDoc &&
      taskDoc.attempts <= (taskDoc.maxRetries ?? settings.maxRetries ?? 2);

    if (canAutoRetry) {
      await AiAgentTask.updateOne(
        { _id: taskId },
        {
          $set: {
            status: "Pending",
            currentStage: "queued",
            lastError: errMsg,
            failedStage: currentStage,
            lockedAt: null,
          },
        }
      );
      await appendLog(taskId, "warn", currentStage, `Failed (${errMsg}). Auto-retrying...`);
      setTimeout(() => executeTask(taskId), 2000);
    } else {
      await AiAgentTask.updateOne(
        { _id: taskId },
        {
          $set: {
            status: "Failed",
            currentStage: "failed",
            lastError: errMsg,
            failedStage: currentStage,
            completedAt: new Date(),
            lockedAt: null,
          },
        }
      );
      await appendLog(taskId, "error", currentStage, `Task failed: ${errMsg}`);
    }
  } finally {
    inFlightTasks.delete(key);
  }
}

export async function getOverview(user) {
  const scopeFilter = await ensureFacultyScopeFilter(user);
  const [
    totalTasks,
    pendingTasks,
    processingTasks,
    completedTasks,
    failedTasks,
    reviewRequiredTasks,
    approvedTasks,
    completedOrReviewDocs,
    recentTasks,
  ] = await Promise.all([
    AiAgentTask.countDocuments(scopeFilter),
    AiAgentTask.countDocuments({ ...scopeFilter, status: "Pending" }),
    AiAgentTask.countDocuments({ ...scopeFilter, status: "Processing" }),
    AiAgentTask.countDocuments({ ...scopeFilter, status: "Completed" }),
    AiAgentTask.countDocuments({ ...scopeFilter, status: "Failed" }),
    AiAgentTask.countDocuments({ ...scopeFilter, status: "Review Required" }),
    AiAgentTask.countDocuments({ ...scopeFilter, "facultyApproval.status": "approved" }),
    AiAgentTask.find({
      ...scopeFilter,
      status: { $in: ["Completed", "Review Required"] },
      "resultSummary.questionsEvaluated": { $gt: 0 },
    })
      .select("resultSummary.averageConfidence resultSummary.percentage")
      .lean(),
    AiAgentTask.find(scopeFilter)
      .sort({ createdAt: -1 })
      .limit(5)
      .populate("examId", "title subjectName")
      .populate("studentId", "name email")
      .lean(),
  ]);

  const avgConfidence = completedOrReviewDocs.length
    ? Number(
        (
          completedOrReviewDocs.reduce((s, d) => s + Number(d.resultSummary?.averageConfidence || 0), 0) /
          completedOrReviewDocs.length
        ).toFixed(3)
      )
    : 0;

  const avgScorePct = completedOrReviewDocs.length
    ? Number(
        (
          completedOrReviewDocs.reduce((s, d) => s + Number(d.resultSummary?.percentage || 0), 0) /
          completedOrReviewDocs.length
        ).toFixed(1)
      )
    : 0;

  return {
    counts: {
      total: totalTasks,
      pending: pendingTasks,
      processing: processingTasks,
      completed: completedTasks,
      failed: failedTasks,
      reviewRequired: reviewRequiredTasks,
      approved: approvedTasks,
    },
    metrics: {
      averageConfidence: avgConfidence,
      averageScorePercentage: avgScorePct,
    },
    recentTasks,
  };
}

export async function listExamsForAgent(user) {
  let query = { isDeleted: { $ne: true } };
  if (!isAdminUser(user)) {
    const { examIds } = await getFacultyAccessibleExamAndSubjectIds(user._id);
    query = { _id: { $in: examIds }, isDeleted: { $ne: true } };
  }

  const exams = await Exam.find(query)
    .populate("subject", "name code")
    .select("title subject subjectName totalMarks duration examStatus status questions createdAt")
    .sort({ createdAt: -1 })
    .lean();

  const examIds = exams.map((e) => e._id);
  const sheetCounts = await AnswerSheet.aggregate([
    { $match: { exam: { $in: examIds }, isDeleted: false } },
    { $group: { _id: "$exam", count: { $sum: 1 } } },
  ]);
  const countMap = new Map(sheetCounts.map((c) => [String(c._id), c.count]));

  return exams.map((exam) => ({
    _id: exam._id,
    title: exam.title,
    subjectName: exam.subject?.name || exam.subjectName || "General",
    totalMarks: exam.totalMarks,
    questionCount: Array.isArray(exam.questions) ? exam.questions.length : 0,
    answerSheetCount: countMap.get(String(exam._id)) || 0,
    status: exam.examStatus || exam.status,
  }));
}

export async function getExamWorkspace(examId, user) {
  if (!mongoose.Types.ObjectId.isValid(examId)) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Invalid examination ID.");
  }

  if (!isAdminUser(user)) {
    const { examIds } = await getFacultyAccessibleExamAndSubjectIds(user._id);
    const allowed = examIds.some((id) => String(id) === String(examId));
    if (!allowed) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not authorized to access this examination.");
    }
  }

  const exam = await Exam.findOne({ _id: examId, isDeleted: { $ne: true } })
    .populate("subject", "name code")
    .select("title subject subjectName totalMarks duration examStatus status questions answerKeyStatus")
    .lean();

  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Examination not found.");
  }

  const refQuery = exam.subject
    ? { isDeleted: false, $or: [{ examId: exam._id }, { subjectId: exam.subject }] }
    : { isDeleted: false, examId: exam._id };

  const [sheets, answerKeys, previousYearSheets, examTasks] = await Promise.all([
    AnswerSheet.find({ exam: examId, isDeleted: false })
      .populate("student", "name email rollNumber")
      .select(
        "student submissionStatus processingStatus ocrStatus evaluationStatus reviewStatus evaluationSummary evaluationId answers digital_answers submittedAt createdAt uploadedFileName uploadedFileUrl documentReference"
      )
      .sort({ submittedAt: -1, createdAt: -1 })
      .lean(),
    AnswerKey.find({ examId: exam._id })
      .select("fileName version uploadStatus isActive createdAt")
      .sort({ version: -1, createdAt: -1 })
      .lean(),
    ReferenceAnswer.find(refQuery)
      .select("examId subjectId academicYear description sourceFile verificationStatus processingStatus questions createdAt")
      .sort({ createdAt: -1 })
      .lean(),
    AiAgentTask.find({ examId: exam._id })
      .sort({ createdAt: -1 })
      .select("answerSheetId status evaluationId resultSummary facultyApproval lastError createdAt")
      .lean(),
  ]);

  const sheetIds = sheets.map((s) => s._id);
  const evaluations =
    sheetIds.length > 0
      ? await Evaluation.find({ answerSheet: { $in: sheetIds }, isDeleted: false })
          .select("answerSheet obtainedMarks totalMarks percentage evaluationStatus")
          .sort({ updatedAt: -1 })
          .lean()
      : [];

  const evalMap = new Map();
  for (const ev of evaluations) {
    const key = String(ev.answerSheet);
    if (!evalMap.has(key)) evalMap.set(key, ev);
  }

  const activeTaskMap = new Map();
  const latestTaskMap = new Map();
  for (const t of examTasks) {
    const key = String(t.answerSheetId);
    if (!latestTaskMap.has(key)) latestTaskMap.set(key, t);
    if (["Pending", "Processing"].includes(t.status) && !activeTaskMap.has(key)) {
      activeTaskMap.set(key, t);
    }
  }

  const counts = {
    total: sheets.length,
    pending: 0,
    processing: 0,
    completed: 0,
    failed: 0,
    reviewRequired: 0,
  };

  const enrichedSheets = sheets.map((s) => {
    const key = String(s._id);
    const activeTask = activeTaskMap.get(key) || null;
    const latestTask = latestTaskMap.get(key) || null;
    const evaluation = evalMap.get(key) || null;
    const { count } = extractAnswersCount(s);

    const normalizedOcrStatus = normalizeOcrStatus(s);
    const normalizedEvalStatus = normalizeEvaluationStatus(s, activeTask, latestTask);
    const marks = resolveSheetMarks(s, evaluation, latestTask, exam.totalMarks);

    if (normalizedEvalStatus === "Pending") counts.pending += 1;
    else if (normalizedEvalStatus === "Processing") counts.processing += 1;
    else if (normalizedEvalStatus === "Completed") counts.completed += 1;
    else if (normalizedEvalStatus === "Failed") counts.failed += 1;
    else if (normalizedEvalStatus === "Review Required") counts.reviewRequired += 1;

    return {
      _id: s._id,
      student: s.student,
      submissionStatus: s.submissionStatus,
      processingStatus: s.processingStatus,
      ocrStatus: s.ocrStatus,
      evaluationStatus: s.evaluationStatus,
      normalizedOcrStatus,
      normalizedEvaluationStatus: normalizedEvalStatus,
      marks,
      extractedAnswersCount: count,
      uploadedFileName: s.uploadedFileName || "Digital Submission",
      submittedAt: s.submittedAt || s.createdAt,
      activeAgentTaskStatus: activeTask?.status || null,
      activeAgentTaskId: activeTask?._id || null,
      latestTaskId: latestTask?._id || null,
      latestTaskStatus: latestTask?.status || null,
      latestTaskError: latestTask?.lastError || null,
    };
  });

  const hasEmbeddedModelAnswers =
    Array.isArray(exam.questions) &&
    exam.questions.some((q) => q.modelAnswer || q.evaluationConfig?.modelAnswer);

  return {
    exam: {
      _id: exam._id,
      title: exam.title,
      subjectName: exam.subjectName,
      totalMarks: exam.totalMarks,
      questionCount: Array.isArray(exam.questions) ? exam.questions.length : 0,
      status: exam.status,
      hasEmbeddedModelAnswers,
    },
    counts,
    answerSheets: enrichedSheets,
    answerKeys: answerKeys.map((k) => ({
      _id: k._id,
      fileName: k.fileName,
      version: k.version,
      uploadStatus: k.uploadStatus,
      isActive: k.isActive,
      createdAt: k.createdAt,
    })),
    previousYearSheets: previousYearSheets.map((r) => ({
      _id: r._id,
      academicYear: r.academicYear,
      description: r.description,
      filename: r.sourceFile?.filename || "Reference Answer Sheet",
      verificationStatus: r.verificationStatus,
      processingStatus: r.processingStatus,
      questionCount: Array.isArray(r.questions) ? r.questions.length : 0,
      examId: r.examId,
      subjectId: r.subjectId,
    })),
  };
}

export async function listAnswerSheetsForExam(examId, user) {
  const workspace = await getExamWorkspace(examId, user);
  return workspace.answerSheets;
}

export async function startBatchEvaluation(
  { examId, answerKeyId = null, previousYearAnswerSheetIds = [], options = {} },
  user
) {
  if (!mongoose.Types.ObjectId.isValid(examId)) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Valid examId is required.");
  }

  if (!isAdminUser(user)) {
    const { examIds } = await getFacultyAccessibleExamAndSubjectIds(user._id);
    const allowed = examIds.some((id) => String(id) === String(examId));
    if (!allowed) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not authorized to evaluate this examination.");
    }
  }

  const exam = await Exam.findOne({ _id: examId, isDeleted: { $ne: true } }).lean();
  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Examination not found.");
  }

  // Validate official Answer Key against examination
  let resolvedAnswerKeyId = null;
  if (answerKeyId) {
    if (!mongoose.Types.ObjectId.isValid(answerKeyId)) {
      throw new ApiError(STATUS_CODES.BAD_REQUEST, "Invalid official Answer Key ID.");
    }
    const keyDoc = await AnswerKey.findById(answerKeyId).lean();
    if (!keyDoc) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Selected official Answer Key not found.");
    }
    if (String(keyDoc.examId) !== String(exam._id)) {
      throw new ApiError(
        STATUS_CODES.BAD_REQUEST,
        "Selected official Answer Key does not belong to the selected examination."
      );
    }
    if (keyDoc.uploadStatus !== "Approved") {
      throw new ApiError(
        STATUS_CODES.BAD_REQUEST,
        `Selected official Answer Key must be Approved (current status: ${keyDoc.uploadStatus}).`
      );
    }
    resolvedAnswerKeyId = keyDoc._id;
  } else {
    const approvedKey = await AnswerKey.findOne({
      examId: exam._id,
      isActive: true,
      uploadStatus: "Approved",
    }).lean();
    const hasEmbeddedModelAnswers =
      Array.isArray(exam.questions) &&
      exam.questions.some((q) => q.modelAnswer || q.evaluationConfig?.modelAnswer);
    if (approvedKey) {
      resolvedAnswerKeyId = approvedKey._id;
    } else if (!hasEmbeddedModelAnswers) {
      throw new ApiError(
        STATUS_CODES.BAD_REQUEST,
        "An approved official Answer Key is required for this examination."
      );
    }
  }

  // Validate Previous-Year Answer Sheets (ReferenceAnswers)
  const uniquePrevIds = Array.from(
    new Set((Array.isArray(previousYearAnswerSheetIds) ? previousYearAnswerSheetIds : []).map(String))
  ).filter(Boolean);

  for (const refId of uniquePrevIds) {
    if (!mongoose.Types.ObjectId.isValid(refId)) {
      throw new ApiError(STATUS_CODES.BAD_REQUEST, `Invalid previous-year answer sheet ID: ${refId}`);
    }
  }

  if (uniquePrevIds.length > 0) {
    const validRefs = await ReferenceAnswer.countDocuments({
      _id: { $in: uniquePrevIds },
      isDeleted: false,
    });
    if (validRefs !== uniquePrevIds.length) {
      throw new ApiError(
        STATUS_CODES.BAD_REQUEST,
        "One or more selected previous-year answer sheets were not found."
      );
    }
  }

  const settings = await getOrCreateSettings(user._id);
  const autoRunOcr = options.autoRunOcr !== undefined ? Boolean(options.autoRunOcr) : settings.autoRunOcr;
  const reEvaluate = options.reEvaluate !== undefined ? Boolean(options.reEvaluate) : false;
  const confidenceThreshold =
    options.confidenceThreshold !== undefined
      ? Number(options.confidenceThreshold)
      : settings.confidenceThreshold;
  const strictness = options.strictness || settings.strictness || "balanced";
  const useReferenceAnswers =
    options.useReferenceAnswers !== undefined
      ? Boolean(options.useReferenceAnswers)
      : settings.useReferenceAnswers;

  const sheets = await AnswerSheet.find({ exam: exam._id, isDeleted: false })
    .populate("student", "name email rollNumber")
    .sort({ submittedAt: -1, createdAt: -1 })
    .lean();

  const existingTasks = await AiAgentTask.find({ examId: exam._id })
    .sort({ createdAt: -1 })
    .select("answerSheetId status")
    .lean();

  const activeTaskMap = new Map();
  const latestTaskMap = new Map();
  for (const t of existingTasks) {
    const key = String(t.answerSheetId);
    if (!latestTaskMap.has(key)) latestTaskMap.set(key, t);
    if (["Pending", "Processing"].includes(t.status) && !activeTaskMap.has(key)) {
      activeTaskMap.set(key, t);
    }
  }

  const batchId = `batch_${crypto.randomBytes(6).toString("hex")}`;
  const seenStudents = new Set();
  const queuedTasks = [];
  const skipped = [];

  const summary = {
    totalExamSheets: sheets.length,
    queuedCount: 0,
    skippedCount: 0,
    alreadyCompletedCount: 0,
    alreadyProcessingCount: 0,
    invalidOrFailedOcrCount: 0,
    duplicateCount: 0,
  };

  for (const sheet of sheets) {
    const sheetKey = String(sheet._id);
    const studentName = sheet.student?.name || "Unknown Student";
    const fileName = sheet.uploadedFileName || "Digital Submission";
    const studentKey = sheet.student?._id ? String(sheet.student._id) : sheet.student ? String(sheet.student) : null;

    // 1. Duplicate student submission check (keep newest submission)
    if (studentKey) {
      if (seenStudents.has(studentKey)) {
        summary.skippedCount += 1;
        summary.duplicateCount += 1;
        skipped.push({
          answerSheetId: sheet._id,
          studentName,
          fileName,
          reason: "Duplicate submission for this student in this examination",
        });
        continue;
      }
      seenStudents.add(studentKey);
    }

    const activeTask = activeTaskMap.get(sheetKey) || null;
    const latestTask = latestTaskMap.get(sheetKey) || null;
    const normEvalStatus = normalizeEvaluationStatus(sheet, activeTask, latestTask);
    const normOcrStatus = normalizeOcrStatus(sheet);

    // 2. Skip active/processing tasks
    if (activeTask || normEvalStatus === "Processing") {
      summary.skippedCount += 1;
      summary.alreadyProcessingCount += 1;
      skipped.push({
        answerSheetId: sheet._id,
        studentName,
        fileName,
        reason: "Evaluation is already queued or processing",
      });
      continue;
    }

    // 3. Do not re-evaluate completed or review-required sheets by default
    if (!reEvaluate && (normEvalStatus === "Completed" || normEvalStatus === "Review Required")) {
      summary.skippedCount += 1;
      summary.alreadyCompletedCount += 1;
      skipped.push({
        answerSheetId: sheet._id,
        studentName,
        fileName,
        reason:
          normEvalStatus === "Review Required"
            ? "Already evaluated (awaiting faculty review)"
            : "Already evaluated (completed)",
      });
      continue;
    }

    // 3b. Failed evaluation sheets are retried via existing retry functionality unless reEvaluate is enabled
    if (!reEvaluate && normEvalStatus === "Failed") {
      summary.skippedCount += 1;
      skipped.push({
        answerSheetId: sheet._id,
        studentName,
        fileName,
        reason: "Evaluation previously failed — use Retry to re-run",
      });
      continue;
    }

    // 4. Skip failed OCR or invalid records
    if (normOcrStatus === "Failed") {
      summary.skippedCount += 1;
      summary.invalidOrFailedOcrCount += 1;
      skipped.push({
        answerSheetId: sheet._id,
        studentName,
        fileName,
        reason: "OCR extraction failed — retry OCR before evaluation",
      });
      continue;
    }

    const hasAnswers =
      (Array.isArray(sheet.answers) && sheet.answers.length > 0) ||
      (Array.isArray(sheet.digital_answers) && sheet.digital_answers.length > 0);
    const hasFile = Boolean(sheet.uploadedFileUrl || sheet.documentReference);
    if (normOcrStatus !== "Completed" && !hasAnswers && !hasFile) {
      summary.skippedCount += 1;
      summary.invalidOrFailedOcrCount += 1;
      skipped.push({
        answerSheetId: sheet._id,
        studentName,
        fileName,
        reason: "Invalid answer sheet record (no uploaded file or extracted answers)",
      });
      continue;
    }

    if (normOcrStatus !== "Completed" && !autoRunOcr) {
      summary.skippedCount += 1;
      summary.invalidOrFailedOcrCount += 1;
      skipped.push({
        answerSheetId: sheet._id,
        studentName,
        fileName,
        reason: "OCR not completed and auto-run OCR is disabled",
      });
      continue;
    }

    // 5. Atomically create task (protected by unique partial index on answerSheetId)
    try {
      const task = await AiAgentTask.create({
        facultyId: user._id,
        examId: exam._id,
        answerSheetId: sheet._id,
        answerKeyId: resolvedAnswerKeyId,
        previousYearAnswerSheetIds: uniquePrevIds,
        batchId,
        studentId: sheet.student?._id || sheet.student || null,
        status: "Pending",
        currentStage: "queued",
        progress: 0,
        maxRetries: settings.maxRetries ?? 2,
        options: {
          autoRunOcr,
          reEvaluate,
          confidenceThreshold,
          strictness,
          useReferenceAnswers,
        },
        logs: [
          {
            timestamp: new Date(),
            level: "info",
            stage: "queued",
            message: `Queued in batch ${batchId} for examination evaluation.`,
          },
        ],
      });
      queuedTasks.push(task);
      summary.queuedCount += 1;
    } catch (err) {
      if (err?.code === 11000) {
        summary.skippedCount += 1;
        summary.alreadyProcessingCount += 1;
        skipped.push({
          answerSheetId: sheet._id,
          studentName,
          fileName,
          reason: "An evaluation task is already active for this answer sheet",
        });
      } else {
        throw err;
      }
    }
  }

  if (queuedTasks.length > 0) {
    const MAX_BATCH_CONCURRENCY = 2;
    setImmediate(async () => {
      const queue = [...queuedTasks];
      const workers = Array.from({ length: Math.min(MAX_BATCH_CONCURRENCY, queue.length) }, async () => {
        while (queue.length > 0) {
          const nextTask = queue.shift();
          if (!nextTask) break;
          try {
            await executeTask(nextTask._id);
          } catch (err) {
            logger.error(`[AiAgent] Batch task ${nextTask._id} execution error: ${err.message}`);
          }
        }
      });
      await Promise.all(workers);
    });
  }

  return {
    batchId,
    examId: exam._id,
    answerKeyId: resolvedAnswerKeyId,
    previousYearAnswerSheetIds: uniquePrevIds,
    summary,
    queuedTasks,
    skipped,
  };
}

export async function createAndStartTask({ examId, answerSheetId, options = {} }, user) {
  if (!mongoose.Types.ObjectId.isValid(examId) || !mongoose.Types.ObjectId.isValid(answerSheetId)) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Valid examId and answerSheetId are required.");
  }

  const answerSheet = await AnswerSheet.findOne({ _id: answerSheetId, isDeleted: false });
  if (!answerSheet) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Answer sheet not found.");
  }

  if (String(answerSheet.exam) !== String(examId)) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Answer sheet does not belong to the selected examination.");
  }

  if (!isAdminUser(user)) {
    const authorized = await isFacultyAuthorizedForAnswerSheet(answerSheet, user._id);
    if (!authorized) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not authorized to evaluate this answer sheet.");
    }
  }

  // Duplicate task prevention
  const existingActive = await AiAgentTask.findOne({
    answerSheetId,
    status: { $in: ["Pending", "Processing"] },
  }).lean();

  if (existingActive) {
    throw new ApiError(
      STATUS_CODES.CONFLICT,
      `An AI Agent task (${existingActive.status}) is already active for this answer sheet.`
    );
  }

  const settings = await getOrCreateSettings(user._id);

  let task;
  try {
    task = await AiAgentTask.create({
      facultyId: user._id,
      examId,
      answerSheetId,
      studentId: answerSheet.student || null,
      status: "Pending",
      currentStage: "queued",
      progress: 0,
      maxRetries: settings.maxRetries ?? 2,
      options: {
        autoRunOcr: options.autoRunOcr !== undefined ? Boolean(options.autoRunOcr) : settings.autoRunOcr,
        reEvaluate: options.reEvaluate !== undefined ? Boolean(options.reEvaluate) : true,
        confidenceThreshold:
          options.confidenceThreshold !== undefined
            ? Number(options.confidenceThreshold)
            : settings.confidenceThreshold,
        strictness: options.strictness || settings.strictness || "balanced",
        useReferenceAnswers:
          options.useReferenceAnswers !== undefined
            ? Boolean(options.useReferenceAnswers)
            : settings.useReferenceAnswers,
      },
      logs: [
        {
          timestamp: new Date(),
          level: "info",
          stage: "queued",
          message: "AI evaluation task created and queued for execution.",
        },
      ],
    });
  } catch (err) {
    if (err?.code === 11000) {
      throw new ApiError(
        STATUS_CODES.CONFLICT,
        "An AI Agent task is already active for this answer sheet."
      );
    }
    throw err;
  }

  setImmediate(() => {
    executeTask(task._id).catch((err) => {
      logger.error(`[AiAgent] Background execution error for ${task._id}: ${err.message}`);
    });
  });

  return task;
}

export async function listTasks(query = {}, user) {
  const scopeFilter = await ensureFacultyScopeFilter(user);
  const filter = { ...scopeFilter };

  if (query.status && query.status !== "all") {
    filter.status = query.status;
  }
  if (query.examId && mongoose.Types.ObjectId.isValid(query.examId)) {
    filter.examId = query.examId;
  }
  if (query.approvalStatus && query.approvalStatus !== "all") {
    filter["facultyApproval.status"] = query.approvalStatus;
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
  const skip = (page - 1) * limit;

  const [tasks, total] = await Promise.all([
    AiAgentTask.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("examId", "title subjectName totalMarks")
      .populate("studentId", "name email rollNumber")
      .populate("answerSheetId", "ocrStatus evaluationStatus submissionStatus uploadedFileName")
      .lean(),
    AiAgentTask.countDocuments(filter),
  ]);

  return {
    tasks,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit) || 1,
    },
  };
}

export async function getTaskDetail(taskId, user) {
  if (!mongoose.Types.ObjectId.isValid(taskId)) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Invalid task ID.");
  }

  const task = await AiAgentTask.findById(taskId)
    .populate("examId", "title subjectName totalMarks questions")
    .populate("studentId", "name email rollNumber")
    .populate("answerSheetId", "ocrStatus processingStatus evaluationStatus answers digital_answers uploadedFileName")
    .lean();

  if (!task) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "AI Agent task not found.");
  }

  if (!isAdminUser(user) && String(task.facultyId) !== String(user._id)) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You do not have permission to view this AI Agent task.");
  }

  let evaluation = null;
  if (task.evaluationId) {
    evaluation = await Evaluation.findById(task.evaluationId).lean();
  } else if (task.answerSheetId?._id) {
    evaluation = await Evaluation.findOne({ answerSheet: task.answerSheetId._id, isDeleted: false })
      .sort({ updatedAt: -1 })
      .lean();
  }

  return { task, evaluation };
}

export async function retryTask(taskId, user) {
  if (!mongoose.Types.ObjectId.isValid(taskId)) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Invalid task ID.");
  }

  const task = await AiAgentTask.findById(taskId);
  if (!task) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "AI Agent task not found.");
  }

  if (!isAdminUser(user) && String(task.facultyId) !== String(user._id)) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You do not have permission to retry this task.");
  }

  if (["Pending", "Processing"].includes(task.status)) {
    throw new ApiError(STATUS_CODES.CONFLICT, "Task is already pending or processing.");
  }

  const duplicateActive = await AiAgentTask.findOne({
    _id: { $ne: task._id },
    answerSheetId: task.answerSheetId,
    status: { $in: ["Pending", "Processing"] },
  }).lean();

  if (duplicateActive) {
    throw new ApiError(STATUS_CODES.CONFLICT, "Another active task is already running for this answer sheet.");
  }

  task.status = "Pending";
  task.currentStage = "queued";
  task.progress = 0;
  task.lastError = null;
  task.failedStage = null;
  task.completedAt = null;
  task.lockedAt = null;
  task.logs.push({
    timestamp: new Date(),
    level: "info",
    stage: "queued",
    message: "Manual retry requested by faculty.",
  });
  await task.save();

  setImmediate(() => {
    executeTask(task._id).catch((err) => {
      logger.error(`[AiAgent] Retry execution error for ${task._id}: ${err.message}`);
    });
  });

  return task;
}

export async function approveTask(taskId, { notes = "" } = {}, user) {
  if (!mongoose.Types.ObjectId.isValid(taskId)) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Invalid task ID.");
  }

  const task = await AiAgentTask.findById(taskId);
  if (!task) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "AI Agent task not found.");
  }

  if (!isAdminUser(user) && String(task.facultyId) !== String(user._id)) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You do not have permission to approve this task.");
  }

  if (!["Completed", "Review Required"].includes(task.status)) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Only Completed or Review Required tasks can be approved.");
  }

  try {
    await facultyReviewService.approveReview(task.answerSheetId, user._id);
  } catch (err) {
    logger.warn(`[AiAgent] approveReview fallback note for ${task.answerSheetId}: ${err.message}`);
  }

  // Ensure all pending questions on the Evaluation are accepted/finalized before sealing
  const evalDoc = await Evaluation.findOne({
    $or: [
      ...(task.evaluationId ? [{ _id: task.evaluationId }] : []),
      { answerSheet: task.answerSheetId },
    ],
  }).select("questions");

  if (evalDoc && Array.isArray(evalDoc.questions)) {
    for (const q of evalDoc.questions) {
      const qNum = q.questionNumber || q.questionId;
      if (q.reviewStatus !== "finalized" && qNum !== undefined) {
        try {
          if (q.reviewStatus === "pending") {
            await facultyReviewService.acceptAiQuestion(task.answerSheetId, qNum, user._id);
          }
          await facultyReviewService.finalizeSingleQuestion(task.answerSheetId, qNum, user._id);
        } catch (qErr) {
          logger.warn(`[AiAgent] Question ${qNum} finalize note: ${qErr.message}`);
        }
      }
    }
  }

  try {
    await facultyReviewService.finalizeStudentEvaluation(task.answerSheetId, user._id);
  } catch (err) {
    logger.warn(`[AiAgent] finalizeStudentEvaluation note for ${task.answerSheetId}: ${err.message}`);
  }

  task.status = "Completed";
  task.currentStage = "approved";
  task.facultyApproval = {
    status: "approved",
    approvedBy: user._id,
    approvedAt: new Date(),
    notes: notes || "",
  };
  task.logs.push({
    timestamp: new Date(),
    level: "success",
    stage: "approved",
    message: `Evaluation results approved and finalized by faculty.${notes ? ` Note: ${notes}` : ""}`,
  });
  await task.save();

  return task;
}

export async function overrideTaskQuestion(taskId, questionNumber, { facultyMarks, overrideReason, comment }, user) {
  if (!mongoose.Types.ObjectId.isValid(taskId)) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Invalid task ID.");
  }

  const task = await AiAgentTask.findById(taskId);
  if (!task) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "AI Agent task not found.");
  }

  if (!isAdminUser(user) && String(task.facultyId) !== String(user._id)) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You do not have permission to modify this task.");
  }

  const result = await facultyReviewService.overrideQuestion(
    task.answerSheetId,
    questionNumber,
    facultyMarks,
    overrideReason || "Faculty adjustment in AI Agent",
    comment || "",
    user._id
  );

  task.logs.push({
    timestamp: new Date(),
    level: "info",
    stage: "faculty_review",
    message: `Faculty overrode Q${questionNumber} marks to ${facultyMarks}.`,
  });
  await task.save();

  return result;
}

export async function getSettings(user) {
  return getOrCreateSettings(user._id);
}

export async function updateSettings(payload = {}, user) {
  const allowed = {};
  if (payload.autoRunOcr !== undefined) allowed.autoRunOcr = Boolean(payload.autoRunOcr);
  if (payload.confidenceThreshold !== undefined) {
    const val = Number(payload.confidenceThreshold);
    if (!Number.isFinite(val) || val < 0.1 || val > 1.0) {
      throw new ApiError(STATUS_CODES.BAD_REQUEST, "confidenceThreshold must be between 0.1 and 1.0.");
    }
    allowed.confidenceThreshold = val;
  }
  if (payload.autoRetryOnFailure !== undefined) allowed.autoRetryOnFailure = Boolean(payload.autoRetryOnFailure);
  if (payload.maxRetries !== undefined) {
    const mr = Number(payload.maxRetries);
    if (!Number.isInteger(mr) || mr < 0 || mr > 5) {
      throw new ApiError(STATUS_CODES.BAD_REQUEST, "maxRetries must be an integer between 0 and 5.");
    }
    allowed.maxRetries = mr;
  }
  if (payload.strictness && ["strict", "balanced", "lenient"].includes(payload.strictness)) {
    allowed.strictness = payload.strictness;
  }
  if (payload.useReferenceAnswers !== undefined) allowed.useReferenceAnswers = Boolean(payload.useReferenceAnswers);

  const updated = await AiAgentSettings.findOneAndUpdate(
    { facultyId: user._id },
    { $set: allowed },
    { new: true, upsert: true }
  ).lean();

  return updated;
}

export async function recoverInterruptedAiAgentTasks() {
  const interrupted = await AiAgentTask.find({
    status: { $in: ["Processing", "Pending"] },
  }).select("_id status");

  for (const t of interrupted) {
    if (t.status === "Processing") {
      await AiAgentTask.updateOne(
        { _id: t._id },
        {
          $set: {
            status: "Pending",
            currentStage: "queued",
            lockedAt: null,
          },
          $push: {
            logs: {
              timestamp: new Date(),
              level: "warn",
              stage: "recovery",
              message: "Recovered interrupted Processing task after server restart.",
            },
          },
        }
      );
    }
    setImmediate(() => {
      executeTask(t._id).catch((err) => {
        logger.error(`[AiAgent] Recovery execution error for ${t._id}: ${err.message}`);
      });
    });
  }

  return interrupted.length;
}

export default {
  getOverview,
  listExamsForAgent,
  getExamWorkspace,
  listAnswerSheetsForExam,
  createAndStartTask,
  startBatchEvaluation,
  listTasks,
  getTaskDetail,
  retryTask,
  approveTask,
  overrideTaskQuestion,
  getSettings,
  updateSettings,
  recoverInterruptedAiAgentTasks,
};

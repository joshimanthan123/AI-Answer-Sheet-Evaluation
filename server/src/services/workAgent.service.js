import mongoose from "mongoose";
import AnswerSheet from "../models/AnswerSheet.js";
import WorkAgentRun from "../models/WorkAgentRun.js";
import WorkAgentTask from "../models/WorkAgentTask.js";
import answerSheetService, { processAnswerSheetBackground } from "./answerSheet.service.js";
import evaluationPipelineService from "./ai/evaluationPipeline.service.js";
import { processDigitalExamHWRBackground } from "./studentExam.service.js";
import { emitSubmissionUpdate } from "./realtimeEvents.service.js";
import { appendProcessingLog, CANONICAL_STATUSES } from "../utils/submissionStatus.js";
import { getFacultyAccessibleExamAndSubjectIds } from "../utils/facultyAccess.js";
import logger from "../utils/logger.js";

const OCR_DONE = new Set(["completed", "COMPLETED", "Digital (Direct)"]);
const EVALUATION_DONE = new Set([
  "AI_COMPLETED", "AI_EVALUATED", "EVALUATION_COMPLETED",
  "PARTIALLY_EVALUATED", "READY_FOR_FACULTY_REVIEW", "FINALIZED",
  "FINALIZED", "PUBLISHED", "completed", "finalized",
]);
const EVALUATION_ACTIVE = new Set([
  "QUEUED_FOR_EVALUATION", "LOADING_ANSWER_KEY", "BUILDING_PROMPT",
  "AI_EVALUATING", "VALIDATING_RESULT", "processing", "AI_PENDING",
  "HWR_PROCESSING", "PROMPT_GENERATION", "LLM_PROCESSING", "GRADING",
]);
const activeWorkers = new Set();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const idString = (value) => value?._id?.toString?.() || value?.toString?.() || "";

function isAdmin(user) {
  return user?.role === "admin";
}

async function buildFacultySheetFilter(user) {
  if (isAdmin(user)) return { isDeleted: false };
  const { examIds } = await getFacultyAccessibleExamAndSubjectIds(user._id);
  const access = [{ facultyId: user._id }];
  if (examIds.length) access.push({ exam: { $in: examIds } });
  return { isDeleted: false, $or: access };
}

async function discoverSheets(user) {
  const filter = await buildFacultySheetFilter(user);
  const sheets = await AnswerSheet.find(filter)
    .select("_id exam student facultyId submissionStatus processingStatus ocrStatus evaluationStatus answers digital_answers uploadedFileUrl documentReference uploadedFileName submissionType isFinalSubmission reviewStatus")
    .sort({ submittedAt: 1, createdAt: 1 })
    .lean();

  return sheets.filter((sheet) => {
    if (["Draft", "Started", "Auto Saving"].includes(sheet.submissionStatus)) return false;
    if (sheet.isFinalSubmission === false) return false;
    if (["Published", "PUBLISHED", "FINALIZED", "finalized"].includes(sheet.evaluationStatus)) return false;
    const ocrStatus = String(sheet.ocrStatus || "").toLowerCase();
    const processingStatus = String(sheet.processingStatus || "").toLowerCase();
    const evaluationStatus = String(sheet.evaluationStatus || "");
    const needsOcr = ["pending", "failed"].includes(ocrStatus) ||
      ["uploaded", "failed"].includes(processingStatus) ||
      (processingStatus === "processing" && ["processing", "pending"].includes(ocrStatus));
    const needsEvaluation = OCR_DONE.has(sheet.ocrStatus) &&
      !EVALUATION_DONE.has(evaluationStatus) &&
      !EVALUATION_ACTIVE.has(evaluationStatus);
    const activeEvaluation = EVALUATION_ACTIVE.has(evaluationStatus);
    return needsOcr || needsEvaluation || activeEvaluation;
  });
}

async function refreshRunCounts(runId) {
  const [totalTasks, completedTasks, failedTasks, reviewTasks, processing] = await Promise.all([
    WorkAgentTask.countDocuments({ runId }),
    WorkAgentTask.countDocuments({ runId, status: "completed" }),
    WorkAgentTask.countDocuments({ runId, status: "failed" }),
    WorkAgentTask.countDocuments({ runId, $or: [{ status: "review_required" }, { requiresFacultyReview: true }] }),
    WorkAgentTask.findOne({ runId, status: "processing" }).select("_id").lean(),
  ]);
  await WorkAgentRun.updateOne({ _id: runId }, {
    $set: { totalTasks, completedTasks, failedTasks, reviewTasks, currentTaskId: processing?._id || null },
  });
  return { totalTasks, completedTasks, failedTasks, reviewTasks, hasProcessing: Boolean(processing) };
}

async function waitForSheet(sheetId, predicate, failurePredicate, timeoutMs, runId) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const run = await WorkAgentRun.findById(runId).select("status").lean();
    if (!run || ["paused", "cancelled"].includes(run.status)) {
      const error = new Error(run?.status === "paused" ? "WORK_AGENT_PAUSED" : "WORK_AGENT_CANCELLED");
      error.code = run?.status === "paused" ? "WORK_AGENT_PAUSED" : "WORK_AGENT_CANCELLED";
      throw error;
    }
    const sheet = await AnswerSheet.findById(sheetId)
      .select("ocrStatus processingStatus evaluationStatus evaluationError errorMessage evaluationSummary answers digital_answers reviewStatus")
      .lean();
    if (!sheet) throw new Error("ANSWER_SHEET_NOT_FOUND");
    if (predicate(sheet)) return sheet;
    if (failurePredicate(sheet)) throw new Error(sheet.evaluationError || sheet.errorMessage || "PROCESSING_FAILED");
    await sleep(2500);
  }
  throw new Error("WORK_AGENT_TASK_TIMEOUT");
}

async function markForReview(task, reason, result = {}) {
  await WorkAgentTask.updateOne({ _id: task._id }, {
    $set: {
      status: "review_required",
      stage: "faculty_review",
      requiresFacultyReview: true,
      reviewReason: reason,
      result,
      lastError: null,
      completedAt: new Date(),
      lockedAt: null,
    },
  });
}

async function processAnswerSheetTask(task) {
  const sheet = await AnswerSheet.findOne({ _id: task.answerSheetId, isDeleted: false }).lean();
  if (!sheet) throw new Error("ANSWER_SHEET_NOT_FOUND");

  const currentOcr = String(sheet.ocrStatus || "").toLowerCase();
  if (!OCR_DONE.has(sheet.ocrStatus)) {
    await WorkAgentTask.updateOne({ _id: task._id }, { $set: { stage: "ocr" } });
    if (currentOcr === "processing" || String(sheet.processingStatus).toLowerCase() === "processing") {
      await waitForSheet(
        sheet._id,
        (s) => OCR_DONE.has(s.ocrStatus),
        (s) => String(s.ocrStatus).toLowerCase() === "failed" || String(s.processingStatus).toLowerCase() === "failed",
        12 * 60 * 1000,
        task.runId
      );
    } else {
      await answerSheetService.retryAnswerSheet(sheet._id, sheet.facultyId || task.facultyId);
      await waitForSheet(
        sheet._id,
        (s) => OCR_DONE.has(s.ocrStatus),
        (s) => String(s.ocrStatus).toLowerCase() === "failed" || String(s.processingStatus).toLowerCase() === "failed",
        12 * 60 * 1000,
        task.runId
      );
    }
  }

  const afterOcr = await AnswerSheet.findById(sheet._id)
    .select("exam answers digital_answers ocrStatus evaluationStatus evaluationError reviewStatus")
    .lean();
  const hasAnswers = (Array.isArray(afterOcr?.answers) && afterOcr.answers.some((a) => a.recognizedText || a.verifiedText || a.handwrittenData)) ||
    (Array.isArray(afterOcr?.digital_answers) && afterOcr.digital_answers.some((a) => a.text || a.answer_text || a.recognizedText));
  if (!hasAnswers) {
    await markForReview(task, "OCR completed but no usable question-wise answers were found.", { ocrStatus: afterOcr?.ocrStatus });
    return;
  }

  const evaluationStatus = String(afterOcr.evaluationStatus || "");
  if (!EVALUATION_DONE.has(evaluationStatus)) {
    await WorkAgentTask.updateOne({ _id: task._id }, { $set: { stage: "evaluation" } });
    if (!EVALUATION_ACTIVE.has(evaluationStatus)) {
      try {
        await evaluationPipelineService.queueEvaluation(sheet._id, task.facultyId);
      } catch (error) {
        const message = String(error?.message || error);
        if (message.includes("ANSWER_KEY_NOT_FOUND") || message.includes("INVALID_MAX_MARKS") || message.includes("NO_DIGITAL_ANSWERS")) {
          await markForReview(task, message, { ocrStatus: afterOcr.ocrStatus, evaluationStatus: "deferred" });
          return;
        }
        if (message.includes("EVALUATION_ALREADY_RUNNING")) {
          // Another legitimate request already owns the evaluation; observe its persisted status.
        } else {
          throw error;
        }
      }
    }

    const evaluated = await waitForSheet(
      sheet._id,
      (s) => EVALUATION_DONE.has(String(s.evaluationStatus || "")),
      (s) => ["EVALUATION_FAILED", "FAILED", "failed", "EVALUATION_FAILED"].includes(String(s.evaluationStatus || "")),
      15 * 60 * 1000,
      task.runId
    );
    const summary = evaluated.evaluationSummary || {};
    await WorkAgentTask.updateOne({ _id: task._id }, {
      $set: {
        status: "review_required",
        stage: "faculty_review",
        result: {
          ocrStatus: evaluated.ocrStatus,
          evaluationStatus: evaluated.evaluationStatus,
          totalAwardedMarks: summary.totalAwardedMarks,
          totalMaximumMarks: summary.totalMaximumMarks,
          percentage: summary.percentage,
        },
        requiresFacultyReview: true,
        reviewReason: "AI evaluation is prepared. Faculty must review and approve marks before finalization or publication.",
        completedAt: new Date(),
        lockedAt: null,
      },
    });
    return;
  }

  // Existing completed AI evaluations are not re-run; faculty review remains a separate decision.
  await WorkAgentTask.updateOne({ _id: task._id }, {
    $set: {
      status: ["APPROVED", "FINALIZED", "RESULT_PUBLISHED"].includes(String(afterOcr.reviewStatus || "").toUpperCase()) ? "completed" : "review_required",
      stage: ["APPROVED", "FINALIZED", "RESULT_PUBLISHED"].includes(String(afterOcr.reviewStatus || "").toUpperCase()) ? "verification" : "faculty_review",
      result: { ocrStatus: afterOcr.ocrStatus, evaluationStatus },
      requiresFacultyReview: !["APPROVED", "FINALIZED", "RESULT_PUBLISHED"].includes(String(afterOcr.reviewStatus || "").toUpperCase()),
      reviewReason: "AI results remain subject to the existing faculty review and approval workflow.",
      completedAt: new Date(),
      lockedAt: null,
    },
  });
}

async function runWorker(runId) {
  if (activeWorkers.has(String(runId))) return;
  activeWorkers.add(String(runId));
  try {
    while (true) {
      const run = await WorkAgentRun.findById(runId);
      if (!run || ["paused", "cancelled"].includes(run.status)) break;

      const task = await WorkAgentTask.findOneAndUpdate(
        { runId, status: "pending" },
        { $set: { status: "processing", startedAt: new Date(), lockedAt: new Date(), lastError: null }, $inc: { attempts: 1 } },
        { new: true, sort: { priority: 1, createdAt: 1 } }
      );
      if (!task) break;

      await refreshRunCounts(runId);
      try {
        await processAnswerSheetTask(task);
      } catch (error) {
        if (["WORK_AGENT_PAUSED", "WORK_AGENT_CANCELLED"].includes(error?.code)) {
          const nextStatus = error.code === "WORK_AGENT_CANCELLED" ? "cancelled" : "pending";
          await WorkAgentTask.updateOne({ _id: task._id, status: "processing" }, { $set: { status: nextStatus, lockedAt: null } });
          break;
        }
        logger.error(`[WorkAgent] Task ${task._id} failed: ${error.message}`);
        const retryable = task.attempts < 3 && !/ANSWER_SHEET_NOT_FOUND|WORK_AGENT_TASK_TIMEOUT|AUTHENTICATED_FACULTY_REQUIRED|InvalidSignatureException|ExpiredToken|UnrecognizedClientException|InvalidClientTokenId/.test(String(error.message || ""));
        await WorkAgentTask.updateOne({ _id: task._id }, {
          $set: retryable
            ? { status: "pending", lastError: error.message || "Task failed; retry scheduled", lockedAt: null }
            : { status: "failed", lastError: error.message || "Task failed", completedAt: new Date(), lockedAt: null },
        });
        if (retryable) await sleep(3000);
      }
      await refreshRunCounts(runId);
    }

    const counts = await refreshRunCounts(runId);
    const current = await WorkAgentRun.findById(runId);
    if (current && current.status === "running" && !counts.hasProcessing) {
      const pending = await WorkAgentTask.countDocuments({ runId, status: "pending" });
      if (pending === 0) {
        const finalStatus = counts.failedTasks || counts.reviewTasks
          ? "completed_with_attention"
          : "completed";
        current.status = finalStatus;
        current.completedAt = new Date();
        current.currentTaskId = null;
        await current.save();
        await WorkAgentRun.updateOne({ _id: current._id }, { $unset: { activeKey: 1 } });
      }
    }
  } catch (error) {
    logger.error(`[WorkAgent] Run ${runId} failed: ${error.message}`);
    await WorkAgentRun.findByIdAndUpdate(runId, {
      $set: { status: "failed", lastError: error.message, completedAt: new Date() },
      $unset: { activeKey: 1, currentTaskId: 1 },
    });
  } finally {
    activeWorkers.delete(String(runId));
  }
}

export async function startWorkAgent(user) {
  if (!user?._id) throw new Error("AUTHENTICATED_FACULTY_REQUIRED");
  const facultyId = user._id;
  const active = await WorkAgentRun.findOne({ activeKey: idString(facultyId) }).lean();
  if (active) {
    return { run: active, alreadyRunning: true };
  }

  let run;
  try {
    run = await WorkAgentRun.create({
      facultyId,
      activeKey: idString(facultyId),
      status: "running",
      startedAt: new Date(),
    });
  } catch (error) {
    if (error?.code === 11000) {
      const existing = await WorkAgentRun.findOne({ activeKey: idString(facultyId) }).lean();
      if (existing) return { run: existing, alreadyRunning: true };
    }
    throw error;
  }

  try {
    const sheets = await discoverSheets(user);
    const docs = sheets.map((sheet, index) => ({
      runId: run._id,
      facultyId: isAdmin(user) ? (sheet.facultyId || facultyId) : facultyId,
      answerSheetId: sheet._id,
      type: "PROCESS_ANSWER_SHEET",
      status: "pending",
      stage: "discovered",
      priority: index + 1,
    }));
    if (docs.length) await WorkAgentTask.insertMany(docs, { ordered: false });
    await WorkAgentRun.updateOne({ _id: run._id }, { $set: { totalTasks: docs.length } });
    if (!docs.length) {
      await WorkAgentRun.updateOne({ _id: run._id }, {
        $set: { status: "completed", completedAt: new Date() },
        $unset: { activeKey: 1 },
      });
    } else {
      setImmediate(() => runWorker(run._id).catch((error) =>
        logger.error(`[WorkAgent] Background worker error: ${error.message}`)
      ));
    }
    const freshRun = await WorkAgentRun.findById(run._id).lean();
    return { run: freshRun, alreadyRunning: false };
  } catch (error) {
    await WorkAgentRun.findByIdAndUpdate(run._id, {
      $set: { status: "failed", lastError: error.message, completedAt: new Date() },
      $unset: { activeKey: 1 },
    });
    throw error;
  }
}

export async function getActiveWorkAgent(user) {
  if (!user?._id) throw new Error("AUTHENTICATED_FACULTY_REQUIRED");
  const run = await WorkAgentRun.findOne({
    facultyId: user._id,
    status: { $in: ["running", "paused"] },
  }).sort({ createdAt: -1 }).select("_id").lean();
  if (!run) return null;
  return getWorkAgentRun(run._id, user);
}

export async function getWorkAgentRun(runId, user) {
  if (!mongoose.Types.ObjectId.isValid(runId)) throw new Error("INVALID_RUN_ID");
  const filter = { _id: runId };
  if (!isAdmin(user)) filter.facultyId = user._id;
  const run = await WorkAgentRun.findOne(filter).lean();
  if (!run) return null;
  const tasks = await WorkAgentTask.find({ runId }).sort({ priority: 1, createdAt: 1 })
    .select("answerSheetId type status stage attempts requiresFacultyReview reviewReason result lastError startedAt completedAt")
    .populate("answerSheetId", "uploadedFileName submissionType")
    .lean();
  return { run, tasks };
}

export async function resumeInterruptedWorkAgentRuns() {
  const runs = await WorkAgentRun.find({ status: { $in: ["running", "paused"] } }).select("_id status").lean();
  for (const run of runs) {
    await WorkAgentTask.updateMany(
      { runId: run._id, status: "processing" },
      { $set: { status: "pending", lockedAt: null } }
    );
    if (run.status === "running") {
      setImmediate(() => runWorker(run._id).catch((error) =>
        logger.error(`[WorkAgent] Recovery worker error: ${error.message}`)
      ));
    }
  }
  return runs.length;
}

export async function pauseWorkAgent(runId, user) {
  const filter = { _id: runId, status: "running" };
  if (!isAdmin(user)) filter.facultyId = user._id;
  return WorkAgentRun.findOneAndUpdate(filter, { $set: { status: "paused" } }, { new: true }).lean();
}

export async function resumeWorkAgent(runId, user) {
  const filter = { _id: runId, status: "paused" };
  if (!isAdmin(user)) filter.facultyId = user._id;
  const run = await WorkAgentRun.findOneAndUpdate(filter, { $set: { status: "running" } }, { new: true });
  if (!run) return null;
  setImmediate(() => runWorker(run._id).catch((error) =>
    logger.error(`[WorkAgent] Resume worker error: ${error.message}`)
  ));
  return run.toObject();
}

export async function cancelWorkAgent(runId, user) {
  const filter = { _id: runId, status: { $in: ["running", "paused"] } };
  if (!isAdmin(user)) filter.facultyId = user._id;
  const run = await WorkAgentRun.findOneAndUpdate(filter, {
    $set: { status: "cancelled", completedAt: new Date() },
    $unset: { activeKey: 1, currentTaskId: 1 },
  }, { new: true });
  if (!run) return null;
  await WorkAgentTask.updateMany({ runId, status: "pending" }, { $set: { status: "cancelled" } });
  return run.toObject();
}

// ============================================================================
// AUTOMATIC AI EVALUATION AGENT (Event-driven + Periodic Scanner + Crash Recovery)
// ============================================================================

const AUTO_QUEUE = [];
const AUTO_QUEUED_IDS = new Set();
const AUTO_ACTIVE_IDS = new Set();
const MAX_CONCURRENT_AUTO_JOBS = 2;
const MAX_AUTO_ATTEMPTS = 3;
const AUTO_LOCK_STALE_MS = 10 * 60 * 1000;
let autoScannerTimer = null;
let autoAgentStarted = false;

const NON_RETRYABLE_AUTO_ERRORS =
  /ANSWER_SHEET_NOT_FOUND|EXAM_NOT_FOUND|ANSWER_KEY_NOT_FOUND|INVALID_MAX_MARKS|NO_DIGITAL_ANSWERS|InvalidSignatureException|ExpiredToken|UnrecognizedClientException|InvalidClientTokenId|API key|invalid_api_key|Uploaded file bytes are empty/i;

function isTerminalSheet(sheet) {
  if (!sheet || sheet.isDeleted) return true;
  if (sheet.isFinalSubmission === false) return true;
  if (["Draft", "Started", "Auto Saving"].includes(sheet.submissionStatus)) return true;
  const reviewUpper = String(sheet.reviewStatus || "").toUpperCase();
  const evalUpper = String(sheet.evaluationStatus || "").toUpperCase();
  if (
    ["APPROVED", "FINALIZED", "RESULT_PUBLISHED", "RESULT_UNPUBLISHED"].includes(reviewUpper) ||
    ["FINALIZED", "PUBLISHED", "APPROVED"].includes(evalUpper) ||
    sheet.submissionStatus === "Published"
  ) {
    return true;
  }
  return false;
}

async function processSingleSubmissionAuto(sheetIdStr) {
  const workerId = `auto-agent-${process.pid}-${Date.now()}`;
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - AUTO_LOCK_STALE_MS);

  // Atomic per-submission lock so a submission is never evaluated by two workers at once
  const lockedSheet = await AnswerSheet.findOneAndUpdate(
    {
      _id: sheetIdStr,
      isDeleted: false,
      isFinalSubmission: { $ne: false },
      submissionStatus: { $nin: ["Draft", "Started", "Auto Saving"] },
      $and: [
        {
          $or: [
            { "agentLock.lockedAt": null },
            { "agentLock.lockedAt": { $exists: false } },
            { "agentLock.lockedAt": { $lt: staleCutoff } },
          ],
        },
        {
          $or: [
            { "agentLock.nextRetryAt": null },
            { "agentLock.nextRetryAt": { $exists: false } },
            { "agentLock.nextRetryAt": { $lte: now } },
          ],
        },
      ],
    },
    {
      $set: {
        "agentLock.lockedBy": workerId,
        "agentLock.lockedAt": now,
        "agentLock.lastAttemptAt": now,
        "agentLock.nextRetryAt": null,
      },
      $inc: { "agentLock.attempts": 1 },
    },
    { new: true }
  );

  if (!lockedSheet) {
    return;
  }

  const attemptNo = lockedSheet.agentLock?.attempts || 1;
  try {
    if (isTerminalSheet(lockedSheet)) {
      return;
    }

    await appendProcessingLog(lockedSheet._id, {
      stage: "agent",
      status: "started",
      message: `Automatic Evaluation Agent picked up submission (attempt #${attemptNo})`,
      attempt: attemptNo,
    });

    // STAGE 1: OCR (if not already completed)
    if (!OCR_DONE.has(lockedSheet.ocrStatus)) {
      const currentOcr = String(lockedSheet.ocrStatus || "").toLowerCase();
      if (currentOcr === "failed" && attemptNo > MAX_AUTO_ATTEMPTS) {
        return;
      }

      if (lockedSheet.submissionType === "DIGITAL") {
        await processDigitalExamHWRBackground(
          lockedSheet._id,
          lockedSheet.student,
          lockedSheet.createdBy || lockedSheet.student
        );
      } else {
        await processAnswerSheetBackground(
          lockedSheet._id,
          null,
          lockedSheet.fileType || "application/pdf",
          lockedSheet.uploadedFileName || "answer_sheet.pdf",
          lockedSheet.exam,
          lockedSheet.student,
          lockedSheet.createdBy || lockedSheet.student,
          { skipAutoEvalQueue: true }
        );
      }
    }

    // Reload after OCR
    const afterOcr = await AnswerSheet.findById(lockedSheet._id).lean();
    if (!afterOcr || afterOcr.isDeleted) return;

    if (
      String(afterOcr.ocrStatus || "").toLowerCase() === "failed" ||
      String(afterOcr.processingStatus || "").toLowerCase() === "failed"
    ) {
      const errMsg = afterOcr.errorMessage || "OCR extraction failed";
      const retryable = !NON_RETRYABLE_AUTO_ERRORS.test(errMsg) && attemptNo < MAX_AUTO_ATTEMPTS;
      if (retryable) {
        const backoffMs = attemptNo * 5000;
        await AnswerSheet.updateOne(
          { _id: afterOcr._id },
          { $set: { "agentLock.nextRetryAt": new Date(Date.now() + backoffMs) } }
        );
        await appendProcessingLog(afterOcr._id, {
          stage: "agent",
          status: "retry_scheduled",
          message: `OCR failed (${errMsg}); retry scheduled in ${backoffMs / 1000}s`,
          attempt: attemptNo,
        });
      }
      return;
    }

    // STAGE 2: AI EVALUATION (if OCR succeeded and evaluation not yet completed)
    const evalStatus = String(afterOcr.evaluationStatus || "");
    if (EVALUATION_DONE.has(evalStatus)) {
      return;
    }

    if (!EVALUATION_ACTIVE.has(evalStatus)) {
      try {
        await evaluationPipelineService.queueEvaluation(
          afterOcr._id,
          afterOcr.facultyId || afterOcr.createdBy || afterOcr.student
        );
      } catch (err) {
        const msg = String(err?.message || err);
        if (msg.includes("ANSWER_KEY_NOT_FOUND")) {
          await AnswerSheet.updateOne(
            { _id: afterOcr._id },
            {
              $set: {
                evaluationStatus: "AWAITING_ANSWER_KEY",
                evaluationCurrentStep: "Waiting for an approved answer key",
                uploadStatus: "Awaiting Answer Key",
              },
            }
          );
          await appendProcessingLog(afterOcr._id, {
            stage: "evaluation",
            status: "deferred",
            message: "Deferred: no approved answer key configured yet for this exam",
            attempt: attemptNo,
          });
          return;
        }
        if (!msg.includes("EVALUATION_ALREADY_RUNNING")) {
          throw err;
        }
      }
    }

    // Wait for evaluationPipelineService background run to finish (up to 5 minutes)
    const evalWaitStart = Date.now();
    while (Date.now() - evalWaitStart < 5 * 60 * 1000) {
      await sleep(1000);
      const latest = await AnswerSheet.findById(afterOcr._id)
        .select("evaluationStatus evaluationError submissionStatus")
        .lean();
      if (!latest) break;
      const st = String(latest.evaluationStatus || "");
      if (EVALUATION_DONE.has(st)) {
        break;
      }
      if (["EVALUATION_FAILED", "FAILED", "failed"].includes(st)) {
        const errMsg = latest.evaluationError || "AI evaluation failed";
        const retryable = !NON_RETRYABLE_AUTO_ERRORS.test(errMsg) && attemptNo < MAX_AUTO_ATTEMPTS;
        if (retryable) {
          const backoffMs = attemptNo * 5000;
          await AnswerSheet.updateOne(
            { _id: afterOcr._id },
            { $set: { "agentLock.nextRetryAt": new Date(Date.now() + backoffMs) } }
          );
          await appendProcessingLog(afterOcr._id, {
            stage: "agent",
            status: "retry_scheduled",
            message: `Evaluation failed (${errMsg}); retry scheduled in ${backoffMs / 1000}s`,
            attempt: attemptNo,
          });
        }
        break;
      }
    }
  } catch (err) {
    logger.error(`[AutoAgent] Error processing AnswerSheet ${sheetIdStr}: ${err.message}`);
    const retryable = !NON_RETRYABLE_AUTO_ERRORS.test(String(err.message || "")) && attemptNo < MAX_AUTO_ATTEMPTS;
    const backoffMs = attemptNo * 5000;
    await AnswerSheet.updateOne(
      { _id: sheetIdStr },
      {
        $set: retryable
          ? { "agentLock.nextRetryAt": new Date(Date.now() + backoffMs) }
          : {
              evaluationStatus: "EVALUATION_FAILED",
              evaluationError: err.message,
              submissionStatus: "Evaluation Failed",
              uploadStatus: "Evaluation Failed",
            },
      }
    ).catch(() => {});
    await appendProcessingLog(sheetIdStr, {
      stage: "agent",
      status: retryable ? "retry_scheduled" : "failed",
      message: err.message,
      attempt: attemptNo,
    });
    if (!retryable) {
      emitSubmissionUpdate({
        type: "evaluation_failed",
        answerSheetId: String(sheetIdStr),
        canonicalStatus: CANONICAL_STATUSES.EVALUATION_FAILED,
        errorMessage: err.message,
      });
    }
  } finally {
    await AnswerSheet.updateOne(
      { _id: sheetIdStr, "agentLock.lockedBy": workerId },
      { $set: { "agentLock.lockedBy": null, "agentLock.lockedAt": null } }
    ).catch(() => {});
  }
}

function drainAutoAgentQueue() {
  while (AUTO_ACTIVE_IDS.size < MAX_CONCURRENT_AUTO_JOBS && AUTO_QUEUE.length > 0) {
    const nextId = AUTO_QUEUE.shift();
    AUTO_QUEUED_IDS.delete(nextId);
    if (!nextId || AUTO_ACTIVE_IDS.has(nextId)) continue;

    AUTO_ACTIVE_IDS.add(nextId);
    setImmediate(() => {
      processSingleSubmissionAuto(nextId)
        .catch((err) => logger.error(`[AutoAgent] Worker uncaught error for ${nextId}: ${err.message}`))
        .finally(() => {
          AUTO_ACTIVE_IDS.delete(nextId);
          if (AUTO_QUEUE.length > 0) drainAutoAgentQueue();
        });
    });
  }
}

export function enqueueAutoEvaluation(answerSheetId) {
  const idStr = idString(answerSheetId);
  if (!idStr) return false;
  if (AUTO_QUEUED_IDS.has(idStr) || AUTO_ACTIVE_IDS.has(idStr)) {
    return false;
  }
  AUTO_QUEUED_IDS.add(idStr);
  AUTO_QUEUE.push(idStr);
  drainAutoAgentQueue();
  return true;
}

export async function scanAndEnqueueEligibleSheets() {
  if (mongoose.connection.readyState !== 1) return 0;
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - AUTO_LOCK_STALE_MS);

  const candidates = await AnswerSheet.find({
    isDeleted: false,
    isFinalSubmission: { $ne: false },
    submissionStatus: { $nin: ["Draft", "Started", "Auto Saving", "Published"] },
    reviewStatus: { $nin: ["APPROVED", "FINALIZED", "RESULT_PUBLISHED", "RESULT_UNPUBLISHED"] },
    evaluationStatus: {
      $nin: [
        "READY_FOR_FACULTY_REVIEW",
        "AI_COMPLETED",
        "AI_EVALUATED",
        "EVALUATION_COMPLETED",
        "PARTIALLY_EVALUATED",
        "FINALIZED",
        "PUBLISHED",
        "AWAITING_ANSWER_KEY",
      ],
    },
    $and: [
      {
        $or: [
          { "agentLock.lockedAt": null },
          { "agentLock.lockedAt": { $exists: false } },
          { "agentLock.lockedAt": { $lt: staleCutoff } },
        ],
      },
      {
        $or: [
          { "agentLock.nextRetryAt": null },
          { "agentLock.nextRetryAt": { $exists: false } },
          { "agentLock.nextRetryAt": { $lte: now } },
        ],
      },
      {
        $or: [
          { "agentLock.attempts": { $exists: false } },
          { "agentLock.attempts": { $lt: MAX_AUTO_ATTEMPTS } },
        ],
      },
    ],
  })
    .select("_id ocrStatus processingStatus evaluationStatus")
    .sort({ submittedAt: 1, createdAt: 1 })
    .limit(25)
    .lean();

  let enqueued = 0;
  for (const sheet of candidates) {
    // Skip terminal OCR failures that already exhausted retries
    if (String(sheet.ocrStatus || "").toLowerCase() === "failed" && String(sheet.evaluationStatus || "") === "READY_FOR_EVALUATION") {
      // Only retry if nextRetryAt was scheduled
      continue;
    }
    if (enqueueAutoEvaluation(sheet._id)) {
      enqueued++;
    }
  }
  return enqueued;
}

export async function recoverAndStartAutoAgent() {
  if (mongoose.connection.readyState !== 1) return 0;

  // 1. Recover any jobs that were mid-OCR or mid-evaluation when the server stopped
  const ocrInterrupted = await AnswerSheet.updateMany(
    {
      isDeleted: false,
      $or: [{ ocrStatus: "processing" }, { processingStatus: "processing" }],
    },
    {
      $set: {
        ocrStatus: "pending",
        processingStatus: "uploaded",
        submissionStatus: "Pending",
        "agentLock.lockedBy": null,
        "agentLock.lockedAt": null,
      },
    }
  );

  const evalInterrupted = await AnswerSheet.updateMany(
    {
      isDeleted: false,
      evaluationStatus: { $in: Array.from(EVALUATION_ACTIVE) },
    },
    {
      $set: {
        evaluationStatus: "READY_FOR_EVALUATION",
        evaluationStartedAt: null,
        evaluationCurrentStep: "Recovered after server restart",
        "agentLock.lockedBy": null,
        "agentLock.lockedAt": null,
      },
    }
  );

  const recoveredCount = (ocrInterrupted.modifiedCount || 0) + (evalInterrupted.modifiedCount || 0);
  if (recoveredCount > 0) {
    logger.info(`[AutoAgent] Recovered ${recoveredCount} interrupted submission(s) after server restart.`);
  }

  // 2. Scan and enqueue all eligible pending submissions
  const enqueued = await scanAndEnqueueEligibleSheets();
  logger.info(`[AutoAgent] Startup scan enqueued ${enqueued} pending submission(s).`);

  // 3. Start periodic scanner if not already running
  if (!autoAgentStarted) {
    autoAgentStarted = true;
    autoScannerTimer = setInterval(() => {
      scanAndEnqueueEligibleSheets().catch((err) =>
        logger.warn(`[AutoAgent] Periodic scan warning: ${err.message}`)
      );
    }, 15000);
    if (typeof autoScannerTimer.unref === "function") {
      autoScannerTimer.unref();
    }
  }

  return recoveredCount + enqueued;
}

export function getAutoAgentStatus() {
  return {
    started: autoAgentStarted,
    queuedCount: AUTO_QUEUE.length,
    activeCount: AUTO_ACTIVE_IDS.size,
    activeIds: Array.from(AUTO_ACTIVE_IDS),
    maxConcurrency: MAX_CONCURRENT_AUTO_JOBS,
  };
}

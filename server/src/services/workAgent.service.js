import mongoose from "mongoose";
import AnswerSheet from "../models/AnswerSheet.js";
import WorkAgentRun from "../models/WorkAgentRun.js";
import WorkAgentTask from "../models/WorkAgentTask.js";
import answerSheetService from "./answerSheet.service.js";
import evaluationPipelineService from "./ai/evaluationPipeline.service.js";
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

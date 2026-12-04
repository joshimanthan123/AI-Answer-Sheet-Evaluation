import AnswerSheet from "../models/AnswerSheet.js";

export const CANONICAL_STATUSES = {
  SUBMITTED: "Submitted",
  PENDING: "Pending",
  PROCESSING: "Processing",
  OCR_COMPLETED: "OCR Completed",
  EVALUATING: "Evaluating",
  EVALUATION_COMPLETED: "Evaluation Completed",
  AWAITING_FACULTY_REVIEW: "Awaiting Faculty Review",
  APPROVED: "Approved",
  OCR_FAILED: "OCR Failed",
  EVALUATION_FAILED: "Evaluation Failed",
};

const APPROVED_REVIEW_STATES = new Set([
  "APPROVED",
  "FINALIZED",
  "READY_FOR_RESULT_PUBLICATION",
  "RESULT_PUBLISHED",
  "RESULT_UNPUBLISHED",
  "APPROVED".toLowerCase(),
  "finalized",
  "published",
  "approved",
]);

const APPROVED_EVAL_STATES = new Set([
  "FINALIZED",
  "PUBLISHED",
  "APPROVED",
  "finalized",
  "published",
  "approved",
]);

const EVALUATING_STATES = new Set([
  "QUEUED_FOR_EVALUATION",
  "LOADING_ANSWER_KEY",
  "BUILDING_PROMPT",
  "AI_EVALUATING",
  "VALIDATING_RESULT",
  "HWR_PROCESSING",
  "PROMPT_GENERATION",
  "LLM_PROCESSING",
  "GRADING",
  "EVALUATION_QUEUED",
]);

const EVAL_COMPLETED_STATES = new Set([
  "AI_COMPLETED",
  "AI_EVALUATED",
  "EVALUATION_COMPLETED",
  "PARTIALLY_EVALUATED",
  "READY_FOR_FACULTY_REVIEW",
  "ready_for_finalization",
]);

/**
 * Resolves a submission's multi-field MongoDB state into one of the 10 canonical
 * Faculty Module statuses.
 */
export function resolveCanonicalSubmissionStatus(sheet, evaluation = null) {
  if (!sheet) return CANONICAL_STATUSES.PENDING;

  const submissionStatus = String(sheet.submissionStatus || "").trim();
  const processingStatus = String(sheet.processingStatus || "").toLowerCase().trim();
  const ocrStatus = String(sheet.ocrStatus || "").toLowerCase().trim();
  const evalStatus = String(
    sheet.evaluationStatus || evaluation?.evaluationStatus || ""
  ).trim();
  const evalStatusUpper = evalStatus.toUpperCase();
  const reviewStatus = String(
    sheet.reviewStatus || evaluation?.reviewStatus || ""
  ).trim();
  const reviewStatusUpper = reviewStatus.toUpperCase();
  const uploadStatus = String(sheet.uploadStatus || "").trim();

  // 1. Approved / Finalized / Published
  if (
    APPROVED_REVIEW_STATES.has(reviewStatus) ||
    APPROVED_REVIEW_STATES.has(reviewStatusUpper) ||
    APPROVED_EVAL_STATES.has(evalStatus) ||
    APPROVED_EVAL_STATES.has(evalStatusUpper) ||
    submissionStatus === "Published" ||
    sheet.resultPublication?.status === "RESULT_PUBLISHED"
  ) {
    return CANONICAL_STATUSES.APPROVED;
  }

  // 2. OCR Failed
  if (
    ocrStatus === "failed" ||
    processingStatus === "failed" ||
    submissionStatus === "Failed"
  ) {
    return CANONICAL_STATUSES.OCR_FAILED;
  }

  // 3. Evaluation Failed
  if (
    evalStatusUpper === "EVALUATION_FAILED" ||
    evalStatusUpper === "FAILED" ||
    uploadStatus === "Evaluation Failed"
  ) {
    return CANONICAL_STATUSES.EVALUATION_FAILED;
  }

  // 4. Awaiting Faculty Review (AI evaluation complete or explicitly awaiting review / rejected for revision)
  if (
    reviewStatusUpper === "READY_FOR_FACULTY_REVIEW" ||
    reviewStatusUpper === "FACULTY_REVIEW_IN_PROGRESS" ||
    reviewStatusUpper === "REVISION_REQUIRED" ||
    reviewStatusUpper === "REJECTED" ||
    evalStatusUpper === "READY_FOR_FACULTY_REVIEW" ||
    submissionStatus === "Faculty Review"
  ) {
    return CANONICAL_STATUSES.AWAITING_FACULTY_REVIEW;
  }

  // 5. Evaluation Completed
  if (EVAL_COMPLETED_STATES.has(evalStatus) || EVAL_COMPLETED_STATES.has(evalStatusUpper)) {
    return CANONICAL_STATUSES.EVALUATION_COMPLETED;
  }

  // 6. Evaluating (active AI evaluation)
  if (EVALUATING_STATES.has(evalStatusUpper) || evalStatusUpper === "AI_PENDING") {
    return CANONICAL_STATUSES.EVALUATING;
  }

  // 7. OCR Completed (OCR done, evaluation not yet started or awaiting answer key)
  if (
    ocrStatus === "completed" ||
    ocrStatus === "digital (direct)" ||
    processingStatus === "completed" ||
    processingStatus === "ready_for_evaluation"
  ) {
    return CANONICAL_STATUSES.OCR_COMPLETED;
  }

  // 8. Processing (OCR in progress)
  if (
    processingStatus === "processing" ||
    ocrStatus === "processing" ||
    submissionStatus === "Processing"
  ) {
    return CANONICAL_STATUSES.PROCESSING;
  }

  // 9. Pending
  if (
    submissionStatus === "Pending" ||
    submissionStatus === "Pending AI Evaluation"
  ) {
    return CANONICAL_STATUSES.PENDING;
  }

  // 10. Submitted
  return CANONICAL_STATUSES.SUBMITTED;
}

/**
 * Appends a structured processing log entry to an AnswerSheet document.
 */
export async function appendProcessingLog(sheetId, { stage, status, message, attempt = 1 }) {
  if (!sheetId) return;
  try {
    await AnswerSheet.updateOne(
      { _id: sheetId },
      {
        $push: {
          processingLogs: {
            $each: [
              {
                timestamp: new Date(),
                stage: String(stage || "agent"),
                status: String(status || "info"),
                message: String(message || ""),
                attempt: Number(attempt) || 1,
              },
            ],
            $slice: -50,
          },
        },
      }
    );
  } catch {
    // Non-fatal logging failure
  }
}

export default {
  CANONICAL_STATUSES,
  resolveCanonicalSubmissionStatus,
  appendProcessingLog,
};

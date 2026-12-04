import mongoose from "mongoose";
import AnswerSheet from "../models/AnswerSheet.js";
import Evaluation from "../models/Evaluation.js";
import ApiError from "../utils/ApiError.js";
import { STATUS_CODES } from "../constants/statusCodes.js";

/**
 * Retrieves published results belonging to the authenticated student.
 * @param {string} studentId User ID of the student.
 * @param {object} filters Course and pagination filters.
 */
export const getStudentResults = async (studentId, filters = {}) => {
  const query = {
    student: studentId,
    isDeleted: false,
    $or: [
      { "resultPublication.status": "RESULT_PUBLISHED" },
      {
        submissionStatus: "Published",
        "resultPublication.status": { $nin: ["READY_FOR_RESULT_PUBLICATION", "RESULT_UNPUBLISHED"] },
      },
    ],
  };

  // Optional exam or subject filters
  if (filters.examId) query.exam = filters.examId;

  const page = parseInt(filters.page) || 1;
  const limit = parseInt(filters.limit) || 10;
  const skip = (page - 1) * limit;

  const total = await AnswerSheet.countDocuments(query);
  const sheets = await AnswerSheet.find(query)
    .sort("-resultPublication.publishedAt -updatedAt")
    .skip(skip)
    .limit(limit)
    .populate("exam", "title examDate totalMarks")
    .populate("subject", "name code");

  const evals = sheets.length > 0
    ? await Evaluation.find({ answerSheet: { $in: sheets.map((s) => s._id) }, isDeleted: false }).lean()
    : [];
  const evalMap = new Map(evals.map((ev) => [String(ev.answerSheet), ev]));

  const data = sheets.map((as) => {
    const evaluation = evalMap.get(String(as._id));
    const totalFinalMarks =
      as.evaluationSummary?.totalAwardedMarks ?? evaluation?.obtainedMarks ?? 0;
    const maximumMarks =
      as.evaluationSummary?.totalMaximumMarks ?? evaluation?.totalMarks ?? as.exam?.totalMarks ?? 10;
    const percentage =
      as.evaluationSummary?.percentage ??
      evaluation?.percentage ??
      (maximumMarks > 0 ? Number(((totalFinalMarks / maximumMarks) * 100).toFixed(1)) : 0);

    return {
      id: as._id,
      answerSheetId: as._id,
      evaluationId: evaluation?._id || as._id,
      examId: as.exam?._id,
      examName: as.exam?.title || "Exam",
      subjectName: as.subject?.name || "N/A",
      subjectCode: as.subject?.code || "",
      course: as.subject?.name || "N/A",
      examDate: as.exam?.examDate || as.createdAt,
      totalFinalMarks,
      maximumMarks,
      finalScore: totalFinalMarks,
      totalScore: maximumMarks,
      percentage,
      grade: evaluation?.grade || (percentage >= 40 ? "P" : "F"),
      status: "approved",
      publishedAt: as.resultPublication?.publishedAt || as.updatedAt,
    };
  });

  return {
    data,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
};

/**
 * Retrieves student-safe result details after verification of ownership and publication status.
 * @param {string} answerSheetId AnswerSheet ID (or Exam ID / Evaluation ID fallback).
 * @param {string} studentId Student's user ID.
 */
export const getStudentResultDetails = async (answerSheetId, studentId) => {
  let ansSheet = await AnswerSheet.findOne({
    _id: answerSheetId,
    student: studentId,
    isDeleted: false,
  })
    .populate("student")
    .populate("exam")
    .populate("subject");

  if (!ansSheet && mongoose.Types.ObjectId.isValid(answerSheetId)) {
    // Fallback 1: check if caller passed examId
    ansSheet = await AnswerSheet.findOne({
      exam: answerSheetId,
      student: studentId,
      isDeleted: false,
    })
      .sort({ createdAt: -1 })
      .populate("student")
      .populate("exam")
      .populate("subject");

    // Fallback 2: check if caller passed evaluationId
    if (!ansSheet) {
      const evalDoc = await Evaluation.findOne({ _id: answerSheetId, isDeleted: false });
      if (evalDoc && evalDoc.answerSheet) {
        ansSheet = await AnswerSheet.findOne({
          _id: evalDoc.answerSheet,
          student: studentId,
          isDeleted: false,
        })
          .populate("student")
          .populate("exam")
          .populate("subject");
      }
    }
  }

  if (!ansSheet) {
    // Return generic 404 to avoid leaking draft existence
    throw new ApiError(STATUS_CODES.NOT_FOUND, "RESULT_NOT_AVAILABLE: The requested result is not available.");
  }

  const pubStatus = ansSheet.resultPublication?.status;
  const isExplicitlyUnpublished =
    pubStatus === "RESULT_UNPUBLISHED" || pubStatus === "READY_FOR_RESULT_PUBLICATION";
  const isPublished =
    pubStatus === "RESULT_PUBLISHED" ||
    (!isExplicitlyUnpublished && ansSheet.submissionStatus === "Published");

  if (!isPublished) {
    // Return generic 404
    throw new ApiError(STATUS_CODES.NOT_FOUND, "RESULT_NOT_AVAILABLE: The requested result is not available.");
  }

  const evaluation = await Evaluation.findOne({ answerSheet: ansSheet._id, isDeleted: false });
  if (!evaluation) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "RESULT_NOT_AVAILABLE: Detailed evaluation records not found.");
  }

  const totalScore = ansSheet.evaluationSummary?.totalMaximumMarks || evaluation.totalMarks || 10;
  const finalScore = ansSheet.evaluationSummary?.totalAwardedMarks || evaluation.obtainedMarks || 0;
  const percentage = ansSheet.evaluationSummary?.percentage || evaluation.percentage || 0;

  const evaluationDTO = {
    id: ansSheet._id,
    evaluationId: evaluation._id,
    answerSheetId: ansSheet._id,
    subjectName: ansSheet.subject?.name || "Subject",
    subjectCode: ansSheet.subject?.code || "",
    examName: ansSheet.exam?.title || "Exam",
    date: ansSheet.resultPublication?.publishedAt
      ? new Date(ansSheet.resultPublication.publishedAt).toLocaleDateString()
      : new Date(ansSheet.createdAt).toLocaleDateString(),
    createdAt: ansSheet.createdAt,
    finalScore,
    totalScore,
    percentage,
    grade: evaluation.grade || "F",
    similarityIndex: evaluation.similarityIndex || 0,
    strengths: Array.isArray(evaluation.strengths) ? evaluation.strengths : [],
    weaknesses: Array.isArray(evaluation.weaknesses) ? evaluation.weaknesses : [],
    suggestions: Array.isArray(evaluation.suggestions) ? evaluation.suggestions : [],
    status: "approved",
    answerSheet: {
      _id: ansSheet._id,
      student: {
        name: ansSheet.student?.name || "Student",
        rollNo: ansSheet.student?.rollNo || "N/A",
      },
      exam: {
        _id: ansSheet.exam?._id || "",
        title: ansSheet.exam?.title || "Exam",
      },
      subject: {
        code: ansSheet.subject?.code || "",
        name: ansSheet.subject?.name || "",
      },
    },
  };

  const examQuestions = ansSheet.exam?.questions || [];
  const rawQuestions = Array.isArray(evaluation.questions) ? evaluation.questions : [];
  const questionsDTO = rawQuestions.map((q, idx) => {
    const examQ = examQuestions.find(
      (eq) => eq._id && q.questionId && eq._id.toString() === q.questionId.toString()
    );
    const finalMarksAwarded =
      q.facultyAwardedMarks !== undefined && q.facultyAwardedMarks !== null
        ? q.facultyAwardedMarks
        : q.finalAwardedMarks !== undefined && q.finalAwardedMarks !== null
        ? q.finalAwardedMarks
        : q.aiAwardedMarks;

    return {
      id: q._id || q.questionId || String(idx),
      questionId: q.questionId || String(idx),
      questionNumber: examQ ? examQ.questionNumber : idx + 1,
      questionText: examQ ? examQ.questionText : q.questionText || `Question ${idx + 1}`,
      weight: examQ?.maximumMarks || q.maximumMarks || q.maxMarks || 10,
      expectedAnswer: examQ?.modelAnswer || "",
      studentAnswer: q.studentAnswer || q.recognizedText || "",
      status: q.status || "match",
      conceptMatch: q.confidence !== undefined ? Math.round(q.confidence * 100) : 100,
      score: finalMarksAwarded ?? 0,
      feedback: q.facultyComment || q.feedback || "",
    };
  });

  return {
    evaluation: evaluationDTO,
    questions: questionsDTO,
  };
};

export default {
  getStudentResults,
  getStudentResultDetails,
};

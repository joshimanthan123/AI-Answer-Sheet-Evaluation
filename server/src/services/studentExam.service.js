import mongoose from "mongoose";
import User from "../models/User.js";
import Exam from "../models/Exam.js";
import Subject from "../models/Subject.js";
import Course from "../models/Course.js";
import Department from "../models/Department.js";
import AnswerSheet from "../models/AnswerSheet.js";
import Evaluation from "../models/Evaluation.js";
import ApiError from "../utils/ApiError.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import evaluationPipelineService from "./ai/evaluationPipeline.service.js";
import { recognizeStrokesViaCli } from "./answerSheet.service.js";
import logger from "../utils/logger.js";

// Helper to determine if a submission status is finalized/locked
export const isSubmissionLocked = (status) => {
  if (!status) return false;
  return ["Submitted", "Pending AI Evaluation", "Faculty Review", "Published", "Completed"].includes(status);
};


// Reusable logic to get student eligible subject ids
export const getStudentEligibleSubjectIds = async (student) => {
  if (!student) return [];
  
  const allSubjects = await Subject.find({
    isDeleted: { $ne: true },
  }).populate({
    path: "course",
    populate: { path: "department" }
  }).lean();

  if (!allSubjects || allSubjects.length === 0) return [];

  let filtered = allSubjects;

  if (student.semester) {
    const studentSemStr = student.semester.toString().trim();
    filtered = filtered.filter(sub => {
      if (!sub.semester) return true;
      return sub.semester.toString().trim() === studentSemStr;
    });
  }

  if (student.department) {
    const studentDeptStr = student.department.toString().toLowerCase().trim();
    
    // Helper to get common abbreviations/aliases
    const getAliases = (str) => {
      const aliases = new Set([str]);
      if (str.includes("computer") || str.includes("ce") || str === "cs") {
        aliases.add("computer");
        aliases.add("engineering");
        aliases.add("ce");
        aliases.add("cs");
      }
      if (str.includes("information") || str.includes("it")) {
        aliases.add("information");
        aliases.add("technology");
        aliases.add("it");
      }
      return Array.from(aliases);
    };

    const studentAliases = getAliases(studentDeptStr);

    filtered = filtered.filter(sub => {
      const course = sub.course;
      if (!course || !course.department) return true;
      const dept = course.department;
      const deptIdStr = typeof dept === "object" && dept._id ? dept._id.toString().toLowerCase() : (typeof dept === "string" ? dept.toLowerCase() : "");
      const deptNameStr = typeof dept === "object" && dept.name ? dept.name.toLowerCase() : "";
      const deptCodeStr = typeof dept === "object" && dept.code ? dept.code.toLowerCase() : "";

      // General / Default course subjects are open to all students
      if (
        deptNameStr.includes("general") ||
        deptCodeStr.includes("gen") ||
        deptCodeStr.includes("get")
      ) {
        return true;
      }

      if (deptIdStr === studentDeptStr) return true;

      // Check if any alias matches name or code
      for (const alias of studentAliases) {
        if (alias.length <= 2) {
          // Short code (e.g. "ce", "ec", "it", "cs"): match exact code or word boundary
          const regex = new RegExp(`\\b${alias}\\b`, "i");
          if (
            deptCodeStr === alias ||
            deptCodeStr.startsWith(alias + "-") ||
            deptCodeStr.startsWith(alias + "_") ||
            regex.test(deptNameStr)
          ) {
            return true;
          }
        } else {
          // Longer terms (e.g. "computer", "engineering", "information"): substring match is safe
          if (
            (deptNameStr && deptNameStr.includes(alias)) ||
            (deptCodeStr && deptCodeStr.includes(alias))
          ) {
            return true;
          }
        }
      }

      return false;
    });
  }

  return filtered.map(sub => sub._id.toString());
};

// Centralized status and canEnter calculator
export const getExamStatusAndEligibility = (exam, submission, evaluation, now = new Date()) => {
  const subStatus = submission ? submission.submissionStatus : "not_started";
  const ocrStr = submission ? (submission.ocrStatus || "") : "";
  const processingStr = submission ? (submission.processingStatus || "") : "";
  const uploadStr = submission ? (submission.uploadStatus || "") : "";
  const evalStatus = evaluation ? evaluation.evaluationStatus : null;

  const alreadySubmitted = submission && ["Submitted", "Pending AI Evaluation", "Faculty Review", "Published", "Completed"].includes(subStatus);
  const alreadyStarted = submission && ["Started", "Auto Saving"].includes(subStatus);

  const examDate = exam.examDate ? new Date(exam.examDate) : null;
  const start = exam.startTime ? new Date(exam.startTime) : examDate;
  const end = exam.endTime ? new Date(exam.endTime) : (start ? new Date(start.getTime() + (exam.duration || 60) * 60 * 1000) : null);

  let status = "expired";
  let canEnter = false;
  let reason = null;

  // Determine stage and status based on priority list
  if (evalStatus === "PUBLISHED" || evalStatus === "published" || subStatus === "Published" || uploadStr === "Published" || submission?.resultPublication?.status === "RESULT_PUBLISHED") {
    status = "published";
    canEnter = false;
    reason = "Results have been published.";
  } else if (subStatus === "Faculty Review" || uploadStr === "Faculty Review" || evalStatus === "FACULTY_REVIEW") {
    status = "reviewed";
    canEnter = false;
    reason = "Submission is under review.";
  } else if (subStatus === "Pending AI Evaluation" || uploadStr === "AI Evaluation" || ["AI_PENDING", "LLM_PROCESSING", "GRADING", "AI_COMPLETED"].includes(evalStatus)) {
    status = "processing";
    canEnter = false;
    reason = "Answers are undergoing AI evaluation.";
  } else if (processingStr === "processing" || ocrStr === "processing" || uploadStr === "HWR Processing") {
    status = "processing";
    canEnter = false;
    reason = "Handwriting recognition is processing.";
  } else if (alreadySubmitted) {
    status = "submitted";
    canEnter = false;
    reason = "You have already submitted this exam.";
  } else if (alreadyStarted && (!end || now <= end)) {
    status = "in_progress";
    canEnter = true;
  } else if (start && now < start) {
    status = "upcoming";
    canEnter = false;
    reason = "Exam has not started yet.";
  } else if (end && now > end) {
    status = "expired";
    canEnter = false;
    reason = "Exam duration has expired.";
  } else {
    status = "active";
    canEnter = true;
  }

  return { status, canEnter, reason, startTime: start, endTime: end };
};

// Retrieve eligible student exams
export const getStudentExams = async (studentId, query = {}) => {
  const student = await User.findById(studentId).lean();
  if (!student) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
  }

  // Determine eligible subjects first
  const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
  const subjectMatch = { $in: eligibleSubjectIds };

  const { page = 1, limit = 10, status, search } = query;

  // Search filtering
  const mongoQuery = {
    $or: [{ isPublished: true }, { examStatus: { $in: ["Published", "Active", "Completed"] } }],
    isDeleted: { $ne: true },
    subject: subjectMatch,
  };

  // Fetch candidate exams after eligibility filter (newest first)
  let candidateExams = await Exam.find(mongoQuery)
    .populate("subject", "name code semester")
    .sort({ startTime: -1, examDate: -1, createdAt: -1 })
    .lean();

  if (search && search.trim() !== "") {
    const sTerm = search.trim().toLowerCase();
    candidateExams = candidateExams.filter(exam => {
      const titleMatch = exam.title && exam.title.toLowerCase().includes(sTerm);
      const subNameMatch = exam.subject && exam.subject.name && exam.subject.name.toLowerCase().includes(sTerm);
      const subCodeMatch = exam.subject && exam.subject.code && exam.subject.code.toLowerCase().includes(sTerm);
      return titleMatch || subNameMatch || subCodeMatch;
    });
  }

  const now = new Date();

  // Fetch student answer sheets and evaluations
  const studentSubmissions = await AnswerSheet.find({
    student: studentId,
    isDeleted: { $ne: true },
  }).lean();

  const studentSubmissionIds = studentSubmissions.map(s => s._id);
  const evaluations = await Evaluation.find({
    answerSheet: { $in: studentSubmissionIds },
    isDeleted: { $ne: true },
  }).lean();

  // Map each exam
  const mappedExams = [];
  for (const exam of candidateExams) {
    const submission = studentSubmissions.find(s => s.exam && s.exam.toString() === exam._id.toString());
    const evaluation = submission ? evaluations.find(ev => ev.answerSheet && ev.answerSheet.toString() === submission._id.toString()) : null;

    const { status: resolvedStatus, canEnter, reason, startTime, endTime } = getExamStatusAndEligibility(exam, submission, evaluation, now);

    const subStatus = submission ? submission.submissionStatus : "not_started";
    let normSubmissionStatus = "not_started";
    if (submission) {
      if (["Submitted", "Pending AI Evaluation", "Faculty Review", "Published", "Completed"].includes(subStatus)) {
        normSubmissionStatus = "submitted";
      } else if (["Started", "Auto Saving"].includes(subStatus)) {
        normSubmissionStatus = "in_progress";
      }
    }

    mappedExams.push({
      id: exam._id,
      submissionId: submission ? submission._id : null,
      title: exam.title,
      subject: exam.subject ? exam.subject.name : "",
      subjectCode: exam.subject ? exam.subject.code : "",
      semester: exam.subject ? exam.subject.semester : null,
      department: student.department || "",
      startTime,
      endTime,
      duration: exam.duration,
      totalMarks: exam.totalMarks,
      status: resolvedStatus,
      submissionStatus: normSubmissionStatus,
      canEnter,
      reason,
      createdAt: exam.createdAt,
    });
  }

  // Sort mapped exams by status priority then by startTime/createdAt descending
  const statusPriorityMap = {
    active: 1,
    in_progress: 2,
    upcoming: 3,
    processing: 4,
    reviewed: 5,
    published: 6,
    submitted: 7,
    expired: 8,
  };

  mappedExams.sort((a, b) => {
    const pA = statusPriorityMap[a.status] || 99;
    const pB = statusPriorityMap[b.status] || 99;
    if (pA !== pB) return pA - pB;
    const dateA = a.startTime ? new Date(a.startTime).getTime() : (a.createdAt ? new Date(a.createdAt).getTime() : 0);
    const dateB = b.startTime ? new Date(b.startTime).getTime() : (b.createdAt ? new Date(b.createdAt).getTime() : 0);
    return dateB - dateA;
  });

  // Filter based on status parameter if provided
  let filteredExams = mappedExams;
  if (status) {
    const sLower = status.toLowerCase();
    filteredExams = mappedExams.filter(e => {
      if (sLower === "active") return e.status === "active";
      if (sLower === "upcoming") return e.status === "upcoming";
      if (sLower === "in_progress") return e.status === "in_progress";
      if (sLower === "submitted") return ["submitted", "processing", "reviewed"].includes(e.status);
      if (sLower === "published") return e.status === "published";
      if (sLower === "completed") return ["submitted", "processing", "reviewed", "published"].includes(e.status);
      if (sLower === "expired") return e.status === "expired";
      return true;
    });
  }

  // Paginate manually after mapping and filtering
  const total = filteredExams.length;
  const pageNum = Number(page);
  const limitNum = Number(limit);
  const totalPages = Math.ceil(total / limitNum);
  const paginatedExams = filteredExams.slice((pageNum - 1) * limitNum, pageNum * limitNum);

  return {
    exams: paginatedExams,
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      totalPages,
    }
  };
};

// Retrieve eligible student exam details by ID
export const getStudentExamById = async (studentId, examId) => {
  const student = await User.findById(studentId).lean();
  if (!student) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
  }

  const exam = await Exam.findOne({ _id: examId, isDeleted: { $ne: true } })
    .populate("subject", "name code semester")
    .lean();

  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam not found");
  }

  const isExamPublished = exam.isPublished || ["Published", "Active", "Completed"].includes(exam.examStatus);
  if (!isExamPublished) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has not been published yet");
  }

  // Check eligibility
  const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
  const isEligible = eligibleSubjectIds.includes(exam.subject._id.toString());
  if (!isEligible) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not eligible to access this exam");
  }

  const submission = await AnswerSheet.findOne({
    student: studentId,
    exam: examId,
    isDeleted: { $ne: true },
  }).lean();

  const evaluation = submission ? await Evaluation.findOne({
    answerSheet: submission._id,
    isDeleted: { $ne: true },
  }).lean() : null;

  const { status, canEnter, reason, startTime, endTime } = getExamStatusAndEligibility(exam, submission, evaluation, new Date());

  return {
    id: exam._id,
    title: exam.title,
    subject: exam.subject ? exam.subject.name : "",
    subjectCode: exam.subject ? exam.subject.code : "",
    description: exam.description || "",
    instructions: exam.instructions && exam.instructions.length > 0 ? exam.instructions : ["Answer all questions.", "Submit before the timer expires."],
    startTime,
    endTime,
    duration: exam.duration,
    totalMarks: exam.totalMarks,
    status,
    canEnter,
    reason,
  };
};

// Retrieve eligible student exam eligibility specifically
export const getStudentExamEligibility = async (studentId, examId) => {
  const student = await User.findById(studentId).lean();
  if (!student) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
  }

  const exam = await Exam.findOne({ _id: examId, isDeleted: false }).lean();
  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam not found");
  }

  const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
  const isEligible = eligibleSubjectIds.includes(exam.subject.toString());

  if (!isEligible) {
    return {
      eligible: false,
      canEnter: false,
      reason: "You are not eligible for this subject/exam.",
      status: "not_eligible"
    };
  }

  const submission = await AnswerSheet.findOne({
    student: studentId,
    exam: examId,
    isDeleted: false,
  }).lean();

  const evaluation = submission ? await Evaluation.findOne({
    answerSheet: submission._id,
    isDeleted: false,
  }).lean() : null;

  const { status, canEnter, reason } = getExamStatusAndEligibility(exam, submission, evaluation, new Date());

  return {
    eligible: true,
    canEnter,
    reason,
    status
  };
};

// Retrieve student exam workspace data
export const getStudentExamWorkspace = async (studentId, examId) => {
  const student = await User.findById(studentId).lean();
  if (!student) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
  }

  const exam = await Exam.findOne({ _id: examId, isDeleted: false })
    .populate("subject", "name code semester")
    .lean();

  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam not found");
  }

  const isExamPublished = exam.isPublished || ["Published", "Active", "Completed"].includes(exam.examStatus);
  if (!isExamPublished) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has not been published yet");
  }

  // Verify subject/course eligibility
  const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
  const isEligible = eligibleSubjectIds.includes(exam.subject._id.toString());
  if (!isEligible) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not eligible to access this exam");
  }

  // Load existing submission
  const submission = await AnswerSheet.findOne({
    student: studentId,
    exam: examId,
    isDeleted: false,
  }).lean();

  const evaluation = submission ? await Evaluation.findOne({
    answerSheet: submission._id,
    isDeleted: false,
  }).lean() : null;

  const { status } = getExamStatusAndEligibility(exam, submission, evaluation, new Date());

  // Enforce access validation block
  if (status === "upcoming") {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has not started yet");
  }
  if (status === "expired") {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam is no longer available");
  }
  if (status === "submitted" || status === "processing" || status === "reviewed" || status === "published") {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has already been submitted");
  }

  // Format safe list of questions (remove answers or points information not meant for students)
  const safeQuestions = (exam.questions || []).map(q => ({
    id: q._id || q.questionNumber.toString(),
    questionNumber: q.questionNumber,
    questionText: q.questionText,
    maximumMarks: q.maximumMarks || q.marks,
    required: q.required !== false,
  }));

  return {
    exam: {
      id: exam._id,
      title: exam.title,
      subject: exam.subject ? exam.subject.name : "",
      subjectCode: exam.subject ? exam.subject.code : "",
      duration: exam.duration,
      totalMarks: exam.totalMarks,
      startTime: exam.startTime,
      endTime: exam.endTime,
      instructions: exam.instructions && exam.instructions.length > 0 ? exam.instructions : ["Answer all questions.", "Make sure to write clearly on the digital canvas.", "Autosave processes your edits in the background."],
    },
    questions: safeQuestions,
    submission: submission ? {
      id: submission._id,
      status: submission.submissionStatus,
      startedAt: submission.createdAt,
      lastSavedAt: submission.lastSavedAt,
      answers: submission.answers || [],
    } : null,
    serverTime: new Date().toISOString(),
  };
};

// Start or resume an exam submission for a student
export const startStudentExam = async (studentId, examId) => {
  const student = await User.findById(studentId).lean();
  if (!student) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
  }

  const exam = await Exam.findOne({ _id: examId, isDeleted: false })
    .populate("subject", "name code semester")
    .lean();

  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam not found");
  }

  const isExamPublished = exam.isPublished || ["Published", "Active", "Completed"].includes(exam.examStatus);
  if (!isExamPublished) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has not been published yet");
  }

  // Check eligibility
  const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
  const isEligible = eligibleSubjectIds.includes(exam.subject._id.toString());
  if (!isEligible) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not eligible to access this exam");
  }

  // Check existing submission
  let submission = await AnswerSheet.findOne({
    student: studentId,
    exam: examId,
    isDeleted: false,
  });

  const evaluation = submission ? await Evaluation.findOne({
    answerSheet: submission._id,
    isDeleted: false,
  }).lean() : null;

  const { status, canEnter } = getExamStatusAndEligibility(exam, submission, evaluation, new Date());

  if (!canEnter) {
    if (status === "upcoming") {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has not started yet");
    }
    if (status === "expired") {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam is no longer available");
    }
    if (status === "submitted" || status === "processing" || status === "reviewed" || status === "published") {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has already been submitted");
    }
    throw new ApiError(STATUS_CODES.FORBIDDEN, "Exam is not currently accessible");
  }

  if (!submission) {
    // Start new draft submission (autonomously ensure idempotency)
    try {
      const examFacultyId = exam.createdBy || (exam.subject && exam.subject.faculty) || null;
      submission = await AnswerSheet.create({
        student: studentId,
        subject: exam.subject._id,
        exam: examId,
        facultyId: examFacultyId,
        submissionStatus: "Started",
        submissionType: "DIGITAL",
        attemptNo: 1,
        answers: [],
        createdBy: studentId,
      });
    } catch (createErr) {
      // If concurrent request created a draft, resolve to it
      submission = await AnswerSheet.findOne({
        student: studentId,
        exam: examId,
        isDeleted: false,
      });
      if (!submission) throw createErr;
    }

    // Deduplicate in case of parallel creation race
    const allDrafts = await AnswerSheet.find({
      student: studentId,
      exam: examId,
      submissionStatus: { $in: ["Started", "Draft", "Auto Saving", "Pending"] },
      isDeleted: false,
    }).sort("createdAt");

    if (allDrafts.length > 1) {
      const [primary, ...duplicates] = allDrafts;
      await AnswerSheet.updateMany(
        { _id: { $in: duplicates.map((d) => d._id) } },
        { $set: { isDeleted: true } }
      );
      submission = primary;
    }
  }

  return {
    id: submission._id,
    status: submission.submissionStatus,
    startedAt: submission.createdAt,
    lastSavedAt: submission.lastSavedAt,
  };
};

// Autosave answers to the database
export const autosaveStudentExamAnswer = async (studentId, examId, payload) => {
  const {
    questionId,
    handwrittenData,
    recognizedText,
    text,
    answerText,
    answer_text,
    originalImageReference,
    sourceImageReference
  } = payload;
  if (!questionId) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "questionId is required");
  }

  const student = await User.findById(studentId).lean();
  if (!student) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
  }

  const exam = await Exam.findOne({ _id: examId, isDeleted: false }).lean();
  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam not found");
  }

  const isExamPublished = exam.isPublished || ["Published", "Active", "Completed"].includes(exam.examStatus);
  if (!isExamPublished) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has not been published yet");
  }

  // Check eligibility
  const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
  const isEligible = eligibleSubjectIds.includes(exam.subject.toString());
  if (!isEligible) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not eligible to access this exam");
  }

  // Load existing submission
  const submission = await AnswerSheet.findOne({
    student: studentId,
    exam: examId,
    isDeleted: false,
  });

  if (!submission) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "In-progress answer sheet not found. Call start exam first.");
  }

  if (isSubmissionLocked(submission.submissionStatus)) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has already been submitted and is locked");
  }

  const evaluation = await Evaluation.findOne({
    answerSheet: submission._id,
    isDeleted: false,
  }).lean();

  const { status, canEnter } = getExamStatusAndEligibility(exam, submission, evaluation, new Date());

  // Enforce authoritative time check & submission status check
  if (!canEnter || ["submitted", "processing", "reviewed", "published"].includes(status)) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "Exam is closed or already submitted");
  }

  const normalizedHandwritten = typeof handwrittenData === "string" ? handwrittenData : JSON.stringify(handwrittenData || {});
  const incomingTypedText = (recognizedText || text || answerText || answer_text || "").trim();
  const imgRef = originalImageReference || sourceImageReference || "";

  // Locate index in answers array
  const existingAnswerIndex = submission.answers.findIndex(
    ans => ans.questionId.toString() === questionId.toString()
  );

  if (existingAnswerIndex !== -1) {
    submission.answers[existingAnswerIndex].handwrittenData = normalizedHandwritten;
    if (incomingTypedText) {
      submission.answers[existingAnswerIndex].recognizedText = incomingTypedText;
      submission.answers[existingAnswerIndex].originalOcrText = incomingTypedText;
      submission.answers[existingAnswerIndex].suggestedCorrectedText = incomingTypedText;
    }
    if (imgRef) {
      submission.answers[existingAnswerIndex].sourceImageReference = imgRef;
    }
    submission.answers[existingAnswerIndex].submissionTime = new Date();
  } else {
    submission.answers.push({
      questionId: mongoose.Types.ObjectId.isValid(questionId) ? new mongoose.Types.ObjectId(questionId) : questionId,
      handwrittenData: normalizedHandwritten,
      recognizedText: incomingTypedText,
      originalOcrText: incomingTypedText,
      suggestedCorrectedText: incomingTypedText,
      sourceImageReference: imgRef,
      submissionTime: new Date(),
    });
  }

  if (imgRef && !submission.originalImageReference) {
    submission.originalImageReference = imgRef;
    submission.documentReference = imgRef;
  }

  submission.lastSavedAt = new Date();
  submission.submissionStatus = "Auto Saving";
  await submission.save();

  return {
    success: true,
    lastSavedAt: submission.lastSavedAt,
    status: submission.submissionStatus,
  };
};

// Finalize, lock and submit an exam for AI processing
export const submitStudentExam = async (studentId, examId, submitPayload = {}) => {
  const student = await User.findById(studentId).lean();
  if (!student) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
  }

  const exam = await Exam.findOne({ _id: examId, isDeleted: false })
    .populate("subject", "name code semester")
    .lean();

  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam not found");
  }

  const isExamPublished = exam.isPublished || ["Published", "Active", "Completed"].includes(exam.examStatus);
  if (!isExamPublished) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has not been published yet");
  }

  // 1. Verify eligibility
  const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
  const isEligible = eligibleSubjectIds.includes(exam.subject._id.toString());
  if (!isEligible) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not eligible to access this exam");
  }

  // 2. Retrieve existing submission
  let submission = await AnswerSheet.findOne({
    student: studentId,
    exam: examId,
    isDeleted: false,
  });

  if (!submission) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "No active exam session found. Start the exam first.");
  }

  const evaluation = await Evaluation.findOne({
    answerSheet: submission._id,
    isDeleted: false,
  }).lean();

  // 3. Verify already submitted
  if (isSubmissionLocked(submission.submissionStatus)) {
    return {
      submissionId: submission._id,
      submissionStatus: submission.submissionStatus,
      submittedAt: submission.submittedAt,
      alreadySubmitted: true
    };
  }

  // 4. Verify Submission window
  const { status } = getExamStatusAndEligibility(exam, submission, evaluation, new Date());
  if (status === "expired") {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam duration has expired and cannot be submitted");
  }
  if (status === "upcoming") {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has not started yet");
  }

  // Merge any final answers sent directly in the submit request payload
  if (submitPayload && Array.isArray(submitPayload.answers) && submitPayload.answers.length > 0) {
    for (const incomingAns of submitPayload.answers) {
      if (!incomingAns || !incomingAns.questionId) continue;
      const normalizedHandwritten =
        typeof incomingAns.handwrittenData === "string"
          ? incomingAns.handwrittenData
          : JSON.stringify(incomingAns.handwrittenData || {});
      const incomingTypedText = (
        incomingAns.recognizedText ||
        incomingAns.text ||
        incomingAns.answerText ||
        incomingAns.answer_text ||
        ""
      ).trim();
      const imgRef = incomingAns.originalImageReference || incomingAns.sourceImageReference || "";
      const existingIdx = submission.answers.findIndex(
        (a) => a.questionId.toString() === incomingAns.questionId.toString()
      );
      if (existingIdx !== -1) {
        if (incomingAns.handwrittenData) {
          submission.answers[existingIdx].handwrittenData = normalizedHandwritten;
        }
        if (incomingTypedText) {
          submission.answers[existingIdx].recognizedText = incomingTypedText;
          submission.answers[existingIdx].originalOcrText = incomingTypedText;
          submission.answers[existingIdx].suggestedCorrectedText = incomingTypedText;
        }
        if (imgRef) {
          submission.answers[existingIdx].sourceImageReference = imgRef;
        }
        submission.answers[existingIdx].submissionTime = new Date();
      } else {
        submission.answers.push({
          questionId: mongoose.Types.ObjectId.isValid(incomingAns.questionId)
            ? new mongoose.Types.ObjectId(incomingAns.questionId)
            : incomingAns.questionId,
          handwrittenData: normalizedHandwritten,
          recognizedText: incomingTypedText,
          originalOcrText: incomingTypedText,
          suggestedCorrectedText: incomingTypedText,
          sourceImageReference: imgRef,
          submissionTime: new Date(),
        });
      }
      if (imgRef && !submission.originalImageReference) {
        submission.originalImageReference = imgRef;
        submission.documentReference = imgRef;
      }
    }
    await submission.save();
  }

  const defaultProvider = (process.env.HWR_PROVIDER || "textract").toLowerCase();

  // 5. Perform atomic finalization
  const finalizedSheet = await AnswerSheet.findOneAndUpdate(
    {
      student: studentId,
      exam: examId,
      submissionStatus: { $in: ["Started", "Draft", "Auto Saving", "Pending"] },
      isDeleted: false
    },
    {
      $set: {
        submissionStatus: "Submitted",
        submittedAt: new Date(),
        processingStatus: "processing",
        ocrStatus: "processing",
        ocrProvider: defaultProvider,
        facultyId: submission.facultyId || exam.createdBy || (exam.subject && exam.subject.faculty) || null,
        uploadedFileName: submission.uploadedFileName || `Digital_Exam_${exam.title || examId}.json`,
      }
    },
    { new: true }
  );

  if (!finalizedSheet) {
    // Check if already submitted by concurrent request
    const reloaded = await AnswerSheet.findOne({
      student: studentId,
      exam: examId,
      isDeleted: false
    });
    if (reloaded && isSubmissionLocked(reloaded.submissionStatus)) {
      return {
        submissionId: reloaded._id,
        submissionStatus: reloaded.submissionStatus,
        submittedAt: reloaded.submittedAt,
        alreadySubmitted: true
      };
    }
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Failed to lock the exam sheet for submission.");
  }

  // Clean up any empty abandoned duplicate draft sessions for this student & exam
  await AnswerSheet.updateMany(
    {
      student: studentId,
      exam: examId,
      _id: { $ne: finalizedSheet._id },
      submissionStatus: "Started",
      $or: [{ answers: { $size: 0 } }, { answers: { $exists: false } }],
      isDeleted: false,
    },
    { $set: { isDeleted: true } }
  ).catch((cleanErr) => logger.warn(`Failed cleaning duplicate drafts: ${cleanErr.message}`));

  // 6. Trigger Automatic AI Evaluation Agent after atomic DB persistence
  const { emitSubmissionUpdate } = await import("./realtimeEvents.service.js");
  const { appendProcessingLog, CANONICAL_STATUSES } = await import("../utils/submissionStatus.js");
  const { enqueueAutoEvaluation } = await import("./workAgent.service.js");

  await appendProcessingLog(finalizedSheet._id, {
    stage: "submission",
    status: "submitted",
    message: "Student submitted digital exam answer sheet",
    attempt: 1,
  });
  emitSubmissionUpdate({
    type: "submission_created",
    answerSheetId: String(finalizedSheet._id),
    studentId: String(studentId),
    examId: String(examId),
    canonicalStatus: CANONICAL_STATUSES.SUBMITTED,
    submissionStatus: "Submitted",
  });
  enqueueAutoEvaluation(finalizedSheet._id);

  const latestSheet = await AnswerSheet.findById(finalizedSheet._id).lean();
  const sheetToReturn = latestSheet || finalizedSheet;

  return {
    submissionId: sheetToReturn._id,
    submissionStatus: sheetToReturn.submissionStatus,
    ocrStatus: sheetToReturn.ocrStatus,
    ocrProvider: sheetToReturn.ocrProvider || defaultProvider,
    digitizedText: sheetToReturn.digitizedText || sheetToReturn.extractedText || "",
    submittedAt: sheetToReturn.submittedAt,
    alreadySubmitted: false
  };
};

// Background worker running real digital canvas strokes HWR/OCR processing
export const processDigitalExamHWRBackground = async (sheetId, studentId, userId) => {
  try {
    const answerSheet = await AnswerSheet.findById(sheetId);
    if (!answerSheet) return;

    logger.info(`Starting background HWR processing for digital AnswerSheet ${sheetId}`);

    const exam = await Exam.findById(answerSheet.exam);
    if (!exam) {
      throw new Error("Exam not found during HWR processing");
    }

    const ocrBaseUrl = process.env.OCR_SERVICE_URL || "http://127.0.0.1:8000";
    const uvicornUrl = `${ocrBaseUrl}/api/v1/ocr/recognize-strokes`;
    const defaultProvider = (process.env.HWR_PROVIDER || "textract").toLowerCase();
    const updatedAnswers = [];
    const rawTextParts = [];
    const rawOriginalParts = [];
    let resolvedSheetProvider = defaultProvider;

    for (const ansItem of answerSheet.answers) {
      if (!ansItem.handwrittenData) {
        updatedAnswers.push({
          questionId: ansItem.questionId,
          handwrittenData: "",
          recognizedText: "",
          originalOcrText: "",
          suggestedCorrectedText: "",
          hwrStatus: "Completed",
          confidence: 1.0,
          confidenceLevel: "HIGH",
          provider: defaultProvider,
          submissionTime: ansItem.submissionTime || new Date(),
        });
        continue;
      }

      let parsedHandwritten;
      try {
        parsedHandwritten = typeof ansItem.handwrittenData === "string"
          ? JSON.parse(ansItem.handwrittenData)
          : ansItem.handwrittenData;
      } catch (e) {
        parsedHandwritten = null;
      }

      const matchedQ = exam.questions.find(q => q._id.toString() === ansItem.questionId.toString());
      const qNum = matchedQ ? matchedQ.questionNumber : 1;

      const parsedPages = Array.isArray(parsedHandwritten?.pages)
        ? parsedHandwritten.pages
        : null;
      const rawStrokes = Array.isArray(parsedHandwritten?.strokes)
        ? parsedHandwritten.strokes
        : parsedPages
        ? parsedPages.flatMap((pg) => (Array.isArray(pg.strokes) ? pg.strokes : []))
        : [];
      const hasAnyPageImages = Boolean(
        parsedHandwritten?.imageDataUrl ||
          ansItem.sourceImageReference ||
          (parsedPages && parsedPages.some((pg) => pg?.imageDataUrl))
      );

      if (!parsedHandwritten || (rawStrokes.length === 0 && !hasAnyPageImages)) {
        const directTypedText = (
          ansItem.recognizedText ||
          (parsedHandwritten && (parsedHandwritten.typedText || parsedHandwritten.text || parsedHandwritten.answerText)) ||
          (typeof ansItem.handwrittenData === "string" && !ansItem.handwrittenData.trim().startsWith("{") && !ansItem.handwrittenData.trim().startsWith("[")
            ? ansItem.handwrittenData
            : "") ||
          ""
        ).trim();

        updatedAnswers.push({
          questionId: ansItem.questionId,
          handwrittenData: typeof ansItem.handwrittenData === "string" ? ansItem.handwrittenData : JSON.stringify(ansItem.handwrittenData || {}),
          recognizedText: directTypedText,
          originalOcrText: ansItem.originalOcrText || directTypedText,
          suggestedCorrectedText: ansItem.suggestedCorrectedText || directTypedText,
          hwrStatus: "Completed",
          confidence: 1.0,
          confidenceLevel: "HIGH",
          ocrQualityStatus: "HIGH",
          ocrReviewStatus: "AUTO_VERIFIED",
          needsReview: false,
          provider: "digital_typed",
          pageNumber: qNum,
          submissionTime: ansItem.submissionTime || new Date(),
        });

        if (directTypedText) {
          rawTextParts.push(`Q${qNum}: ${directTypedText}`);
          rawOriginalParts.push(`Q${qNum}: ${directTypedText}`);
        }
        continue;
      }

      const normalizeStrokeList = (list) =>
        (Array.isArray(list) ? list : []).map((st, sIdx) => ({
          points: (st.points || []).map((p) => ({
            x: p.x,
            y: p.y,
            pressure: p.pressure ?? 0.5,
            time: p.time ?? p.t ?? null,
          })),
          color: st.color || "#0000FF",
          width: st.width || 3,
          order: st.order ?? sIdx,
          isEraser: Boolean(st.isEraser || st.color === "#fcfeff" || st.color === "#ffffff"),
        }));

      const normalizedPagesPayload = parsedPages
        ? parsedPages.map((pg, pIdx) => ({
            pageNumber: Number(pg.pageNumber) || pIdx + 1,
            strokes: normalizeStrokeList(pg.strokes),
            imageDataUrl: pg.imageDataUrl || undefined,
          }))
        : undefined;

      const payload = {
        strokes: normalizeStrokeList(rawStrokes),
        pages: normalizedPagesPayload,
        imageDataUrl: parsedHandwritten.imageDataUrl || ansItem.sourceImageReference || undefined,
        canvasWidth: parsedHandwritten.canvasWidth || parsedHandwritten.width || 800,
        canvasHeight: parsedHandwritten.canvasHeight || parsedHandwritten.height || 600,
        page_num: qNum,
        question_id: String(ansItem.questionId),
        question_text: matchedQ ? matchedQ.questionText : "",
        provider: defaultProvider,
      };

      let recognizedText = "";
      let originalOcrText = "";
      let suggestedCorrectedText = "";
      let confidence = 0.0;
      let ocrQualityStatus = "LOW";
      let needsReview = false;
      let provider = defaultProvider;
      let qualityReasons = [];
      let wordConfidence = [];
      let boundingBoxes = [];
      let sourceImageReference = ansItem.sourceImageReference || parsedHandwritten.imageDataUrl || (parsedPages?.[0]?.imageDataUrl || "");
      let generatedOcrImageReference = "";
      let ocrReviewStatus = "PENDING_REVIEW";
      let hwrStatus = "Completed";
      let ocrErrorForAnswer = null;
      let recognizedPages = [];

      try {
        logger.info(`Sending ${payload.strokes.length} strokes (${normalizedPagesPayload ? normalizedPagesPayload.length : 1} page(s)) of question ${ansItem.questionId} (Q${qNum}) to FastAPI for OCR...`);

        const response = await fetch(uvicornUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload),
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`FastAPI strokes OCR returned status ${response.status}: ${errorText}`);
        }

        const result = await response.json();
        if (!result.success || !result.data) {
          throw new Error(result.message || result.error || "Failed to process strokes in python service");
        }

        const hwrResult = result.data;
        recognizedText = (hwrResult.text || "").trim();
        originalOcrText = (hwrResult.original_ocr_text || hwrResult.raw_text || recognizedText).trim();
        suggestedCorrectedText = (hwrResult.suggested_corrected_text || hwrResult.processed_text || recognizedText).trim();
        confidence = hwrResult.confidence ?? 0.9;
        ocrQualityStatus = hwrResult.ocrQualityStatus || "HIGH";
        needsReview = hwrResult.needsReview ?? false;
        provider = hwrResult.provider || defaultProvider;
        qualityReasons = hwrResult.qualityReasons || (hwrResult.qualityReason ? [hwrResult.qualityReason] : []);
        wordConfidence = Array.isArray(hwrResult.word_confidence) ? hwrResult.word_confidence : [];
        boundingBoxes = Array.isArray(hwrResult.bounding_boxes) ? hwrResult.bounding_boxes : [];
        sourceImageReference = hwrResult.source_image_reference || sourceImageReference;
        generatedOcrImageReference = hwrResult.generated_ocr_image_reference || "";
        ocrReviewStatus = hwrResult.review_status || (needsReview ? "NEEDS_MANUAL_REVIEW" : (confidence >= 0.85 ? "AUTO_VERIFIED" : "PENDING_REVIEW"));
        if (Array.isArray(hwrResult.pages)) recognizedPages = hwrResult.pages;
      } catch (ocrErr) {
        logger.warn(`FastAPI stroke recognition unavailable for Q${qNum} (${ocrErr.message}). Running local Python stroke OCR CLI...`);
        const cliResult = await recognizeStrokesViaCli(payload);
        if (cliResult && cliResult.success && cliResult.data) {
          const hwrResult = cliResult.data;
          recognizedText = (hwrResult.text || "").trim();
          originalOcrText = (hwrResult.original_ocr_text || hwrResult.raw_text || recognizedText).trim();
          suggestedCorrectedText = (hwrResult.suggested_corrected_text || hwrResult.processed_text || recognizedText).trim();
          confidence = hwrResult.confidence ?? 0.9;
          ocrQualityStatus = hwrResult.ocrQualityStatus || "HIGH";
          needsReview = hwrResult.needsReview ?? false;
          provider = hwrResult.provider || defaultProvider;
          qualityReasons = hwrResult.qualityReasons || [];
          wordConfidence = Array.isArray(hwrResult.word_confidence) ? hwrResult.word_confidence : [];
          boundingBoxes = Array.isArray(hwrResult.bounding_boxes) ? hwrResult.bounding_boxes : [];
          sourceImageReference = hwrResult.source_image_reference || sourceImageReference;
          generatedOcrImageReference = hwrResult.generated_ocr_image_reference || sourceImageReference;
          ocrReviewStatus = hwrResult.review_status || (confidence >= 0.85 ? "AUTO_VERIFIED" : "PENDING_REVIEW");
          if (Array.isArray(hwrResult.pages)) recognizedPages = hwrResult.pages;
        } else {
          ocrErrorForAnswer = cliResult?.error || ocrErr.message || "OCR recognition failed for digital handwriting.";
          sourceImageReference = cliResult?.source_image_reference || sourceImageReference;
          generatedOcrImageReference = cliResult?.generated_ocr_image_reference || sourceImageReference;
          recognizedText = "";
          originalOcrText = "";
          suggestedCorrectedText = "";
          confidence = 0;
          provider = defaultProvider;
          ocrReviewStatus = "NEEDS_MANUAL_REVIEW";
          needsReview = true;
          hwrStatus = "Failed";
          qualityReasons = [ocrErrorForAnswer];
        }
      }

      resolvedSheetProvider = provider || defaultProvider;

      let confidenceLevel = "HIGH";
      if (confidence < 0.6 || needsReview || ocrQualityStatus === "NEEDS_REVIEW") {
        confidenceLevel = "LOW";
      } else if (confidence < 0.85 || ocrQualityStatus === "MEDIUM") {
        confidenceLevel = "MEDIUM";
      }

      updatedAnswers.push({
        questionId: ansItem.questionId,
        handwrittenData: typeof ansItem.handwrittenData === "string" ? ansItem.handwrittenData : JSON.stringify(ansItem.handwrittenData),
        recognizedText,
        originalOcrText,
        suggestedCorrectedText,
        wordConfidence,
        boundingBoxes,
        pageNumber: qNum,
        sourceImageReference,
        generatedOcrImageReference,
        ocrReviewStatus,
        hwrStatus: ocrErrorForAnswer ? "Failed" : hwrStatus,
        confidence,
        confidenceLevel,
        ocrQualityStatus,
        needsReview,
        provider,
        qualityReasons,
        recognizedPages,
        ocrError: ocrErrorForAnswer,
        submissionTime: ansItem.submissionTime || new Date(),
      });

      if (recognizedText) {
        rawTextParts.push(`Q${qNum}: ${recognizedText}`);
        rawOriginalParts.push(`Q${qNum}: ${originalOcrText || recognizedText}`);
      }
    }

    const failedAnswers = updatedAnswers.filter((a) => a.hwrStatus === "Failed" && a.ocrError);
    const anySucceeded = updatedAnswers.some((a) => a.hwrStatus === "Completed" && (a.recognizedText || "").trim().length > 0);
    if (failedAnswers.length > 0 && !anySucceeded) {
      const combinedErr = failedAnswers.map((a) => a.ocrError).filter(Boolean)[0] || "Digital Pad handwriting OCR failed.";
      answerSheet.answers = updatedAnswers;
      answerSheet.processingStatus = "failed";
      answerSheet.ocrStatus = "failed";
      answerSheet.segmentationStatus = "failed";
      answerSheet.submissionStatus = "Failed";
      answerSheet.uploadStatus = "Failed";
      answerSheet.errorMessage = combinedErr;
      answerSheet.updatedBy = userId;
      await answerSheet.save();
      logger.error(`Background HWR failed for digital AnswerSheet ${sheetId}: ${combinedErr}`);
      return;
    }

    const sheetPages = [];
    let globalPageCursor = 1;
    const digitalAnswers = updatedAnswers.map((ans, idx) => {
      const matchedQ = exam.questions ? exam.questions.find(q => q._id.toString() === ans.questionId.toString()) : null;
      const qNum = matchedQ ? matchedQ.questionNumber : (idx + 1);
      const qText = matchedQ ? matchedQ.questionText : "";
      const maxMarks = matchedQ ? (matchedQ.maximumMarks || matchedQ.marks || 10) : 10;
      let strokes = [];
      let pagesData = [];
      let canvasWidth = 800;
      let canvasHeight = 600;
      if (ans.handwrittenData) {
        try {
          const parsed = typeof ans.handwrittenData === "string" ? JSON.parse(ans.handwrittenData) : ans.handwrittenData;
          if (parsed && Array.isArray(parsed.pages)) {
            pagesData = parsed.pages;
            strokes = parsed.pages.flatMap((pg) => (Array.isArray(pg.strokes) ? pg.strokes : []));
          } else if (parsed && Array.isArray(parsed.strokes)) {
            strokes = parsed.strokes;
          }
          if (parsed && parsed.canvasWidth) canvasWidth = parsed.canvasWidth;
          if (parsed && parsed.canvasHeight) canvasHeight = parsed.canvasHeight;
        } catch (e) {}
      }

      const startPageNum = globalPageCursor;
      if (Array.isArray(ans.recognizedPages) && ans.recognizedPages.length > 0) {
        for (const rp of ans.recognizedPages) {
          sheetPages.push({
            pageNumber: globalPageCursor++,
            originalFileReference: rp.source_image_reference || ans.sourceImageReference || "",
            processedFileReference: rp.generated_ocr_image_reference || ans.generatedOcrImageReference || "",
            processingStatus: "COMPLETED",
            rawText: rp.original_ocr_text || rp.text || "",
            extractedText: rp.text || "",
            originalOcrText: rp.original_ocr_text || rp.text || "",
            suggestedCorrectedText: rp.suggested_corrected_text || rp.text || "",
            confidence: rp.confidence ?? ans.confidence ?? 0.9,
            provider: rp.provider || ans.provider || resolvedSheetProvider,
            wordConfidence: rp.word_confidence || [],
            boundingBoxes: rp.bounding_boxes || [],
            textLayerType: "DIGITAL_PAD",
            reviewStatus: ans.ocrReviewStatus || "PENDING_REVIEW",
          });
        }
      } else {
        sheetPages.push({
          pageNumber: globalPageCursor++,
          originalFileReference: ans.sourceImageReference || "",
          processedFileReference: ans.generatedOcrImageReference || ans.sourceImageReference || "",
          processingStatus: ans.hwrStatus === "Failed" ? "FAILED" : "COMPLETED",
          rawText: ans.originalOcrText || ans.recognizedText || "",
          extractedText: ans.recognizedText || "",
          originalOcrText: ans.originalOcrText || ans.recognizedText || "",
          suggestedCorrectedText: ans.suggestedCorrectedText || ans.recognizedText || "",
          confidence: ans.confidence ?? 0.9,
          provider: ans.provider || resolvedSheetProvider,
          wordConfidence: ans.wordConfidence || [],
          boundingBoxes: ans.boundingBoxes || [],
          textLayerType: ans.provider === "digital_typed" ? "DIGITAL_TYPED" : "DIGITAL_PAD",
          reviewStatus: ans.ocrReviewStatus || "PENDING_REVIEW",
        });
      }

      return {
        question_id: ans.questionId,
        question_number: String(qNum),
        question_text: qText,
        max_marks: maxMarks,
        text: ans.recognizedText || "",
        answer_text: ans.recognizedText || "",
        recognizedText: ans.recognizedText || "",
        original_ocr_text: ans.originalOcrText || ans.recognizedText || "",
        suggested_corrected_text: ans.suggestedCorrectedText || ans.recognizedText || "",
        verified_text: ans.verifiedText || "",
        provider: ans.provider || resolvedSheetProvider,
        word_confidence: ans.wordConfidence || [],
        bounding_boxes: ans.boundingBoxes || [],
        source_image_reference: ans.sourceImageReference || "",
        generated_ocr_image_reference: ans.generatedOcrImageReference || "",
        review_status: ans.ocrReviewStatus || "PENDING_REVIEW",
        manual_correction_status: "UNMODIFIED",
        handwrittenData: ans.handwrittenData || "",
        strokes,
        pages: pagesData,
        canvasWidth,
        canvasHeight,
        page_number: startPageNum,
        confidence: ans.confidence ?? 0.9,
      };
    });

    const firstImageRef =
      digitalAnswers.find((da) => da.source_image_reference)?.source_image_reference ||
      answerSheet.originalImageReference ||
      "";

    answerSheet.answers = updatedAnswers;
    answerSheet.pages = sheetPages;
    answerSheet.digital_answers = digitalAnswers;
    answerSheet.questionWiseAnswers = digitalAnswers;
    answerSheet.extractedText = rawTextParts.join("\n\n");
    answerSheet.digitizedText = rawTextParts.join("\n\n");
    answerSheet.originalOcrText = rawOriginalParts.join("\n\n");
    answerSheet.ocrProvider = resolvedSheetProvider;
    if (firstImageRef) {
      answerSheet.originalImageReference = firstImageRef;
      answerSheet.documentReference = firstImageRef;
    }
    if (!answerSheet.facultyId && exam) {
      answerSheet.facultyId = exam.createdBy || (exam.subject && exam.subject.faculty) || null;
    }
    answerSheet.processingStatus = "completed";
    answerSheet.ocrStatus = "completed";
    answerSheet.segmentationStatus = "completed";  // Digital is pre-segmented by question, mark completed
    answerSheet.submissionStatus = "Pending AI Evaluation";
    answerSheet.uploadStatus = "AI Evaluation";
    answerSheet.errorMessage = null;
    answerSheet.updatedBy = userId;

    await answerSheet.save();
    logger.info(`Background HWR completed successfully for digital AnswerSheet ${sheetId}`);

    // Automatically trigger AI evaluation queueing logic
    evaluationPipelineService.queueEvaluation(sheetId, studentId).catch(async (err) => {
      if (err.message === "ANSWER_KEY_NOT_FOUND") {
        // Not a real failure: the exam has no approved answer key yet. Mark the
        // sheet as awaiting the key (instead of logging a misleading error) so it
        // can be picked up automatically once faculty approves the answer key.
        logger.warn(
          `Digital AnswerSheet ${sheetId}: AI evaluation deferred — no approved answer key for this exam yet. Marking AWAITING_ANSWER_KEY.`
        );
        try {
          await AnswerSheet.findByIdAndUpdate(sheetId, {
            evaluationStatus: "AWAITING_ANSWER_KEY",
            evaluationCurrentStep: "Waiting for an approved answer key",
            evaluationError: null,
            submissionStatus: "Submitted",
            uploadStatus: "Awaiting Answer Key",
          });
        } catch (dbErr) {
          logger.error(
            `Failed to set AWAITING_ANSWER_KEY status for digital AnswerSheet ${sheetId}: ${dbErr.message}`
          );
        }
      } else if (err.message !== "EVALUATION_ALREADY_RUNNING") {
        logger.error(
          `Failed to trigger background evaluation pipeline after digital HWR: ${err.message}`
        );
        try {
          await AnswerSheet.findByIdAndUpdate(sheetId, {
            evaluationStatus: "EVALUATION_FAILED",
            evaluationCurrentStep: "Evaluation queueing failed",
            evaluationError: err.message,
            uploadStatus: "Evaluation Failed",
          });
        } catch (dbErr) {
          logger.error(
            `Failed to set EVALUATION_FAILED status for digital AnswerSheet ${sheetId}: ${dbErr.message}`
          );
        }
      }
    });

  } catch (error) {
    logger.error(`Background HWR pipeline failed for digital AnswerSheet ${sheetId}: ${error.message}`);
    try {
      await AnswerSheet.findByIdAndUpdate(sheetId, {
        processingStatus: "failed",
        ocrStatus: "failed",
        segmentationStatus: "failed",
        submissionStatus: "Failed",
        errorMessage: error.message,
        updatedBy: userId,
      });
    } catch (dbErr) {
      logger.error(`Failed to log error status for digital AnswerSheet ${sheetId}: ${dbErr.message}`);
    }
  }
};

// Map internal statuses to dynamic pipeline steps for student
export const mapInternalStatusToPipeline = (submission, evaluation) => {
  if (!submission) {
    return {
      status: "draft",
      stage: "Student Writes on iPad",
      progress: 0,
      isTerminal: false,
      isFailed: false,
    };
  }

  const subStatus = submission.submissionStatus || "";
  const processingStatus = submission.processingStatus || "";
  const ocrStatus = submission.ocrStatus || "";
  const segmentationStatus = submission.segmentationStatus || "";
  const uploadStatus = submission.uploadStatus || "";
  const evalStatus = evaluation ? evaluation.evaluationStatus : null;

  // 1. Check for failure states
  const hasFailed =
    processingStatus === "failed" ||
    ocrStatus === "failed" ||
    segmentationStatus === "failed" ||
    subStatus === "Failed" ||
    uploadStatus === "Failed" ||
    evalStatus === "FAILED" ||
    evalStatus === "failed";

  // Determine normalized progress by stage
  let status = "draft";
  let stage = "Student Writes on iPad";
  let progress = 0;

  if (
    ["PUBLISHED", "published", "finalized"].includes(evalStatus) ||
    subStatus === "Published" ||
    uploadStatus === "Published"
  ) {
    progress = 100;
    stage = "Results Published";
    status = "published";
  } else if (
    ["FACULTY_REVIEW", "reviewed", "completed"].includes(evalStatus) ||
    subStatus === "Faculty Review" ||
    uploadStatus === "Faculty Review"
  ) {
    progress = 80;
    stage = "Faculty Review";
    status = "faculty_review";
  } else if (
    ["AI_PENDING", "LLM_PROCESSING", "GRADING", "AI_COMPLETED", "FAILED", "failed", "processing", "queued"].includes(
      evalStatus
    ) ||
    subStatus === "Pending AI Evaluation" ||
    uploadStatus === "AI Evaluation"
  ) {
    progress = 60;
    stage = "AI Evaluation";
    status = "evaluating";
  } else if (
    processingStatus === "processing" ||
    ocrStatus === "processing" ||
    uploadStatus === "HWR Processing" ||
    ocrStatus === "completed" ||
    segmentationStatus === "processing"
  ) {
    progress = 40;
    stage = "Handwriting Recognition";
    status = "processing";
  } else if (
    subStatus === "Submitted" ||
    uploadStatus === "Uploaded" ||
    processingStatus === "ready_for_evaluation"
  ) {
    progress = 20;
    stage = "Submit Exam";
    status = "submitted";
  }

  // 2. If it has failed:
  // - status = "failed"
  // - stage = "Processing Delayed"
  // - progress = last successfully reached progress
  if (hasFailed) {
    return {
      status: "failed",
      stage: "Processing Delayed",
      progress: progress > 0 ? progress : 20,
      isTerminal: true,
      isFailed: true,
    };
  }

  const isTerminal = status === "published";

  return {
    status,
    stage,
    progress,
    isTerminal,
    isFailed: false,
  };
};

// Fetch submission and linked pipeline tracking detail
export const getStudentSubmissionStatus = async (studentId, examId) => {
  const student = await User.findById(studentId).lean();
  if (!student) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
  }

  let resolvedExamId = examId;
  let exam = await Exam.findOne({ _id: resolvedExamId, isDeleted: false })
    .populate("subject", "name code semester")
    .lean();

  let submission = null;
  if (!exam) {
    // Fallback: check if caller passed submissionId instead of examId
    const subById = await AnswerSheet.findOne({
      _id: examId,
      student: studentId,
      isDeleted: false,
    }).lean();
    if (subById && subById.exam) {
      submission = subById;
      resolvedExamId = subById.exam;
      exam = await Exam.findOne({ _id: resolvedExamId, isDeleted: false })
        .populate("subject", "name code semester")
        .lean();
    }
  }

  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam not found");
  }

  // Verify eligibility
  const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
  const isEligible = eligibleSubjectIds.includes(exam.subject._id.toString());
  if (!isEligible) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not eligible to access this exam");
  }

  if (!submission) {
    submission = await AnswerSheet.findOne({
      student: studentId,
      exam: resolvedExamId,
      isDeleted: false,
    }).lean();
  }

  if (!submission) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "No active exam session found. Start the exam first.");
  }

  const evaluation = await Evaluation.findOne({
    answerSheet: submission._id,
    isDeleted: false,
  }).lean();

  const pipeline = mapInternalStatusToPipeline(submission, evaluation);

  return {
    examId: resolvedExamId,
    submissionId: submission._id,
    submissionStatus: submission.submissionStatus,
    processingStatus: submission.processingStatus,
    submittedAt: submission.submittedAt,
    updatedAt: submission.updatedAt,
    pipeline,
  };
};

// Fetch finalized/published student result safely
export const getStudentExamResult = async (studentId, examId) => {
  const student = await User.findById(studentId).lean();
  if (!student) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
  }

  const exam = await Exam.findOne({ _id: examId, isDeleted: false })
    .populate("subject", "name code")
    .lean();

  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam not found");
  }

  // Verify eligibility
  const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
  const isEligible = eligibleSubjectIds.includes(exam.subject._id.toString());
  if (!isEligible) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not eligible to access this exam");
  }

  const submission = await AnswerSheet.findOne({
    student: studentId,
    exam: examId,
    isDeleted: false,
  }).lean();

  if (!submission) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "No submission found for this exam.");
  }

  const evaluation = await Evaluation.findOne({
    answerSheet: submission._id,
    isDeleted: false,
  }).lean();

  const pubStatus = submission.resultPublication?.status;
  const isExplicitlyUnpublished =
    pubStatus === "RESULT_UNPUBLISHED" || pubStatus === "READY_FOR_RESULT_PUBLICATION";
  const isSheetPublished =
    pubStatus === "RESULT_PUBLISHED" ||
    (!isExplicitlyUnpublished &&
      (submission.submissionStatus === "Published" ||
        ["PUBLISHED", "published", "RESULT_PUBLISHED"].includes(evaluation?.evaluationStatus)));

  if (
    !evaluation ||
    submission.evaluationStatus === "EVALUATION_FAILED" ||
    evaluation.evaluationStatus === "EVALUATION_FAILED" ||
    evaluation.evaluationStatus === "FAILED" ||
    evaluation.evaluationStatus === "failed" ||
    !isSheetPublished ||
    !["PUBLISHED", "published", "RESULT_PUBLISHED", "finalized"].includes(evaluation.evaluationStatus)
  ) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "Result is not available yet.");
  }

  // Join evaluation.questions with exam.questions using questionId
  const questionsList = [];
  const evalQuestions = evaluation.questions || [];
  const examQuestions = exam.questions || [];

  for (const eq of evalQuestions) {
    const matchedExQ = examQuestions.find(ex => ex._id.toString() === eq.questionId.toString());
    questionsList.push({
      questionId: eq.questionId,
      questionNumber: matchedExQ ? matchedExQ.questionNumber : undefined,
      questionText: matchedExQ ? matchedExQ.questionText : "",
      obtainedMarks: eq.finalAwardedMarks ?? eq.facultyAwardedMarks ?? eq.aiAwardedMarks ?? 0,
      maxMarks: matchedExQ ? matchedExQ.maximumMarks : eq.maxMarks ?? 0,
      feedback: eq.facultyComment || eq.feedback || "",
    });
  }

  const response = {
    exam: {
      name: exam.title,
      subjectCode: exam.subject ? exam.subject.code : "",
    },
    result: {
      obtainedMarks: evaluation.obtainedMarks,
      totalMarks: evaluation.totalMarks,
      percentage: evaluation.percentage,
      status: "Published",
    },
    questions: questionsList,
  };

  if (evaluation.grade) {
    response.result.grade = evaluation.grade;
  }

  return response;
};

// Retrieve all published results/evaluations for a student
export const getStudentResults = async (studentId) => {
  const student = await User.findById(studentId).lean();
  if (!student) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
  }

  // Find all answer sheets for the student
  const submissions = await AnswerSheet.find({ student: studentId, isDeleted: false }).lean();
  const submissionIds = submissions.map(s => s._id);

  // Find all published evaluations for those answer sheets
  const evaluations = await Evaluation.find({
    answerSheet: { $in: submissionIds },
    evaluationStatus: { $in: ["PUBLISHED", "published", "finalized"] },
    isDeleted: false
  }).populate({
    path: "answerSheet",
    populate: { path: "exam", populate: { path: "subject" } }
  }).lean();

  // Map to format required by UI Results page
  return evaluations.map(ev => {
    const exam = ev.answerSheet?.exam;
    const subject = exam?.subject;
    return {
      id: ev._id,
      answerSheetId: ev.answerSheet?._id,
      examId: exam?._id,
      examName: exam?.title || "Exam",
      subjectName: subject?.name || "Subject",
      subjectCode: subject?.code || "",
      finalScore: ev.obtainedMarks,
      totalScore: ev.totalMarks,
      percentage: ev.percentage,
      grade: ev.grade || "N/A",
      status: ev.evaluationStatus.toLowerCase() === "published" ? "approved" : "pending",
      date: ev.updatedAt ? new Date(ev.updatedAt).toLocaleDateString() : new Date().toLocaleDateString()
    };
  });
};

export const requestReevaluation = async (studentId, evaluationId) => {
  const evaluation = await Evaluation.findOne({
    $or: [{ _id: evaluationId }, { answerSheet: evaluationId }],
    isDeleted: false,
  }).populate("answerSheet");

  if (!evaluation) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Evaluation record not found");
  }

  // Enforce IDOR protection: assert the student owns the answer sheet of this evaluation
  if (evaluation.answerSheet?.student.toString() !== studentId.toString()) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "Access denied. You do not own this answer sheet.");
  }

  // Update status to FACULTY_REVIEW and save
  evaluation.evaluationStatus = "FACULTY_REVIEW";
  await evaluation.save();

  return { message: "Re-evaluation request successfully registered with the faculty head." };
};

export default {
  requestReevaluation,
  getStudentEligibleSubjectIds,
  getExamStatusAndEligibility,
  getStudentExams,
  getStudentExamById,
  getStudentExamEligibility,
  getStudentExamWorkspace,
  startStudentExam,
  autosaveStudentExamAnswer,
  submitStudentExam,
  mapInternalStatusToPipeline,
  getStudentSubmissionStatus,
  getStudentExamResult,
  getStudentResults,
};

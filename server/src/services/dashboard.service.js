import User from "../models/User.js";
import Exam from "../models/Exam.js";
import AnswerSheet from "../models/AnswerSheet.js";
import Evaluation from "../models/Evaluation.js";
import Notification from "../models/Notification.js";
import Subject from "../models/Subject.js";
import { ROLES } from "../constants/roles.js";
import { getStudentEligibleSubjectIds, getExamStatusAndEligibility, mapInternalStatusToPipeline } from "./studentExam.service.js";
import { resolveCanonicalSubmissionStatus, CANONICAL_STATUSES } from "../utils/submissionStatus.js";

export const getStudentDashboard = async (studentId) => {
  const now = new Date();

  // 1. Fetch student info
  const student = await User.findById(studentId).lean();

  // 2. Determine eligible subjects dynamically
  const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
  const subjectMatch = { $in: eligibleSubjectIds };

  // 3. Upcoming & Active Candidate Exams
  const candidateExams = await Exam.find({
    isPublished: true,
    isDeleted: false,
    examStatus: { $in: ["Active", "Published"] },
    subject: subjectMatch,
  }).populate("subject", "name code").lean();

  // 4. Student submissions (answer sheets)
  const studentSubmissions = await AnswerSheet.find({
    student: studentId,
    isDeleted: false,
  }).lean();

  const studentSubmissionIds = studentSubmissions.map(s => s._id);
  const evaluations = await Evaluation.find({
    answerSheet: { $in: studentSubmissionIds },
    isDeleted: false,
  }).lean();

  const activeExamsList = [];
  const upcomingExamsList = [];

  for (const exam of candidateExams) {
    const submission = studentSubmissions.find(s => s.exam && s.exam.toString() === exam._id.toString());
    const evaluation = submission ? evaluations.find(ev => ev.answerSheet && ev.answerSheet.toString() === submission._id.toString()) : null;

    const { status: resolvedStatus, canEnter, reason, startTime, endTime } = getExamStatusAndEligibility(exam, submission, evaluation, now);

    const subStatus = submission ? submission.submissionStatus : "not_started";
    let normStatus = "not_started";
    if (["Submitted", "Pending AI Evaluation", "Faculty Review", "Published", "Completed"].includes(subStatus)) {
      normStatus = "submitted";
    } else if (["Started", "Auto Saving"].includes(subStatus)) {
      normStatus = "in_progress";
    }

    if (resolvedStatus === "active" || resolvedStatus === "in_progress") {
      activeExamsList.push({
        ...exam,
        submissionStatus: normStatus,
      });
    } else if (resolvedStatus === "upcoming") {
      upcomingExamsList.push(exam);
    }
  }

  // 5. Completed Exams Count (any exam with a meaningful submission)
  const completedExams = studentSubmissions.filter(sheet => {
    const status = sheet.submissionStatus || "";
    return !["Draft", "Pending", "Started", "Auto Saving"].includes(status);
  });

  // 6. Average Marks (published finalized results only)
  const studentAnswerSheetIds = studentSubmissions.map(s => s._id);
  const publishedEvaluations = await Evaluation.find({
    answerSheet: { $in: studentAnswerSheetIds },
    isDeleted: false,
    evaluationStatus: { $in: ["PUBLISHED", "published", "finalized"] },
  }).lean();

  let averageMarks = null;
  if (publishedEvaluations.length > 0) {
    const totalPercentage = publishedEvaluations.reduce((sum, ev) => sum + (ev.percentage || 0), 0);
    averageMarks = Math.round((totalPercentage / publishedEvaluations.length) * 10) / 10;
  }

  // 7. Active Exam Gate (first active exam, mapped fields only)
  let activeExam = null;
  if (activeExamsList.length > 0) {
    const firstActive = activeExamsList[0];
    const examDate = firstActive.examDate ? new Date(firstActive.examDate) : null;
    const start = firstActive.startTime ? new Date(firstActive.startTime) : examDate;
    const end = firstActive.endTime ? new Date(firstActive.endTime) : (start ? new Date(start.getTime() + (firstActive.duration || 60) * 60 * 1000) : null);

    activeExam = {
      id: firstActive._id,
      title: firstActive.title,
      subject: firstActive.subject ? firstActive.subject.name : "",
      subjectCode: firstActive.subject ? firstActive.subject.code : "",
      startTime: start,
      endTime: end,
      duration: firstActive.duration,
      status: "active",
      submissionStatus: firstActive.submissionStatus,
    };
  }

  // 8. Latest Published Result (most recently published evaluation details)
  const latestPublishedEvaluation = await Evaluation.findOne({
    answerSheet: { $in: studentAnswerSheetIds },
    isDeleted: false,
    evaluationStatus: { $in: ["PUBLISHED", "published", "finalized"] },
  })
    .populate({
      path: "answerSheet",
      populate: [
        { path: "exam", select: "title totalMarks" },
        { path: "subject", select: "code" }
      ]
    })
    .sort({ updatedAt: -1, createdAt: -1 })
    .lean();

  let latestResult = null;
  if (latestPublishedEvaluation && latestPublishedEvaluation.answerSheet && latestPublishedEvaluation.answerSheet.exam) {
    const sheet = latestPublishedEvaluation.answerSheet;
    const exam = sheet.exam;
    const subCode = sheet.subject ? sheet.subject.code : "";

    latestResult = {
      id: latestPublishedEvaluation._id,
      answerSheetId: sheet._id,
      examId: exam._id,
      examTitle: exam.title,
      subjectCode: subCode,
      marksObtained: latestPublishedEvaluation.obtainedMarks,
      totalMarks: latestPublishedEvaluation.totalMarks,
      percentage: latestPublishedEvaluation.percentage,
      grade: latestPublishedEvaluation.grade || "",
      publishedAt: latestPublishedEvaluation.updatedAt || latestPublishedEvaluation.createdAt,
    };
  }

  // 9. Dynamic AI Grading Pipeline (latest response state)
  const latestSubmission = studentSubmissions.length > 0 ? studentSubmissions.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] : null;

  let pipeline = {
    submissionId: null,
    examId: null,
    status: "idle",
    currentStage: null,
    progress: 0,
  };

  if (latestSubmission) {
    const submissionEvaluation = await Evaluation.findOne({
      answerSheet: latestSubmission._id,
      isDeleted: false,
    }).lean();

    const pipelineData = mapInternalStatusToPipeline(latestSubmission, submissionEvaluation);
    pipeline = {
      submissionId: latestSubmission._id,
      examId: latestSubmission.exam || null,
      status: pipelineData.status,
      currentStage: pipelineData.stage,
      progress: pipelineData.progress,
    };
  }

  return {
    studentProfile: student
      ? {
          id: student._id,
          name: student.name,
          email: student.email,
          rollNo: student.rollNo || student.studentId || "",
          department: student.department || "",
          semester: student.semester || "",
        }
      : null,
    activeExams: activeExamsList.length,
    upcomingExams: upcomingExamsList.length,
    completedExams: completedExams.length,
    averageMarks,
    activeExam,
    latestResult,
    pipeline,
  };
};

export const getFacultyDashboard = async (facultyId, options = {}) => {
  const { subjectId } = options || {};
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  // 1. Subjects and exams accessible to this faculty (direct + department)
  const { getFacultyAccessibleExamAndSubjectIds } = await import("../utils/facultyAccess.js");
  const { subjectIds: allSubjectIds, examIds: allExamIds } = await getFacultyAccessibleExamAndSubjectIds(facultyId);

  // Optional subject filter scoped to accessible subjects
  const filteredSubjectIds =
    subjectId && allSubjectIds.some((id) => id.toString() === String(subjectId))
      ? [allSubjectIds.find((id) => id.toString() === String(subjectId))]
      : allSubjectIds;

  // 2. Exams created by or matching subjects of this faculty
  const examQuery = subjectId
    ? {
        subject: subjectId,
        $or: [{ createdBy: facultyId }, { subject: { $in: allSubjectIds } }, { _id: { $in: allExamIds } }],
        isDeleted: false,
      }
    : {
        $or: [{ createdBy: facultyId }, { subject: { $in: filteredSubjectIds } }, { _id: { $in: allExamIds } }],
        isDeleted: false,
      };

  const facultyExams = await Exam.find(examQuery);
  const examIds = facultyExams.map((e) => e._id);

  // 3. Today's Exams belonging to this faculty (created by or assigned via subject)
  const todaysExams = await Exam.find({
    _id: { $in: examIds },
    examDate: { $gte: todayStart, $lte: todayEnd },
    isDeleted: false,
  }).populate("subject", "name code");

  // 4. Statistics Counts
  const totalSubjects = filteredSubjectIds.length;
  const totalExams = facultyExams.length;
  const totalAnswerSheets = await AnswerSheet.countDocuments({
    exam: { $in: examIds },
    isDeleted: false,
  });

  const allFacultySheets = await AnswerSheet.find({
    exam: { $in: examIds },
    isDeleted: false,
    isFinalSubmission: { $ne: false },
    submissionStatus: { $nin: ["Draft", "Started", "Auto Saving"] },
  })
    .select("submissionStatus processingStatus ocrStatus evaluationStatus reviewStatus resultPublication")
    .lean();

  let pendingSubmissions = 0;
  let currentlyProcessing = 0;
  let awaitingFacultyReview = 0;
  let approvedEvaluations = 0;
  let failedEvaluations = 0;

  for (const s of allFacultySheets) {
    const cs = resolveCanonicalSubmissionStatus(s);
    if (cs === CANONICAL_STATUSES.SUBMITTED || cs === CANONICAL_STATUSES.PENDING) {
      pendingSubmissions++;
    } else if (
      cs === CANONICAL_STATUSES.PROCESSING ||
      cs === CANONICAL_STATUSES.OCR_COMPLETED ||
      cs === CANONICAL_STATUSES.EVALUATING
    ) {
      currentlyProcessing++;
    } else if (
      cs === CANONICAL_STATUSES.EVALUATION_COMPLETED ||
      cs === CANONICAL_STATUSES.AWAITING_FACULTY_REVIEW
    ) {
      awaitingFacultyReview++;
    } else if (cs === CANONICAL_STATUSES.APPROVED) {
      approvedEvaluations++;
    } else if (cs === CANONICAL_STATUSES.OCR_FAILED || cs === CANONICAL_STATUSES.EVALUATION_FAILED) {
      failedEvaluations++;
    }
  }

  const pendingEvaluations = pendingSubmissions + currentlyProcessing + awaitingFacultyReview;
  const completedEvaluations = approvedEvaluations;

  // 5. Query evaluations for charts & calculations
  const sheetIds = await AnswerSheet.find({ exam: { $in: examIds }, isDeleted: false }).distinct("_id");
  const evaluations = await Evaluation.find({
    answerSheet: { $in: sheetIds },
    isDeleted: false,
  }).populate({
    path: "answerSheet",
    populate: { path: "exam", select: "title" },
  });

  const distribution = [
    { label: "<40%", amt: 0, color: "bg-red-500" },
    { label: "40-60%", amt: 0, color: "bg-amber-500" },
    { label: "60-80%", amt: 0, color: "bg-primary" },
    { label: "80-100%", amt: 0, color: "bg-green-600" },
  ];

  let totalPercentageSum = 0;
  let gradedEvaluationCount = 0;
  let discrepancyFlags = 0;

  const isCompletedStatus = (status, reviewStatus, isFinalized) => {
    const s = String(status || "").toUpperCase();
    const rs = String(reviewStatus || "").toLowerCase();
    return (
      isFinalized === true ||
      ["PUBLISHED", "FINALIZED", "APPROVED", "COMPLETED"].includes(s) ||
      ["finalized", "published", "approved"].includes(rs)
    );
  };

  evaluations.forEach((ev) => {
    const completed = isCompletedStatus(
      ev.evaluationStatus,
      ev.reviewStatus,
      ev.isFinalized || ev.facultyEvaluation?.isFinalized
    );
    if (completed) {
      const pct = Number(ev.percentage ?? 0);
      totalPercentageSum += pct;
      gradedEvaluationCount++;

      if (pct < 40) distribution[0].amt++;
      else if (pct < 60) distribution[1].amt++;
      else if (pct < 80) distribution[2].amt++;
      else distribution[3].amt++;
    }
    const statusUpper = String(ev.evaluationStatus || "").toUpperCase();
    if (
      statusUpper === "FACULTY_REVIEW" ||
      statusUpper === "AI_COMPLETED" ||
      ev.reviewStatus === "pending" ||
      ev.reviewStatus === "in_review"
    ) {
      discrepancyFlags++;
    }
  });

  const averageClassMarks =
    gradedEvaluationCount > 0 ? (totalPercentageSum / gradedEvaluationCount).toFixed(1) : "0";

  // 6. Recent Submissions
  const recentSubmissions = await AnswerSheet.find({
    exam: { $in: examIds },
    isDeleted: false,
  })
    .populate("student", "name email rollNo")
    .populate("exam", "title")
    .populate("subject", "name code")
    .sort("-createdAt")
    .limit(10);

  // 7. Dynamic Recent Activity compile
  const recentActivity = [];

  recentSubmissions.forEach((sheet) => {
    recentActivity.push({
      type: "answer_sheet_uploaded",
      message: `Answer sheet uploaded by ${sheet.student?.name || "Student"} for "${sheet.exam?.title || "Exam"}"`,
      createdAt: sheet.createdAt,
    });
  });

  evaluations.forEach((ev) => {
    const statusUpper = String(ev.evaluationStatus || "").toUpperCase();
    if (statusUpper === "PUBLISHED") {
      recentActivity.push({
        type: "evaluation_completed",
        message: `Evaluation published for exam "${ev.answerSheet?.exam?.title || "Exam"}"`,
        createdAt: ev.updatedAt || ev.createdAt,
      });
    } else if (statusUpper === "FINALIZED" || ev.isFinalized) {
      recentActivity.push({
        type: "evaluation_completed",
        message: `Evaluation finalized for exam "${ev.answerSheet?.exam?.title || "Exam"}"`,
        createdAt: ev.updatedAt || ev.createdAt,
      });
    } else if (statusUpper === "FACULTY_REVIEW" || statusUpper === "AI_COMPLETED") {
      recentActivity.push({
        type: "evaluation_started",
        message: `Faculty review pending for exam "${ev.answerSheet?.exam?.title || "Exam"}"`,
        createdAt: ev.updatedAt || ev.createdAt,
      });
    }
  });

  // Sort activity by date newest first and limit to 5
  recentActivity.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const finalRecentActivity = recentActivity.slice(0, 5);

  const enrichedRecentSubmissions = recentSubmissions.slice(0, 5).map((sheet) => {
    const obj = typeof sheet.toObject === "function" ? sheet.toObject() : sheet;
    return {
      ...obj,
      canonicalStatus: resolveCanonicalSubmissionStatus(obj),
      enrollmentNumber: obj.student?.rollNo || obj.studentIdentifier || "",
    };
  });

  return {
    statistics: {
      totalSubjects,
      totalExams,
      totalAnswerSheets,
      pendingSubmissions,
      currentlyProcessing,
      awaitingFacultyReview,
      approvedEvaluations,
      pendingEvaluations,
      completedEvaluations,
      failedEvaluations,
      discrepancyFlags,
      averageClassMarks,
    },
    todaysExamsCount: todaysExams.length,
    todaysExams,
    recentSubmissions: enrichedRecentSubmissions,
    recentActivity: finalRecentActivity,
    chartData: {
      markDistribution: distribution,
    },
  };
};

export const getAdminDashboard = async () => {
  const totalStudents = await User.countDocuments({ role: ROLES.STUDENT, isDeleted: false });
  const totalFaculty = await User.countDocuments({ role: ROLES.FACULTY, isDeleted: false });

  const totalExams = await Exam.countDocuments({ isDeleted: false });
  const totalSubjects = await Subject.countDocuments({ isDeleted: false });

  const activeExamsCount = await Exam.countDocuments({ examStatus: "Active", isDeleted: false });
  const completedExamsCount = await Exam.countDocuments({
    examStatus: "Completed",
    isDeleted: false,
  });

  return {
    summary: {
      totalStudents,
      totalFaculty,
      totalExams,
      totalSubjects,
      activeExamsCount,
      completedExamsCount,
    },
    systemStatistics: {
      activeExams: await Exam.find({ examStatus: "Active", isDeleted: false })
        .populate("subject", "name code")
        .populate("createdBy", "name email")
        .limit(5),
      recentUsers: await User.find({ isDeleted: false })
        .select("name email role createdAt")
        .sort("-createdAt")
        .limit(10),
    },
  };
};

export default {
  getStudentDashboard,
  getFacultyDashboard,
  getAdminDashboard,
};

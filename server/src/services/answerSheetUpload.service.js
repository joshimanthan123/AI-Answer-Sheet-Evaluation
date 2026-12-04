import fs from "fs";
import AnswerSheet from "../models/AnswerSheet.js";
import Exam from "../models/Exam.js";
import User from "../models/User.js";
import ApiError from "../utils/ApiError.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import { getStudentEligibleSubjectIds } from "./studentExam.service.js";
import { enqueueAutoEvaluation } from "./workAgent.service.js";
import { emitSubmissionUpdate } from "./realtimeEvents.service.js";
import { CANONICAL_STATUSES } from "../utils/submissionStatus.js";
import logger from "../utils/logger.js";

export class AnswerSheetUploadService {
  async uploadAnswerSheet(examId, file, userId) {
    if (!file) {
      throw new ApiError(STATUS_CODES.BAD_REQUEST, "Answer sheet file is required.");
    }

    const fileBuffer = file.buffer
      ? file.buffer
      : file.path && fs.existsSync(file.path)
      ? fs.readFileSync(file.path)
      : Buffer.alloc(0);

    if (!fileBuffer || fileBuffer.length === 0) {
      if (file.path && fs.existsSync(file.path)) {
        try { fs.unlinkSync(file.path); } catch {}
      }
      throw new ApiError(
        STATUS_CODES.BAD_REQUEST,
        "Uploaded file is empty or incomplete. Incomplete uploads are not processed."
      );
    }

    const student = await User.findById(userId).lean();
    if (!student) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
    }

    const exam = await Exam.findOne({ _id: examId, isDeleted: false }).populate("subject", "faculty");
    if (!exam) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam details not found");
    }

    const isExamPublished = exam.isPublished || ["Published", "Active", "Completed"].includes(exam.examStatus);
    if (!isExamPublished) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has not been published yet");
    }

    const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
    if (!eligibleSubjectIds.includes(exam.subject?._id?.toString() || exam.subject.toString())) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not eligible to access or submit to this exam");
    }

    const existingSheets = await AnswerSheet.find({
      student: userId,
      exam: examId,
      isDeleted: false,
    });

    const isAlreadyFinalized = existingSheets.some(
      (s) =>
        ["Published", "Faculty Review", "Awaiting Faculty Review", "Approved"].includes(s.submissionStatus) ||
        ["APPROVED", "FINALIZED", "RESULT_PUBLISHED"].includes(String(s.reviewStatus || "").toUpperCase()) ||
        s.resultPublication?.status === "RESULT_PUBLISHED"
    );
    if (isAlreadyFinalized) {
      throw new ApiError(
        STATUS_CODES.CONFLICT,
        "You have already submitted this exam and it is currently finalized or under faculty review."
      );
    }

    const hasInFlightSubmission = existingSheets.some(
      (s) =>
        s.isFinalSubmission !== false &&
        !["Failed", "OCR Failed", "Evaluation Failed"].includes(s.submissionStatus) &&
        String(s.ocrStatus || "").toLowerCase() !== "failed" &&
        String(s.processingStatus || "").toLowerCase() !== "failed" &&
        String(s.evaluationStatus || "").toUpperCase() !== "EVALUATION_FAILED"
    );
    if (hasInFlightSubmission) {
      throw new ApiError(
        STATUS_CODES.CONFLICT,
        "A submission for this exam is already submitted or being processed. Duplicate submissions are prevented."
      );
    }

    const attemptNo = existingSheets.length + 1;

    if (existingSheets.length > 0) {
      await AnswerSheet.updateMany(
        { student: userId, exam: examId, isDeleted: false },
        { $set: { isFinalSubmission: false } }
      );
    }

    const fileUrl = file.filename
      ? `/uploads/${file.filename}`
      : file.path
      ? `/uploads/${file.path.replace(/\\/g, "/").split("/").pop()}`
      : "";
    const defaultProvider = (process.env.HWR_PROVIDER || "textract").toLowerCase();
    const initialPages = fileUrl
      ? [
          {
            pageNumber: 1,
            originalFileReference: fileUrl,
            processedFileReference: fileUrl,
            processingStatus: "UPLOADED",
            provider: defaultProvider,
          },
        ]
      : [];

    const subjectId = exam.subject?._id || exam.subject;
    const facultyId = exam.createdBy || exam.subject?.faculty || null;

    const answerSheet = await AnswerSheet.create({
      student: userId,
      exam: examId,
      subject: subjectId,
      facultyId,
      studentIdentifier: student.rollNo || student.enrollmentNumber || "",
      submissionType: "UPLOAD",
      uploadedFileName: file.originalname,
      uploadedFileUrl: fileUrl,
      documentReference: fileUrl,
      originalImageReference: fileUrl,
      ocrProvider: defaultProvider,
      fileType: file.mimetype,
      fileSize: file.size || fileBuffer.length,
      pages: initialPages,
      uploadStatus: "Uploaded",
      processingStatus: "uploaded",
      ocrStatus: "pending",
      evaluationStatus: "READY_FOR_EVALUATION",
      attemptNo,
      isFinalSubmission: true,
      submissionStatus: "Submitted",
      submittedAt: new Date(),
      processingLogs: [
        {
          timestamp: new Date(),
          stage: "submission",
          status: "submitted",
          message: `Student uploaded answer sheet "${file.originalname}" (${fileBuffer.length} bytes)`,
          attempt: 1,
        },
      ],
      createdBy: userId,
      updatedBy: userId,
    });

    logger.info(
      `[Pipeline][Upload] Persisted AnswerSheet ${answerSheet._id} (file="${file.originalname}", url="${fileUrl}", mime="${file.mimetype}", bytes=${fileBuffer.length}, provider="${defaultProvider}")`
    );

    emitSubmissionUpdate({
      type: "submission_created",
      answerSheetId: String(answerSheet._id),
      studentId: String(userId),
      examId: String(examId),
      canonicalStatus: CANONICAL_STATUSES.SUBMITTED,
      submissionStatus: "Submitted",
    });

    // Trigger Automatic AI Evaluation Agent AFTER successful MongoDB persistence
    enqueueAutoEvaluation(answerSheet._id);

    const updatedSheet = await AnswerSheet.findById(answerSheet._id);
    return updatedSheet || answerSheet;
  }

  async getUploadedAnswerSheets(examId, userId) {
    return await AnswerSheet.find({
      student: userId,
      exam: examId,
      isDeleted: false,
    }).sort({ attemptNo: -1, createdAt: -1 });
  }

  async deleteUploadedAnswerSheet(answerSheetId, userId) {
    const answerSheet = await AnswerSheet.findOne({
      _id: answerSheetId,
      student: userId,
      isDeleted: false,
    });

    if (!answerSheet) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Answer sheet not found");
    }

    if (answerSheet.submissionStatus === "Published") {
      throw new ApiError(
        STATUS_CODES.BAD_REQUEST,
        "Cannot delete submission. Results have already been published."
      );
    }

    answerSheet.isDeleted = true;
    answerSheet.updatedBy = userId;
    await answerSheet.save();

    if (answerSheet.isFinalSubmission) {
      const remaining = await AnswerSheet.findOne({
        student: userId,
        exam: answerSheet.exam,
        isDeleted: false,
      }).sort({ attemptNo: -1 });

      if (remaining) {
        remaining.isFinalSubmission = true;
        await remaining.save();
      }
    }

    return { success: true };
  }
}

export default new AnswerSheetUploadService();

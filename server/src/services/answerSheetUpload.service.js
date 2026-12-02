import fs from "fs";
import AnswerSheet from "../models/AnswerSheet.js";
import Exam from "../models/Exam.js";
import User from "../models/User.js";
import ApiError from "../utils/ApiError.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import evaluationPipelineService from "./ai/evaluationPipeline.service.js";
import { processAnswerSheetBackground } from "./answerSheet.service.js";
import { getStudentEligibleSubjectIds } from "./studentExam.service.js";
import logger from "../utils/logger.js";

export class AnswerSheetUploadService {
  async uploadAnswerSheet(examId, file, userId) {
    const student = await User.findById(userId).lean();
    if (!student) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Student not found");
    }

    const exam = await Exam.findOne({ _id: examId, isDeleted: false });
    if (!exam) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam details not found");
    }

    const isExamPublished = exam.isPublished || ["Published", "Active", "Completed"].includes(exam.examStatus);
    if (!isExamPublished) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "This exam has not been published yet");
    }

    const eligibleSubjectIds = await getStudentEligibleSubjectIds(student);
    if (!eligibleSubjectIds.includes(exam.subject.toString())) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "You are not eligible to access or submit to this exam");
    }

    const existingSheets = await AnswerSheet.find({
      student: userId,
      exam: examId,
      isDeleted: false,
    });

    const isAlreadyFinalized = existingSheets.some(
      (s) =>
        ["Published", "Faculty Review"].includes(s.submissionStatus) ||
        s.resultPublication?.status === "RESULT_PUBLISHED"
    );
    if (isAlreadyFinalized) {
      throw new ApiError(
        STATUS_CODES.FORBIDDEN,
        "You have already submitted this exam and it is currently finalized or under faculty review."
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

    const answerSheet = await AnswerSheet.create({
      student: userId,
      exam: examId,
      subject: exam.subject,
      submissionType: "UPLOAD",
      uploadedFileName: file.originalname,
      uploadedFileUrl: fileUrl,
      documentReference: fileUrl,
      originalImageReference: fileUrl,
      ocrProvider: defaultProvider,
      fileType: file.mimetype,
      fileSize: file.size,
      pages: initialPages,
      uploadStatus: "Uploaded",
      processingStatus: "processing",
      ocrStatus: "processing",
      attemptNo,
      isFinalSubmission: true,
      submissionStatus: "Pending AI Evaluation",
      submittedAt: new Date(),
      createdBy: userId,
      updatedBy: userId,
    });

    const fileBuffer = file.buffer
      ? file.buffer
      : file.path && fs.existsSync(file.path)
      ? fs.readFileSync(file.path)
      : Buffer.alloc(0);

    logger.info(
      `[Pipeline][Upload] Created AnswerSheet ${answerSheet._id} (file="${file.originalname}", url="${fileUrl}", mime="${file.mimetype}", bytes=${fileBuffer.length}, provider="${defaultProvider}")`
    );

    // Run 300 DPI PDF/Image OCR + Question Segmentation before queueing AI evaluation
    const ocrPromise = processAnswerSheetBackground(
      answerSheet._id,
      fileBuffer,
      file.mimetype || "application/pdf",
      file.originalname || "answer_sheet.pdf",
      examId,
      userId,
      userId
    ).catch((err) => {
      logger.error(
        `[Pipeline][Upload] Failed to run OCR background pipeline for uploaded answer sheet ${answerSheet._id}: ${err.message}`
      );
    });

    await Promise.race([
      ocrPromise,
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);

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

import mongoose from "mongoose";
import AnswerSheet from "../models/AnswerSheet.js";
import User from "../models/User.js";
import Subject from "../models/Subject.js";
import Exam from "../models/Exam.js";
import ApiError from "../utils/ApiError.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import { ROLES } from "../constants/roles.js";
import Notification from "../models/Notification.js";
import logger from "../utils/logger.js";
import fs from "fs";
import path from "path";

import { execFile } from "child_process";
import evaluationPipelineService from "./ai/evaluationPipeline.service.js";
import { processDigitalExamHWRBackground } from "./studentExam.service.js";
import { emitSubmissionUpdate } from "./realtimeEvents.service.js";
import { appendProcessingLog, CANONICAL_STATUSES } from "../utils/submissionStatus.js";

export const resolveLocalFilePath = (fileUrlOrPath) => {
  if (!fileUrlOrPath) return "";
  const rawStr = String(fileUrlOrPath).replace(/\\/g, "/");
  if (fs.existsSync(rawStr) && fs.statSync(rawStr).isFile()) return path.resolve(rawStr);
  const cleanRelative = rawStr.replace(/^[/\\]+/, "");
  const baseName = path.basename(cleanRelative);
  const candidates = [
    path.resolve(process.cwd(), cleanRelative),
    path.resolve(process.cwd(), "..", cleanRelative),
    path.resolve(process.cwd(), "uploads", baseName),
    path.resolve(process.cwd(), "server", "uploads", baseName),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  }
  return candidates[0];
};

const getAllowedFileRoots = () => [
  path.resolve(process.cwd(), "uploads"),
  path.resolve(process.cwd(), "server", "uploads"),
  path.resolve(process.cwd(), "ocr-service", "storage", "answer-sheets"),
  path.resolve(process.cwd(), "..", "ocr-service", "storage", "answer-sheets"),
];

export const isPathConfinedToAllowedRoots = (candidatePath) => {
  if (!candidatePath) return false;
  const resolved = path.resolve(candidatePath);
  return getAllowedFileRoots().some(
    (root) => resolved === root || resolved.startsWith(root + path.sep)
  );
};

export const resolveSheetPageFileFromObj = (sheet, pageNumber = 1, type = "original") => {
  if (!sheet) return null;
  const pageIdx = Math.max(0, (Number(pageNumber) || 1) - 1);
  const pageObj = Array.isArray(sheet.pages) ? sheet.pages[pageIdx] || sheet.pages[0] : null;

  const candidates = [
    type === "processed"
      ? pageObj?.processedFileReference || pageObj?.processed_file_reference
      : pageObj?.originalFileReference || pageObj?.original_file_reference,
    pageObj?.originalFileReference,
    pageObj?.original_file_reference,
    sheet.localFilePath,
    sheet.uploadedFileUrl,
    sheet.documentReference,
    sheet.originalImageReference,
    sheet.uploadedFileName ? path.join("uploads", path.basename(sheet.uploadedFileName)) : null,
  ].filter(Boolean);

  const mimeMap = {
    ".pdf": "application/pdf",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
  };

  for (const cand of candidates) {
    if (typeof cand === "string" && cand.startsWith("data:image/")) {
      const m = cand.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (m) {
        try {
          const buf = Buffer.from(m[2], "base64");
          if (buf.length > 0) {
            return {
              buffer: buf,
              mimeType: m[1],
            };
          }
        } catch (e) {}
      }
      continue;
    }

    const clean = String(cand).replace(/\\/g, "/").replace(/^[/]+/, "");
    const baseName = path.basename(clean);
    const possiblePaths = [
      resolveLocalFilePath(cand),
      path.resolve(process.cwd(), clean),
      path.resolve(process.cwd(), "uploads", baseName),
      path.resolve(process.cwd(), "server", "uploads", baseName),
      path.resolve(process.cwd(), "ocr-service", "storage", "answer-sheets", clean),
      path.resolve(process.cwd(), "..", "ocr-service", "storage", "answer-sheets", clean),
    ];

    for (const fullPath of possiblePaths) {
      if (
        fullPath &&
        isPathConfinedToAllowedRoots(fullPath) &&
        fs.existsSync(fullPath) &&
        fs.statSync(fullPath).isFile()
      ) {
        const ext = path.extname(fullPath).toLowerCase();
        return {
          filePath: path.resolve(fullPath),
          mimeType: mimeMap[ext] || sheet.fileType || "image/jpeg",
        };
      }
    }
  }

  return null;
};

export const getPythonBinary = () => {
  const candidates = [
    path.join(process.cwd(), "..", "ocr-service", ".venv", "Scripts", "python.exe"),
    path.join(process.cwd(), "ocr-service", ".venv", "Scripts", "python.exe"),
    path.join(process.cwd(), "..", "ocr-service", ".venv", "bin", "python"),
    path.join(process.cwd(), "ocr-service", ".venv", "bin", "python"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return process.platform === "win32" ? "python" : "python3";
};

export const extractTextFromFile = (fileUrlOrPath) => {
  return new Promise((resolve) => {
    try {
      if (!fileUrlOrPath) return resolve([]);
      const absolutePath = resolveLocalFilePath(fileUrlOrPath);
      if (!fs.existsSync(absolutePath)) {
        logger.warn(`extractTextFromFile file not found at: ${absolutePath}`);
        const errArr = [];
        errArr.error = `Uploaded document not found at ${fileUrlOrPath}`;
        return resolve(errArr);
      }
      let scriptPath = path.join(process.cwd(), "..", "ocr-service", "extract_file_text.py");
      if (!fs.existsSync(scriptPath)) {
        scriptPath = path.join(process.cwd(), "ocr-service", "extract_file_text.py");
      }
      const ocrDir = path.dirname(scriptPath);
      const pythonBin = getPythonBinary();

      const handleOutput = (error, stdout) => {
        if (stdout) {
          try {
            const lines = stdout.split("\n");
            for (const l of lines) {
              const trimmed = l.trim();
              if (trimmed.startsWith('{"success":')) {
                const data = JSON.parse(trimmed);
                if (data.success === false) {
                  const errArr = [];
                  errArr.error = data.error || "OCR processing failed";
                  return resolve(errArr);
                }
                const linesArr = data.lines || (data.full_text ? data.full_text.split("\n") : data.text ? data.text.split("\n") : []);
                linesArr.answers = data.answers || [];
                linesArr.pages = data.pages || [];
                linesArr.pages_meta = data.pages_meta || [];
                linesArr.text = data.full_text || data.text || linesArr.join("\n");
                linesArr.original_ocr_text = data.original_ocr_text || linesArr.text || "";
                linesArr.suggested_corrected_text = data.suggested_corrected_text || linesArr.text || "";
                linesArr.confidence = data.confidence ?? 0.94;
                linesArr.provider = data.provider || process.env.HWR_PROVIDER || "textract";
                linesArr.word_confidence = data.word_confidence || [];
                linesArr.bounding_boxes = data.bounding_boxes || [];
                return resolve(linesArr);
              }
            }
          } catch (e) {
            logger.warn(`extractTextFromFile parse error: ${e.message}`);
          }
        }
        if (error) {
          logger.warn(`extractTextFromFile script error for ${absolutePath}: ${error.message}`);
        }
        return resolve([]);
      };

      execFile(
        pythonBin,
        [scriptPath, absolutePath],
        {
          timeout: 300000,
          maxBuffer: 50 * 1024 * 1024,
          env: { ...process.env, PYTHONPATH: ocrDir },
        },
        (error, stdout) => {
          if (error && !stdout && pythonBin === "python3") {
            execFile(
              "python",
              [scriptPath, absolutePath],
              {
                timeout: 120000,
                maxBuffer: 50 * 1024 * 1024,
                env: { ...process.env, PYTHONPATH: ocrDir },
              },
              handleOutput
            );
            return;
          }
          handleOutput(error, stdout);
        }
      );
    } catch (err) {
      logger.error(`extractTextFromFile exception: ${err.message}`);
      return resolve([]);
    }
  });
};

export const recognizeStrokesViaCli = (payload) => {
  return new Promise((resolve) => {
    try {
      let scriptPath = path.join(process.cwd(), "..", "ocr-service", "recognize_strokes_cli.py");
      if (!fs.existsSync(scriptPath)) {
        scriptPath = path.join(process.cwd(), "ocr-service", "recognize_strokes_cli.py");
      }
      const ocrDir = path.dirname(scriptPath);
      const pythonBin = getPythonBinary();
      const child = execFile(
        pythonBin,
        [scriptPath],
        {
          timeout: 300000,
          maxBuffer: 50 * 1024 * 1024,
          env: { ...process.env, PYTHONPATH: ocrDir },
        },
        (error, stdout) => {
          if (stdout) {
            try {
              const lines = stdout.trim().split("\n");
              for (let i = lines.length - 1; i >= 0; i--) {
                const line = lines[i].trim();
                if (line.startsWith('{"success"') || line.startsWith('{"data"') || line.startsWith('{')) {
                  try {
                    const parsed = JSON.parse(line);
                    return resolve(parsed);
                  } catch {}
                }
              }
            } catch (e) {
              logger.warn(`recognizeStrokesViaCli parse error: ${e.message}`);
            }
          }
          return resolve({
            success: false,
            error: error ? error.message : "Failed to recognize handwriting strokes",
          });
        }
      );
      if (child.stdin) {
        child.stdin.write(JSON.stringify(payload || {}));
        child.stdin.end();
      }
    } catch (err) {
      return resolve({ success: false, error: err.message });
    }
  });
};

export const createAnswerSheet = async (data, userId) => {
  // Validate student exists
  const student = await User.findOne({ _id: data.student, isDeleted: false, role: ROLES.STUDENT });
  if (!student) {
    throw new ApiError(
      STATUS_CODES.NOT_FOUND,
      "Student reference not found, is inactive, or role is invalid"
    );
  }

  // Validate subject exists
  const subject = await Subject.findOne({ _id: data.subject, isDeleted: false });
  if (!subject) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Subject reference not found or is inactive");
  }

  // Validate exam exists
  const exam = await Exam.findOne({ _id: data.exam, isDeleted: false });
  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam reference not found or is inactive");
  }

  const answerSheet = await AnswerSheet.create({
    ...data,
    createdBy: userId,
    updatedBy: userId,
  });
  return answerSheet;
};

export const getAnswerSheetById = async (id, userId, userRole) => {
  const query = mongoose.Types.ObjectId.isValid(id)
    ? { _id: id, isDeleted: false }
    : { fastapiSheetId: id, isDeleted: false };

  let answerSheet;
  try {
    answerSheet = await AnswerSheet.findOne(query)
      .populate("student", "name email rollNo department semester")
      .populate("subject", "name code semester")
      .populate("exam", "title examType totalMarks duration questions")
      .populate("createdBy", "name email")
      .populate("updatedBy", "name email");
  } catch (err) {
    if (
      mongoose.connection.readyState !== 1 ||
      err?.name?.includes("Mongo") ||
      err?.name?.includes("Mongoose") ||
      err?.message?.includes("buffering timed out")
    ) {
      throw err;
    }
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Answer sheet not found");
  }

  if (!answerSheet) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Answer sheet not found");
  }

  // Enforce student ownership isolation
  if (userRole === ROLES.STUDENT && userId) {
    const studentOwnerId = answerSheet.student && (answerSheet.student._id ? answerSheet.student._id.toString() : answerSheet.student.toString());
    if (studentOwnerId !== userId.toString()) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "Access denied. You do not own this answer sheet.");
    }
  }

  // Enforce faculty authorization check
  if (userRole === ROLES.FACULTY && userId) {
    const { isFacultyAuthorizedForAnswerSheet } = await import("../utils/facultyAccess.js");
    const isAuth = await isFacultyAuthorizedForAnswerSheet(answerSheet, userId);
    if (!isAuth) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "Access denied. You do not have permission to view this answer sheet.");
    }
  }

  const sheetObj = answerSheet.toObject ? answerSheet.toObject() : { ...answerSheet };

  // Ensure digital_answers exists and is populated for frontend UI consumption
  const hasTextInItems = (items) => Array.isArray(items) && items.some(item => (item.text || item.recognizedText || item.answer_text || "").trim().length > 0);

  if (!sheetObj.digital_answers || sheetObj.digital_answers.length === 0 || sheetObj.uploadStatus === "FAILED" || !hasTextInItems(sheetObj.digital_answers)) {
    let populatedFromAnswers = false;
    if (sheetObj.answers && sheetObj.answers.length > 0) {
      const examQuestions = sheetObj.exam?.questions || [];
      const mapped = sheetObj.answers.map((ans, idx) => {
        const matchedQ = examQuestions.find(q => q._id && ans.questionId && q._id.toString() === ans.questionId.toString());
        const qNum = ans.question_number || (matchedQ ? matchedQ.questionNumber : idx + 1);
        const qText = ans.question_text || (matchedQ ? matchedQ.questionText : "");
        const maxMarks = ans.max_marks || (matchedQ ? (matchedQ.maximumMarks || matchedQ.marks || 10) : 10);
        let strokes = ans.strokes || [];
        if ((!strokes || strokes.length === 0) && ans.handwrittenData) {
          try {
            const parsed = typeof ans.handwrittenData === "string" ? JSON.parse(ans.handwrittenData) : ans.handwrittenData;
            if (parsed && Array.isArray(parsed.strokes)) strokes = parsed.strokes;
          } catch (e) {}
        }
        let textVal = (ans.verifiedText || ans.recognizedText || ans.text || ans.answer_text || "").trim();
        if (textVal.startsWith("Transcribed canvas response") || textVal.startsWith("Digitized canvas answer")) {
          textVal = "";
        }
        return {
          question_number: String(qNum),
          question_id: ans.questionId,
          question_text: qText,
          max_marks: maxMarks,
          text: textVal,
          answer_text: textVal,
          recognizedText: textVal,
          original_ocr_text: ans.originalOcrText || ans.original_ocr_text || textVal,
          suggested_corrected_text: ans.suggestedCorrectedText || ans.suggested_corrected_text || textVal,
          verified_text: ans.verifiedText || ans.verified_text || "",
          word_confidence: ans.wordConfidence || ans.word_confidence || [],
          bounding_boxes: ans.boundingBoxes || ans.bounding_boxes || [],
          source_image_reference: ans.sourceImageReference || ans.source_image_reference || "",
          generated_ocr_image_reference: ans.generatedOcrImageReference || ans.generated_ocr_image_reference || "",
          review_status: ans.ocrReviewStatus || ans.review_status || "PENDING_REVIEW",
          handwrittenData: ans.handwrittenData || "",
          strokes,
          page_number: ans.page_number || ans.pageNumber || 1,
          confidence: ans.confidence !== undefined ? ans.confidence : 1.0,
          hwrStatus: ans.hwrStatus || (textVal ? "Completed" : (strokes.length > 0 ? "Pending" : "Completed")),
          provider: ans.provider || "textract",
        };
      });
      if (mapped.length > 0) {
        sheetObj.digital_answers = mapped;
        if (hasTextInItems(mapped) || mapped.some(m => m.strokes?.length > 0 || m.handwrittenData)) {
          populatedFromAnswers = true;
        }
      }
    }
    if ((!populatedFromAnswers || !hasTextInItems(sheetObj.digital_answers)) && sheetObj.extractedText && sheetObj.extractedText.trim().length > 0) {
      const parts = sheetObj.extractedText.split(/\n\n+/).filter((p) => p.trim().length > 0);
      const parsedParts = parts.map((part, idx) => {
        const match = part.match(/^Q(\d+):\s*(.*)/s);
        return {
          question_number: match ? match[1] : String(idx + 1),
          text: match ? match[2].trim() : part.trim(),
          answer_text: match ? match[2].trim() : part.trim(),
          confidence: 0.95,
        };
      });
      if (sheetObj.digital_answers && sheetObj.digital_answers.length > 0) {
        sheetObj.digital_answers = sheetObj.digital_answers.map((da, idx) => {
          const match = parsedParts.find(p => String(p.question_number) === String(da.question_number)) || parsedParts[idx];
          const textVal = da.text || (match ? match.text : "");
          return {
            ...da,
            text: textVal,
            answer_text: textVal,
            recognizedText: textVal,
          };
        });
      } else {
        sheetObj.digital_answers = parsedParts;
      }
      populatedFromAnswers = true;
    }

    // Direct File Extraction Fallback if still unpopulated
    const fallbackPath = sheetObj.uploadedFileUrl || (sheetObj.uploadedFileName && fs.existsSync(`server/uploads/${sheetObj.uploadedFileName}`) ? `server/uploads/${sheetObj.uploadedFileName}` : null);
    if ((!populatedFromAnswers || !hasTextInItems(sheetObj.digital_answers)) && fallbackPath) {
      const extractedLines = await extractTextFromFile(fallbackPath);
      if (extractedLines && (extractedLines.answers?.length > 0 || extractedLines.pages?.length > 0 || extractedLines.length > 0)) {
        if (extractedLines.answers && extractedLines.answers.length > 0) {
          sheetObj.digital_answers = extractedLines.answers.map((a, idx) => ({
            question_number: String(a.question_number || a.normalized_question_number || idx + 1).replace(/^Q/i, ""),
            text: (a.answer_text || a.text || "").trim(),
            answer_text: (a.answer_text || a.text || "").trim(),
            recognizedText: (a.answer_text || a.text || "").trim(),
            confidence: a.confidence ?? 1.0,
            page_number: a.page_number || idx + 1,
            strokes: []
          }));
        } else if (extractedLines.pages && extractedLines.pages.length > 0) {
          sheetObj.digital_answers = extractedLines.pages.map((pText, idx) => ({
            question_number: String(idx + 1),
            text: pText.trim(),
            answer_text: pText.trim(),
            recognizedText: pText.trim(),
            confidence: 1.0,
            page_number: idx + 1,
            strokes: []
          }));
        } else {
          const fullTxt = extractedLines.join("\n").trim();
          sheetObj.digital_answers = [{
            question_number: "1",
            text: fullTxt,
            answer_text: fullTxt,
            recognizedText: fullTxt,
            confidence: 1.0,
            page_number: 1,
            strokes: []
          }];
        }
        sheetObj.extractedText = sheetObj.digital_answers.map(da => `Q${da.question_number}: ${da.text}`).join("\n\n");
        sheetObj.uploadStatus = "COMPLETED";
        sheetObj.processingStatus = "completed";

        AnswerSheet.findByIdAndUpdate(sheetObj._id, {
          digital_answers: sheetObj.digital_answers,
          extractedText: sheetObj.extractedText,
          uploadStatus: "COMPLETED",
          processingStatus: "completed",
          errorMessage: null,
        }).catch((e) => logger.error(`Failed updating AnswerSheet ${sheetObj._id} in fallback: ${e.message}`));
      }
    }
  }

  // Digital Canvas Stroke Recognition Fallback: If digital answers have strokes but missing recognized text
  const hasUnrecognizedStrokes = (items) => Array.isArray(items) && items.some(item => {
    const hasText = (item.text || item.recognizedText || item.answer_text || "").trim().length > 0;
    const hasStrokes = (item.strokes && item.strokes.length > 0) || (item.handwrittenData && typeof item.handwrittenData === "string" && item.handwrittenData.includes("points"));
    return !hasText && hasStrokes;
  });

  if (sheetObj.digital_answers && hasUnrecognizedStrokes(sheetObj.digital_answers)) {
    const ocrBaseUrl = process.env.OCR_SERVICE_URL || "http://127.0.0.1:8000";
    let updatedStrokes = false;
    const recognizedLines = [];

    for (let i = 0; i < sheetObj.digital_answers.length; i++) {
      const da = sheetObj.digital_answers[i];
      let strokes = da.strokes || [];
      if ((!strokes || strokes.length === 0) && da.handwrittenData) {
        try {
          const parsed = typeof da.handwrittenData === "string" ? JSON.parse(da.handwrittenData) : da.handwrittenData;
          if (parsed && Array.isArray(parsed.strokes)) strokes = parsed.strokes;
        } catch (e) {}
      }

      let textVal = (da.text || da.recognizedText || da.answer_text || "").trim();
      if (textVal.startsWith("Transcribed canvas response") || textVal.startsWith("Digitized canvas answer")) {
        textVal = "";
      }

      if (!textVal && strokes && strokes.length > 0) {
        const payload = {
          strokes: strokes.map(st => ({
            points: (st.points || []).map(p => ({ x: p.x, y: p.y })),
            color: st.color || "#0000FF",
            width: st.width || 3,
          })),
          width: 800,
          height: 600,
          page_num: Number(da.question_number) || (i + 1),
        };

        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 15000);
          const resp = await fetch(`${ocrBaseUrl}/api/v1/ocr/recognize-strokes`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal: controller.signal,
          });
          clearTimeout(timeoutId);

          if (resp.ok) {
            const resData = await resp.json();
            if (resData.success && resData.data) {
              const transcribed = (resData.data.text || resData.data.processed_text || resData.data.raw_text || "").trim();
              if (transcribed) {
                textVal = transcribed;
                da.text = textVal;
                da.answer_text = textVal;
                da.recognizedText = textVal;
                da.confidence = resData.data.confidence ?? 1.0;
                da.hwrStatus = "Completed";
                da.provider = resData.data.provider || "textract";
                updatedStrokes = true;

                if (Array.isArray(sheetObj.answers)) {
                  const matchedAns = sheetObj.answers.find(a => 
                    (a.questionId && da.question_id && a.questionId.toString() === da.question_id.toString()) ||
                    (a.question_number && String(a.question_number) === String(da.question_number))
                  ) || sheetObj.answers[i];
                  if (matchedAns) {
                    matchedAns.recognizedText = textVal;
                    matchedAns.hwrStatus = "Completed";
                    matchedAns.confidence = da.confidence;
                    matchedAns.provider = da.provider;
                  }
                }
              }
            }
          } else {
            da.hwrStatus = "Failed";
          }
        } catch (strokeErr) {
          logger.warn(`Strokes recognition fallback failed for Q${da.question_number}: ${strokeErr.message}`);
          da.hwrStatus = "Failed";
        }
      }

      if (textVal) {
        recognizedLines.push(`Q${da.question_number}: ${textVal}`);
      }
    }

    if (updatedStrokes) {
      if (recognizedLines.length > 0) {
        sheetObj.extractedText = recognizedLines.join("\n\n");
      }
      sheetObj.uploadStatus = "COMPLETED";
      sheetObj.processingStatus = "completed";
      sheetObj.ocrStatus = "completed";

      await AnswerSheet.findByIdAndUpdate(sheetObj._id, {
        answers: sheetObj.answers,
        digital_answers: sheetObj.digital_answers,
        extractedText: sheetObj.extractedText,
        uploadStatus: "COMPLETED",
        processingStatus: "completed",
        ocrStatus: "completed",
        errorMessage: null,
      }).catch((e) => logger.error(`Failed updating AnswerSheet ${sheetObj._id} with recognized strokes: ${e.message}`));
    }
  }

  // Populate evaluation marks if present
  try {
    const Evaluation = mongoose.model("Evaluation");
    const matchingEval = await Evaluation.findOne({ answerSheet: answerSheet._id, isDeleted: false }).lean();
    if (matchingEval) {
      sheetObj.evaluation = {
        _id: matchingEval._id,
        obtainedMarks: matchingEval.obtainedMarks,
        totalMarks: matchingEval.totalMarks,
        percentage: matchingEval.percentage,
        evaluationStatus: matchingEval.evaluationStatus,
        grade: matchingEval.grade,
      };
      sheetObj.obtainedMarks = matchingEval.obtainedMarks;
      sheetObj.totalMarks = matchingEval.totalMarks;
      sheetObj.percentage = matchingEval.percentage;
      sheetObj.grade = matchingEval.grade;
    } else if (sheetObj.evaluationSummary && (sheetObj.evaluationSummary.evaluatedQuestions > 0 || sheetObj.evaluationSummary.totalMaximumMarks > 0)) {
      sheetObj.obtainedMarks = sheetObj.evaluationSummary.totalAwardedMarks;
      sheetObj.totalMarks = sheetObj.evaluationSummary.totalMaximumMarks;
      sheetObj.percentage = sheetObj.evaluationSummary.percentage;
      if (sheetObj.percentage !== undefined) {
        sheetObj.grade = sheetObj.percentage >= 90 ? "A+" : sheetObj.percentage >= 80 ? "A" : sheetObj.percentage >= 70 ? "B" : sheetObj.percentage >= 60 ? "C" : sheetObj.percentage >= 50 ? "D" : sheetObj.percentage >= 40 ? "E" : "F";
      }
    } else if (sheetObj.processingStatus === "completed" && sheetObj.ocrStatus === "completed") {
      const evStat = (sheetObj.evaluationStatus || "READY_FOR_EVALUATION").toUpperCase();
      if (evStat === "READY_FOR_EVALUATION" && Array.isArray(sheetObj.answers) && sheetObj.answers.length > 0) {
        const ownerId = sheetObj.student?._id || sheetObj.student || userId;
        evaluationPipelineService.queueEvaluation(sheetObj._id, ownerId).catch((err) => {
          if (err.message === "ANSWER_KEY_NOT_FOUND") {
            AnswerSheet.findByIdAndUpdate(sheetObj._id, {
              evaluationStatus: "AWAITING_ANSWER_KEY",
              evaluationCurrentStep: "Waiting for an approved answer key",
            }).catch(() => {});
          }
        });
      }
    }
  } catch (evalLookupErr) {
    logger.warn(`Could not lookup evaluation for sheet ${answerSheet._id}: ${evalLookupErr.message}`);
  }

  return sheetObj;
};

export const getDigitalAnswers = async (id, userId, userRole) => {
  const sheet = await getAnswerSheetById(id, userId, userRole);
  return sheet.digital_answers || [];
};

export const getAnswerSheetPageFile = async (id, pageNumber, type, userId, userRole) => {
  const sheet = await getAnswerSheetById(id, userId, userRole);
  return resolveSheetPageFileFromObj(sheet, pageNumber, type);
};

export const getAllAnswerSheets = async (query = {}, userId, userRole) => {
  const {
    page = 1,
    limit = 10,
    sort = "-createdAt",
    student,
    subject,
    exam,
    submissionStatus,
    ...filters
  } = query;

  const mongoQuery = { isDeleted: false };

  if (userRole === ROLES.STUDENT && userId) {
    // Force ownership filter for student users
    mongoQuery.student = userId;
    // Exclude unsubmitted digital drafts with 0 answers (abandoned started sessions)
    mongoQuery.$nor = [
      { submissionStatus: "Started", submissionType: "DIGITAL", answers: { $size: 0 } }
    ];
  } else if (userRole === ROLES.FACULTY && userId) {
    const { getFacultyAccessibleExamAndSubjectIds } = await import("../utils/facultyAccess.js");
    const { examIds } = await getFacultyAccessibleExamAndSubjectIds(userId);
    const allowedExamIdStrs = new Set(examIds.map((id) => id.toString()));

    const requestedExamStr = exam ? (exam._id ? exam._id.toString() : exam.toString()) : null;
    if (requestedExamStr) {
      if (!allowedExamIdStrs.has(requestedExamStr)) {
        return {
          data: [],
          pagination: { total: 0, page: Number(page), limit: Number(limit), totalPages: 0 },
        };
      }
      mongoQuery.exam = requestedExamStr;
    } else {
      mongoQuery.exam = { $in: examIds };
    }
    if (student) {
      mongoQuery.student = student._id ? student._id.toString() : student.toString();
    }
  } else {
    if (student) {
      mongoQuery.student = student._id ? student._id.toString() : student.toString();
    }
    if (exam) {
      mongoQuery.exam = exam._id ? exam._id.toString() : exam.toString();
    }
  }

  if (subject) {
    mongoQuery.subject = subject._id ? subject._id.toString() : subject.toString();
  }

  if (submissionStatus && typeof submissionStatus === "string") {
    mongoQuery.submissionStatus = submissionStatus;
  }

  if (filters.ocrStatus && typeof filters.ocrStatus === "string") {
    mongoQuery.ocrStatus = filters.ocrStatus;
  }
  if (filters.processingStatus && typeof filters.processingStatus === "string") {
    mongoQuery.processingStatus = filters.processingStatus;
  }
  if (filters.evaluationStatus && typeof filters.evaluationStatus === "string") {
    mongoQuery.evaluationStatus = filters.evaluationStatus;
  }
  if (filters.reviewStatus && typeof filters.reviewStatus === "string") {
    mongoQuery.reviewStatus = filters.reviewStatus;
  }
  if (filters.submissionType && typeof filters.submissionType === "string") {
    mongoQuery.submissionType = filters.submissionType;
  }

  const skip = (Number(page) - 1) * Number(limit);
  const limitNum = Number(limit);

  const total = await AnswerSheet.countDocuments(mongoQuery);
  const data = await AnswerSheet.find(mongoQuery)
    .sort(sort)
    .skip(skip)
    .limit(limitNum)
    .populate("student", "name email rollNo department semester")
    .populate("subject", "name code semester")
    .populate("exam", "title examType totalMarks duration")
    .populate("createdBy", "name email")
    .populate("updatedBy", "name email")
    .lean();

  const sheetIds = data.map((s) => s._id);
  const Evaluation = mongoose.model("Evaluation");
  const evaluations = await Evaluation.find({
    answerSheet: { $in: sheetIds },
    isDeleted: false,
  }).lean();

  const formattedData = data.map((sheet) => {
    const isUpload = sheet.submissionType === "UPLOAD" || sheet.submissionType === "pdf_upload";
    if (!sheet.uploadedFileName) {
      sheet.uploadedFileName = isUpload ? "Uploaded Scan" : "Digital Slate Submission";
    }

    sheet.submissionId = sheet._id;
    sheet.studentId = sheet.student?._id || sheet.student;
    sheet.examId = sheet.exam?._id || sheet.exam;
    sheet.documentReference = sheet.documentReference || sheet.uploadedFileUrl || "";
    sheet.ocrProvider =
      sheet.ocrProvider ||
      (Array.isArray(sheet.answers) && sheet.answers.find((a) => a?.provider)?.provider) ||
      (Array.isArray(sheet.digital_answers) && sheet.digital_answers.find((a) => a?.provider)?.provider) ||
      process.env.HWR_PROVIDER ||
      "textract";

    if (!sheet.digitizedText && sheet.extractedText) {
      sheet.digitizedText = sheet.extractedText;
    } else if (!sheet.extractedText && sheet.digitizedText) {
      sheet.extractedText = sheet.digitizedText;
    }
    if (!sheet.originalOcrText && (sheet.extractedText || sheet.digitizedText)) {
      sheet.originalOcrText = sheet.extractedText || sheet.digitizedText;
    }

    if (!Array.isArray(sheet.questionWiseAnswers) || sheet.questionWiseAnswers.length === 0) {
      if (Array.isArray(sheet.digital_answers) && sheet.digital_answers.length > 0) {
        sheet.questionWiseAnswers = sheet.digital_answers.map((da, idx) => ({
          questionNumber: String(da.question_number || da.normalized_question_number || idx + 1).replace(/^Q/i, ""),
          questionId: da.question_id,
          digitizedText: da.verified_text || da.text || da.answer_text || da.recognizedText || "",
          originalOcrText: da.original_ocr_text || da.originalOcrText || da.text || da.answer_text || "",
          confidence: da.confidence ?? 0.94,
          provider: da.provider || sheet.ocrProvider,
          pageNumber: da.page_number || 1,
        }));
      } else if (Array.isArray(sheet.answers) && sheet.answers.length > 0) {
        sheet.questionWiseAnswers = sheet.answers.map((ans, idx) => ({
          questionNumber: String(idx + 1),
          questionId: ans.questionId,
          digitizedText: ans.verifiedText || ans.recognizedText || "",
          originalOcrText: ans.originalOcrText || ans.recognizedText || "",
          confidence: ans.confidence ?? 0.94,
          provider: ans.provider || sheet.ocrProvider,
          pageNumber: ans.pageNumber || 1,
        }));
      } else {
        sheet.questionWiseAnswers = [];
      }
    }

    if (!sheet.digitizedText && sheet.questionWiseAnswers.length > 0) {
      const joined = sheet.questionWiseAnswers
        .filter((qa) => qa.digitizedText && qa.digitizedText.trim())
        .map((qa) => `Q${qa.questionNumber}: ${qa.digitizedText}`)
        .join("\n\n");
      if (joined) {
        sheet.digitizedText = joined;
        sheet.extractedText = joined;
        if (!sheet.originalOcrText) sheet.originalOcrText = joined;
      }
    }

    const matchingEval = evaluations.find(
      (ev) => ev.answerSheet.toString() === sheet._id.toString()
    );
    if (matchingEval) {
      sheet.evaluation = {
        _id: matchingEval._id,
        obtainedMarks: matchingEval.obtainedMarks,
        totalMarks: matchingEval.totalMarks,
        percentage: matchingEval.percentage,
        evaluationStatus: matchingEval.evaluationStatus,
        grade: matchingEval.grade,
      };
      sheet.obtainedMarks = matchingEval.obtainedMarks;
      sheet.totalMarks = matchingEval.totalMarks;
      sheet.percentage = matchingEval.percentage;
      sheet.grade = matchingEval.grade;
    } else if (sheet.evaluationSummary && (sheet.evaluationSummary.evaluatedQuestions > 0 || sheet.evaluationSummary.totalMaximumMarks > 0)) {
      sheet.obtainedMarks = sheet.evaluationSummary.totalAwardedMarks;
      sheet.totalMarks = sheet.evaluationSummary.totalMaximumMarks;
      sheet.percentage = sheet.evaluationSummary.percentage;
      if (sheet.percentage !== undefined) {
        sheet.grade = sheet.percentage >= 90 ? "A+" : sheet.percentage >= 80 ? "A" : sheet.percentage >= 70 ? "B" : sheet.percentage >= 60 ? "C" : sheet.percentage >= 50 ? "D" : sheet.percentage >= 40 ? "E" : "F";
      }
    } else {
      // Self-heal submitted digital sheets stuck in "uploaded" state
      const isSubmittedDigital =
        sheet.submissionType === "DIGITAL" &&
        ["Submitted", "Pending AI Evaluation", "Faculty Review", "Completed"].includes(sheet.submissionStatus) &&
        sheet.processingStatus === "uploaded";

      if (isSubmittedDigital) {
        const ownerId = sheet.student?._id || sheet.student || userId;
        processDigitalExamHWRBackground(sheet._id, ownerId, ownerId).catch((err) => {
          logger.warn(`Auto-recovery HWR failed for stuck digital sheet ${sheet._id}: ${err.message}`);
        });
      } else if (
        sheet.processingStatus === "completed" &&
        sheet.ocrStatus === "completed" &&
        (sheet.evaluationStatus === "READY_FOR_EVALUATION" || !sheet.evaluationStatus) &&
        Array.isArray(sheet.answers) &&
        sheet.answers.length > 0
      ) {
        // Self-heal completed OCR sheets where evaluation was never queued
        const ownerId = sheet.student?._id || sheet.student || userId;
        evaluationPipelineService.queueEvaluation(sheet._id, ownerId).catch((evalErr) => {
          if (evalErr.message === "ANSWER_KEY_NOT_FOUND") {
            AnswerSheet.findByIdAndUpdate(sheet._id, {
              evaluationStatus: "AWAITING_ANSWER_KEY",
              evaluationCurrentStep: "Waiting for an approved answer key",
            }).catch(() => {});
          }
        });
      }
    }
    return sheet;
  });

  return {
    data: formattedData,
    pagination: {
      total,
      page: Number(page),
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum),
    },
  };
};

export const updateAnswerSheet = async (id, data, userId) => {
  const answerSheet = await AnswerSheet.findOne({ _id: id, isDeleted: false });
  if (!answerSheet) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Answer sheet not found");
  }

  if (data.student) {
    const student = await User.findOne({
      _id: data.student,
      isDeleted: false,
      role: ROLES.STUDENT,
    });
    if (!student) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Student reference not found or is invalid");
    }
  }

  if (data.subject) {
    const subject = await Subject.findOne({ _id: data.subject, isDeleted: false });
    if (!subject) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Subject reference not found or is inactive");
    }
  }

  if (data.exam) {
    const exam = await Exam.findOne({ _id: data.exam, isDeleted: false });
    if (!exam) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam reference not found or is inactive");
    }
  }

  Object.assign(answerSheet, data);
  answerSheet.updatedBy = userId;

  await answerSheet.save();
  return answerSheet;
};

export const deleteAnswerSheet = async (id, userId) => {
  const answerSheet = await AnswerSheet.findOne({ _id: id, isDeleted: false });
  if (!answerSheet) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Answer sheet not found");
  }

  // Verify ownership
  if (answerSheet.facultyId && answerSheet.facultyId.toString() !== userId.toString()) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You do not own this answer sheet");
  }

  // Check if safe to delete
  if (answerSheet.processingStatus === "processing") {
    throw new ApiError(
      STATUS_CODES.BAD_REQUEST,
      "Cannot delete answer sheet while it is processing"
    );
  }

  // Delete file from local uploads folder
  const filePath = answerSheet.uploadedFileUrl;
  if (filePath && fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch (err) {
      logger.error(`Failed to delete local file ${filePath}: ${err.message}`);
    }
  }

  // Try calling Python FastAPI OCR service to delete there if possible
  try {
    const ocrBase = process.env.OCR_SERVICE_URL || "http://127.0.0.1:8000";
    const uvicornUrl = `${ocrBase}/api/v1/faculty/answer-sheets/${id}`;
    await fetch(uvicornUrl, {
      method: "DELETE",
      headers: {
        "X-User-Role": "faculty",
      },
    });
  } catch (err) {
    logger.warn(`Failed to delete answer sheet from Python OCR: ${err.message}`);
  }

  answerSheet.isDeleted = true;
  answerSheet.updatedBy = userId;

  await answerSheet.save();
  return answerSheet;
};

export const getExamAnswerSheets = async (examId, userId, userRole) => {
  const exam = await Exam.findOne({ _id: examId, isDeleted: false });
  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam not found");
  }

  // If role is faculty, ensure ownership or department access
  if (userRole === ROLES.FACULTY) {
    const { isFacultyAuthorizedForExam } = await import("../utils/facultyAccess.js");
    const isAuth = await isFacultyAuthorizedForExam(exam, userId);
    if (!isAuth) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "You do not own this exam");
    }
  }

  // Self-healing: Ensure all answer sheets for this exam have facultyId set
  const defaultFacultyId = exam.createdBy || (exam.subject && exam.subject.faculty) || userId;
  if (defaultFacultyId) {
    await AnswerSheet.updateMany(
      { exam: examId, $or: [{ facultyId: { $exists: false } }, { facultyId: null }], isDeleted: false },
      { $set: { facultyId: defaultFacultyId } }
    );
  }

  const sheets = await AnswerSheet.find({ exam: examId, isDeleted: false })
    .populate("student", "name email rollNo department semester")
    .sort("-createdAt")
    .lean();

  const sheetIds = sheets.map((s) => s._id);
  // Import Evaluation model dynamically or check if Evaluation model is already loaded
  const Evaluation = mongoose.model("Evaluation");
  const evaluations = await Evaluation.find({
    answerSheet: { $in: sheetIds },
    isDeleted: false,
  }).lean();

  sheets.forEach((sheet) => {
    if (!sheet.uploadedFileName) {
      sheet.uploadedFileName = sheet.submissionType === "UPLOAD" ? "Uploaded Scan" : "Digital Slate Submission";
    }

    const matchingEval = evaluations.find(
      (ev) => ev.answerSheet.toString() === sheet._id.toString()
    );
    if (matchingEval) {
      sheet.evaluation = {
        _id: matchingEval._id,
        obtainedMarks: matchingEval.obtainedMarks,
        totalMarks: matchingEval.totalMarks,
        percentage: matchingEval.percentage,
        evaluationStatus: matchingEval.evaluationStatus,
        grade: matchingEval.grade,
      };
      sheet.obtainedMarks = matchingEval.obtainedMarks;
      sheet.totalMarks = matchingEval.totalMarks;
      sheet.percentage = matchingEval.percentage;
      sheet.grade = matchingEval.grade;
    } else if (sheet.evaluationSummary && (sheet.evaluationSummary.evaluatedQuestions > 0 || sheet.evaluationSummary.totalMaximumMarks > 0)) {
      sheet.obtainedMarks = sheet.evaluationSummary.totalAwardedMarks;
      sheet.totalMarks = sheet.evaluationSummary.totalMaximumMarks;
      sheet.percentage = sheet.evaluationSummary.percentage;
      if (sheet.percentage !== undefined) {
        sheet.grade = sheet.percentage >= 90 ? "A+" : sheet.percentage >= 80 ? "A" : sheet.percentage >= 70 ? "B" : sheet.percentage >= 60 ? "C" : sheet.percentage >= 50 ? "D" : sheet.percentage >= 40 ? "E" : "F";
      }
    }
  });

  return sheets;
};

export const retryAnswerSheet = async (answerSheetId, userId, options = {}) => {
  const answerSheet = await AnswerSheet.findOne({ _id: answerSheetId, isDeleted: false });
  if (!answerSheet) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Answer sheet not found");
  }

  // Verify ownership (student owner, faculty owner, or authorized faculty/admin)
  const isStudentOwner =
    answerSheet.student && answerSheet.student.toString() === userId.toString();
  const isFacultyOwner =
    answerSheet.facultyId && answerSheet.facultyId.toString() === userId.toString();
  if (!isStudentOwner && !isFacultyOwner) {
    const UserModel = (await import("../models/User.js")).default;
    const actor = await UserModel.findById(userId).select("role").lean();
    if (!actor || (actor.role !== ROLES.ADMIN && actor.role !== ROLES.FACULTY)) {
      throw new ApiError(STATUS_CODES.FORBIDDEN, "You do not own this answer sheet");
    }
    if (actor.role === ROLES.FACULTY) {
      const { isFacultyAuthorizedForAnswerSheet } = await import("../utils/facultyAccess.js");
      const allowed = await isFacultyAuthorizedForAnswerSheet(answerSheet, userId);
      if (!allowed) {
        throw new ApiError(STATUS_CODES.FORBIDDEN, "You do not own this answer sheet");
      }
    }
  }

  // Verify it is not already processing
  if (answerSheet.processingStatus === "processing") {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Answer sheet is already processing");
  }

  const isDigitalSubmission =
    answerSheet.submissionType === "DIGITAL" ||
    answerSheet.submissionType === "digital_handwriting" ||
    (!answerSheet.uploadedFileUrl && Array.isArray(answerSheet.answers) && answerSheet.answers.length > 0);

  if (!isDigitalSubmission) {
    const resolvedFilePath = resolveLocalFilePath(answerSheet.uploadedFileUrl || answerSheet.documentReference);
    if (!resolvedFilePath || !fs.existsSync(resolvedFilePath)) {
      throw new ApiError(
        STATUS_CODES.BAD_REQUEST,
        "Original file is missing from server storage, please re-upload"
      );
    }
  }

  const ocrAlreadyDone =
    answerSheet.ocrStatus === "completed" ||
    answerSheet.ocrStatus === "Digital (Direct)" ||
    answerSheet.processingStatus === "completed";

  if (!ocrAlreadyDone) {
    answerSheet.processingStatus = "uploaded";
    answerSheet.ocrStatus = "pending";
    answerSheet.segmentationStatus = "pending";
    answerSheet.uploadStatus = "Uploaded";
    answerSheet.submissionStatus = "Pending";
  } else {
    answerSheet.submissionStatus = "OCR Completed";
    answerSheet.uploadStatus = "AI Evaluation";
  }

  answerSheet.evaluationStatus = "READY_FOR_EVALUATION";
  answerSheet.evaluationError = null;
  answerSheet.errorMessage = undefined;
  answerSheet.agentLock = {
    lockedBy: null,
    lockedAt: null,
    attempts: 0,
    lastAttemptAt: answerSheet.agentLock?.lastAttemptAt || null,
    nextRetryAt: null,
  };
  answerSheet.updatedBy = userId;
  await answerSheet.save();

  await appendProcessingLog(answerSheet._id, {
    stage: "reprocess",
    status: "queued",
    message: `Manual reprocess requested by user ${userId}`,
  });

  emitSubmissionUpdate({
    type: "reprocess_queued",
    answerSheetId: String(answerSheet._id),
    studentId: String(answerSheet.student || ""),
    examId: String(answerSheet.exam || ""),
    canonicalStatus: ocrAlreadyDone ? CANONICAL_STATUSES.OCR_COMPLETED : CANONICAL_STATUSES.PENDING,
  });

  if (!options?.skipAutoEnqueue) {
    const { enqueueAutoEvaluation } = await import("./workAgent.service.js");
    enqueueAutoEvaluation(answerSheet._id);
  }

  return answerSheet;
};

export const uploadAnswerSheets = async (examId, files, studentIdentifier, userId) => {
  const exam = await Exam.findOne({ _id: examId, isDeleted: false });
  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam not found");
  }

  if (exam.createdBy.toString() !== userId.toString()) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "You do not own this exam");
  }

  const results = [];

  for (const file of files) {
    try {
      let identifier = studentIdentifier;
      if (!identifier) {
        const baseName =
          file.originalname.substring(0, file.originalname.lastIndexOf(".")) || file.originalname;
        identifier = baseName.trim();
      }

      let student = await User.findOne({
        $or: [{ email: identifier }, { rollNo: identifier }, { name: identifier }],
        role: ROLES.STUDENT,
        isDeleted: false,
      });

      if (!student) {
        const dummyEmail = `${identifier.replace(/\s+/g, "").toLowerCase()}_${Date.now()}@dummy.student.com`;
        student = await User.create({
          name: identifier,
          email: dummyEmail,
          rollNo: identifier,
          role: ROLES.STUDENT,
          password: "password123",
        });
      }

      let answerSheet = await AnswerSheet.findOne({
        student: student._id,
        exam: examId,
        isDeleted: false,
      });

      const normalizedFilePath = file.filename
        ? `/uploads/${file.filename}`
        : file.path
        ? `/uploads/${file.path.replace(/\\/g, "/").split("/").pop()}`
        : "";
      const defaultProvider = (process.env.HWR_PROVIDER || "textract").toLowerCase();
      const initialPages = normalizedFilePath
        ? [
            {
              pageNumber: 1,
              originalFileReference: normalizedFilePath,
              processedFileReference: normalizedFilePath,
              processingStatus: "UPLOADED",
              provider: defaultProvider,
            },
          ]
        : [];
      if (!answerSheet) {
        answerSheet = await AnswerSheet.create({
          student: student._id,
          subject: exam.subject,
          exam: examId,
          facultyId: userId,
          submissionType: "UPLOAD",
          uploadedFileName: file.originalname,
          uploadedFileUrl: normalizedFilePath,
          documentReference: normalizedFilePath,
          originalImageReference: normalizedFilePath,
          ocrProvider: defaultProvider,
          fileType: file.mimetype,
          fileSize: file.size,
          pages: initialPages,
          uploadStatus: "Uploaded",
          processingStatus: "uploaded",
          ocrStatus: "pending",
          segmentationStatus: "pending",
          isFinalSubmission: true,
          createdBy: userId,
          updatedBy: userId,
          studentIdentifier: identifier,
        });
      } else {
        answerSheet.uploadedFileName = file.originalname;
        answerSheet.uploadedFileUrl = normalizedFilePath;
        answerSheet.documentReference = normalizedFilePath;
        answerSheet.originalImageReference = normalizedFilePath;
        answerSheet.fileType = file.mimetype;
        answerSheet.fileSize = file.size;
        answerSheet.pages = initialPages;
        answerSheet.uploadStatus = "Uploaded";
        answerSheet.processingStatus = "uploaded";
        answerSheet.ocrStatus = "pending";
        answerSheet.segmentationStatus = "pending";
        answerSheet.studentIdentifier = identifier;
        answerSheet.updatedBy = userId;
        await answerSheet.save();
      }

      processAnswerSheetBackground(
        answerSheet._id,
        file.buffer ? file.buffer : fs.readFileSync(file.path),
        file.mimetype,
        file.originalname,
        examId,
        student._id,
        userId
      ).catch((err) =>
        logger.error(`Background OCR failed for sheet ${answerSheet._id}: ${err.message}`)
      );

      results.push({
        filename: file.originalname,
        answerSheetId: answerSheet._id,
        status: "processing",
      });
    } catch (error) {
      logger.error(`Failed to process upload for file ${file.originalname}: ${error.message}`);
      results.push({
        filename: file.originalname,
        error: error.message,
        status: "failed",
      });
    }
  }

  return results;
};

export const processAnswerSheetBackground = async (
  sheetId,
  fileBuffer,
  mimeType,
  originalName,
  examId,
  studentId,
  userId,
  options = {}
) => {
  const { skipAutoEvalQueue = false } = options;
  try {
    const answerSheet = await AnswerSheet.findById(sheetId);
    if (!answerSheet) return;

    const configuredProvider = (process.env.HWR_PROVIDER || "textract").toLowerCase().trim();
    const resolvedDiskPath = resolveLocalFilePath(
      answerSheet.uploadedFileUrl || answerSheet.documentReference || answerSheet.originalImageReference
    );

    let effectiveBuffer = Buffer.isBuffer(fileBuffer) ? fileBuffer : Buffer.alloc(0);
    if (effectiveBuffer.length === 0 && resolvedDiskPath && fs.existsSync(resolvedDiskPath)) {
      effectiveBuffer = fs.readFileSync(resolvedDiskPath);
    }

    // Ensure at least Page 1 points to the uploaded original source file even if OCR subsequently fails
    if ((!Array.isArray(answerSheet.pages) || answerSheet.pages.length === 0) && answerSheet.uploadedFileUrl) {
      answerSheet.pages = [
        {
          pageNumber: 1,
          originalFileReference: answerSheet.uploadedFileUrl,
          processedFileReference: answerSheet.uploadedFileUrl,
          processingStatus: "UPLOADED",
          provider: configuredProvider,
        },
      ];
    }

    answerSheet.processingStatus = "processing";
    answerSheet.ocrStatus = "processing";
    answerSheet.segmentationStatus = "processing";
    answerSheet.uploadStatus = "HWR Processing";
    answerSheet.submissionStatus = "Processing";
    answerSheet.ocrProvider = configuredProvider;
    answerSheet.ocrStartedAt = new Date();
    await answerSheet.save();

    await appendProcessingLog(sheetId, {
      stage: "ocr",
      status: "processing",
      message: `Starting OCR extraction via ${configuredProvider}`,
    });
    emitSubmissionUpdate({
      type: "ocr_started",
      answerSheetId: String(sheetId),
      studentId: String(studentId || answerSheet.student || ""),
      examId: String(examId || answerSheet.exam || ""),
      canonicalStatus: CANONICAL_STATUSES.PROCESSING,
      processingStatus: "processing",
      ocrStatus: "processing",
    });

    logger.info(
      `[Pipeline][Ingest] Starting OCR pipeline for sheet=${sheetId}, file="${originalName}", mime="${mimeType}", bytes=${effectiveBuffer.length}, diskPath="${resolvedDiskPath}", provider="${configuredProvider}"`
    );

    if (effectiveBuffer.length === 0) {
      throw new Error(
        `Uploaded file bytes are empty or missing on disk for "${originalName}" (${answerSheet.uploadedFileUrl || "no file URL"}).`
      );
    }

    let processedSheet = null;
    let fastApiTerminalError = null;
    let fastApiConnectionError = null;
    const ocrBaseUrl = process.env.OCR_SERVICE_URL || "http://127.0.0.1:8000";
    const maxUploadRetries = 3;

    for (let uploadAttempt = 1; uploadAttempt <= maxUploadRetries; uploadAttempt++) {
      try {
        const uvicornUrl = `${ocrBaseUrl}/api/v1/student/answer-sheets`;
        const formData = new FormData();
        const blob = new Blob([effectiveBuffer], { type: mimeType || "application/octet-stream" });
        formData.append("file", blob, originalName);
        formData.append("exam_id", String(examId));
        formData.append("sheet_id", sheetId.toString());

        logger.info(`[Pipeline][FastAPI] POST ${uvicornUrl} (sheet=${sheetId}, attempt=${uploadAttempt}/${maxUploadRetries}, bytes=${effectiveBuffer.length})`);
        const response = await fetch(uvicornUrl, {
          method: "POST",
          headers: {
            "X-User-Id": studentId.toString(),
            "X-User-Role": "student",
          },
          body: formData,
        });

        if (response.ok) {
          const ocrResult = await response.json();
          if (ocrResult.success && ocrResult.data) {
            const initialSheet = ocrResult.data;
            const fastapiSheetId = initialSheet.id || sheetId.toString();

            answerSheet.fastapiSheetId = fastapiSheetId;
            await answerSheet.save().catch(() => {});
            logger.info(`[Pipeline][FastAPI] Enqueued sheet=${sheetId} as fastapiSheetId=${fastapiSheetId}`);

            let attempts = 0;
            const maxAttempts = 45;
            while (attempts < maxAttempts) {
              await new Promise((resolve) => setTimeout(resolve, 1000));
              attempts++;
              let pollJson = null;
              try {
                const pollRes = await fetch(
                  `${ocrBaseUrl}/api/v1/student/answer-sheets/${fastapiSheetId}`,
                  {
                    headers: {
                      "X-User-Id": studentId.toString(),
                      "X-User-Role": "student",
                    },
                  }
                );
                if (pollRes.ok) {
                  pollJson = await pollRes.json();
                }
              } catch (pollErr) {
                logger.warn(
                  `[Pipeline][FastAPI] Poll attempt ${attempts}/${maxAttempts} for ${fastapiSheetId} failed: ${pollErr.message}`
                );
                continue;
              }

              if (pollJson?.success && pollJson?.data) {
                const status = String(pollJson.data.processing_status || "").toUpperCase();
                if (status === "COMPLETED" || status === "PARTIAL") {
                  processedSheet = pollJson.data;
                  logger.info(
                    `[Pipeline][FastAPI] Completed sheet=${sheetId} (fastapiId=${fastapiSheetId}, status=${status}, pages=${(processedSheet.pages || []).length}, answers=${(processedSheet.digital_answers || []).length})`
                  );
                  break;
                } else if (status === "FAILED") {
                  fastApiTerminalError =
                    pollJson.data.error_message ||
                    pollJson.data.error_details ||
                    "FastAPI OCR processing failed.";
                  logger.error(
                    `[Pipeline][FastAPI] Terminal FAILED for sheet=${sheetId} (fastapiId=${fastapiSheetId}): ${fastApiTerminalError}`
                  );
                  break;
                }
              }
            }

            if (!processedSheet && !fastApiTerminalError && initialSheet.pages && initialSheet.pages.length > 0) {
              processedSheet = initialSheet;
            }
          }
          break;
        } else {
          const errBody = await response.text().catch(() => "");
          fastApiConnectionError = `FastAPI OCR returned HTTP ${response.status}: ${errBody.slice(0, 300)}`;
          logger.warn(`[Pipeline][FastAPI] ${fastApiConnectionError}`);
          if (response.status >= 400 && response.status < 500 && response.status !== 429) {
            fastApiTerminalError = fastApiConnectionError;
            break;
          }
        }
      } catch (fastApiErr) {
        fastApiConnectionError = `FastAPI OCR service at ${ocrBaseUrl} unreachable: ${fastApiErr.message}`;
        logger.warn(`[Pipeline][FastAPI] Attempt ${uploadAttempt}/${maxUploadRetries}: ${fastApiConnectionError}`);
      }

      if (uploadAttempt < maxUploadRetries && !processedSheet && !fastApiTerminalError) {
        await new Promise((resolve) => setTimeout(resolve, uploadAttempt * 1500));
      }
    }

    if (!processedSheet && fastApiTerminalError) {
      throw new Error(fastApiTerminalError);
    }

    if (!processedSheet && process.env.OCR_ALLOW_LOCAL_FALLBACK !== "true") {
      throw new Error(
        fastApiConnectionError || `OCR service at ${ocrBaseUrl} did not return a completed result.`
      );
    }

    if (!processedSheet) {
      logger.info(
        `[Pipeline][DirectOCR] Executing extract_file_text.py for sheet=${sheetId} path="${resolvedDiskPath}"`
      );
      const fallbackLines = await extractTextFromFile(
        resolvedDiskPath || answerSheet.uploadedFileUrl || answerSheet.documentReference
      );
      if (fallbackLines.error) {
        logger.error(`[Pipeline][DirectOCR] Extraction failed for sheet=${sheetId}: ${fallbackLines.error}`);
        throw new Error(fallbackLines.error);
      }

      const activeProv = fallbackLines.provider || configuredProvider;
      const mappedDigital =
        fallbackLines.answers && fallbackLines.answers.length > 0
          ? fallbackLines.answers.map((a, idx) => ({
              question_number: String(
                a.question_number || a.normalized_question_number || idx + 1
              ).replace(/^Q/i, ""),
              text: (a.answer_text || a.text || "").trim(),
              answer_text: (a.answer_text || a.text || "").trim(),
              original_ocr_text: (a.original_ocr_text || a.answer_text || a.text || "").trim(),
              suggested_corrected_text: (
                a.suggested_corrected_text ||
                a.answer_text ||
                a.text ||
                ""
              ).trim(),
              provider: a.provider || activeProv,
              confidence: a.confidence ?? 0.94,
              word_confidence: a.word_confidence || fallbackLines.word_confidence || [],
              bounding_boxes: a.bounding_boxes || fallbackLines.bounding_boxes || [],
              review_status: a.review_status || ((a.confidence ?? 0.94) >= 0.85 ? "AUTO_VERIFIED" : "PENDING_REVIEW"),
              manual_correction_status: a.manual_correction_status || "UNMODIFIED",
              page_number: a.page_number || idx + 1,
            }))
          : fallbackLines.pages && fallbackLines.pages.length > 0
          ? fallbackLines.pages.map((pText, idx) => ({
              question_number: String(idx + 1),
              text: pText.trim(),
              answer_text: pText.trim(),
              original_ocr_text: pText.trim(),
              suggested_corrected_text: pText.trim(),
              provider: activeProv,
              confidence: 0.94,
              page_number: idx + 1,
            }))
          : (fallbackLines || []).join("\n").trim().length > 0
          ? [
              {
                question_number: "1",
                text: (fallbackLines || []).join("\n").trim(),
                answer_text: (fallbackLines || []).join("\n").trim(),
                original_ocr_text: (fallbackLines || []).join("\n").trim(),
                suggested_corrected_text: (fallbackLines || []).join("\n").trim(),
                provider: activeProv,
                confidence: 0.94,
                page_number: 1,
              },
            ]
          : [];

      if (mappedDigital.length === 0) {
        throw new Error(
          "OCR failed: No readable text or handwriting strokes could be extracted from the uploaded file."
        );
      }

      processedSheet = {
        provider: activeProv,
        pages:
          fallbackLines.pages_meta && fallbackLines.pages_meta.length > 0
            ? fallbackLines.pages_meta.map((pm) => ({
                page_number: pm.page_number || 1,
                original_file_reference: answerSheet.uploadedFileUrl || "source",
                processing_status: "COMPLETED",
                raw_text: pm.raw_text || "",
                original_ocr_text: pm.original_ocr_text || pm.raw_text || "",
                suggested_corrected_text: pm.suggested_corrected_text || pm.raw_text || "",
                confidence: pm.confidence ?? 0.94,
                provider: pm.provider || activeProv,
                word_confidence: pm.word_confidence || fallbackLines.word_confidence || [],
                bounding_boxes: pm.bounding_boxes || fallbackLines.bounding_boxes || [],
                text_layer_type: pm.text_layer_type || "MIXED",
                review_status: pm.review_status || "PENDING_REVIEW",
                manual_correction_status: pm.manual_correction_status || "UNMODIFIED",
              }))
            : fallbackLines.pages && fallbackLines.pages.length > 0
            ? fallbackLines.pages.map((pText, pIdx) => ({
                page_number: pIdx + 1,
                original_file_reference: answerSheet.uploadedFileUrl || "source",
                processing_status: "COMPLETED",
                raw_text: pText,
                original_ocr_text: pText,
                suggested_corrected_text: pText,
                confidence: 0.94,
                provider: activeProv,
              }))
            : [
                {
                  page_number: 1,
                  original_file_reference: answerSheet.uploadedFileUrl || "source",
                  processing_status: "COMPLETED",
                  raw_text: mappedDigital.map((d) => d.text).join("\n"),
                  original_ocr_text: mappedDigital.map((d) => d.original_ocr_text).join("\n"),
                  suggested_corrected_text: mappedDigital.map((d) => d.text).join("\n"),
                  confidence: 0.94,
                  provider: activeProv,
                },
              ],
        digital_answers: mappedDigital,
      };
    }

    const { pages, digital_answers } = processedSheet;
    const activeProvider =
      processedSheet.provider ||
      (Array.isArray(digital_answers) && digital_answers[0]?.provider) ||
      configuredProvider;

    const exam = await Exam.findById(examId);

    const answers = [];
    const enrichedDigitalAnswers = [];
    const questionWiseAnswers = [];
    const rawTextParts = [];
    const origTextParts = [];

    if (digital_answers && Array.isArray(digital_answers)) {
      for (let idx = 0; idx < digital_answers.length; idx++) {
        const ans = digital_answers[idx];
        const qNumStr = String(ans.question_number || idx + 1).replace(/^Q/i, "");
        const qNum = parseInt(qNumStr.replace(/\D/g, ""), 10);
        let matchedExamQ = null;
        if (exam && Array.isArray(exam.questions)) {
          matchedExamQ =
            exam.questions.find((q) => Number(q.questionNumber) === qNum) ||
            (!isNaN(qNum) && qNum > 0 && qNum <= exam.questions.length ? exam.questions[qNum - 1] : null) ||
            exam.questions[idx] ||
            null;
        }
        const questionId = matchedExamQ?._id || new mongoose.Types.ObjectId();

        const recognizedText = (ans.text ?? ans.answer_text ?? ans.recognizedText ?? "").trim();
        const originalOcrText = (ans.original_ocr_text ?? ans.originalOcrText ?? recognizedText).trim();
        const suggestedCorrectedText = (
          ans.suggested_corrected_text ?? ans.suggestedCorrectedText ?? recognizedText
        ).trim();
        const ansProv = ans.provider || activeProvider;
        const pageNum = ans.page_number || ans.pageNumber || 1;
        const conf = ans.confidence ?? 0.94;

        answers.push({
          questionId,
          handwrittenData: ans.handwrittenData || "",
          recognizedText,
          originalOcrText,
          suggestedCorrectedText,
          provider: ansProv,
          confidence: conf,
          wordConfidence: ans.word_confidence || ans.wordConfidence || [],
          boundingBoxes: ans.bounding_boxes || ans.boundingBoxes || [],
          pageNumber: pageNum,
          sourceImageReference: ans.source_image_reference || answerSheet.uploadedFileUrl || "",
          generatedOcrImageReference: ans.generated_ocr_image_reference || answerSheet.uploadedFileUrl || "",
          ocrReviewStatus:
            ans.review_status || (conf >= 0.85 ? "AUTO_VERIFIED" : "PENDING_REVIEW"),
          hwrStatus: "Completed",
          submissionTime: new Date(),
        });

        enrichedDigitalAnswers.push({
          ...ans,
          question_number: qNumStr,
          normalized_question_number: ans.normalized_question_number || `Q${qNumStr}`,
          question_id: questionId,
          question_text: matchedExamQ?.questionText || ans.question_text || `Question ${qNumStr}`,
          max_marks: matchedExamQ?.maximumMarks || ans.max_marks || 10,
          text: recognizedText,
          answer_text: recognizedText,
          recognizedText,
          original_ocr_text: originalOcrText,
          originalOcrText,
          suggested_corrected_text: suggestedCorrectedText,
          suggestedCorrectedText,
          provider: ansProv,
          confidence: conf,
          page_number: pageNum,
          word_confidence: ans.word_confidence || ans.wordConfidence || [],
          bounding_boxes: ans.bounding_boxes || ans.boundingBoxes || [],
          review_status: ans.review_status || (conf >= 0.85 ? "AUTO_VERIFIED" : "PENDING_REVIEW"),
          manual_correction_status: ans.manual_correction_status || "UNMODIFIED",
          source_image_reference: ans.source_image_reference || answerSheet.uploadedFileUrl || "",
          generated_ocr_image_reference: ans.generated_ocr_image_reference || answerSheet.uploadedFileUrl || "",
        });

        questionWiseAnswers.push({
          questionNumber: qNumStr,
          questionId,
          digitizedText: recognizedText,
          originalOcrText,
          suggestedCorrectedText,
          confidence: conf,
          provider: ansProv,
          pageNumber: pageNum,
        });

        if (recognizedText) {
          rawTextParts.push(`Q${qNumStr}: ${recognizedText}`);
        }
        if (originalOcrText) {
          origTextParts.push(`Q${qNumStr}: ${originalOcrText}`);
        }
      }
    }

    const mappedPages = [];
    if (pages && Array.isArray(pages) && pages.length > 0) {
      for (const p of pages) {
        const pText = p.raw_text || p.extracted_text || p.extractedText || "";
        const pOrig = p.original_ocr_text || p.originalOcrText || pText;
        mappedPages.push({
          pageNumber: p.page_number || p.pageNumber || 1,
          originalFileReference:
            p.original_file_reference || p.original_image_ref || answerSheet.uploadedFileUrl || "source",
          processedFileReference:
            p.processed_file_reference || p.preprocessed_image_ref || answerSheet.uploadedFileUrl || "",
          width: p.width,
          height: p.height,
          processingStatus: p.processing_status || p.status || "COMPLETED",
          rawText: pText,
          extractedText: pText,
          originalOcrText: pOrig,
          suggestedCorrectedText: p.suggested_corrected_text || pText,
          confidence: p.confidence ?? 0.94,
          provider: p.provider || activeProvider,
          wordConfidence: p.word_confidence || [],
          boundingBoxes: p.bounding_boxes || [],
          textLayerType: p.text_layer_type || "MIXED",
          reviewStatus: p.review_status || "PENDING_REVIEW",
        });

        if (rawTextParts.length === 0 && pText) {
          rawTextParts.push(pText);
        }
        if (origTextParts.length === 0 && pOrig) {
          origTextParts.push(pOrig);
        }
      }
    } else if (answerSheet.uploadedFileUrl) {
      mappedPages.push({
        pageNumber: 1,
        originalFileReference: answerSheet.uploadedFileUrl,
        processedFileReference: answerSheet.uploadedFileUrl,
        processingStatus: "COMPLETED",
        rawText: rawTextParts.join("\n\n"),
        extractedText: rawTextParts.join("\n\n"),
        originalOcrText: origTextParts.join("\n\n"),
        provider: activeProvider,
      });
    }

    const finalDigitizedText = rawTextParts.join("\n\n");
    const finalOriginalOcrText = origTextParts.join("\n\n") || finalDigitizedText;

    const lowConfidenceQuestions = [];
    answers.forEach((ans, idx) => {
      const conf = Number(ans.confidence ?? 0.94);
      const isLow = conf < 0.8 || ans.ocrReviewStatus === "NEEDS_MANUAL_REVIEW" || ans.ocrReviewStatus === "PENDING_REVIEW";
      if (conf < 0.8) {
        ans.needsReview = true;
        ans.confidenceLevel = conf < 0.6 ? "LOW" : "MEDIUM";
        ans.ocrQualityStatus = "NEEDS_REVIEW";
        ans.ocrReviewStatus = "NEEDS_MANUAL_REVIEW";
        ans.qualityReasons = Array.from(
          new Set([...(ans.qualityReasons || []), `Low OCR confidence (${Math.round(conf * 100)}%)`])
        );
        lowConfidenceQuestions.push(idx + 1);
      } else if (isLow) {
        ans.needsReview = true;
      }
    });

    answerSheet.answers = answers;
    answerSheet.digital_answers = enrichedDigitalAnswers;
    answerSheet.questionWiseAnswers = questionWiseAnswers;
    answerSheet.totalQuestions = enrichedDigitalAnswers.length;
    answerSheet.pages = mappedPages;
    answerSheet.extractedText = finalDigitizedText;
    answerSheet.digitizedText = finalDigitizedText;
    answerSheet.originalOcrText = finalOriginalOcrText;
    answerSheet.ocrProvider = activeProvider;
    answerSheet.documentReference = answerSheet.uploadedFileUrl || answerSheet.documentReference || "";
    answerSheet.processingStatus = "completed";
    answerSheet.ocrStatus = "completed";
    answerSheet.ocrCompletedAt = new Date();
    answerSheet.hasLowConfidenceOcr = lowConfidenceQuestions.length > 0;
    answerSheet.lowConfidenceQuestions = lowConfidenceQuestions;
    answerSheet.segmentationStatus = "completed";
    answerSheet.uploadStatus = "AI Evaluation";
    answerSheet.submissionStatus = "OCR Completed";
    answerSheet.errorMessage = undefined;
    answerSheet.updatedBy = userId;

    await answerSheet.save();
    await appendProcessingLog(sheetId, {
      stage: "ocr",
      status: "completed",
      message: `OCR completed via ${activeProvider} (${mappedPages.length} page(s), ${enrichedDigitalAnswers.length} question(s)${lowConfidenceQuestions.length ? `, low-confidence Q${lowConfidenceQuestions.join(",")}` : ""})`,
    });
    emitSubmissionUpdate({
      type: "ocr_completed",
      answerSheetId: String(sheetId),
      studentId: String(studentId || answerSheet.student || ""),
      examId: String(examId || answerSheet.exam || ""),
      canonicalStatus: CANONICAL_STATUSES.OCR_COMPLETED,
      processingStatus: "completed",
      ocrStatus: "completed",
      hasLowConfidenceOcr: answerSheet.hasLowConfidenceOcr,
    });

    logger.info(
      `[Pipeline][Persist] Background OCR persisted for sheet=${sheetId} (provider="${activeProvider}", pages=${mappedPages.length}, segmentedQuestions=${enrichedDigitalAnswers.length}, chars=${finalDigitizedText.length})`
    );

    if (!skipAutoEvalQueue) {
      // Queue AI evaluation pipeline for the recognized answers
      evaluationPipelineService.queueEvaluation(sheetId, userId || studentId).catch(async (evalErr) => {
        if (evalErr.message === "ANSWER_KEY_NOT_FOUND") {
          logger.warn(
            `[Pipeline][Evaluation] AnswerSheet ${sheetId}: AI evaluation deferred — no approved answer key for this exam yet. Marking AWAITING_ANSWER_KEY.`
          );
          await AnswerSheet.findByIdAndUpdate(sheetId, {
            evaluationStatus: "AWAITING_ANSWER_KEY",
            evaluationCurrentStep: "Waiting for an approved answer key",
            evaluationError: null,
            submissionStatus: "OCR Completed",
            uploadStatus: "Awaiting Answer Key",
          }).catch(() => {});
        } else if (evalErr.message !== "EVALUATION_ALREADY_RUNNING") {
          logger.error(`[Pipeline][Evaluation] Automatic AI evaluation queueing failed for sheet ${sheetId}: ${evalErr.message}`);
          await AnswerSheet.findByIdAndUpdate(sheetId, {
            evaluationStatus: "EVALUATION_FAILED",
            evaluationCurrentStep: "Evaluation queueing failed",
            evaluationError: evalErr.message,
            uploadStatus: "Evaluation Failed",
            submissionStatus: "Evaluation Failed",
          }).catch(() => {});
        }
      });
    }
  } catch (error) {
    logger.error(`[Pipeline][Failure] Background OCR pipeline failed for AnswerSheet ${sheetId}: ${error.message}`);
    try {
      const existing = await AnswerSheet.findById(sheetId);
      const preservedPages =
        existing && Array.isArray(existing.pages) && existing.pages.length > 0
          ? existing.pages
          : existing?.uploadedFileUrl
          ? [
              {
                pageNumber: 1,
                originalFileReference: existing.uploadedFileUrl,
                processedFileReference: existing.uploadedFileUrl,
                processingStatus: "FAILED",
                provider: existing.ocrProvider || process.env.HWR_PROVIDER || "textract",
              },
            ]
          : [];
      await AnswerSheet.findByIdAndUpdate(sheetId, {
        processingStatus: "failed",
        ocrStatus: "failed",
        segmentationStatus: "failed",
        uploadStatus: "Failed",
        submissionStatus: "OCR Failed",
        pages: preservedPages,
        errorMessage: error.message,
      });
      await appendProcessingLog(sheetId, {
        stage: "ocr",
        status: "failed",
        message: error.message,
      });
      emitSubmissionUpdate({
        type: "ocr_failed",
        answerSheetId: String(sheetId),
        studentId: String(existing?.student || studentId || ""),
        examId: String(existing?.exam || examId || ""),
        canonicalStatus: CANONICAL_STATUSES.OCR_FAILED,
        processingStatus: "failed",
        ocrStatus: "failed",
        errorMessage: error.message,
      });
    } catch (dbErr) {
      logger.error(`[Pipeline][Failure] Failed to save error status for AnswerSheet ${sheetId}: ${dbErr.message}`);
    }
  }
};

export const startExam = async (examId, userId) => {
  // Validate student exists
  const student = await User.findOne({ _id: userId, isDeleted: false, role: ROLES.STUDENT });
  if (!student) {
    throw new ApiError(
      STATUS_CODES.NOT_FOUND,
      "Student reference not found, is inactive, or role is invalid"
    );
  }

  // Validate exam exists
  const exam = await Exam.findOne({ _id: examId, isDeleted: false });
  if (!exam) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam reference not found or is inactive");
  }

  // Verify exam is published
  if (!exam.isPublished) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "Exam is not published yet");
  }

  // Verify exam timing (if startTime/endTime are defined)
  const now = new Date();
  if (exam.startTime && now < exam.startTime) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Exam has not started yet");
  }
  if (exam.endTime && now > exam.endTime && !exam.allowLateSubmission) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Exam submission time has expired");
  }

  // Check if an AnswerSheet for this student and exam already exists
  let answerSheet = await AnswerSheet.findOne({
    student: userId,
    exam: examId,
    isDeleted: false,
  });

  if (answerSheet) {
    // If it exists but is already submitted/completed/evaluated/published, student cannot restart/resume/edit
    if (
      ["Submitted", "Pending AI Evaluation", "Faculty Review", "Published", "Completed"].includes(
        answerSheet.submissionStatus
      )
    ) {
      throw new ApiError(STATUS_CODES.BAD_REQUEST, "Exam has already been submitted");
    }

    // Student resumes existing session
    answerSheet.submissionStatus = "Started";
    await answerSheet.save();
    logger.info(`Student ${userId} resumed exam ${examId}`);
    return answerSheet;
  }

  // Create empty answers array based on the exam questions
  const answers = exam.questions.map((q) => ({
    questionId: q._id,
    handwrittenData: "",
    recognizedText: "",
    hwrStatus: "Pending",
    submissionTime: new Date(),
  }));

  answerSheet = await AnswerSheet.create({
    student: userId,
    subject: exam.subject,
    exam: examId,
    facultyId: exam.createdBy,
    submissionStatus: "Started",
    answers,
    totalQuestions: exam.questions.length,
    createdBy: userId,
    updatedBy: userId,
  });

  // Deduplicate in case of parallel creation race
  const allDrafts = await AnswerSheet.find({
    student: userId,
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
    answerSheet = primary;
  }

  // Track event audit log
  logger.info(`Student ${userId} started exam ${examId}`);

  // Create notification for student
  await Notification.create({
    user: userId,
    title: "Exam Started",
    message: `You have successfully started the exam "${exam.title}". All the best!`,
    type: "Exam Started",
    createdBy: userId,
    updatedBy: userId,
  });

  return answerSheet;
};

export const autoSaveAnswer = async (examId, answerData, userId) => {
  const answerSheet = await AnswerSheet.findOne({
    student: userId,
    exam: examId,
    isDeleted: false,
  });

  if (!answerSheet) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Exam session not found");
  }

  if (
    ["Submitted", "Pending AI Evaluation", "Faculty Review", "Published", "Completed"].includes(
      answerSheet.submissionStatus
    )
  ) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Cannot modify answers after final submission");
  }

  const { questionId, handwrittenData, recognizedText, deviceInfo } = answerData;

  const answerIndex = answerSheet.answers.findIndex(
    (ans) => ans.questionId.toString() === questionId
  );

  if (answerIndex > -1) {
    if (handwrittenData !== undefined) {
      answerSheet.answers[answerIndex].handwrittenData = handwrittenData;
    }
    if (recognizedText !== undefined) {
      answerSheet.answers[answerIndex].recognizedText = recognizedText;
    }
    answerSheet.answers[answerIndex].submissionTime = new Date();
    answerSheet.answers[answerIndex].hwrStatus = "Pending";
  } else {
    answerSheet.answers.push({
      questionId,
      handwrittenData: handwrittenData || "",
      recognizedText: recognizedText || "",
      hwrStatus: "Pending",
      submissionTime: new Date(),
    });
  }

  answerSheet.submissionStatus = "Auto Saving";
  answerSheet.lastSavedAt = new Date();
  if (deviceInfo) {
    answerSheet.deviceInfo = deviceInfo;
  }
  answerSheet.updatedBy = userId;

  await answerSheet.save();
  return answerSheet;
};

export const submitExam = async (examId, userId) => {
  const answerSheet = await AnswerSheet.findOne({
    student: userId,
    exam: examId,
    isDeleted: false,
  }).populate("exam", "title createdBy");

  if (!answerSheet) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Answer session not found");
  }

  if (
    ["Submitted", "Pending AI Evaluation", "Faculty Review", "Published", "Completed"].includes(
      answerSheet.submissionStatus
    )
  ) {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "Exam has already been submitted");
  }

  answerSheet.submissionStatus = "Submitted";
  answerSheet.isFinalSubmission = true;
  answerSheet.processingStatus = "processing";
  answerSheet.ocrStatus = "processing";
  answerSheet.uploadStatus = "HWR Processing";
  answerSheet.submittedAt = new Date();
  if (!answerSheet.facultyId && answerSheet.exam && answerSheet.exam.createdBy) {
    answerSheet.facultyId = answerSheet.exam.createdBy;
  }
  answerSheet.updatedBy = userId;

  await answerSheet.save();

  logger.info(`Student ${userId} submitted exam ${examId}`);

  // Trigger background HWR and AI evaluation pipeline for digital exam submission
  processDigitalExamHWRBackground(answerSheet._id, userId, userId).catch((err) => {
    logger.error(
      `Unhandled rejection in background digital HWR processing for sheet ${answerSheet._id}: ${err.message}`
    );
  });

  // Create notifications
  // 1. Notify Student
  await Notification.create({
    user: userId,
    title: "Exam Submitted",
    message: `Your exam "${answerSheet.exam.title}" was submitted successfully.`,
    type: "Exam Submitted",
    createdBy: userId,
    updatedBy: userId,
  });

  // 2. Notify Faculty Creator
  if (answerSheet.exam.createdBy) {
    await Notification.create({
      user: answerSheet.exam.createdBy,
      title: "New Exam Submission",
      message: `A student has submitted answers for "${answerSheet.exam.title}". Review is pending.`,
      type: "Faculty Review Pending",
      createdBy: userId,
      updatedBy: userId,
    });
  }

  return answerSheet;
};

export const getSubmissionStatus = async (examId, userId) => {
  const answerSheet = await AnswerSheet.findOne({
    student: userId,
    exam: examId,
    isDeleted: false,
  })
    .populate("student", "name email rollNo department semester")
    .populate("subject", "name code semester")
    .populate("exam", "title examType totalMarks duration startTime endTime isPublished");

  if (!answerSheet) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Answer sheet not found for this student and exam");
  }

  return {
    submissionStatus: answerSheet.submissionStatus,
    submittedAt: answerSheet.submittedAt,
    totalQuestions: answerSheet.totalQuestions,
    answersCount: answerSheet.answers.length,
  };
};

export const getReviewStatus = async (examId, userId) => {
  const answerSheet = await AnswerSheet.findOne({
    student: userId,
    exam: examId,
    isDeleted: false,
  });

  if (!answerSheet) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "No exam session found");
  }

  const reviewQuestions = answerSheet.answers.map((ans) => {
    const hasData = !!(ans.handwrittenData || ans.recognizedText);
    return {
      questionId: ans.questionId,
      status: hasData ? "Answered" : "Not Answered",
      lastSavedAt: ans.submissionTime,
    };
  });

  return {
    submissionStatus: answerSheet.submissionStatus,
    lastSavedAt: answerSheet.lastSavedAt,
    reviewQuestions,
  };
};

export const updateAnswerOcrCorrection = async (sheetId, payload, userId) => {
  const { questionId, questionNumber, pageNumber, correctedText, reEvaluate = true } = payload || {};
  if (typeof correctedText !== "string") {
    throw new ApiError(STATUS_CODES.BAD_REQUEST, "correctedText string is required");
  }

  const answerSheet = await AnswerSheet.findOne({ _id: sheetId, isDeleted: false });
  if (!answerSheet) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Answer sheet not found");
  }

  const exam = await Exam.findById(answerSheet.exam);
  const examQuestions = exam?.questions || [];

  const cleanQNum = questionNumber !== undefined && questionNumber !== null
    ? String(questionNumber).replace(/^Q/i, "").trim()
    : null;

  let targetAnswerIndex = -1;
  if (Array.isArray(answerSheet.answers) && answerSheet.answers.length > 0) {
    targetAnswerIndex = answerSheet.answers.findIndex((ans, idx) => {
      if (questionId && ans.questionId && ans.questionId.toString() === String(questionId)) {
        return true;
      }
      if (cleanQNum) {
        const matchedExamQ = examQuestions.find(
          (eq) => eq._id && ans.questionId && eq._id.toString() === ans.questionId.toString()
        );
        const ansQNum = matchedExamQ ? String(matchedExamQ.questionNumber) : String(idx + 1);
        if (ansQNum === cleanQNum) return true;
      }
      if (pageNumber && (ans.pageNumber === Number(pageNumber) || idx + 1 === Number(pageNumber))) {
        return true;
      }
      return false;
    });
  }

  const trimmedCorrection = correctedText.trim();
  const now = new Date();

  if (targetAnswerIndex > -1) {
    const ans = answerSheet.answers[targetAnswerIndex];
    // Preserve originalOcrText untouched!
    if (!ans.originalOcrText && ans.recognizedText) {
      ans.originalOcrText = ans.recognizedText;
    }
    ans.verifiedText = trimmedCorrection;
    ans.recognizedText = trimmedCorrection;
    ans.ocrReviewStatus = "FACULTY_CORRECTED";
    ans.ocrCorrectedBy = userId;
    ans.ocrCorrectedAt = now;
    ans.needsReview = false;
  }

  if (Array.isArray(answerSheet.digital_answers) && answerSheet.digital_answers.length > 0) {
    answerSheet.digital_answers = answerSheet.digital_answers.map((da, idx) => {
      const daQNum = String(da.question_number || idx + 1).replace(/^Q/i, "").trim();
      const matchesQ =
        (questionId && da.question_id && String(da.question_id) === String(questionId)) ||
        (cleanQNum && daQNum === cleanQNum) ||
        (targetAnswerIndex > -1 && idx === targetAnswerIndex);
      if (matchesQ) {
        return {
          ...da,
          original_ocr_text: da.original_ocr_text || da.recognizedText || da.text || "",
          verified_text: trimmedCorrection,
          text: trimmedCorrection,
          answer_text: trimmedCorrection,
          recognizedText: trimmedCorrection,
          review_status: "FACULTY_CORRECTED",
          manual_correction_status: "FACULTY_CORRECTED",
        };
      }
      return da;
    });
    answerSheet.markModified("digital_answers");
  }

  // Update extractedText summary from answers / digital_answers
  if (Array.isArray(answerSheet.digital_answers) && answerSheet.digital_answers.length > 0) {
    answerSheet.extractedText = answerSheet.digital_answers
      .map((da, idx) => `Q${String(da.question_number || idx + 1).replace(/^Q/i, "")}: ${da.verified_text || da.text || ""}`)
      .join("\n\n");
  } else if (Array.isArray(answerSheet.answers) && answerSheet.answers.length > 0) {
    answerSheet.extractedText = answerSheet.answers
      .map((a, idx) => `Q${idx + 1}: ${a.verifiedText || a.recognizedText || ""}`)
      .join("\n\n");
  }

  answerSheet.updatedBy = userId;
  await answerSheet.save();

  // Trigger AI re-evaluation with the faculty-verified answer text
  if (reEvaluate) {
    const qNumToReEval = cleanQNum ? Number(cleanQNum) : null;
    evaluationPipelineService
      .queueEvaluation(sheetId, userId, qNumToReEval ? { scope: "QUESTION", questionNumber: qNumToReEval } : {})
      .catch((err) => {
        logger.warn(`Auto re-evaluation after faculty OCR correction skipped/deferred: ${err.message}`);
      });
  }

  return await getAnswerSheetById(sheetId, userId, ROLES.FACULTY);
};

export default {
  createAnswerSheet,
  getAnswerSheetById,
  getDigitalAnswers,
  getAnswerSheetPageFile,
  getAllAnswerSheets,
  updateAnswerSheet,
  deleteAnswerSheet,
  startExam,
  autoSaveAnswer,
  submitExam,
  getSubmissionStatus,
  getReviewStatus,
  getExamAnswerSheets,
  uploadAnswerSheets,
  retryAnswerSheet,
  updateAnswerOcrCorrection,
};

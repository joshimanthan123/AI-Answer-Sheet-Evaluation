import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import logger from "../utils/logger.js";
import ApiError from "../utils/ApiError.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import { MESSAGES } from "../constants/messages.js";
import {
  extractTextFromFile,
  recognizeStrokesViaCli,
  resolveLocalFilePath,
  resolveSheetPageFileFromObj,
} from "../services/answerSheet.service.js";

const mockSubjectsList = [
  {
    _id: "665f1a2b3c4d5e6f7a8b9d01",
    id: "665f1a2b3c4d5e6f7a8b9d01",
    name: "Data Structures and Algorithms",
    code: "CS-101",
    credits: 4,
    semester: 5,
    department: "CSE",
    academicYear: "2026-27",
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9d02",
    id: "665f1a2b3c4d5e6f7a8b9d02",
    name: "Advanced Machine Learning",
    code: "CS-402-AI",
    credits: 4,
    semester: 5,
    department: "CSE",
    academicYear: "2026-27",
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9d03",
    id: "665f1a2b3c4d5e6f7a8b9d03",
    name: "Operating Systems",
    code: "CS-301",
    credits: 4,
    semester: 5,
    department: "CE",
    academicYear: "2026-27",
  },
];

const mockExamsList = [
  {
    _id: "665f1a2b3c4d5e6f7a8b9e01",
    id: "665f1a2b3c4d5e6f7a8b9e01",
    title: "Mid-Term Examination — Data Structures",
    examCode: "EX-CS101-MID",
    subject: mockSubjectsList[0],
    subjectName: "Data Structures and Algorithms",
    subjectCode: "CS-101",
    department: "CSE",
    semester: "5",
    examType: "Mid-Term",
    examDate: new Date().toISOString(),
    startTime: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
    endTime: new Date(Date.now() + 90 * 60 * 1000).toISOString(),
    duration: 120,
    totalMarks: 30,
    passingMarks: 12,
    examStatus: "Active",
    status: "active",
    answerKeyStatus: "locked",
    isPublished: true,
    questions: [
      {
        _id: "665f1a2b3c4d5e6f7a8b9f01",
        id: "665f1a2b3c4d5e6f7a8b9f01",
        questionNumber: 1,
        questionText: "Define Time Complexity and give an example of O(n log n) runtime complexity.",
        maximumMarks: 10,
        questionType: "Descriptive",
        difficulty: "Easy",
        bloomsLevel: "Understand",
        modelAnswer: "Time complexity measures how runtime grows with input size. Merge Sort and Heap Sort operate in O(n log n) time complexity.",
        keywords: ["Time Complexity", "Merge Sort", "O(n log n)", "divide and conquer"],
      },
      {
        _id: "665f1a2b3c4d5e6f7a8b9f02",
        id: "665f1a2b3c4d5e6f7a8b9f02",
        questionNumber: 2,
        questionText: "Explain the structural differences between a Stack and a Queue.",
        maximumMarks: 10,
        questionType: "Descriptive",
        difficulty: "Easy",
        bloomsLevel: "Understand",
        modelAnswer: "A Stack follows LIFO (Last-In-First-Out) where push and pop occur at the top. A Queue follows FIFO (First-In-First-Out) where enqueue is at rear and dequeue is at front.",
        keywords: ["LIFO", "FIFO", "Stack", "Queue", "push", "pop"],
      },
      {
        _id: "665f1a2b3c4d5e6f7a8b9f03",
        id: "665f1a2b3c4d5e6f7a8b9f03",
        questionNumber: 3,
        questionText: "Write pseudocode for Binary Search on a sorted array.",
        maximumMarks: 10,
        questionType: "Descriptive",
        difficulty: "Medium",
        bloomsLevel: "Apply",
        modelAnswer: "Set low = 0, high = n - 1. While low <= high, mid = floor((low + high) / 2). Compare target with arr[mid] and narrow half range.",
        keywords: ["Binary Search", "sorted", "mid", "low", "high", "O(log n)"],
      },
    ],
  },
];

const mockAnswerSheetsList = [
  {
    _id: "665f1a2b3c4d5e6f7a8b9b01",
    id: "665f1a2b3c4d5e6f7a8b9b01",
    submissionId: "665f1a2b3c4d5e6f7a8b9b01",
    student: "665f1a2b3c4d5e6f7a8b9c01",
    studentId: "665f1a2b3c4d5e6f7a8b9c01",
    exam: mockExamsList[0],
    examId: mockExamsList[0]._id,
    examTitle: mockExamsList[0].title,
    examName: mockExamsList[0].title,
    subject: mockSubjectsList[0],
    subjectCode: mockSubjectsList[0].code,
    uploadedFileName: "Alex_Johnson_DSA_Midterm.pdf",
    original_filename: "Alex_Johnson_DSA_Midterm.pdf",
    uploadedFileUrl: "",
    documentReference: "",
    fileSize: 245760,
    submissionType: "UPLOAD",
    ocrProvider: "textract",
    uploadStatus: "Published",
    processingStatus: "COMPLETED",
    ocrStatus: "COMPLETED",
    evaluationStatus: "Published",
    submissionStatus: "Published",
    obtainedMarks: 26,
    totalMarks: 30,
    grade: "A",
    resultPublication: {
      status: "RESULT_PUBLISHED",
      isPublished: true,
      publishedAt: new Date().toISOString(),
    },
    originalOcrText:
      "Q1: Time complexity measures how runtime grows with input size. Merge Sort operates in O(n log n) time.\n\nQ2: Stack is LIFO (push/pop at top), whereas Queue is FIFO (enqueue at rear, dequeue at front).\n\nQ3: Binary search divides a sorted array in half each step by comparing target with arr[mid].",
    digitizedText:
      "Q1: Time complexity measures how runtime grows with input size. Merge Sort operates in O(n log n) time.\n\nQ2: Stack is LIFO (push/pop at top), whereas Queue is FIFO (enqueue at rear, dequeue at front).\n\nQ3: Binary search divides a sorted array in half each step by comparing target with arr[mid].",
    extractedText:
      "Q1: Time complexity measures how runtime grows with input size. Merge Sort operates in O(n log n) time.\n\nQ2: Stack is LIFO (push/pop at top), whereas Queue is FIFO (enqueue at rear, dequeue at front).\n\nQ3: Binary search divides a sorted array in half each step by comparing target with arr[mid].",
    answers: mockExamsList[0].questions.map((q, idx) => ({
      questionId: q._id,
      questionNumber: q.questionNumber,
      questionText: q.questionText,
      maximumMarks: q.maximumMarks,
      recognizedText: q.modelAnswer,
      originalOcrText: q.modelAnswer,
      verifiedText: q.modelAnswer,
      extractedText: q.modelAnswer,
      provider: "textract",
      confidence: 0.95,
      awardedMarks: idx === 2 ? 8 : 9,
    })),
    digital_answers: mockExamsList[0].questions.map((q, idx) => ({
      question_id: q._id,
      question_number: String(q.questionNumber),
      question_text: q.questionText,
      max_marks: q.maximumMarks,
      text: q.modelAnswer,
      answer_text: q.modelAnswer,
      recognizedText: q.modelAnswer,
      original_ocr_text: q.modelAnswer,
      provider: "textract",
      confidence: 0.95,
      marks: idx === 2 ? 8 : 9,
    })),
    questionWiseAnswers: mockExamsList[0].questions.map((q, idx) => ({
      question_id: q._id,
      question_number: String(q.questionNumber),
      question_text: q.questionText,
      max_marks: q.maximumMarks,
      text: q.modelAnswer,
      answer_text: q.modelAnswer,
      recognizedText: q.modelAnswer,
      original_ocr_text: q.modelAnswer,
      provider: "textract",
      confidence: 0.95,
      marks: idx === 2 ? 8 : 9,
    })),
    evaluationSummary: {
      evaluatedQuestions: 3,
      totalQuestions: 3,
      totalAwardedMarks: 26,
      totalMaximumMarks: 30,
      percentage: 86.7,
    },
    submittedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  },
];

// Active in-progress digital exam drafts per studentId_examId
const inProgressDigitalDrafts = new Map();

async function runFileOcrOnSheet(sheet, localFilePath, targetExam, requestedProvider = null) {
  const defaultProvider = (requestedProvider || process.env.HWR_PROVIDER || "textract").toLowerCase();
  logger.info(
    `[Pipeline][MockMode] Running OCR on sheet=${sheet._id}, file="${sheet.uploadedFileName}", localPath="${localFilePath}", provider="${defaultProvider}"`
  );

  // Preserve page 1 original image reference regardless of OCR outcome
  if ((!Array.isArray(sheet.pages) || sheet.pages.length === 0) && sheet.uploadedFileUrl) {
    sheet.pages = [
      {
        pageNumber: 1,
        originalFileReference: sheet.uploadedFileUrl,
        processedFileReference: sheet.uploadedFileUrl,
        processingStatus: "UPLOADED",
        provider: defaultProvider,
      },
    ];
  }

  let extracted = null;
  if (process.env.OCR_SERVICE_URL && localFilePath && fs.existsSync(localFilePath)) {
    try {
      const fileBytes = fs.readFileSync(localFilePath);
      const formData = new FormData();
      const blob = new Blob([fileBytes], { type: sheet.fileType || "image/jpeg" });
      formData.append("file", blob, sheet.uploadedFileName || path.basename(localFilePath));
      formData.append("exam_id", String(sheet.examId || targetExam?._id || ""));
      formData.append("sheet_id", String(sheet._id));

      const uploadResp = await fetch(`${process.env.OCR_SERVICE_URL}/api/v1/student/answer-sheets`, {
        method: "POST",
        headers: {
          "X-User-Id": String(sheet.studentId || sheet.student || "stud-1"),
          "X-User-Role": "student",
        },
        body: formData,
      });

      if (uploadResp.ok) {
        const upJson = await uploadResp.json();
        const fId = upJson?.data?.id;
        if (fId) {
          sheet.fastapiSheetId = fId;
          for (let i = 0; i < 45; i++) {
            await new Promise((r) => setTimeout(r, 1000));
            const pollResp = await fetch(
              `${process.env.OCR_SERVICE_URL}/api/v1/student/answer-sheets/${fId}`,
              {
                headers: {
                  "X-User-Id": String(sheet.studentId || sheet.student || "stud-1"),
                  "X-User-Role": "student",
                },
              }
            );
            if (!pollResp.ok) continue;
            const pollJson = await pollResp.json();
            const st = String(pollJson?.data?.processing_status || "").toUpperCase();
            if (st === "COMPLETED" || st === "PARTIAL") {
              const d = pollJson.data;
              extracted = {
                success: true,
                provider: d.provider || defaultProvider,
                text: (d.pages || []).map((p) => p.raw_text || "").join("\n\n"),
                original_ocr_text: (d.pages || []).map((p) => p.original_ocr_text || p.raw_text || "").join("\n\n"),
                pages: d.pages || [],
                answers: d.digital_answers || [],
              };
              break;
            } else if (st === "FAILED") {
              extracted = {
                success: false,
                error: pollJson?.data?.error_message || "FastAPI OCR service failed.",
              };
              break;
            }
          }
        }
      }
    } catch (fastApiErr) {
      logger.warn(
        `[Pipeline][MockMode] FastAPI OCR service call failed (${fastApiErr.message}); falling back to direct extract_file_text.py`
      );
    }
  }

  if (!extracted) {
    extracted = await extractTextFromFile(localFilePath);
  }

  if (!extracted || extracted.error || extracted.success === false) {
    const errMsg = extracted?.error || "OCR engine failed to extract text from document.";
    logger.error(`[Pipeline][MockMode] OCR failed for sheet=${sheet._id}: ${errMsg}`);
    sheet.processingStatus = "FAILED";
    sheet.ocrStatus = "FAILED";
    sheet.segmentationStatus = "FAILED";
    sheet.uploadStatus = "Failed";
    sheet.submissionStatus = "Failed";
    sheet.errorMessage = errMsg;
    sheet.error_message = errMsg;
    sheet.ocrProvider = defaultProvider;
    if (Array.isArray(sheet.pages) && sheet.pages.length > 0) {
      sheet.pages = sheet.pages.map((pg) => ({ ...pg, processingStatus: "FAILED" }));
    }
    return sheet;
  }

  const resolvedProvider = (extracted.provider || defaultProvider || "textract").toLowerCase();
  const fullText = (extracted.text || extracted.full_text || "").trim();
  const originalOcr = (extracted.original_ocr_text || fullText).trim();
  const extractedQuestions = Array.isArray(extracted.questions) && extracted.questions.length > 0
    ? extracted.questions
    : Array.isArray(extracted.answers) && extracted.answers.length > 0
    ? extracted.answers
    : [];

  const pages = Array.isArray(extracted.pages_meta) && extracted.pages_meta.length > 0
    ? extracted.pages_meta.map((pg, idx) => ({
        pageNumber: pg.page_number || idx + 1,
        originalFileReference: pg.original_file_reference || sheet.uploadedFileUrl || "",
        processedFileReference: pg.processed_file_reference || pg.preprocessed_image_ref || sheet.uploadedFileUrl || "",
        rawText: pg.raw_text || pg.extracted_text || fullText,
        originalOcrText: pg.original_ocr_text || pg.raw_text || fullText,
        suggestedCorrectedText: pg.suggested_corrected_text || pg.extracted_text || fullText,
        extractedText: pg.suggested_corrected_text || pg.extracted_text || pg.raw_text || fullText,
        provider: pg.provider || resolvedProvider,
        confidence: pg.confidence ?? extracted.confidence ?? 0.94,
        wordConfidence: pg.word_confidence || extracted.word_confidence || [],
        boundingBoxes: pg.bounding_boxes || extracted.bounding_boxes || [],
        textLayerType: pg.text_layer_type || extracted.pdf_type || "SCANNED_HANDWRITTEN",
        preprocessingVariant: pg.preprocessing_variant || "standard",
        reviewStatus: pg.review_status || "PENDING_REVIEW",
        manualCorrectionStatus: pg.manual_correction_status || "UNMODIFIED",
        processingStatus: "PROCESSED",
      }))
    : Array.isArray(extracted.pages) && extracted.pages.length > 0
    ? extracted.pages.map((pg, idx) => {
        const pgObj = typeof pg === "string" ? { raw_text: pg } : (pg || {});
        return {
          pageNumber: pgObj.page_number || idx + 1,
          originalFileReference: sheet.uploadedFileUrl || "",
          processedFileReference: sheet.uploadedFileUrl || "",
          rawText: pgObj.raw_text || pgObj.extracted_text || fullText,
          originalOcrText: pgObj.original_ocr_text || pgObj.raw_text || fullText,
          suggestedCorrectedText: pgObj.suggested_corrected_text || pgObj.extracted_text || fullText,
          extractedText: pgObj.extracted_text || pgObj.raw_text || fullText,
          provider: pgObj.provider || resolvedProvider,
          confidence: pgObj.confidence ?? extracted.confidence ?? 0.94,
          wordConfidence: pgObj.word_confidence || extracted.word_confidence || [],
          boundingBoxes: pgObj.bounding_boxes || extracted.bounding_boxes || [],
          textLayerType: pgObj.text_layer_type || extracted.pdf_type || "SCANNED_HANDWRITTEN",
          manualCorrectionStatus: "UNMODIFIED",
          processingStatus: "PROCESSED",
        };
      })
    : [
        {
          pageNumber: 1,
          originalFileReference: sheet.uploadedFileUrl || "",
          processedFileReference: sheet.uploadedFileUrl || "",
          rawText: originalOcr,
          originalOcrText: originalOcr,
          suggestedCorrectedText: fullText,
          extractedText: fullText,
          provider: resolvedProvider,
          confidence: extracted.confidence ?? 0.94,
          wordConfidence: extracted.word_confidence || [],
          boundingBoxes: extracted.bounding_boxes || [],
          manualCorrectionStatus: "UNMODIFIED",
          processingStatus: "PROCESSED",
        },
      ];

  const examQuestions = targetExam?.questions || mockExamsList[0].questions;
  let digitalAnswers = [];
  let answers = [];

  if (extractedQuestions.length > 0) {
    digitalAnswers = extractedQuestions.map((eq, idx) => {
      const qNum = Number(eq.question_number) || idx + 1;
      const matchedExamQ = examQuestions.find((q) => Number(q.questionNumber) === qNum) || examQuestions[idx];
      const qText = eq.text || eq.answer_text || "";
      const qOrig = eq.original_ocr_text || qText;
      const qSugg = eq.suggested_corrected_text || qText;
      const qConf = eq.confidence ?? extracted.confidence ?? 0.94;
      return {
        question_id: matchedExamQ?._id || `q_${qNum}`,
        question_number: String(qNum),
        question_text: matchedExamQ?.questionText || eq.question_text || `Question ${qNum}`,
        max_marks: matchedExamQ?.maximumMarks || eq.max_marks || 10,
        text: qSugg,
        answer_text: qSugg,
        recognizedText: qSugg,
        original_ocr_text: qOrig,
        suggested_corrected_text: qSugg,
        verified_text: "",
        provider: eq.provider || resolvedProvider,
        confidence: qConf,
        word_confidence: eq.word_confidence || extracted.word_confidence || [],
        bounding_boxes: eq.bounding_boxes || extracted.bounding_boxes || [],
        source_image_reference: sheet.uploadedFileUrl || "",
        generated_ocr_image_reference: pages[Math.max(0, (eq.page_number || 1) - 1)]?.processedFileReference || sheet.uploadedFileUrl || "",
        review_status: eq.review_status || (qConf >= 0.85 ? "AUTO_VERIFIED" : "PENDING_REVIEW"),
        manual_correction_status: eq.manual_correction_status || "UNMODIFIED",
        page_number: eq.page_number || 1,
      };
    });
  } else {
    digitalAnswers = [
      {
        question_id: examQuestions[0]?._id || "q_1",
        question_number: "1",
        question_text: examQuestions[0]?.questionText || "Question 1",
        max_marks: examQuestions[0]?.maximumMarks || 10,
        text: fullText,
        answer_text: fullText,
        recognizedText: fullText,
        original_ocr_text: originalOcr,
        suggested_corrected_text: fullText,
        verified_text: "",
        provider: resolvedProvider,
        confidence: extracted.confidence ?? 0.94,
        word_confidence: extracted.word_confidence || [],
        bounding_boxes: extracted.bounding_boxes || [],
        source_image_reference: sheet.uploadedFileUrl || "",
        generated_ocr_image_reference: sheet.uploadedFileUrl || "",
        review_status: "PENDING_REVIEW",
        manual_correction_status: "UNMODIFIED",
        page_number: 1,
      },
    ];
  }

  answers = digitalAnswers.map((da) => ({
    questionId: da.question_id,
    questionNumber: Number(da.question_number) || 1,
    questionText: da.question_text,
    maximumMarks: da.max_marks,
    recognizedText: da.text,
    originalOcrText: da.original_ocr_text,
    suggestedCorrectedText: da.suggested_corrected_text,
    verifiedText: da.verified_text || "",
    extractedText: da.text,
    wordConfidence: da.word_confidence || [],
    boundingBoxes: da.bounding_boxes || [],
    provider: da.provider,
    confidence: da.confidence,
    ocrReviewStatus: da.review_status || "PENDING_REVIEW",
  }));

  sheet.ocrProvider = resolvedProvider;
  sheet.originalOcrText = originalOcr;
  sheet.digitizedText = fullText;
  sheet.extractedText = fullText;
  sheet.pages = pages;
  sheet.digital_answers = digitalAnswers;
  sheet.questionWiseAnswers = digitalAnswers;
  sheet.answers = answers;
  sheet.totalQuestions = digitalAnswers.length;
  sheet.processingStatus = "COMPLETED";
  sheet.ocrStatus = "COMPLETED";
  sheet.segmentationStatus = "COMPLETED";
  sheet.uploadStatus = "Evaluated";
  sheet.evaluationStatus = "AI Evaluated";
  sheet.submissionStatus = "Faculty Review";
  sheet.errorMessage = null;
  sheet.error_message = null;
  logger.info(
    `[Pipeline][MockMode] OCR completed for sheet=${sheet._id} (provider="${resolvedProvider}", pages=${pages.length}, answers=${digitalAnswers.length})`
  );
  return sheet;
}

async function buildMockFallbackData(req) {
  const rawUrl = req.originalUrl || `${req.baseUrl || ""}${req.path || ""}` || req.url || "";
  const p = rawUrl.split("?")[0];
  const method = (req.method || "GET").toUpperCase();

  if (p.includes("/student/answer-sheet/upload") || (p.endsWith("/answer-sheets") && method === "POST")) {
    const targetExam =
      mockExamsList.find((e) => e._id === req.body?.examId || e.id === req.body?.examId) ||
      mockExamsList[0];
    const newId = new mongoose.Types.ObjectId().toString();
    const fileName = req.file?.originalname || "Student_Answer_Sheet.pdf";
    const fileUrl = req.file?.filename
      ? `/uploads/${req.file.filename}`
      : req.file?.path
      ? `/uploads/${path.basename(req.file.path.replace(/\\/g, "/"))}`
      : "";
    const localFilePath = resolveLocalFilePath(req.file?.path || fileUrl);
    const defaultProvider = (req.body?.ocrProvider || process.env.HWR_PROVIDER || "textract").toLowerCase();
    const studentId = String(req.user?._id || req.user?.id || "665f1a2b3c4d5e6f7a8b9c01");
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

    const newSheet = {
      _id: newId,
      id: newId,
      submissionId: newId,
      student: studentId,
      studentId: studentId,
      exam: targetExam,
      examId: targetExam._id,
      examTitle: targetExam.title,
      examName: targetExam.title,
      subject: targetExam.subject,
      subjectCode: targetExam.subjectCode || "CS-101",
      uploadedFileName: fileName,
      original_filename: fileName,
      uploadedFileUrl: fileUrl,
      documentReference: fileUrl,
      originalImageReference: fileUrl,
      localFilePath: localFilePath,
      fileType: req.file?.mimetype || "image/jpeg",
      fileSize: req.file?.size || 0,
      submissionType: "UPLOAD",
      ocrProvider: defaultProvider,
      uploadStatus: "HWR Processing",
      processingStatus: "PROCESSING",
      ocrStatus: "PROCESSING",
      evaluationStatus: "Pending",
      submissionStatus: "Pending AI Evaluation",
      resultPublication: {
        status: "NOT_PUBLISHED",
        isPublished: false,
      },
      originalOcrText: "",
      digitizedText: "",
      extractedText: "",
      pages: initialPages,
      answers: [],
      digital_answers: [],
      questionWiseAnswers: [],
      submittedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };

    mockAnswerSheetsList.unshift(newSheet);

    const simulateAsyncProcessing =
      req.query?.simulateProcessing === "true" ||
      req.body?.simulateProcessing === "true" ||
      req.body?.simulateProcessing === true;

    if (localFilePath && fs.existsSync(localFilePath)) {
      if (simulateAsyncProcessing) {
        setTimeout(() => {
          runFileOcrOnSheet(newSheet, localFilePath, targetExam, defaultProvider).catch((err) =>
            logger.error(`Deferred OCR failed for ${newId}: ${err.message}`)
          );
        }, 1800);
      } else {
        await runFileOcrOnSheet(newSheet, localFilePath, targetExam, defaultProvider);
      }
    } else if (req.file?.buffer && req.file.buffer.length > 0) {
      const uploadsDir = path.join(process.cwd(), "uploads");
      if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
      const tempFile = path.join(uploadsDir, `upload_${newId}_${path.basename(fileName)}`);
      fs.writeFileSync(tempFile, req.file.buffer);
      const portableUrl = `/uploads/${path.basename(tempFile)}`;
      newSheet.localFilePath = tempFile;
      newSheet.uploadedFileUrl = portableUrl;
      newSheet.documentReference = portableUrl;
      newSheet.originalImageReference = portableUrl;
      newSheet.pages = [
        {
          pageNumber: 1,
          originalFileReference: portableUrl,
          processedFileReference: portableUrl,
          processingStatus: "UPLOADED",
          provider: defaultProvider,
        },
      ];
      await runFileOcrOnSheet(newSheet, tempFile, targetExam, defaultProvider);
    } else {
      newSheet.processingStatus = "FAILED";
      newSheet.ocrStatus = "FAILED";
      newSheet.segmentationStatus = "FAILED";
      newSheet.uploadStatus = "Failed";
      newSheet.submissionStatus = "Failed";
      newSheet.errorMessage = "Uploaded document file was empty or not found on disk.";
      newSheet.error_message = newSheet.errorMessage;
    }

    return newSheet;
  }

  if (p.includes("/answer-sheets")) {
    if (p.endsWith("/retry")) {
      const parts = p.split("/");
      const sheetId = parts[parts.length - 2];
      const target = mockAnswerSheetsList.find((s) => s._id === sheetId || s.id === sheetId);
      if (!target) {
        return {};
      }
      const targetExam =
        mockExamsList.find((e) => e._id === target.examId || e.id === target.examId) ||
        mockExamsList[0];
      const localPath = target.localFilePath || resolveLocalFilePath(target.uploadedFileUrl);
      if (target.submissionType === "DIGITAL" || target.submissionType === "digital_handwriting") {
        // Re-run real stroke OCR on digital answers (preserving strokes & images, failing honestly if OCR fails)
        const defaultProvider = (target.ocrProvider || process.env.HWR_PROVIDER || "textract").toLowerCase();
        const rawTextParts = [];
        const rawOrigParts = [];
        let anyFailed = false;
        let lastErr = null;
        let anySucceeded = false;

        for (const ans of target.answers || []) {
          let parsed = null;
          try {
            parsed = typeof ans.handwrittenData === "string" ? JSON.parse(ans.handwrittenData) : ans.handwrittenData;
          } catch (e) {}
          const pagesArr = Array.isArray(parsed?.pages) ? parsed.pages : null;
          const strokes = Array.isArray(parsed?.strokes)
            ? parsed.strokes
            : pagesArr
            ? pagesArr.flatMap((pg) => (Array.isArray(pg.strokes) ? pg.strokes : []))
            : [];
          if (strokes.length > 0 || parsed?.imageDataUrl || pagesArr?.some((pg) => pg.imageDataUrl)) {
            const cliRes = await recognizeStrokesViaCli({
              strokes,
              pages: pagesArr || undefined,
              imageDataUrl: parsed?.imageDataUrl || ans.sourceImageReference || undefined,
              canvasWidth: parsed?.canvasWidth || 800,
              canvasHeight: parsed?.canvasHeight || 600,
              page_num: ans.questionNumber || 1,
              question_id: String(ans.questionId),
              provider: defaultProvider,
            });
            if (cliRes?.success && cliRes?.data) {
              ans.recognizedText = (cliRes.data.text || "").trim();
              ans.originalOcrText = (cliRes.data.original_ocr_text || ans.recognizedText).trim();
              ans.suggestedCorrectedText = (cliRes.data.suggested_corrected_text || ans.recognizedText).trim();
              ans.wordConfidence = cliRes.data.word_confidence || [];
              ans.boundingBoxes = cliRes.data.bounding_boxes || [];
              ans.confidence = cliRes.data.confidence ?? 0.9;
              ans.provider = cliRes.data.provider || defaultProvider;
              ans.hwrStatus = "Completed";
              anySucceeded = true;
            } else {
              anyFailed = true;
              lastErr = cliRes?.error || "OCR recognition failed during retry.";
              ans.hwrStatus = "Failed";
            }
          }
          if (ans.recognizedText) {
            rawTextParts.push(`Q${ans.questionNumber || 1}: ${ans.recognizedText}`);
            rawOrigParts.push(`Q${ans.questionNumber || 1}: ${ans.originalOcrText || ans.recognizedText}`);
          }
        }
        if (anyFailed && !anySucceeded) {
          target.processingStatus = "FAILED";
          target.ocrStatus = "FAILED";
          target.uploadStatus = "Failed";
          target.submissionStatus = "Failed";
          target.errorMessage = lastErr;
          target.error_message = lastErr;
        } else {
          target.digitizedText = rawTextParts.join("\n\n");
          target.extractedText = target.digitizedText;
          target.originalOcrText = rawOrigParts.join("\n\n");
          target.processingStatus = "COMPLETED";
          target.ocrStatus = "COMPLETED";
          target.uploadStatus = "Evaluated";
          target.submissionStatus = "Pending AI Evaluation";
          target.errorMessage = null;
          target.error_message = null;
        }
      } else if (localPath && fs.existsSync(localPath)) {
        await runFileOcrOnSheet(target, localPath, targetExam, target.ocrProvider);
      }
      return target;
    }
    if (p.endsWith("/ocr-correction")) {
      const parts = p.split("/").filter(Boolean);
      const sheetId = parts[parts.length - 2];
      const target = mockAnswerSheetsList.find((s) => s._id === sheetId || s.id === sheetId);
      if (!target) return {};
      const { questionId, questionNumber, correctedText } = req.body || {};
      const trimmed = String(correctedText ?? "").trim();
      const cleanQNum = questionNumber !== undefined && questionNumber !== null ? String(questionNumber).replace(/^Q/i, "").trim() : null;

      if (Array.isArray(target.digital_answers)) {
        target.digital_answers = target.digital_answers.map((da, idx) => {
          const daNum = String(da.question_number || idx + 1).replace(/^Q/i, "").trim();
          const match = (questionId && String(da.question_id) === String(questionId)) || (cleanQNum && daNum === cleanQNum);
          if (match) {
            return {
              ...da,
              original_ocr_text: da.original_ocr_text || da.recognizedText || da.text || "",
              verified_text: trimmed,
              text: trimmed,
              answer_text: trimmed,
              recognizedText: trimmed,
              review_status: "FACULTY_CORRECTED",
              manual_correction_status: "FACULTY_CORRECTED",
            };
          }
          return da;
        });
        target.questionWiseAnswers = target.digital_answers;
      }
      if (Array.isArray(target.answers)) {
        target.answers = target.answers.map((ans, idx) => {
          const aNum = String(ans.questionNumber || idx + 1);
          const match = (questionId && String(ans.questionId) === String(questionId)) || (cleanQNum && aNum === cleanQNum);
          if (match) {
            return {
              ...ans,
              originalOcrText: ans.originalOcrText || ans.recognizedText || "",
              verifiedText: trimmed,
              recognizedText: trimmed,
              extractedText: trimmed,
              ocrReviewStatus: "FACULTY_CORRECTED",
            };
          }
          return ans;
        });
      }
      target.digitizedText = (target.digital_answers || [])
        .map((da, idx) => `Q${String(da.question_number || idx + 1).replace(/^Q/i, "")}: ${da.verified_text || da.text || ""}`)
        .join("\n\n");
      target.extractedText = target.digitizedText;
      return target;
    }
    if (p.endsWith("/digital")) {
      const parts = p.split("/").filter(Boolean);
      const sheetId = parts[parts.length - 2];
      const target = mockAnswerSheetsList.find((s) => s._id === sheetId || s.id === sheetId);
      return target?.digital_answers || [];
    }
    if (p.endsWith("/answer-sheets") || p.endsWith("/answer-sheets/")) {
      const userId = String(req.user?._id || req.user?.id || "");
      const role = req.user?.role || "student";
      const list = role === "student" && userId
        ? mockAnswerSheetsList.filter((s) => String(s.student) === userId && !s.isDraft)
        : mockAnswerSheetsList.filter((s) => !s.isDraft);
      return list;
    }
    const parts = p.split("/").filter(Boolean);
    const sheetId = parts[parts.length - 1];
    if (method === "DELETE") {
      const idx = mockAnswerSheetsList.findIndex((s) => s._id === sheetId || s.id === sheetId);
      if (idx !== -1) {
        mockAnswerSheetsList.splice(idx, 1);
      }
      return { deleted: true, id: sheetId };
    }
    return (
      mockAnswerSheetsList.find((s) => s._id === sheetId || s.id === sheetId) ||
      mockAnswerSheetsList[0]
    );
  }

  // Mock Mode support for faculty review & marks finalization endpoints
  if (p.includes("/evaluation/")) {
    const parts = p.split("/").filter(Boolean);
    if (p.endsWith("/review") && method === "PATCH") {
      const sheetId = parts[parts.length - 2];
      const target = mockAnswerSheetsList.find((s) => s._id === sheetId || s.id === sheetId);
      if (target) {
        const { questionId, action, finalMarks, comment } = req.body || {};
        const marksNum = Number(finalMarks ?? 0);
        if (Array.isArray(target.digital_answers)) {
          target.digital_answers = target.digital_answers.map((da) => {
            if (!questionId || String(da.question_id) === String(questionId) || String(da.question_number) === String(questionId)) {
              return {
                ...da,
                marks: marksNum,
                facultyEvaluation: {
                  finalMarks: marksNum,
                  comment: comment || "",
                  reviewStatus: action === "modify" ? "overridden" : "approved",
                  reviewedAt: new Date().toISOString(),
                },
              };
            }
            return da;
          });
          target.questionWiseAnswers = target.digital_answers;
        }
        if (Array.isArray(target.answers)) {
          target.answers = target.answers.map((ans) => {
            if (!questionId || String(ans.questionId) === String(questionId) || String(ans.questionNumber) === String(questionId)) {
              return {
                ...ans,
                awardedMarks: marksNum,
                facultyEvaluation: {
                  finalMarks: marksNum,
                  comment: comment || "",
                  reviewStatus: action === "modify" ? "overridden" : "approved",
                  reviewedAt: new Date().toISOString(),
                },
              };
            }
            return ans;
          });
        }
        const totalAwarded = (target.digital_answers || []).reduce((acc, da) => acc + Number(da.facultyEvaluation?.finalMarks ?? da.marks ?? 0), 0);
        const totalMax = (target.digital_answers || []).reduce((acc, da) => acc + Number(da.max_marks ?? 10), 0);
        target.obtainedMarks = totalAwarded;
        target.totalMarks = totalMax;
        target.evaluationSummary = {
          evaluatedQuestions: (target.digital_answers || []).filter((da) => da.facultyEvaluation).length,
          totalQuestions: (target.digital_answers || []).length,
          totalAwardedMarks: totalAwarded,
          totalMaximumMarks: totalMax,
          percentage: totalMax > 0 ? Math.round((totalAwarded / totalMax) * 1000) / 10 : 0,
        };
        return target;
      }
    }
    if (p.endsWith("/finalize") && method === "POST") {
      const sheetId = parts[parts.length - 2];
      const target = mockAnswerSheetsList.find((s) => s._id === sheetId || s.id === sheetId);
      if (target) {
        const totalAwarded = (target.digital_answers || []).reduce((acc, da) => acc + Number(da.facultyEvaluation?.finalMarks ?? da.marks ?? 0), 0);
        const totalMax = (target.digital_answers || []).reduce((acc, da) => acc + Number(da.max_marks ?? 10), 0);
        const pct = totalMax > 0 ? Math.round((totalAwarded / totalMax) * 1000) / 10 : 0;
        target.obtainedMarks = totalAwarded;
        target.totalMarks = totalMax;
        target.evaluationStatus = "finalized";
        target.submissionStatus = "Published";
        target.uploadStatus = "Published";
        target.finalizedAt = new Date().toISOString();
        target.finalizedBy = { name: req.user?.name || "Faculty Reviewer", email: req.user?.email || "faculty@university.edu" };
        target.finalEvaluation = {
          status: "finalized",
          totalAwardedMarks: totalAwarded,
          totalMaximumMarks: totalMax,
          percentage: pct,
          finalizedAt: target.finalizedAt,
        };
        target.resultPublication = {
          status: "RESULT_PUBLISHED",
          isPublished: true,
          publishedAt: target.finalizedAt,
        };
        return target;
      }
    }
  }

  if (p.includes("/student/dashboard")) {
    return {
      studentProfile: {
        id: req.user?._id || req.user?.id || "665f1a2b3c4d5e6f7a8b9c01",
        name: req.user?.name || "Alex Johnson",
        email: req.user?.email || "student@university.edu",
        rollNo: req.user?.rollNo || req.user?.studentId || "24-CSE-0042",
        department: req.user?.department || "CSE",
        semester: req.user?.semester || 5,
      },
      activeExams: 1,
      upcomingExams: 1,
      completedExams: 2,
      averageMarks: 85.0,
      activeExam: {
        id: mockExamsList[0]._id,
        title: mockExamsList[0].title,
        subject: mockExamsList[0].subject.name,
        subjectCode: mockExamsList[0].subject.code,
        startTime: mockExamsList[0].startTime,
        endTime: mockExamsList[0].endTime,
        duration: mockExamsList[0].duration,
        status: "active",
        submissionStatus: "not_started",
      },
      latestResult: {
        id: "665f1a2b3c4d5e6f7a8b9a01",
        examId: mockExamsList[0]._id,
        examTitle: mockExamsList[0].title,
        subjectCode: "CS-101",
        marksObtained: 26,
        totalMarks: 30,
        percentage: 86.7,
        grade: "A",
        publishedAt: new Date().toISOString(),
      },
      pipeline: {
        submissionId: "665f1a2b3c4d5e6f7a8b9b01",
        examId: mockExamsList[0]._id,
        status: "completed",
        currentStage: "Results Published",
        progress: 100,
      },
    };
  }

  if (p.includes("/faculty/dashboard")) {
    return {
      statistics: {
        totalSubjects: 3,
        totalExams: 2,
        totalAnswerSheets: 14,
        pendingEvaluations: 2,
        completedEvaluations: 12,
        discrepancyFlags: 1,
        averageClassMarks: "82.4",
      },
      todaysExamsCount: 1,
      todaysExams: mockExamsList,
      recentSubmissions: [
        {
          _id: "665f1a2b3c4d5e6f7a8b9b01",
          id: "665f1a2b3c4d5e6f7a8b9b01",
          student: { name: "Alex Johnson", email: "student@university.edu", rollNo: "24-CSE-0042" },
          exam: { _id: mockExamsList[0]._id, title: mockExamsList[0].title },
          subject: mockSubjectsList[0],
          uploadedFileName: "Alex_Johnson_DSA_Midterm.pdf",
          submissionStatus: "Faculty Review",
          createdAt: new Date().toISOString(),
        },
      ],
      recentActivity: [
        {
          type: "answer_sheet_uploaded",
          message: 'Answer sheet uploaded by Alex Johnson for "Mid-Term Examination — Data Structures"',
          createdAt: new Date().toISOString(),
        },
      ],
      chartData: {
        markDistribution: [
          { label: "<40%", amt: 1, color: "bg-red-500" },
          { label: "40-60%", amt: 2, color: "bg-amber-500" },
          { label: "60-80%", amt: 5, color: "bg-primary" },
          { label: "80-100%", amt: 6, color: "bg-green-600" },
        ],
      },
    };
  }

  if (p.includes("/student/exams")) {
    const studentId = String(req.user?._id || req.user?.id || "665f1a2b3c4d5e6f7a8b9c01");
    const urlParts = p.split("/").filter(Boolean);
    const examsIdx = urlParts.indexOf("exams");
    const examIdFromUrl =
      examsIdx !== -1 && urlParts[examsIdx + 1] && !["eligibility", "start", "autosave", "submit", "workspace", "submission-status", "result"].includes(urlParts[examsIdx + 1])
        ? urlParts[examsIdx + 1]
        : mockExamsList[0]._id;
    const targetExam =
      mockExamsList.find((e) => e._id === examIdFromUrl || e.id === examIdFromUrl) ||
      mockExamsList[0];
    const draftKey = `${studentId}_${targetExam._id}`;

    if (p.endsWith("/eligibility")) {
      return { eligible: true, canEnter: true, status: "active", reason: null };
    }
    if (p.endsWith("/start")) {
      let draft = inProgressDigitalDrafts.get(draftKey);
      if (!draft) {
        const draftId = new mongoose.Types.ObjectId().toString();
        const nowIso = new Date().toISOString();
        draft = {
          _id: draftId,
          id: draftId,
          submissionId: draftId,
          student: studentId,
          studentId: studentId,
          exam: targetExam,
          examId: targetExam._id,
          examTitle: targetExam.title,
          examName: targetExam.title,
          subject: targetExam.subject,
          subjectCode: targetExam.subjectCode || "CS-101",
          submissionType: "DIGITAL",
          ocrProvider: (process.env.HWR_PROVIDER || "textract").toLowerCase(),
          submissionStatus: "Started",
          status: "Started",
          startedAt: nowIso,
          lastSavedAt: nowIso,
          answers: [],
          digital_answers: [],
          questionWiseAnswers: [],
          isDraft: true,
        };
        inProgressDigitalDrafts.set(draftKey, draft);
      }
      return {
        id: draft._id,
        _id: draft._id,
        status: draft.submissionStatus,
        startedAt: draft.startedAt,
        lastSavedAt: draft.lastSavedAt,
      };
    }
    if (p.endsWith("/autosave")) {
      let draft = inProgressDigitalDrafts.get(draftKey);
      if (!draft) {
        const draftId = new mongoose.Types.ObjectId().toString();
        const nowIso = new Date().toISOString();
        draft = {
          _id: draftId,
          id: draftId,
          submissionId: draftId,
          student: studentId,
          studentId: studentId,
          exam: targetExam,
          examId: targetExam._id,
          examTitle: targetExam.title,
          examName: targetExam.title,
          subject: targetExam.subject,
          subjectCode: targetExam.subjectCode || "CS-101",
          submissionType: "DIGITAL",
          ocrProvider: (process.env.HWR_PROVIDER || "textract").toLowerCase(),
          submissionStatus: "Auto Saving",
          status: "Auto Saving",
          startedAt: nowIso,
          lastSavedAt: nowIso,
          answers: [],
          digital_answers: [],
          questionWiseAnswers: [],
          isDraft: true,
        };
        inProgressDigitalDrafts.set(draftKey, draft);
      }

      const { questionId, handwrittenData, recognizedText, originalImageReference, sourceImageReference } = req.body || {};
      if (questionId) {
        const normalizedHandwritten =
          typeof handwrittenData === "string"
            ? handwrittenData
            : JSON.stringify(handwrittenData || {});
        const imgRef = originalImageReference || sourceImageReference || "";
        const existingIdx = draft.answers.findIndex(
          (a) => String(a.questionId) === String(questionId)
        );
        if (existingIdx !== -1) {
          draft.answers[existingIdx].handwrittenData = normalizedHandwritten;
          if (recognizedText) draft.answers[existingIdx].recognizedText = recognizedText;
          if (imgRef) draft.answers[existingIdx].sourceImageReference = imgRef;
          draft.answers[existingIdx].submissionTime = new Date().toISOString();
        } else {
          draft.answers.push({
            questionId: String(questionId),
            handwrittenData: normalizedHandwritten,
            recognizedText: recognizedText || "",
            sourceImageReference: imgRef,
            submissionTime: new Date().toISOString(),
          });
        }
        if (imgRef) {
          draft.originalImageReference = imgRef;
          draft.documentReference = imgRef;
        }
      }
      draft.lastSavedAt = new Date().toISOString();
      draft.submissionStatus = "Auto Saving";
      return {
        success: true,
        lastSavedAt: draft.lastSavedAt,
        status: draft.submissionStatus,
      };
    }
    if (p.endsWith("/submit")) {
      let draft = inProgressDigitalDrafts.get(draftKey);
      if (!draft) {
        const draftId = new mongoose.Types.ObjectId().toString();
        const nowIso = new Date().toISOString();
        draft = {
          _id: draftId,
          id: draftId,
          submissionId: draftId,
          student: studentId,
          studentId: studentId,
          exam: targetExam,
          examId: targetExam._id,
          examTitle: targetExam.title,
          examName: targetExam.title,
          subject: targetExam.subject,
          subjectCode: targetExam.subjectCode || "CS-101",
          submissionType: "DIGITAL",
          ocrProvider: (process.env.HWR_PROVIDER || "textract").toLowerCase(),
          submissionStatus: "Started",
          startedAt: nowIso,
          lastSavedAt: nowIso,
          answers: [],
        };
      }

      // Merge any answers provided directly in the submit request body
      if (Array.isArray(req.body?.answers)) {
        for (const incomingAns of req.body.answers) {
          if (!incomingAns || !incomingAns.questionId) continue;
          const normalizedHandwritten =
            typeof incomingAns.handwrittenData === "string"
              ? incomingAns.handwrittenData
              : JSON.stringify(incomingAns.handwrittenData || {});
          const imgRef = incomingAns.originalImageReference || incomingAns.sourceImageReference || "";
          const existingIdx = draft.answers.findIndex(
            (a) => String(a.questionId) === String(incomingAns.questionId)
          );
          if (existingIdx !== -1) {
            if (incomingAns.handwrittenData) {
              draft.answers[existingIdx].handwrittenData = normalizedHandwritten;
            }
            if (imgRef) {
              draft.answers[existingIdx].sourceImageReference = imgRef;
            }
            draft.answers[existingIdx].submissionTime = new Date().toISOString();
          } else {
            draft.answers.push({
              questionId: String(incomingAns.questionId),
              handwrittenData: normalizedHandwritten,
              recognizedText: incomingAns.recognizedText || "",
              sourceImageReference: imgRef,
              submissionTime: new Date().toISOString(),
            });
          }
          if (imgRef) {
            draft.originalImageReference = imgRef;
            draft.documentReference = imgRef;
          }
        }
      }

      const defaultProvider = (req.body?.ocrProvider || process.env.HWR_PROVIDER || "textract").toLowerCase();
      const updatedAnswers = [];
      const digitalAnswers = [];
      const rawTextParts = [];
      const rawOrigParts = [];
      let resolvedSheetProvider = defaultProvider;
      let firstImageRef = draft.originalImageReference || "";

      // Process each question's handwritten strokes through the real stroke OCR service
      for (let i = 0; i < draft.answers.length; i++) {
        const ansItem = draft.answers[i];
        const matchedQ =
          targetExam.questions.find((q) => String(q._id) === String(ansItem.questionId)) ||
          targetExam.questions[i] ||
          targetExam.questions[0];
        const qNum = matchedQ ? matchedQ.questionNumber : i + 1;
        const qText = matchedQ ? matchedQ.questionText : `Question ${qNum}`;
        const maxMarks = matchedQ ? matchedQ.maximumMarks : 10;

        let parsed = null;
        try {
          parsed =
            typeof ansItem.handwrittenData === "string"
              ? JSON.parse(ansItem.handwrittenData)
              : ansItem.handwrittenData;
        } catch (e) {
          parsed = null;
        }

        const parsedPages = Array.isArray(parsed?.pages) ? parsed.pages : null;
        const rawStrokes = Array.isArray(parsed?.strokes)
          ? parsed.strokes
          : parsedPages
          ? parsedPages.flatMap((pg) => (Array.isArray(pg.strokes) ? pg.strokes : []))
          : [];
        const canvasWidth = parsed?.canvasWidth || parsed?.width || 800;
        const canvasHeight = parsed?.canvasHeight || parsed?.height || 600;

        let recognizedText = "";
        let originalOcrText = "";
        let suggestedCorrectedText = "";
        let confidence = 0.0;
        let provider = defaultProvider;
        let wordConfidence = [];
        let boundingBoxes = [];
        let sourceImageReference = ansItem.sourceImageReference || parsed?.imageDataUrl || parsedPages?.[0]?.imageDataUrl || "";
        let generatedOcrImageReference = "";
        let recognizedPages = [];
        let answerOcrError = null;

        const hasVisualInput = rawStrokes.length > 0 || Boolean(sourceImageReference) || Boolean(parsedPages?.some((pg) => pg.imageDataUrl));

        if (hasVisualInput) {
          const mapStrokes = (list) =>
            (Array.isArray(list) ? list : []).map((st, sIdx) => ({
              points: (st.points || []).map((pt) => ({
                x: pt.x,
                y: pt.y,
                pressure: pt.pressure ?? 0.5,
                time: pt.time ?? pt.t ?? null,
              })),
              color: st.color || "#0000FF",
              width: st.width || 3,
              order: st.order ?? sIdx,
              isEraser: Boolean(st.isEraser || st.color === "#fcfeff" || st.color === "#ffffff"),
            }));

          const payload = {
            strokes: mapStrokes(rawStrokes),
            pages: parsedPages
              ? parsedPages.map((pg, pIdx) => ({
                  pageNumber: Number(pg.pageNumber) || pIdx + 1,
                  strokes: mapStrokes(pg.strokes),
                  imageDataUrl: pg.imageDataUrl || undefined,
                }))
              : undefined,
            imageDataUrl: parsed?.imageDataUrl || ansItem.sourceImageReference || undefined,
            canvasWidth,
            canvasHeight,
            page_num: qNum,
            question_id: String(ansItem.questionId),
            question_text: qText,
            provider: defaultProvider,
          };

          const cliResult = await recognizeStrokesViaCli(payload);
          if (cliResult && cliResult.success && cliResult.data) {
            const hwrResult = cliResult.data;
            recognizedText = (hwrResult.text || "").trim();
            originalOcrText = (hwrResult.original_ocr_text || hwrResult.raw_text || recognizedText).trim();
            suggestedCorrectedText = (hwrResult.suggested_corrected_text || hwrResult.processed_text || recognizedText).trim();
            confidence = hwrResult.confidence ?? 0.9;
            provider = hwrResult.provider || defaultProvider;
            wordConfidence = Array.isArray(hwrResult.word_confidence) ? hwrResult.word_confidence : [];
            boundingBoxes = Array.isArray(hwrResult.bounding_boxes) ? hwrResult.bounding_boxes : [];
            sourceImageReference = hwrResult.source_image_reference || sourceImageReference;
            generatedOcrImageReference = hwrResult.generated_ocr_image_reference || sourceImageReference;
            if (Array.isArray(hwrResult.pages)) recognizedPages = hwrResult.pages;
          } else {
            answerOcrError = cliResult?.error || "Digital Pad handwriting OCR failed.";
            sourceImageReference = cliResult?.source_image_reference || sourceImageReference;
            generatedOcrImageReference = cliResult?.generated_ocr_image_reference || sourceImageReference;
          }
        }

        if (sourceImageReference && !firstImageRef) {
          firstImageRef = sourceImageReference;
        }
        resolvedSheetProvider = provider || defaultProvider;

        const normHandwrittenStr =
          typeof ansItem.handwrittenData === "string"
            ? ansItem.handwrittenData
            : JSON.stringify(ansItem.handwrittenData || {});

        updatedAnswers.push({
          questionId: ansItem.questionId,
          questionNumber: qNum,
          questionText: qText,
          maximumMarks: maxMarks,
          handwrittenData: normHandwrittenStr,
          recognizedText,
          originalOcrText,
          suggestedCorrectedText,
          verifiedText: "",
          extractedText: recognizedText,
          wordConfidence,
          boundingBoxes,
          pageNumber: qNum,
          sourceImageReference,
          generatedOcrImageReference,
          ocrReviewStatus: answerOcrError ? "NEEDS_MANUAL_REVIEW" : (confidence >= 0.85 ? "AUTO_VERIFIED" : "PENDING_REVIEW"),
          hwrStatus: answerOcrError ? "Failed" : "Completed",
          confidence,
          confidenceLevel: confidence >= 0.85 ? "HIGH" : confidence >= 0.6 ? "MEDIUM" : "LOW",
          ocrQualityStatus: answerOcrError ? "LOW" : "HIGH",
          needsReview: Boolean(answerOcrError) || confidence < 0.85,
          provider: resolvedSheetProvider,
          ocrError: answerOcrError,
          recognizedPages,
          submissionTime: ansItem.submissionTime || new Date().toISOString(),
        });

        digitalAnswers.push({
          question_id: ansItem.questionId,
          question_number: String(qNum),
          question_text: qText,
          max_marks: maxMarks,
          text: recognizedText,
          answer_text: recognizedText,
          recognizedText,
          original_ocr_text: originalOcrText,
          suggested_corrected_text: suggestedCorrectedText,
          verified_text: "",
          provider: resolvedSheetProvider,
          word_confidence: wordConfidence,
          bounding_boxes: boundingBoxes,
          source_image_reference: sourceImageReference,
          generated_ocr_image_reference: generatedOcrImageReference,
          review_status: answerOcrError ? "NEEDS_MANUAL_REVIEW" : (confidence >= 0.85 ? "AUTO_VERIFIED" : "PENDING_REVIEW"),
          manual_correction_status: "UNMODIFIED",
          handwrittenData: normHandwrittenStr,
          strokes: rawStrokes,
          pages: parsedPages || [],
          canvasWidth,
          canvasHeight,
          page_number: qNum,
          confidence,
        });

        if (recognizedText) {
          rawTextParts.push(`Q${qNum}: ${recognizedText}`);
          rawOrigParts.push(`Q${qNum}: ${originalOcrText}`);
        }
      }

      // Sort by questionNumber ascending
      updatedAnswers.sort((a, b) => (a.questionNumber || 1) - (b.questionNumber || 1));
      digitalAnswers.sort((a, b) => Number(a.question_number || 1) - Number(b.question_number || 1));

      const failedDigitalAnswers = updatedAnswers.filter((a) => a.hwrStatus === "Failed" && a.ocrError);
      const succeededDigitalAnswers = updatedAnswers.filter((a) => a.hwrStatus === "Completed" && a.recognizedText);
      const allFailed = failedDigitalAnswers.length > 0 && succeededDigitalAnswers.length === 0;
      const terminalErr = allFailed ? failedDigitalAnswers[0].ocrError : null;

      const fullDigitizedText = digitalAnswers
        .filter((da) => da.text)
        .map((da) => `Q${da.question_number}: ${da.text}`)
        .join("\n\n");
      const fullOriginalOcrText = digitalAnswers
        .filter((da) => da.original_ocr_text || da.text)
        .map((da) => `Q${da.question_number}: ${da.original_ocr_text || da.text}`)
        .join("\n\n");

      const builtPages = [];
      let pCounter = 1;
      for (const ans of updatedAnswers) {
        if (Array.isArray(ans.recognizedPages) && ans.recognizedPages.length > 0) {
          for (const rp of ans.recognizedPages) {
            builtPages.push({
              pageNumber: pCounter++,
              originalFileReference: rp.source_image_reference || ans.sourceImageReference || firstImageRef,
              processedFileReference: rp.generated_ocr_image_reference || ans.generatedOcrImageReference || firstImageRef,
              rawText: rp.original_ocr_text || rp.text || "",
              originalOcrText: rp.original_ocr_text || rp.text || "",
              suggestedCorrectedText: rp.suggested_corrected_text || rp.text || "",
              extractedText: rp.text || "",
              provider: rp.provider || resolvedSheetProvider,
              confidence: rp.confidence ?? ans.confidence ?? 0,
              wordConfidence: rp.word_confidence || [],
              boundingBoxes: rp.bounding_boxes || [],
              textLayerType: "DIGITAL_PAD",
              manualCorrectionStatus: "UNMODIFIED",
              processingStatus: "PROCESSED",
            });
          }
        } else {
          builtPages.push({
            pageNumber: pCounter++,
            originalFileReference: ans.sourceImageReference || firstImageRef,
            processedFileReference: ans.generatedOcrImageReference || ans.sourceImageReference || firstImageRef,
            rawText: ans.originalOcrText || ans.recognizedText || "",
            originalOcrText: ans.originalOcrText || ans.recognizedText || "",
            suggestedCorrectedText: ans.suggestedCorrectedText || ans.recognizedText || "",
            extractedText: ans.recognizedText || "",
            provider: ans.provider || resolvedSheetProvider,
            confidence: ans.confidence ?? 0,
            wordConfidence: ans.wordConfidence || [],
            boundingBoxes: ans.boundingBoxes || [],
            textLayerType: "DIGITAL_PAD",
            manualCorrectionStatus: "UNMODIFIED",
            processingStatus: ans.hwrStatus === "Failed" ? "FAILED" : "PROCESSED",
          });
        }
      }

      const nowIso = new Date().toISOString();
      const finalizedDigitalSheet = {
        _id: draft._id,
        id: draft._id,
        submissionId: draft._id,
        student: studentId,
        studentId: studentId,
        exam: targetExam,
        examId: targetExam._id,
        examTitle: targetExam.title,
        examName: targetExam.title,
        subject: targetExam.subject,
        subjectCode: targetExam.subjectCode || "CS-101",
        uploadedFileName: `Digital_Answer_Sheet_${targetExam.subjectCode || "Exam"}.json`,
        original_filename: `Digital_Answer_Sheet_${targetExam.subjectCode || "Exam"}.json`,
        uploadedFileUrl: firstImageRef,
        documentReference: firstImageRef,
        originalImageReference: firstImageRef,
        handwrittenData: updatedAnswers.map((a) => a.handwrittenData),
        fileSize: JSON.stringify(updatedAnswers).length,
        submissionType: "DIGITAL",
        ocrProvider: resolvedSheetProvider,
        uploadStatus: allFailed ? "Failed" : "AI Evaluation",
        processingStatus: allFailed ? "FAILED" : "COMPLETED",
        ocrStatus: allFailed ? "FAILED" : "COMPLETED",
        segmentationStatus: allFailed ? "FAILED" : "COMPLETED",
        evaluationStatus: allFailed ? "Failed" : "Pending AI Evaluation",
        submissionStatus: allFailed ? "Failed" : "Pending AI Evaluation",
        errorMessage: terminalErr,
        error_message: terminalErr,
        resultPublication: {
          status: "NOT_PUBLISHED",
          isPublished: false,
        },
        originalOcrText: fullOriginalOcrText,
        digitizedText: fullDigitizedText,
        extractedText: fullDigitizedText,
        pages: builtPages,
        answers: updatedAnswers,
        digital_answers: digitalAnswers,
        questionWiseAnswers: digitalAnswers,
        isDraft: false,
        submittedAt: nowIso,
        createdAt: draft.startedAt || nowIso,
      };

      // Update or insert into mockAnswerSheetsList without duplicating
      const existingSheetIdx = mockAnswerSheetsList.findIndex(
        (s) => s._id === finalizedDigitalSheet._id || s.id === finalizedDigitalSheet.id
      );
      if (existingSheetIdx !== -1) {
        mockAnswerSheetsList[existingSheetIdx] = finalizedDigitalSheet;
      } else {
        mockAnswerSheetsList.unshift(finalizedDigitalSheet);
      }

      // Clear active draft so a subsequent test/attempt creates a clean draft
      inProgressDigitalDrafts.delete(draftKey);

      return {
        submissionId: finalizedDigitalSheet._id,
        submissionStatus: finalizedDigitalSheet.submissionStatus,
        processingStatus: finalizedDigitalSheet.processingStatus,
        ocrStatus: finalizedDigitalSheet.ocrStatus,
        ocrProvider: finalizedDigitalSheet.ocrProvider,
        digitizedText: finalizedDigitalSheet.digitizedText,
        errorMessage: finalizedDigitalSheet.errorMessage,
        submittedAt: finalizedDigitalSheet.submittedAt,
        alreadySubmitted: false,
      };
    }
    if (p.endsWith("/workspace")) {
      const draft = inProgressDigitalDrafts.get(draftKey);
      return {
        exam: {
          id: targetExam._id,
          title: targetExam.title,
          subject: targetExam.subjectName,
          subjectCode: targetExam.subjectCode,
          duration: targetExam.duration,
          totalMarks: targetExam.totalMarks,
          startTime: targetExam.startTime,
          endTime: targetExam.endTime,
          instructions: [
            "Answer all questions.",
            "Make sure to write clearly on the digital canvas.",
            "Autosave processes your edits in the background.",
          ],
        },
        questions: targetExam.questions.map((q) => ({
          id: q._id,
          questionNumber: q.questionNumber,
          questionText: q.questionText,
          maximumMarks: q.maximumMarks,
          required: true,
        })),
        submission: draft
          ? {
              id: draft._id,
              _id: draft._id,
              status: draft.submissionStatus,
              submissionStatus: draft.submissionStatus,
              startedAt: draft.startedAt,
              lastSavedAt: draft.lastSavedAt,
              answers: draft.answers || [],
            }
          : {
              id: "665f1a2b3c4d5e6f7a8b9b01",
              _id: "665f1a2b3c4d5e6f7a8b9b01",
              status: "Started",
              submissionStatus: "Started",
              startedAt: new Date().toISOString(),
              lastSavedAt: new Date().toISOString(),
              answers: [],
            },
        serverTime: new Date().toISOString(),
      };
    }
    if (p.endsWith("/submission-status")) {
      const latestSubmission =
        mockAnswerSheetsList.find(
          (s) => String(s.student) === studentId && String(s.examId) === String(targetExam._id) && !s.isDraft
        ) || mockAnswerSheetsList[0];
      return {
        examId: targetExam._id,
        submissionId: latestSubmission._id,
        submissionStatus: latestSubmission.submissionStatus || "Pending AI Evaluation",
        processingStatus: (latestSubmission.processingStatus || "completed").toLowerCase(),
        ocrStatus: (latestSubmission.ocrStatus || "completed").toLowerCase(),
        ocrProvider: latestSubmission.ocrProvider || "textract",
        digitizedText: latestSubmission.digitizedText || latestSubmission.extractedText || "",
        submittedAt: latestSubmission.submittedAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: latestSubmission.submissionStatus || "Pending AI Evaluation",
        progress: latestSubmission.submissionStatus === "Published" ? 100 : 60,
        currentStage:
          latestSubmission.submissionStatus === "Published" ? "Results Published" : "AI Evaluation",
        pipeline: {
          status: latestSubmission.submissionStatus === "Published" ? "published" : "evaluating",
          stage:
            latestSubmission.submissionStatus === "Published" ? "Results Published" : "AI Evaluation",
          progress: latestSubmission.submissionStatus === "Published" ? 100 : 60,
          isTerminal: latestSubmission.submissionStatus === "Published",
          isFailed: latestSubmission.ocrStatus === "FAILED",
        },
      };
    }
    if (p.endsWith("/result")) {
      return {
        examId: mockExamsList[0]._id,
        examTitle: mockExamsList[0].title,
        subjectName: "Data Structures and Algorithms",
        subjectCode: "CS-101",
        obtainedMarks: 26,
        totalMarks: 30,
        percentage: 86.7,
        grade: "A",
        exam: {
          name: mockExamsList[0].title,
          subjectCode: "CS-101",
        },
        result: {
          obtainedMarks: 26,
          totalMarks: 30,
          percentage: 86.7,
          grade: "A",
          status: "Published",
        },
        questions: mockExamsList[0].questions.map((q, idx) => ({
          questionId: q._id,
          questionNumber: q.questionNumber,
          questionText: q.questionText,
          maxMarks: q.maximumMarks,
          maximumMarks: q.maximumMarks,
          obtainedMarks: idx === 2 ? 8 : 9,
          awardedMarks: idx === 2 ? 8 : 9,
          feedback: "Accurate conceptual explanation with clear algorithmic complexity analysis.",
        })),
      };
    }
    if (p.endsWith("/exams")) {
      return {
        exams: mockExamsList.map((e) => ({
          ...e,
          subject: e.subjectName,
          status: "active",
          canEnter: true,
          submissionStatus: "not_started",
          submissionId: "665f1a2b3c4d5e6f7a8b9b01",
        })),
        pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
      };
    }
    return {
      ...mockExamsList[0],
      subject: mockExamsList[0].subjectName,
      instructions: [
        "Answer all questions.",
        "Submit before the timer expires.",
      ],
    };
  }

  if (p.includes("/student/results")) {
    if (!p.endsWith("/results")) {
      return {
        evaluation: {
          id: "665f1a2b3c4d5e6f7a8b9a01",
          answerSheetId: "665f1a2b3c4d5e6f7a8b9b01",
          finalScore: 26,
          totalScore: 30,
          grade: "A",
          similarityIndex: 92,
          status: "approved",
          date: new Date().toISOString().split("T")[0],
          strengths: ["Strong grasp of O(n log n) divide-and-conquer sorting.", "Clear LIFO vs FIFO comparison."],
          weaknesses: ["Minor edge-case omission in iterative binary search bounds."],
          suggestions: ["Include loop invariant commentary in pseudocode."],
        },
        questions: mockExamsList[0].questions.map((q, idx) => ({
          id: q._id,
          questionId: q._id,
          questionNumber: q.questionNumber,
          questionText: q.questionText,
          weight: q.maximumMarks,
          score: idx === 2 ? 8 : 9,
          expectedAnswer: q.modelAnswer,
          studentAnswer: q.modelAnswer,
          conceptMatch: 92,
          status: "match",
        })),
      };
    }
    return [
      {
        id: "665f1a2b3c4d5e6f7a8b9b01",
        answerSheetId: "665f1a2b3c4d5e6f7a8b9b01",
        examName: mockExamsList[0].title,
        subjectName: "Data Structures and Algorithms",
        totalFinalMarks: 26,
        maximumMarks: 30,
        percentage: 86.7,
        grade: "A",
        status: "approved",
        publishedAt: new Date().toISOString(),
      },
    ];
  }

  if (p.includes("/subjects")) return mockSubjectsList;
  if (p.includes("/courses")) {
    return [
      { _id: "course-btech-cse", id: "course-btech-cse", name: "B.Tech Computer Science", code: "BTECH-CSE" },
    ];
  }
  if (p.includes("/departments")) {
    return [
      { _id: "dept-cs", id: "dept-cs", name: "Computer Science & Engineering", code: "CSE" },
    ];
  }
  if (p.includes("/exams")) {
    if (p.endsWith("/exams")) return mockExamsList;
    return mockExamsList[0];
  }
  if (p.includes("/notifications")) return [];
  if (p.includes("/faculty/students")) {
    return [
      {
        _id: "665f1a2b3c4d5e6f7a8b9c01",
        id: "665f1a2b3c4d5e6f7a8b9c01",
        name: "Alex Johnson",
        email: "student@university.edu",
        department: "Computer Science & Engineering",
        avgScore: 86.7,
        rank: "Top 5%",
      },
    ];
  }
  if (p.includes("/analytics/student/me/trends")) {
    return [
      {
        evaluationId: "665f1a2b3c4d5e6f7a8b9a01",
        answerSheetId: "665f1a2b3c4d5e6f7a8b9b01",
        examId: mockExamsList[0]._id,
        examTitle: mockExamsList[0].title,
        subjectName: "Data Structures and Algorithms",
        subjectCode: "CS-101",
        examDate: new Date().toISOString(),
        obtainedMarks: 26,
        totalMarks: 30,
        percentage: 86.7,
        grade: "A",
        publishedAt: new Date().toISOString(),
      },
    ];
  }
  if (p.includes("/analytics/student/me/exam/")) {
    return {
      examId: mockExamsList[0]._id,
      examTitle: mockExamsList[0].title,
      subjectName: "Data Structures and Algorithms",
      subjectCode: "CS-101",
      totalMarks: 30,
      obtainedMarks: 26,
      percentage: 86.7,
      grade: "A",
      questions: mockExamsList[0].questions.map((q, idx) => ({
        questionId: q._id,
        questionNumber: String(q.questionNumber),
        questionText: q.questionText,
        maximumMarks: q.maximumMarks,
        obtainedMarks: idx === 2 ? 8 : 9,
        aiMarks: idx === 2 ? 8 : 9,
        percentage: idx === 2 ? 80.0 : 90.0,
        wasOverridden: false,
        confidence: 0.94,
        feedback: "Accurate conceptual explanation with clear algorithmic complexity analysis.",
        matchedConcepts: q.keywords || [],
        missingConcepts: [],
      })),
    };
  }
  if (p.includes("/analytics/student/me")) {
    return {
      totalExams: 1,
      averagePercentage: 86.7,
      highestPercentage: 86.7,
      lowestPercentage: 86.7,
      hasResults: true,
    };
  }
  if (p.includes("/analytics/exams")) return mockExamsList;
  if (p.includes("/advanced-analytics/filters")) {
    return {
      academicYears: ["2026-27"],
      semesters: ["5"],
      subjects: mockSubjectsList,
      exams: mockExamsList,
    };
  }
  if (p.includes("/advanced-analytics/system-monitoring")) {
    return {
      health: {
        ocrService: "Healthy",
        backendApi: "Healthy",
        database: "Mock Mode",
        aiEvaluation: "Healthy",
        uptimeSeconds: Math.round(process.uptime()),
        memoryUsageMB: 128,
      },
      ocrMetrics: {
        totalRequests: 42,
        successful: 42,
        failed: 0,
        averageProcessingTime: "1.2s",
        averageConfidence: 96.4,
      },
      aiMetrics: {
        processed: 42,
        successful: 42,
        failed: 0,
        averageProcessingTime: "1.8s",
      },
    };
  }
  if (p.includes("/advanced-analytics/pipeline-health")) {
    return {
      pipelineCounts: { submitted: 14, ocrCompleted: 14, aiEvaluated: 14, facultyReviewed: 12, finalized: 12 },
      bottleneck: { pendingOCR: 0, pendingAI: 0, pendingFacultyReview: 2, pendingFinalization: 0 },
    };
  }
  if (p.includes("/advanced-analytics/admin-overview")) {
    return {
      users: { total: 8, students: 4, faculty: 2, admins: 2 },
      exams: { total: 2 },
      submissions: { total: 14 },
      evaluations: { total: 14, finalized: 12 },
      feedback: { total: 4 },
      improvementSuggestions: { total: 2 },
    };
  }
  if (p.includes("/calibration/summary")) {
    return {
      hasData: true,
      totalReviewed: 12,
      approvedCount: 10,
      modifiedCount: 2,
      rejectedCount: 0,
      averageAiMarks: 8.4,
      averageFacultyMarks: 8.6,
      averageAbsoluteDifference: 0.3,
      averageDifference: 0.2,
      modificationRate: 16.7,
      confidenceDistribution: [
        { range: "80-100%", count: 10, percentage: 83.3 },
        { range: "60-79%", count: 2, percentage: 16.7 },
      ],
    };
  }

  return p.endsWith("s") || p.endsWith("s/") || p.includes("queue") || p.includes("trends") || p.includes("list")
    ? []
    : {};
}

/**
 * Express error handling middleware
 */
// eslint-disable-next-line no-unused-vars
const errorHandler = async (err, req, res, next) => {
  const isDbOfflineError =
    err?.name?.includes("Mongo") ||
    err?.name?.includes("Mongoose") ||
    err?.message?.includes("buffering timed out") ||
    err?.message?.includes("Client must be connected") ||
    err?.message?.includes("ECONNREFUSED") ||
    (mongoose.connection.readyState !== 1 && !(err instanceof ApiError));

  if (isDbOfflineError) {
    try {
      // Intercept binary scanned page requests BEFORE JSON fallback so real image bytes are streamed
      const rawUrl = (req.originalUrl || req.url || "").split("?")[0];
      const pageMatch = rawUrl.match(/\/answer-sheets\/([^/]+)\/pages\/(\d+)$/);
      if (pageMatch && (req.method || "GET").toUpperCase() === "GET") {
        const [, sheetId, pageNumStr] = pageMatch;
        const targetSheet = mockAnswerSheetsList.find(
          (s) => s._id === sheetId || s.id === sheetId
        );
        if (!targetSheet) {
          return res.status(STATUS_CODES.NOT_FOUND).json({
            success: false,
            message: `Answer sheet ${sheetId} not found.`,
          });
        }
        const resolved = resolveSheetPageFileFromObj(
          targetSheet,
          Number(pageNumStr) || 1,
          req.query?.type || "original"
        );
        if (resolved && resolved.buffer) {
          res.setHeader("Content-Type", resolved.mimeType);
          return res.send(resolved.buffer);
        }
        if (resolved && resolved.filePath && fs.existsSync(resolved.filePath)) {
          res.setHeader("Content-Type", resolved.mimeType);
          return res.sendFile(resolved.filePath);
        }
        return res.status(STATUS_CODES.NOT_FOUND).json({
          success: false,
          message: `Scanned page ${pageNumStr} not found on disk for answer sheet ${sheetId}.`,
        });
      }

      const mockData = await buildMockFallbackData(req);
      return res.status(STATUS_CODES.OK).json({
        success: true,
        statusCode: STATUS_CODES.OK,
        message: "OK (Mock Mode)",
        data: mockData,
      });
    } catch (fallbackErr) {
      logger.error(`Fallback execution error: ${fallbackErr.message}`);
    }
  }

  // Clean up any temporary uploaded files on failed requests
  try {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    if (Array.isArray(req.files)) {
      for (const f of req.files) {
        if (f?.path && fs.existsSync(f.path)) {
          fs.unlinkSync(f.path);
        }
      }
    }
  } catch {
    // Non-fatal cleanup error
  }

  let error = err;

  // Map Multer upload errors to proper 4xx client status codes
  if (error && error.name === "MulterError") {
    if (error.code === "LIMIT_FILE_SIZE") {
      error = new ApiError(413, "Uploaded file exceeds maximum allowed size.");
    } else {
      error = new ApiError(STATUS_CODES.BAD_REQUEST, error.message || "Invalid file upload.");
    }
  }

  // Check if error is an instance of ApiError, if not convert it
  if (!(error instanceof ApiError)) {
    const statusCode =
      error.statusCode ||
      (error.name === "ValidationError"
        ? STATUS_CODES.BAD_REQUEST
        : STATUS_CODES.INTERNAL_SERVER_ERROR);

    const message = error.message || MESSAGES.SYSTEM.ERROR;
    const errorsList = error.errors || [];

    error = new ApiError(statusCode, message, errorsList, err.stack);
  }

  // Log 5xx server errors with stack traces; log 4xx client responses at info level
  if (error.statusCode >= 500) {
    logger.error(
      `${req.method} ${req.url} - ${error.statusCode} - ${error.message}\nStack: ${error.stack}`
    );
  } else {
    logger.info(`${req.method} ${req.url} - ${error.statusCode} - ${error.message}`);
  }

  // Construct standard error layout response
  const response = {
    success: false,
    message: error.message,
    errors: error.errors || [],
    statusCode: error.statusCode,
  };

  // Detailed debug info in development
  if (process.env.NODE_ENV === "development") {
    response.stack = error.stack;
  }

  return res.status(error.statusCode).json(response);
};

export default errorHandler;

import mongoose from "mongoose";

const answerItemSchema = new mongoose.Schema({
  questionId: {
    type: mongoose.Schema.Types.ObjectId,
    required: [true, "Question reference is required"],
  },
  handwrittenData: {
    type: String, // Canvas SVG/JSON stroke path or placeholder
    trim: true,
  },
  recognizedText: {
    type: String,
    default: "",
    trim: true,
  },
  originalOcrText: {
    type: String,
    default: "",
    trim: true,
  },
  suggestedCorrectedText: {
    type: String,
    default: "",
    trim: true,
  },
  verifiedText: {
    type: String,
    default: "",
    trim: true,
  },
  wordConfidence: {
    type: Array,
    default: [],
  },
  boundingBoxes: {
    type: Array,
    default: [],
  },
  pageNumber: {
    type: Number,
    default: 1,
  },
  sourceImageReference: {
    type: String,
    default: "",
    trim: true,
  },
  generatedOcrImageReference: {
    type: String,
    default: "",
    trim: true,
  },
  ocrReviewStatus: {
    type: String,
    enum: ["AUTO_VERIFIED", "PENDING_REVIEW", "FACULTY_CORRECTED", "NEEDS_MANUAL_REVIEW"],
    default: "PENDING_REVIEW",
  },
  manualCorrectionStatus: {
    type: String,
    enum: ["UNMODIFIED", "CORRECTED"],
    default: "UNMODIFIED",
  },
  ocrCorrectedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    default: null,
  },
  ocrCorrectedAt: {
    type: Date,
    default: null,
  },
  hwrStatus: {
    type: String,
    enum: ["Pending", "Processing", "Completed", "Failed", "LowConfidence"],
    default: "Pending",
  },
  submissionTime: {
    type: Date,
    default: Date.now,
  },
  confidenceLevel: {
    type: String,
    enum: ["HIGH", "MEDIUM", "LOW", "NONE"],
    default: "HIGH",
    trim: true,
  },
  confidence: {
    type: Number,
    min: 0,
    max: 1,
    default: 1.0,
  },
  ocrQualityStatus: {
    type: String,
    enum: ["HIGH", "MEDIUM", "LOW", "NEEDS_REVIEW", "FAILED", "PASSED"],
    default: "HIGH",
    trim: true,
  },
  needsReview: {
    type: Boolean,
    default: false,
  },
  provider: {
    type: String,
    default: "textract",
  },
  qualityReasons: {
    type: [String],
    default: [],
  },
  evaluation: {
    status: {
      type: String,
      enum: ["pending", "evaluating", "completed", "failed"],
      default: "pending",
    },
    aiEvaluation: {
      marksAwarded: { type: Number, default: 0 },
      maxMarks: { type: Number, default: 0 },
      percentage: { type: Number, default: 0 },
      criteria: [
        {
          criterion: { type: String, trim: true },
          marksAwarded: { type: Number, default: 0 },
          maxMarks: { type: Number, default: 0 },
          status: {
            type: String,
            enum: ["met", "partial", "missing", "pending"],
            default: "pending",
          },
          reason: { type: String, trim: true, default: "" },
        },
      ],
      matchedConcepts: { type: [String], default: [] },
      missingConcepts: { type: [String], default: [] },
      feedback: { type: String, trim: true, default: "" },
      confidence: { type: Number, default: 1.0 },
      evaluatedAt: { type: Date },
    },
    facultyEvaluation: {
      status: {
        type: String,
        enum: ["pending", "approved", "modified", "re_evaluation_requested"],
        default: "pending",
      },
      finalMarks: { type: Number },
      comment: { type: String, trim: true, default: "" },
      reviewedAt: { type: Date },
      reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    },
  },
});

const answerSheetSchema = new mongoose.Schema(
  {
    student: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Student reference is required"],
      index: true,
    },
    subject: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Subject",
      required: [true, "Subject reference is required"],
      index: true,
    },
    exam: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Exam",
      required: [true, "Exam reference is required"],
      index: true,
    },
    submittedAt: {
      type: Date,
    },
    submissionStatus: {
      type: String,
      enum: {
        values: [
          "Pending",
          "Processing",
          "Completed",
          "Failed",
          "Draft",
          "Started",
          "Auto Saving",
          "Submitted",
          "Pending AI Evaluation",
          "OCR Completed",
          "Evaluating",
          "Evaluation Completed",
          "Awaiting Faculty Review",
          "Faculty Review",
          "Approved",
          "Published",
          "OCR Failed",
          "Evaluation Failed",
        ],
        message: "Invalid submission status",
      },
      default: "Pending",
      index: true,
    },
    lastSavedAt: {
      type: Date,
    },
    deviceInfo: {
      type: String,
      default: "",
    },
    answers: {
      type: [answerItemSchema],
      default: [],
    },
    submissionType: {
      type: String,
      enum: ["DIGITAL", "UPLOAD", "pdf_upload", "digital_handwriting"],
      default: "DIGITAL",
      index: true,
    },
    uploadedFileName: {
      type: String,
      trim: true,
    },
    uploadedFileUrl: {
      type: String,
      trim: true,
    },
    documentReference: {
      type: String,
      trim: true,
    },
    originalImageReference: {
      type: String,
      trim: true,
    },
    handwrittenData: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    fileType: {
      type: String,
      trim: true,
    },
    fileSize: {
      type: Number,
    },
    uploadStatus: {
      type: String,
      enum: [
        "Uploading",
        "Uploaded",
        "HWR Processing",
        "AI Evaluation",
        "Awaiting Answer Key",
        "Evaluated",
        "Evaluation Failed",
        "Faculty Review",
        "Completed",
        "COMPLETED",
        "Published",
        "Failed",
      ],
      index: true,
    },
    fastapiSheetId: {
      type: String,
      trim: true,
      index: true,
    },
    attemptNo: {
      type: Number,
      default: 1,
    },
    isFinalSubmission: {
      type: Boolean,
      default: true,
    },
    totalQuestions: {
      type: Number,
      default: 0,
    },
    studentIdentifier: {
      type: String,
      trim: true,
    },
    facultyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    processingStatus: {
      type: String,
      enum: [
        "uploaded",
        "processing",
        "completed",
        "failed",
        "ready_for_evaluation",
        "COMPLETED",
        "PROCESSING",
        "FAILED",
      ],
      default: "uploaded",
      index: true,
    },
    ocrProvider: {
      type: String,
      trim: true,
      default: "textract",
    },
    ocrStatus: {
      type: String,
      enum: [
        "pending",
        "processing",
        "completed",
        "failed",
        "PENDING",
        "PROCESSING",
        "COMPLETED",
        "FAILED",
        "Digital (Direct)",
      ],
      default: "pending",
    },
    segmentationStatus: {
      type: String,
      enum: ["pending", "processing", "completed", "failed"],
      default: "pending",
    },
    errorMessage: {
      type: String,
      trim: true,
    },
    pages: [
      {
        pageNumber: Number,
        originalFileReference: String,
        processedFileReference: String,
        width: Number,
        height: Number,
        processingStatus: String,
        rawText: String,
        extractedText: String,
        originalOcrText: String,
        suggestedCorrectedText: String,
        verifiedText: String,
        confidence: Number,
        provider: { type: String, default: "textract" },
        wordConfidence: Array,
        boundingBoxes: Array,
        textLayerType: String,
        reviewStatus: String,
        manualCorrectionStatus: { type: String, default: "UNMODIFIED" },
        preprocessingMetadata: { type: mongoose.Schema.Types.Mixed, default: {} },
      },
    ],
    originalOcrText: {
      type: String,
      trim: true,
    },
    extractedText: {
      type: String,
      trim: true,
    },
    digitizedText: {
      type: String,
      trim: true,
    },
    questionWiseAnswers: {
      type: Array,
      default: [],
    },
    digital_answers: [
      {
        question_number: String,
        normalized_question_number: String,
        question_id: mongoose.Schema.Types.Mixed,
        question_text: String,
        max_marks: Number,
        text: String,
        answer_text: String,
        recognizedText: String,
        original_ocr_text: String,
        originalOcrText: String,
        suggested_corrected_text: String,
        suggestedCorrectedText: String,
        verified_text: String,
        verifiedText: String,
        provider: { type: String, default: "textract" },
        word_confidence: Array,
        bounding_boxes: Array,
        source_image_reference: String,
        generated_ocr_image_reference: String,
        review_status: String,
        manual_correction_status: { type: String, default: "UNMODIFIED" },
        manualCorrectionStatus: { type: String, default: "UNMODIFIED" },
        hwrStatus: String,
        handwrittenData: String,
        strokes: Array,
        pages: Array,
        page_number: Number,
        confidence: Number,
        evaluation: {
          status: {
            type: String,
            enum: ["pending", "evaluating", "completed", "failed"],
            default: "pending",
          },
          aiEvaluation: {
            marksAwarded: { type: Number, default: 0 },
            maxMarks: { type: Number, default: 0 },
            percentage: { type: Number, default: 0 },
            criteria: Array,
            matchedConcepts: Array,
            missingConcepts: Array,
            feedback: String,
            confidence: Number,
            evaluatedAt: Date,
          },
          facultyEvaluation: {
            status: {
              type: String,
              enum: ["pending", "approved", "modified", "re_evaluation_requested"],
              default: "pending",
            },
            finalMarks: Number,
            comment: String,
            reviewedAt: Date,
            reviewedBy: mongoose.Schema.Types.ObjectId,
          },
        },
      },
    ],
    evaluationStatus: {
      type: String,
      enum: [
        "READY_FOR_EVALUATION",
        "AWAITING_ANSWER_KEY",
        "QUEUED_FOR_EVALUATION",
        "LOADING_ANSWER_KEY",
        "BUILDING_PROMPT",
        "AI_EVALUATING",
        "AI_EVALUATED",
        "VALIDATING_RESULT",
        "EVALUATION_COMPLETED",
        "EVALUATION_FAILED",
        "PARTIALLY_EVALUATED",
        "READY_FOR_FACULTY_REVIEW",
        "ready_for_finalization",
        "finalized",
        "FINALIZED",
        "PUBLISHED",
      ],
      default: "READY_FOR_EVALUATION",
      index: true,
    },
    evaluationProgress: {
      type: Number,
      default: 0,
    },
    evaluationCurrentStep: {
      type: String,
      default: null,
    },
    evaluationError: {
      type: String,
      default: null,
    },
    evaluationStartedAt: {
      type: Date,
    },
    evaluationCompletedAt: {
      type: Date,
    },
    evaluationAttempt: {
      type: Number,
      default: 0,
    },
    evaluationSummary: {
      totalQuestions: { type: Number, default: 0 },
      evaluatedQuestions: { type: Number, default: 0 },
      failedQuestions: { type: Number, default: 0 },
      totalMaximumMarks: { type: Number, default: 0 },
      totalAwardedMarks: { type: Number, default: 0 },
      percentage: { type: Number, default: 0 },
    },
    reviewStatus: {
      type: String,
      enum: [
        "NOT_READY",
        "READY_FOR_FACULTY_REVIEW",
        "FACULTY_REVIEW_IN_PROGRESS",
        "REVISION_REQUIRED",
        "REJECTED",
        "APPROVED",
        "FINALIZED",
        "READY_FOR_RESULT_PUBLICATION",
        "RESULT_PUBLISHED",
        "RESULT_UNPUBLISHED",
        "READY_FOR_EVALUATION", // Keep from old transitions just in case
      ],
      default: "NOT_READY",
      index: true,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    reviewStartedAt: {
      type: Date,
    },
    reviewedAt: {
      type: Date,
    },
    finalizedAt: {
      type: Date,
    },
    finalizedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    rejectedAt: {
      type: Date,
      default: null,
    },
    rejectionReason: {
      type: String,
      default: null,
    },
    ocrStartedAt: {
      type: Date,
      default: null,
    },
    ocrCompletedAt: {
      type: Date,
      default: null,
    },
    hasLowConfidenceOcr: {
      type: Boolean,
      default: false,
    },
    lowConfidenceQuestions: {
      type: [Number],
      default: [],
    },
    agentLock: {
      lockedBy: { type: String, default: null },
      lockedAt: { type: Date, default: null },
      attempts: { type: Number, default: 0 },
      lastAttemptAt: { type: Date, default: null },
      nextRetryAt: { type: Date, default: null },
    },
    processingLogs: {
      type: [
        {
          timestamp: { type: Date, default: Date.now },
          stage: { type: String, default: "agent" },
          status: { type: String, default: "info" },
          message: { type: String, default: "" },
          attempt: { type: Number, default: 1 },
        },
      ],
      default: [],
    },
    resultPublication: {
      status: {
        type: String,
        enum: [
          "NOT_READY",
          "READY_FOR_RESULT_PUBLICATION",
          "RESULT_PUBLISHED",
          "RESULT_UNPUBLISHED"
        ],
        default: "NOT_READY",
        index: true,
      },
      publishedAt: {
        type: Date,
        default: null
      },
      publishedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
      },
      unpublishedAt: {
        type: Date,
        default: null
      },
      unpublishedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null
      },
      publicationComment: {
        type: String,
        default: null
      }
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
  },
  {
    timestamps: true,
  }
);

answerSheetSchema.index({ student: 1, isDeleted: 1 });
answerSheetSchema.index({ exam: 1, isDeleted: 1 });
answerSheetSchema.index({ student: 1, exam: 1, isDeleted: 1 });
answerSheetSchema.index({ submissionStatus: 1, isDeleted: 1 });
answerSheetSchema.index({ exam: 1, reviewStatus: 1, "resultPublication.status": 1, isDeleted: 1 });
answerSheetSchema.index({ facultyId: 1, isDeleted: 1, exam: 1 });
answerSheetSchema.index({ isDeleted: 1, isFinalSubmission: 1, submissionStatus: 1, reviewStatus: 1, evaluationStatus: 1 });

answerSheetSchema.pre("save", function (next) {
  if (this.uploadedFileUrl && !this.documentReference) {
    this.documentReference = this.uploadedFileUrl;
  } else if (this.documentReference && !this.uploadedFileUrl) {
    this.uploadedFileUrl = this.documentReference;
  }

  if (this.extractedText && !this.digitizedText) {
    this.digitizedText = this.extractedText;
  } else if (this.digitizedText && !this.extractedText) {
    this.extractedText = this.digitizedText;
  }

  if (!this.originalOcrText && (this.extractedText || this.digitizedText)) {
    this.originalOcrText = this.extractedText || this.digitizedText;
  }

  if (!this.ocrProvider) {
    const firstAnsProvider =
      (Array.isArray(this.answers) && this.answers.find((a) => a && a.provider)?.provider) ||
      (Array.isArray(this.digital_answers) && this.digital_answers.find((a) => a && a.provider)?.provider) ||
      (Array.isArray(this.pages) && this.pages.find((p) => p && p.provider)?.provider);
    this.ocrProvider = firstAnsProvider || process.env.HWR_PROVIDER || "textract";
  }

  if (
    (!Array.isArray(this.questionWiseAnswers) || this.questionWiseAnswers.length === 0) &&
    Array.isArray(this.digital_answers) &&
    this.digital_answers.length > 0
  ) {
    this.questionWiseAnswers = this.digital_answers.map((da, idx) => ({
      questionNumber: String(da.question_number || da.normalized_question_number || idx + 1),
      questionId: da.question_id,
      digitizedText: da.text || da.answer_text || da.recognizedText || "",
      originalOcrText: da.original_ocr_text || da.originalOcrText || da.text || da.answer_text || "",
      confidence: da.confidence ?? 0.94,
      provider: da.provider || this.ocrProvider || "textract",
      pageNumber: da.page_number || 1,
      manualCorrectionStatus: da.manual_correction_status || da.manualCorrectionStatus || "UNMODIFIED",
    }));
  } else if (
    (!Array.isArray(this.questionWiseAnswers) || this.questionWiseAnswers.length === 0) &&
    Array.isArray(this.answers) &&
    this.answers.length > 0
  ) {
    this.questionWiseAnswers = this.answers.map((ans, idx) => ({
      questionNumber: String(idx + 1),
      questionId: ans.questionId,
      digitizedText: ans.verifiedText || ans.recognizedText || "",
      originalOcrText: ans.originalOcrText || ans.recognizedText || "",
      confidence: ans.confidence ?? 0.94,
      provider: ans.provider || this.ocrProvider || "textract",
      pageNumber: ans.pageNumber || 1,
      manualCorrectionStatus: ans.manualCorrectionStatus || "UNMODIFIED",
    }));
  }

  next();
});

const AnswerSheet = mongoose.model("AnswerSheet", answerSheetSchema);
export default AnswerSheet;
export { AnswerSheet };


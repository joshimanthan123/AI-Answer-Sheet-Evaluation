import mongoose from "mongoose";

const aiAgentLogSchema = new mongoose.Schema(
  {
    timestamp: { type: Date, default: Date.now },
    level: {
      type: String,
      enum: ["info", "warn", "error", "success"],
      default: "info",
    },
    stage: { type: String, trim: true, default: "system" },
    message: { type: String, required: true, trim: true },
    details: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { _id: false }
);

const aiAgentTaskSchema = new mongoose.Schema(
  {
    facultyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    examId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Exam",
      required: true,
      index: true,
    },
    answerSheetId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AnswerSheet",
      required: true,
    },
    answerKeyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AnswerKey",
      default: null,
    },
    previousYearAnswerSheetIds: {
      type: [mongoose.Schema.Types.ObjectId],
      ref: "ReferenceAnswer",
      default: [],
    },
    batchId: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    studentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    evaluationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Evaluation",
      default: null,
    },
    status: {
      type: String,
      enum: ["Pending", "Processing", "Completed", "Failed", "Review Required"],
      default: "Pending",
      index: true,
    },
    currentStage: {
      type: String,
      enum: [
        "queued",
        "ocr_retrieval",
        "rubric_retrieval",
        "ai_evaluation",
        "persisting",
        "completed",
        "failed",
        "approved",
      ],
      default: "queued",
    },
    progress: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },
    options: {
      autoRunOcr: { type: Boolean, default: true },
      reEvaluate: { type: Boolean, default: true },
      confidenceThreshold: { type: Number, min: 0, max: 1, default: 0.75 },
      strictness: {
        type: String,
        enum: ["strict", "balanced", "lenient"],
        default: "balanced",
      },
      useReferenceAnswers: { type: Boolean, default: true },
    },
    ocrSummary: {
      ocrStatus: { type: String, default: "unknown" },
      extractedQuestionCount: { type: Number, default: 0 },
      averageOcrConfidence: { type: Number, default: 0 },
    },
    rubricSummary: {
      referenceSource: { type: String, default: "none" },
      questionCount: { type: Number, default: 0 },
      totalMaxMarks: { type: Number, default: 0 },
    },
    resultSummary: {
      totalMarksAwarded: { type: Number, default: 0 },
      totalMaxMarks: { type: Number, default: 0 },
      percentage: { type: Number, default: 0 },
      averageConfidence: { type: Number, default: 0 },
      questionsEvaluated: { type: Number, default: 0 },
      missingConceptsCount: { type: Number, default: 0 },
      requiresReview: { type: Boolean, default: false },
      reviewReasons: { type: [String], default: [] },
    },
    facultyApproval: {
      status: {
        type: String,
        enum: ["pending", "approved", "rejected"],
        default: "pending",
      },
      approvedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
      approvedAt: { type: Date, default: null },
      notes: { type: String, trim: true, default: "" },
    },
    attempts: {
      type: Number,
      default: 0,
    },
    maxRetries: {
      type: Number,
      default: 2,
    },
    lastError: {
      type: String,
      trim: true,
      default: null,
    },
    failedStage: {
      type: String,
      trim: true,
      default: null,
    },
    logs: {
      type: [aiAgentLogSchema],
      default: [],
    },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    lockedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  }
);

aiAgentTaskSchema.index({ facultyId: 1, createdAt: -1 });
aiAgentTaskSchema.index({ answerSheetId: 1, status: 1 });
aiAgentTaskSchema.index(
  { answerSheetId: 1 },
  {
    name: "uniq_active_ai_agent_task_per_sheet",
    unique: true,
    partialFilterExpression: { status: { $in: ["Pending", "Processing"] } },
  }
);

const AiAgentTask = mongoose.model("AiAgentTask", aiAgentTaskSchema);

export default AiAgentTask;

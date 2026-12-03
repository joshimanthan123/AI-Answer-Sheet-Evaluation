import mongoose from "mongoose";

const workAgentTaskSchema = new mongoose.Schema({
  runId: { type: mongoose.Schema.Types.ObjectId, ref: "WorkAgentRun", required: true, index: true },
  facultyId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  answerSheetId: { type: mongoose.Schema.Types.ObjectId, ref: "AnswerSheet", required: true, index: true },
  type: { type: String, enum: ["PROCESS_ANSWER_SHEET"], default: "PROCESS_ANSWER_SHEET" },
  status: {
    type: String,
    enum: ["pending", "processing", "completed", "failed", "review_required", "cancelled"],
    default: "pending",
    index: true,
  },
  stage: { type: String, enum: ["discovered", "ocr", "evaluation", "verification", "faculty_review"], default: "discovered" },
  priority: { type: Number, default: 10 },
  attempts: { type: Number, default: 0 },
  requiresFacultyReview: { type: Boolean, default: false },
  reviewReason: { type: String, default: null },
  result: { type: mongoose.Schema.Types.Mixed, default: null },
  lastError: { type: String, default: null },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  lockedAt: { type: Date, default: null },
}, { timestamps: true });

workAgentTaskSchema.index({ runId: 1, status: 1, priority: 1, createdAt: 1 });
workAgentTaskSchema.index({ runId: 1, answerSheetId: 1 }, { unique: true });

export default mongoose.models.WorkAgentTask || mongoose.model("WorkAgentTask", workAgentTaskSchema);

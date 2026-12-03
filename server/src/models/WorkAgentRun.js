import mongoose from "mongoose";

const workAgentRunSchema = new mongoose.Schema({
  facultyId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  // Unique while a run is active; cleared when the run reaches a terminal state.
  activeKey: { type: String, unique: true, sparse: true },
  status: {
    type: String,
    enum: ["running", "paused", "completed", "completed_with_attention", "failed", "cancelled"],
    default: "running",
    index: true,
  },
  totalTasks: { type: Number, default: 0 },
  completedTasks: { type: Number, default: 0 },
  failedTasks: { type: Number, default: 0 },
  reviewTasks: { type: Number, default: 0 },
  currentTaskId: { type: mongoose.Schema.Types.ObjectId, ref: "WorkAgentTask", default: null },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  lastError: { type: String, default: null },
}, { timestamps: true });

workAgentRunSchema.index({ facultyId: 1, createdAt: -1 });

export default mongoose.models.WorkAgentRun || mongoose.model("WorkAgentRun", workAgentRunSchema);

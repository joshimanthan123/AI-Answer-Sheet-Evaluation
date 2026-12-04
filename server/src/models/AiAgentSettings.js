import mongoose from "mongoose";

const aiAgentSettingsSchema = new mongoose.Schema(
  {
    facultyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      index: true,
    },
    autoRunOcr: {
      type: Boolean,
      default: true,
    },
    confidenceThreshold: {
      type: Number,
      min: 0.1,
      max: 1.0,
      default: 0.75,
    },
    autoRetryOnFailure: {
      type: Boolean,
      default: false,
    },
    maxRetries: {
      type: Number,
      min: 0,
      max: 5,
      default: 2,
    },
    strictness: {
      type: String,
      enum: ["strict", "balanced", "lenient"],
      default: "balanced",
    },
    useReferenceAnswers: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

const AiAgentSettings = mongoose.model("AiAgentSettings", aiAgentSettingsSchema);

export default AiAgentSettings;

import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../helpers/response.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import aiAgentService from "../services/aiAgent.service.js";

export const getOverview = asyncHandler(async (req, res) => {
  const data = await aiAgentService.getOverview(req.user);
  return sendSuccess(res, STATUS_CODES.OK, "AI Agent overview retrieved successfully", data);
});

export const getExams = asyncHandler(async (req, res) => {
  const data = await aiAgentService.listExamsForAgent(req.user);
  return sendSuccess(res, STATUS_CODES.OK, "Examinations retrieved successfully", data);
});

export const getExamWorkspace = asyncHandler(async (req, res) => {
  const data = await aiAgentService.getExamWorkspace(req.params.examId, req.user);
  return sendSuccess(res, STATUS_CODES.OK, "Examination AI workspace retrieved successfully", data);
});

export const getExamAnswerSheets = asyncHandler(async (req, res) => {
  const data = await aiAgentService.listAnswerSheetsForExam(req.params.examId, req.user);
  return sendSuccess(res, STATUS_CODES.OK, "Answer sheets retrieved successfully", data);
});

export const startBatchEvaluation = asyncHandler(async (req, res) => {
  const { answerKeyId, previousYearAnswerSheetIds, options } = req.body || {};
  const result = await aiAgentService.startBatchEvaluation(
    {
      examId: req.params.examId,
      answerKeyId,
      previousYearAnswerSheetIds,
      options,
    },
    req.user
  );
  return sendSuccess(res, STATUS_CODES.CREATED, "Batch AI evaluation started", result);
});

export const createTask = asyncHandler(async (req, res) => {
  const { examId, answerSheetId, options } = req.body || {};
  const task = await aiAgentService.createAndStartTask({ examId, answerSheetId, options }, req.user);
  return sendSuccess(res, STATUS_CODES.CREATED, "AI evaluation task created and started", task);
});

export const listTasks = asyncHandler(async (req, res) => {
  const data = await aiAgentService.listTasks(req.query, req.user);
  return sendSuccess(res, STATUS_CODES.OK, "AI Agent tasks retrieved successfully", data);
});

export const getTaskDetail = asyncHandler(async (req, res) => {
  const data = await aiAgentService.getTaskDetail(req.params.taskId, req.user);
  return sendSuccess(res, STATUS_CODES.OK, "AI Agent task details retrieved successfully", data);
});

export const retryTask = asyncHandler(async (req, res) => {
  const task = await aiAgentService.retryTask(req.params.taskId, req.user);
  return sendSuccess(res, STATUS_CODES.OK, "AI Agent task re-queued for execution", task);
});

export const approveTask = asyncHandler(async (req, res) => {
  const { notes } = req.body || {};
  const task = await aiAgentService.approveTask(req.params.taskId, { notes }, req.user);
  return sendSuccess(res, STATUS_CODES.OK, "AI evaluation results approved and finalized", task);
});

export const overrideTaskQuestion = asyncHandler(async (req, res) => {
  const { facultyMarks, overrideReason, comment } = req.body || {};
  const result = await aiAgentService.overrideTaskQuestion(
    req.params.taskId,
    req.params.questionNumber,
    { facultyMarks, overrideReason, comment },
    req.user
  );
  return sendSuccess(res, STATUS_CODES.OK, "Question marks updated successfully", result);
});

export const getSettings = asyncHandler(async (req, res) => {
  const settings = await aiAgentService.getSettings(req.user);
  return sendSuccess(res, STATUS_CODES.OK, "AI Agent settings retrieved successfully", settings);
});

export const updateSettings = asyncHandler(async (req, res) => {
  const settings = await aiAgentService.updateSettings(req.body, req.user);
  return sendSuccess(res, STATUS_CODES.OK, "AI Agent settings updated successfully", settings);
});

export default {
  getOverview,
  getExams,
  getExamWorkspace,
  getExamAnswerSheets,
  startBatchEvaluation,
  createTask,
  listTasks,
  getTaskDetail,
  retryTask,
  approveTask,
  overrideTaskQuestion,
  getSettings,
  updateSettings,
};

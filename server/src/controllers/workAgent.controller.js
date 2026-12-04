import asyncHandler from "../utils/asyncHandler.js";
import { sendSuccess } from "../helpers/response.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import ApiError from "../utils/ApiError.js";
import {
  startWorkAgent,
  getWorkAgentRun,
  getActiveWorkAgent,
  pauseWorkAgent,
  resumeWorkAgent,
  cancelWorkAgent,
} from "../services/workAgent.service.js";

const getRunSnapshot = async (run, user) => {
  if (!run?._id) return run;
  return getWorkAgentRun(run._id, user);
};

export const start = asyncHandler(async (req, res) => {
  const result = await startWorkAgent(req.user);
  return sendSuccess(
    res,
    STATUS_CODES.ACCEPTED || 202,
    result.alreadyRunning ? "Your Work Agent is already running." : "Work Agent started.",
    result
  );
});

export const getActive = asyncHandler(async (req, res) => {
  const result = await getActiveWorkAgent(req.user);
  return sendSuccess(res, STATUS_CODES.OK, "Active Work Agent retrieved.", result);
});

export const getRun = asyncHandler(async (req, res) => {
  const result = await getWorkAgentRun(req.params.runId, req.user);
  if (!result) throw new ApiError(STATUS_CODES.NOT_FOUND, "Work Agent run not found.");
  return sendSuccess(res, STATUS_CODES.OK, "Work Agent progress retrieved.", result);
});

export const pause = asyncHandler(async (req, res) => {
  const result = await pauseWorkAgent(req.params.runId, req.user);
  if (!result) throw new ApiError(STATUS_CODES.CONFLICT, "Work Agent cannot be paused in its current state.");
  return sendSuccess(res, STATUS_CODES.OK, "Work Agent paused.", await getRunSnapshot(result, req.user));
});

export const resume = asyncHandler(async (req, res) => {
  const result = await resumeWorkAgent(req.params.runId, req.user);
  if (!result) throw new ApiError(STATUS_CODES.CONFLICT, "Work Agent cannot be resumed in its current state.");
  return sendSuccess(res, STATUS_CODES.OK, "Work Agent resumed.", await getRunSnapshot(result, req.user));
});

export const cancel = asyncHandler(async (req, res) => {
  const result = await cancelWorkAgent(req.params.runId, req.user);
  if (!result) throw new ApiError(STATUS_CODES.CONFLICT, "Work Agent cannot be cancelled in its current state.");
  return sendSuccess(res, STATUS_CODES.OK, "Work Agent cancelled.", await getRunSnapshot(result, req.user));
});

export default { start, getActive, getRun, pause, resume, cancel };

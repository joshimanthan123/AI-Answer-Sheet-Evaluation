import express from "express";
import authMiddleware from "../middleware/auth.middleware.js";
import { authorize } from "../middleware/role.middleware.js";
import { ROLES } from "../constants/roles.js";
import aiAgentController from "../controllers/aiAgent.controller.js";

const router = express.Router();

router.use(authMiddleware);
router.use(authorize(ROLES.FACULTY, ROLES.ADMIN));

router.get("/overview", aiAgentController.getOverview);
router.get("/exams", aiAgentController.getExams);
router.get("/exams/:examId/workspace", aiAgentController.getExamWorkspace);
router.get("/exams/:examId/answer-sheets", aiAgentController.getExamAnswerSheets);
router.post("/exams/:examId/batch-evaluate", aiAgentController.startBatchEvaluation);

router.get("/tasks", aiAgentController.listTasks);
router.post("/tasks", aiAgentController.createTask);
router.get("/tasks/:taskId", aiAgentController.getTaskDetail);
router.post("/tasks/:taskId/retry", aiAgentController.retryTask);
router.post("/tasks/:taskId/approve", aiAgentController.approveTask);
router.patch("/tasks/:taskId/questions/:questionNumber/override", aiAgentController.overrideTaskQuestion);

router.get("/settings", aiAgentController.getSettings);
router.put("/settings", aiAgentController.updateSettings);

export default router;

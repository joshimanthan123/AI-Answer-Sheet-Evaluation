import apiClient from '../api/axios';

export type AiAgentTaskStatus =
  | 'Pending'
  | 'Processing'
  | 'Completed'
  | 'Failed'
  | 'Review Required';

export interface AiAgentLog {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'success';
  stage: string;
  message: string;
  details?: any;
}

export interface AiAgentTask {
  _id: string;
  facultyId: string;
  examId: any;
  answerSheetId: any;
  studentId: any;
  evaluationId?: string | null;
  status: AiAgentTaskStatus;
  currentStage: string;
  progress: number;
  options: {
    autoRunOcr: boolean;
    reEvaluate: boolean;
    confidenceThreshold: number;
    strictness: 'strict' | 'balanced' | 'lenient';
    useReferenceAnswers: boolean;
  };
  ocrSummary?: {
    ocrStatus: string;
    extractedQuestionCount: number;
    averageOcrConfidence: number;
  };
  rubricSummary?: {
    referenceSource: string;
    questionCount: number;
    totalMaxMarks: number;
  };
  resultSummary?: {
    totalMarksAwarded: number;
    totalMaxMarks: number;
    percentage: number;
    averageConfidence: number;
    questionsEvaluated: number;
    missingConceptsCount: number;
    requiresReview: boolean;
    reviewReasons: string[];
  };
  facultyApproval?: {
    status: 'pending' | 'approved' | 'rejected';
    approvedBy?: string | null;
    approvedAt?: string | null;
    notes?: string;
  };
  attempts: number;
  maxRetries: number;
  lastError?: string | null;
  failedStage?: string | null;
  logs: AiAgentLog[];
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiAgentSettings {
  _id?: string;
  facultyId?: string;
  autoRunOcr: boolean;
  confidenceThreshold: number;
  autoRetryOnFailure: boolean;
  maxRetries: number;
  strictness: 'strict' | 'balanced' | 'lenient';
  useReferenceAnswers: boolean;
}

export interface AiAgentOverview {
  counts: {
    total: number;
    pending: number;
    processing: number;
    completed: number;
    failed: number;
    reviewRequired: number;
    approved: number;
  };
  metrics: {
    averageConfidence: number;
    averageScorePercentage: number;
  };
  recentTasks: AiAgentTask[];
}

export interface ExamWorkspaceCounts {
  total: number;
  pending: number;
  processing: number;
  completed: number;
  failed: number;
  reviewRequired: number;
}

export interface ExamWorkspaceAnswerSheet {
  _id: string;
  student?: {
    _id: string;
    name?: string;
    email?: string;
    rollNumber?: string;
  } | null;
  submissionStatus?: string;
  processingStatus?: string;
  ocrStatus?: string;
  evaluationStatus?: string;
  normalizedOcrStatus: 'Pending' | 'Processing' | 'Completed' | 'Failed';
  normalizedEvaluationStatus: AiAgentTaskStatus;
  marks?: {
    obtainedMarks: number;
    totalMarks: number;
  } | null;
  extractedAnswersCount: number;
  uploadedFileName?: string;
  submittedAt: string;
  activeAgentTaskStatus?: AiAgentTaskStatus | null;
  activeAgentTaskId?: string | null;
  latestTaskId?: string | null;
  latestTaskStatus?: AiAgentTaskStatus | null;
  latestTaskError?: string | null;
}

export interface ExamWorkspaceAnswerKey {
  _id: string;
  fileName: string;
  version: number;
  uploadStatus: string;
  isActive: boolean;
  createdAt: string;
}

export interface ExamWorkspacePreviousYearSheet {
  _id: string;
  academicYear: string;
  description?: string;
  filename: string;
  verificationStatus: string;
  processingStatus: string;
  questionCount: number;
  examId?: string;
  subjectId?: string;
}

export interface ExamWorkspace {
  exam: {
    _id: string;
    title: string;
    subjectName?: string;
    totalMarks?: number;
    questionCount: number;
    status?: string;
    hasEmbeddedModelAnswers?: boolean;
  };
  counts: ExamWorkspaceCounts;
  answerSheets: ExamWorkspaceAnswerSheet[];
  answerKeys: ExamWorkspaceAnswerKey[];
  previousYearSheets: ExamWorkspacePreviousYearSheet[];
}

export interface BatchEvaluationResult {
  batchId: string;
  examId: string;
  answerKeyId?: string | null;
  previousYearAnswerSheetIds: string[];
  summary: {
    totalExamSheets: number;
    queuedCount: number;
    skippedCount: number;
    alreadyCompletedCount: number;
    alreadyProcessingCount: number;
    invalidOrFailedOcrCount: number;
    duplicateCount: number;
  };
  queuedTasks: AiAgentTask[];
  skipped: Array<{
    answerSheetId: string;
    studentName: string;
    fileName: string;
    reason: string;
  }>;
}

export const aiAgentService = {
  async getOverview(): Promise<AiAgentOverview> {
    const res: any = await apiClient.get('/faculty/ai-agent/overview');
    return res.data;
  },

  async getExams(): Promise<any[]> {
    const res: any = await apiClient.get('/faculty/ai-agent/exams');
    return res.data || [];
  },

  async getExamWorkspace(examId: string): Promise<ExamWorkspace> {
    const res: any = await apiClient.get(`/faculty/ai-agent/exams/${examId}/workspace`);
    return res.data;
  },

  async getExamAnswerSheets(examId: string): Promise<any[]> {
    const res: any = await apiClient.get(`/faculty/ai-agent/exams/${examId}/answer-sheets`);
    return res.data || [];
  },

  async startBatchEvaluation(
    examId: string,
    payload: {
      answerKeyId?: string | null;
      previousYearAnswerSheetIds?: string[];
      options?: Partial<AiAgentTask['options']>;
    }
  ): Promise<BatchEvaluationResult> {
    const res: any = await apiClient.post(`/faculty/ai-agent/exams/${examId}/batch-evaluate`, payload);
    return res.data;
  },

  async createTask(payload: {
    examId: string;
    answerSheetId: string;
    options?: Partial<AiAgentTask['options']>;
  }): Promise<AiAgentTask> {
    const res: any = await apiClient.post('/faculty/ai-agent/tasks', payload);
    return res.data;
  },

  async listTasks(params?: {
    status?: string;
    examId?: string;
    approvalStatus?: string;
    page?: number;
    limit?: number;
  }): Promise<{ tasks: AiAgentTask[]; pagination: any }> {
    const res: any = await apiClient.get('/faculty/ai-agent/tasks', { params });
    return res.data;
  },

  async getTaskDetail(taskId: string): Promise<{ task: AiAgentTask; evaluation: any }> {
    const res: any = await apiClient.get(`/faculty/ai-agent/tasks/${taskId}`);
    return res.data;
  },

  async retryTask(taskId: string): Promise<AiAgentTask> {
    const res: any = await apiClient.post(`/faculty/ai-agent/tasks/${taskId}/retry`);
    return res.data;
  },

  async approveTask(taskId: string, notes?: string): Promise<AiAgentTask> {
    const res: any = await apiClient.post(`/faculty/ai-agent/tasks/${taskId}/approve`, { notes });
    return res.data;
  },

  async overrideQuestion(
    taskId: string,
    questionNumber: string | number,
    payload: { facultyMarks: number; overrideReason?: string; comment?: string }
  ): Promise<any> {
    const res: any = await apiClient.patch(
      `/faculty/ai-agent/tasks/${taskId}/questions/${questionNumber}/override`,
      payload
    );
    return res.data;
  },

  async getSettings(): Promise<AiAgentSettings> {
    const res: any = await apiClient.get('/faculty/ai-agent/settings');
    return res.data;
  },

  async updateSettings(payload: Partial<AiAgentSettings>): Promise<AiAgentSettings> {
    const res: any = await apiClient.put('/faculty/ai-agent/settings', payload);
    return res.data;
  },
};

export default aiAgentService;

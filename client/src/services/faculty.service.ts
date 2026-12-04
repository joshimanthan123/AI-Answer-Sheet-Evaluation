import apiClient from '../api/axios';

export interface FacultyQueueItem {
  answerSheetId: string;
  evaluationId?: string | null;
  student: {
    id: string;
    name: string;
    email?: string;
    rollNo?: string;
    department?: string;
  } | null;
  exam: {
    id: string;
    title: string;
    examCode?: string;
    totalMarks?: number;
  } | null;
  subject?: {
    id: string;
    name: string;
    code?: string;
  } | null;
  uploadedFileName?: string;
  submissionType?: string;
  submissionStatus?: string;
  processingStatus?: string;
  ocrStatus?: string;
  ocrProvider?: string;
  evaluationStatus?: string;
  reviewStatus?: string;
  errorMessage?: string;
  evaluationCurrentStep?: string;
  totalAwardedMarks: number;
  totalMaximumMarks: number;
  percentage: number;
  averageConfidence?: number | null;
  lowConfidenceWarningCount: number;
  submittedAt?: string;
  evaluationCompletedAt?: string;
}

export interface WorkAgentTaskSnapshot {
  _id: string;
  answerSheetId?: { _id?: string; uploadedFileName?: string; submissionType?: string } | string;
  type: string;
  status: string;
  stage: string;
  attempts: number;
  requiresFacultyReview?: boolean;
  reviewReason?: string | null;
  result?: Record<string, any> | null;
  lastError?: string | null;
}

export interface WorkAgentSnapshot {
  run: {
    _id: string;
    status: string;
    totalTasks: number;
    completedTasks: number;
    failedTasks: number;
    reviewTasks: number;
    startedAt?: string;
    completedAt?: string | null;
  };
  tasks: WorkAgentTaskSnapshot[];
}

export const facultyService = {
  getActiveWorkAgent: async (): Promise<WorkAgentSnapshot | null> => {
    const response: any = await apiClient.get('/faculty/work-agent/active');
    return response?.data ?? response ?? null;
  },

  startWorkAgent: async (): Promise<WorkAgentSnapshot> => {
    const response: any = await apiClient.post('/faculty/work-agent/start');
    const payload = response?.data ?? response;
    return payload?.data ?? payload;
  },

  getWorkAgentRun: async (runId: string): Promise<WorkAgentSnapshot> => {
    const response: any = await apiClient.get(`/faculty/work-agent/${runId}`);
    const payload = response?.data ?? response;
    return payload?.data ?? payload;
  },

  workAgentAction: async (
    runId: string,
    action: 'pause' | 'resume' | 'cancel'
  ): Promise<WorkAgentSnapshot> => {
    const response: any = await apiClient.post(`/faculty/work-agent/${runId}/${action}`);
    const payload = response?.data ?? response;
    return payload?.data ?? payload;
  },

  getDashboardData: async (subjectId?: string): Promise<any> => {
    const params = subjectId ? { subjectId } : undefined;
    const response: any = await apiClient.get('/faculty/dashboard', { params });
    return response?.data?.data ?? response?.data ?? response;
  },

  getProfile: async (): Promise<any> => {
    const response: any = await apiClient.get('/faculty/profile');
    const payload = response?.data?.data ?? response?.data ?? response;
    return payload?.user ?? payload;
  },

  updateProfile: async (data: { name: string; email: string }): Promise<any> => {
    const response: any = await apiClient.put('/faculty/profile', data);
    const payload = response?.data?.data ?? response?.data ?? response;
    return payload?.user ?? payload;
  },

  changePassword: async (data: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  }): Promise<any> => {
    const response: any = await apiClient.put('/faculty/change-password', data);
    return response?.data ?? response;
  },

  getReviewQueue: async (
    params: {
      status?: string;
      examId?: string;
      studentId?: string;
      page?: number;
      limit?: number;
    } = {}
  ): Promise<{ items: FacultyQueueItem[]; pagination: any }> => {
    const response: any = await apiClient.get('/faculty/review-queue', { params });
    const items = Array.isArray(response?.data)
      ? response.data
      : Array.isArray(response?.data?.data)
        ? response.data.data
        : [];
    const pagination = response?.meta || response?.pagination || {
      total: items.length,
      page: params.page || 1,
      limit: params.limit || 20,
      totalPages: 1,
    };
    return { items, pagination };
  },

  getPendingEvaluations: async (params: Record<string, any> = {}): Promise<any[]> => {
    const { items } = await facultyService.getReviewQueue({ limit: 50, ...params });
    return items.map((ev) => ({
      id: ev.answerSheetId,
      answerSheetId: ev.answerSheetId,
      evaluationId: ev.evaluationId || ev.answerSheetId,
      studentName: ev.student?.name || 'Unknown Student',
      studentRollNo: ev.student?.rollNo || '',
      examId: ev.exam?.id || '',
      examTitle: ev.exam?.title || 'Untitled Exam',
      subjectName: ev.subject?.name || ev.exam?.title || 'Unknown Subject',
      subjectCode: ev.subject?.code || '',
      fileName: ev.uploadedFileName || (ev.submissionType === 'DIGITAL' ? 'Digital Answer Pad' : 'AnswerSheet.pdf'),
      submissionType: ev.submissionType || 'UPLOAD',
      submissionStatus: ev.submissionStatus || '',
      ocrStatus: ev.ocrStatus || '',
      evaluationStatus: ev.evaluationStatus || '',
      reviewStatus: ev.reviewStatus || '',
      errorMessage: ev.errorMessage || '',
      averageConfidence: ev.averageConfidence,
      lowConfidenceWarningCount: ev.lowConfidenceWarningCount || 0,
      totalAwardedMarks: ev.totalAwardedMarks ?? 0,
      totalMaximumMarks: ev.totalMaximumMarks ?? 0,
      percentage: ev.percentage ?? 0,
      submittedAt: ev.submittedAt,
    }));
  },

  getSubmissions: async (params: Record<string, any> = {}): Promise<{ items: any[]; pagination: any }> => {
    const response: any = await apiClient.get('/faculty/submissions', { params });
    const items = Array.isArray(response?.data)
      ? response.data
      : Array.isArray(response?.data?.data)
        ? response.data.data
        : [];
    const pagination = response?.meta || response?.pagination || {
      total: items.length,
      page: 1,
      limit: 20,
      totalPages: 1,
    };
    return { items, pagination };
  },

  getStudentsList: async (): Promise<any[]> => {
    const response: any = await apiClient.get('/faculty/students');
    const students = Array.isArray(response?.data)
      ? response.data
      : Array.isArray(response?.data?.data)
        ? response.data.data
        : [];
    return students.map((s: any) => ({
      id: s._id || s.id,
      name: s.name,
      email: s.email,
      rollNo: s.rollNo || '',
      department: s.department || 'Not Specified',
      semester: s.semester || '',
    }));
  },

  uploadModelAnswer: async (
    file: File,
    subjectId: string,
    examId: string,
    _questions?: any[]
  ): Promise<any> => {
    const formData = new FormData();
    formData.append('file', file);
    if (examId) formData.append('examId', examId);
    if (subjectId) formData.append('subjectId', subjectId);
    formData.append(
      'academicYear',
      `${new Date().getFullYear()}-${(new Date().getFullYear() + 1).toString().slice(-2)}`
    );
    formData.append('description', 'Uploaded via Model Answers Configurator');

    const { referenceAnswerService } = await import('./referenceAnswer.service');
    return referenceAnswerService.uploadReference(formData);
  },

  approveReview: async (answerSheetId: string): Promise<any> => {
    const response: any = await apiClient.post(`/faculty/answer-sheets/${answerSheetId}/approve-review`);
    return response?.data ?? response;
  },

  rejectReview: async (answerSheetId: string, reason?: string): Promise<any> => {
    const response: any = await apiClient.post(`/faculty/answer-sheets/${answerSheetId}/reject-review`, { reason });
    return response?.data ?? response;
  },

  finalizeReview: async (answerSheetId: string): Promise<any> => {
    const response: any = await apiClient.post(`/faculty/answer-sheets/${answerSheetId}/finalize-student`);
    return response?.data ?? response;
  },

  publishResults: async (payload: { examId?: string; answerSheetId?: string }): Promise<any> => {
    const response: any = await apiClient.post('/faculty/results/publish', payload);
    return response?.data ?? response;
  },
};

export default facultyService;

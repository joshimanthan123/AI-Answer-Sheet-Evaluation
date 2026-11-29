import api from '../api/axios';

export interface HistoricalEvaluationRecord {
  _id: string;
  sourceAnswerSheetId?: string;
  sourceAnswerId?: string;
  academicYear: string;
  subject: {
    id?: string;
    name: string;
    code?: string;
  };
  exam: {
    id?: string;
    name: string;
  };
  examName?: string;
  questionNumber: number;
  questionId?: string;
  questionText: string;
  studentAnswer: string;
  ocrText: string;
  modelAnswer: string;
  maxMarks: number;
  marksAwarded: number;
  rubric: any[];
  evaluationConfigVersion: number;
  referenceStatus: 'pending_review' | 'approved' | 'rejected' | 'archived';
  statusComment?: string;
  approvedBy?: any;
  approvedAt?: string;
  createdBy?: any;
  createdAt: string;
  updatedAt: string;
}

export interface HistoricalFilterParams {
  subjectId?: string;
  academicYear?: string;
  examId?: string;
  questionNumber?: number | string;
  referenceStatus?: string;
  page?: number;
  limit?: number;
}

export const historicalEvaluationService = {
  /**
   * Create historical reference snapshot from finalized answer sheet
   */
  createReference: async (answerSheetId: string, answerIds: string[]) => {
    const res: any = await api.post('/historical-evaluations', {
      answerSheetId,
      answerIds,
    });
    return res?.data ?? res;
  },

  /**
   * Get filtered historical references
   */
  getReferences: async (params?: HistoricalFilterParams) => {
    const res: any = await api.get('/historical-evaluations', { params });
    const payload = res?.data ?? res;
    if (payload && Array.isArray(payload.references)) {
      return payload;
    }
    if (payload?.data && Array.isArray(payload.data.references)) {
      return payload.data;
    }
    return { references: Array.isArray(payload) ? payload : [], pagination: { total: 0, page: 1, limit: 15, totalPages: 1 } };
  },

  /**
   * Get single reference detail by ID
   */
  getReferenceById: async (id: string) => {
    const res: any = await api.get(`/historical-evaluations/${id}`);
    return res?.data?.data ?? res?.data ?? res;
  },

  /**
   * Update reference status (approved, rejected, archived)
   */
  updateStatus: async (id: string, status: 'approved' | 'rejected' | 'archived', comment?: string) => {
    const res: any = await api.patch(`/historical-evaluations/${id}/status`, {
      status,
      comment,
    });
    return res?.data?.data ?? res?.data ?? res;
  },

  /**
   * Get question reference evidence and borderline status
   */
  getQuestionReferenceEvidence: async (answerSheetId: string, questionId: string) => {
    const res: any = await api.get(`/v1/evaluation/answersheet/${answerSheetId}/questions/${questionId}/references`);
    return res?.data?.data ?? res?.data ?? res;
  },

  /**
   * Trigger reference-aware evaluation for a specific question
   */
  triggerReferenceAwareEvaluation: async (answerSheetId: string, questionId: string) => {
    const res: any = await api.post(`/v1/evaluation/answersheet/${answerSheetId}/questions/${questionId}/reference-aware`);
    return res?.data?.data ?? res?.data ?? res;
  },
};

export default historicalEvaluationService;

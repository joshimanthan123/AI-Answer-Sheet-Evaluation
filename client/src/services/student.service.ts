import { Student, AnswerSheet, Evaluation, Feedback } from '../types';
import apiClient from '../api/axios';

export const studentService = {
  getDashboardData: async (): Promise<any> => {
    const response = await apiClient.get<any, any>('/student/dashboard');
    return response.data?.data || response.data;
  },

  getProfile: async (studentId: string = 'stud-1'): Promise<any> => {
    const response = await apiClient.get<any, any>('/student/profile');
    return response.data?.user || response.data;
  },

  updateProfile: async (data: FormData | { name: string; profilePhoto?: string }): Promise<any> => {
    const headers = data instanceof FormData ? { 'Content-Type': 'multipart/form-data' } : {};
    const response = await apiClient.patch<any, any>('/student/profile', data, { headers });
    return response.data?.user || response.data;
  },

  getEvaluations: async (): Promise<any[]> => {
    const response = await apiClient.get('/student/results');
    const raw = response.data?.data || response.data || [];
    const results = Array.isArray(raw) ? raw : (Array.isArray(raw.results) ? raw.results : []);
    return results.map((res: any) => ({
      id: res.answerSheetId || res.id || res._id,
      fileName: res.uploadedFileName || 'Optical Scan Paper.pdf',
      subjectName: res.subjectName || res.course || 'Unknown Subject',
      examName: res.examName || 'Semester Placement',
      status: res.status === 'approved' || res.status === 'finalized' ? 'evaluated' : 'pending',
      inkColor: 'blue',
      scanDpi: 300,
      evaluationId: res.evaluationId || res.answerSheetId || res.id || res._id
    }));
  },

  getResults: async (): Promise<any[]> => {
    const response = await apiClient.get('/student/results');
    const raw = response.data?.data || response.data || [];
    const records = Array.isArray(raw) ? raw : (Array.isArray(raw.results) ? raw.results : []);
    return records.map((res: any) => {
      const finalScore = res.totalFinalMarks !== undefined ? res.totalFinalMarks : (res.finalScore ?? res.obtainedMarks ?? 0);
      const totalScore = res.maximumMarks !== undefined ? res.maximumMarks : (res.totalScore ?? res.totalMarks ?? 100);
      const percentage = res.percentage !== undefined
        ? Number(res.percentage)
        : (totalScore > 0 ? Number(((finalScore / totalScore) * 100).toFixed(1)) : 0);
      return {
        id: res.answerSheetId || res.id || res._id,
        answerSheetId: res.answerSheetId || res.id || res._id,
        evaluationId: res.evaluationId || res.id || res._id,
        examId: res.examId,
        examName: res.examName || res.examTitle || 'Examination',
        subjectName: res.subjectName || res.course || 'Subject',
        subjectCode: res.subjectCode || '',
        finalScore,
        totalScore,
        grade: res.grade || 'N/A',
        date: res.publishedAt ? new Date(res.publishedAt).toLocaleDateString() : (res.date || 'N/A'),
        status: res.status || 'approved',
        resultStatus: res.resultStatus || (percentage >= 40 ? 'PASS' : 'FAIL'),
        percentage
      };
    });
  },

  getResultDetails: async (answerSheetId: string): Promise<any> => {
    const response = await apiClient.get(`/student/results/${answerSheetId}`);
    return response.data?.data || response.data;
  },

  requestReevaluation: async (evaluationId: string): Promise<{ message: string }> => {
    const response = await apiClient.post(`/student/results/${evaluationId}/reevaluate`);
    return response.data?.data || response.data;
  },

  getExams: async (params?: {
    status?: string;
    page?: number;
    limit?: number;
    search?: string;
  }): Promise<any> => {
    let response: any;
    try {
      response = await apiClient.get('/student/exams', { params });
    } catch {
      response = await apiClient.get('/exams', { params });
    }
    const payload = response?.data;
    const rawList = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.exams)
      ? payload.exams
      : Array.isArray(response?.exams)
      ? response.exams
      : [];
    const normalizedList = rawList.map((ex: any) => ({
      ...ex,
      id: ex.id || ex._id,
      _id: ex._id || ex.id,
      title: ex.title || ex.name || 'Untitled Exam',
      name: ex.name || ex.title || 'Untitled Exam',
      subject: typeof ex.subject === 'object' && ex.subject !== null
        ? (ex.subject.name || ex.subjectName || 'General')
        : (ex.subject || ex.subjectName || 'General'),
      subjectObj: typeof ex.subject === 'object' ? ex.subject : null,
      subjectName: ex.subjectName || (typeof ex.subject === 'object' ? ex.subject?.name : ex.subject) || 'General',
      subjectCode: ex.subjectCode || (typeof ex.subject === 'object' ? ex.subject?.code : '') || 'EXAM'
    }));
    const pagination = payload?.pagination || response?.meta || response?.pagination || {
      total: normalizedList.length,
      page: params?.page || 1,
      limit: params?.limit || 10,
      totalPages: Math.max(1, Math.ceil(normalizedList.length / (params?.limit || 10)))
    };
    const hybrid: any = [...normalizedList];
    hybrid.success = response?.success !== false;
    hybrid.exams = normalizedList;
    hybrid.data = normalizedList;
    hybrid.pagination = pagination;
    return hybrid;
  },

  getExamById: async (examId: string): Promise<any> => {
    const response = await apiClient.get(`/student/exams/${examId}`);
    return response.data?.data || response.data;
  },

  getExamEligibility: async (examId: string): Promise<any> => {
    const response = await apiClient.get(`/student/exams/${examId}/eligibility`);
    return response.data?.data || response.data;
  },

  getExamWorkspace: async (examId: string): Promise<any> => {
    const response = await apiClient.get(`/student/exams/${examId}/workspace`);
    return response.data?.data || response.data;
  },

  startExam: async (examId: string): Promise<any> => {
    const response = await apiClient.post(`/student/exams/${examId}/start`);
    return response.data?.data || response.data;
  },

  autosaveExamAnswer: async (examId: string, payload: any): Promise<any> => {
    const response = await apiClient.patch(`/student/exams/${examId}/autosave`, payload);
    return response.data?.data || response.data;
  },

  submitExam: async (examId: string, payload?: any): Promise<any> => {
    const response = await apiClient.post(`/student/exams/${examId}/submit`, payload || {});
    return response.data?.data || response.data;
  },

  getSubmissionStatus: async (examId: string): Promise<any> => {
    const response = await apiClient.get(`/student/exams/${examId}/submission-status`);
    return response.data?.data || response.data;
  },

  getExamResult: async (examId: string): Promise<any> => {
    const response = await apiClient.get(`/student/exams/${examId}/result`);
    return response.data?.data || response.data;
  }
};

export default studentService;

import axiosInstance from '../api/axios';
import { API_ENDPOINTS } from '../api/endpoints';

export interface CalibrationSummary {
  hasData: boolean;
  message?: string;
  totalReviewed: number;
  approvedCount: number;
  modifiedCount: number;
  rejectedCount: number;
  averageAiMarks: number;
  averageFacultyMarks: number;
  averageAbsoluteDifference: number;
  averageDifference: number;
  modificationRate: number;
  confidenceDistribution: Array<{
    range: string;
    count: number;
    percentage: number;
  }>;
}

export interface QuestionCalibrationItem {
  examTitle: string;
  questionNumber: string;
  totalReviews: number;
  approvedCount: number;
  modifiedCount: number;
  aiAverageMarks: number;
  facultyAverageMarks: number;
  averageDifference: number;
  modificationRate: number;
}

export interface ConfidenceVsCorrectionItem {
  confidenceRange: string;
  reviews: number;
  modified: number;
  modificationRate: number;
}

export interface ReferenceEffectAnalysis {
  hasData: boolean;
  message?: string;
  note?: string;
  referenceUsed: { reviewed: number; modified: number; modificationRate: number };
  referenceNotUsed: { reviewed: number; modified: number; modificationRate: number };
}

export interface CalibrationInsights {
  hasData: boolean;
  message?: string;
  totalRecords?: number;
  insights: string[];
  recommendations: string[];
}

export interface LearningFeedbackItem {
  _id: string;
  evaluationId: string;
  examId?: { _id: string; title: string };
  subjectId?: { _id: string; name: string; code: string };
  questionNumber: string;
  studentId?: { _id: string; name: string; rollNo: string };
  aiMarks: number;
  finalMarks: number;
  maximumMarks: number;
  difference: number;
  reviewStatus: string;
  reviewCategory: string;
  reason: string;
  comment?: string;
  matchedConcepts?: string[];
  missingConcepts?: string[];
  referenceUsed: boolean;
  aiConfidence: number;
  approvedForLearning: boolean;
  createdBy?: { _id: string; name: string; role: string };
  createdAt: string;
}

export interface ReviewHistoryItem {
  evaluationId: string;
  reviewStatus: string;
  auditHistory: Array<{
    action: string;
    questionNumber?: string;
    previousValue?: any;
    newValue?: any;
    comment?: string;
    changedBy?: { name: string; email: string; role: string };
    changedAt: string;
  }>;
  feedbackRecords: LearningFeedbackItem[];
}

class CalibrationService {
  async getSummary(params?: Record<string, any>): Promise<CalibrationSummary> {
    const response: any = await axiosInstance.get(API_ENDPOINTS.CALIBRATION.SUMMARY, { params });
    return response?.data?.data ?? response?.data ?? response;
  }

  async getByQuestion(params?: Record<string, any>): Promise<{ hasData: boolean; message?: string; questions: QuestionCalibrationItem[] }> {
    const response: any = await axiosInstance.get(API_ENDPOINTS.CALIBRATION.BY_QUESTION, { params });
    return response?.data?.data ?? response?.data ?? response;
  }

  async getByConfidence(params?: Record<string, any>): Promise<{ hasData: boolean; message?: string; ranges: ConfidenceVsCorrectionItem[] }> {
    const response: any = await axiosInstance.get(API_ENDPOINTS.CALIBRATION.BY_CONFIDENCE, { params });
    return response?.data?.data ?? response?.data ?? response;
  }

  async getReferenceImpact(params?: Record<string, any>): Promise<ReferenceEffectAnalysis> {
    const response: any = await axiosInstance.get(API_ENDPOINTS.CALIBRATION.REFERENCE_IMPACT, { params });
    return response?.data?.data ?? response?.data ?? response;
  }

  async getInsights(params?: Record<string, any>): Promise<CalibrationInsights> {
    const response: any = await axiosInstance.get(API_ENDPOINTS.CALIBRATION.INSIGHTS, { params });
    return response?.data?.data ?? response?.data ?? response;
  }

  async getLearningFeedback(params?: Record<string, any>): Promise<{ items: LearningFeedbackItem[]; total: number; page: number; totalPages: number }> {
    const response: any = await axiosInstance.get(API_ENDPOINTS.CALIBRATION.FEEDBACK, { params });
    const rawItems = Array.isArray(response?.data)
      ? response.data
      : Array.isArray(response?.data?.data)
        ? response.data.data
        : Array.isArray(response?.data?.items)
          ? response.data.items
          : [];
    const meta = response?.meta || response?.pagination || response?.data?.pagination || {};
    return {
      items: rawItems,
      total: meta.total ?? rawItems.length,
      page: meta.page ?? 1,
      totalPages: meta.totalPages ?? 1,
    };
  }

  async updateLearningApproval(id: string, approvedForLearning: boolean): Promise<LearningFeedbackItem> {
    const response: any = await axiosInstance.put(API_ENDPOINTS.CALIBRATION.APPROVAL(id), { approvedForLearning });
    return response?.data?.data ?? response?.data ?? response;
  }

  async getReviewHistory(evaluationId: string): Promise<ReviewHistoryItem> {
    const response: any = await axiosInstance.get(API_ENDPOINTS.CALIBRATION.REVIEW_HISTORY(evaluationId));
    return response?.data?.data ?? response?.data ?? response;
  }
}

export const calibrationService = new CalibrationService();
export default calibrationService;

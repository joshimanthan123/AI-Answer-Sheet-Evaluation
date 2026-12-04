import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useNotifications } from '../../context/NotificationContext';
import apiClient from '../../api/axios';
import { facultyService } from '../../services/faculty.service';
import { examService, Exam } from '../../services/exam.service';
import { answerSheetService } from '../../services/answerSheet.service';
import { getErrorMessage } from '../../utils/fileDownload';
import { useFacultyRealtimeUpdates } from '../../hooks/useFacultyRealtimeUpdates';

interface QueueItem {
  id: string;
  evaluationId?: string | null;
  studentName: string;
  enrollmentNumber?: string;
  studentEmail?: string;
  examTitle: string;
  subjectCode?: string;
  submissionType: string;
  uploadedFileName?: string;
  submittedAt: string;
  canonicalStatus?: string;
  processingStatus: string;
  ocrStatus: string;
  ocrProvider?: string;
  hasLowConfidenceOcr?: boolean;
  lowConfidenceQuestions?: number[];
  evaluationStatus: string;
  reviewStatus: string;
  evaluationCurrentStep?: string;
  errorMessage?: string | null;
  averageConfidence?: number | null;
  totalAwardedMarks?: number | null;
  totalMaximumMarks?: number | null;
  percentage?: number | null;
}

const STATUS_TABS = [
  { key: 'ALL', label: 'All Submissions' },
  { key: 'PROCESSING', label: 'Processing' },
  { key: 'READY_FOR_FACULTY_REVIEW', label: 'Ready for Review' },
  { key: 'AWAITING_ANSWER_KEY', label: 'Awaiting Answer Key' },
  { key: 'FAILED', label: 'Failed' },
  { key: 'COMPLETED', label: 'Finalized' },
] as const;

const formatConfidence = (val?: number | null): string => {
  if (typeof val !== 'number' || Number.isNaN(val)) return 'N/A';
  const pct = val <= 1 ? val * 100 : val;
  return `${Math.round(Math.min(100, Math.max(0, pct)))}%`;
};

export const EvaluationQueue: React.FC = () => {
  const { addToast } = useNotifications();
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [examFilter, setExamFilter] = useState<string>('');
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyMap, setBusyMap] = useState<Record<string, string>>({});
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('');

  useEffect(() => {
    examService
      .getExams()
      .then((list) => setExams(Array.isArray(list) ? list : []))
      .catch(() => setExams([]));
  }, []);

  const fetchQueue = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const res = await facultyService.getReviewQueue({
        status: statusFilter,
        examId: examFilter || undefined,
        limit: 50,
      });

      const items = Array.isArray(res?.items) ? res.items : [];
      const formatted: QueueItem[] = items.map((item: any) => ({
        id: item.answerSheetId || item._id || item.id,
        evaluationId: item.evaluationId || null,
        studentName: item.student?.name || 'Student',
        enrollmentNumber: item.enrollmentNumber || item.student?.rollNo || '',
        studentEmail: item.student?.email || '',
        examTitle: item.exam?.title || 'Untitled Exam',
        subjectCode: item.subject?.code || item.subject?.name || '',
        submissionType: item.submissionType || 'UPLOAD',
        uploadedFileName: item.uploadedFileName || '',
        submittedAt: item.submittedAt || item.updatedAt || item.createdAt || '',
        canonicalStatus: item.canonicalStatus || item.submissionStatus || 'Submitted',
        processingStatus: item.processingStatus || 'UPLOADED',
        ocrStatus: item.ocrStatus || 'PENDING',
        ocrProvider: item.ocrProvider || '',
        hasLowConfidenceOcr: Boolean(item.hasLowConfidenceOcr),
        lowConfidenceQuestions: Array.isArray(item.lowConfidenceQuestions) ? item.lowConfidenceQuestions : [],
        evaluationStatus: item.evaluationStatus || 'PENDING',
        reviewStatus: item.reviewStatus || 'PENDING',
        evaluationCurrentStep: item.evaluationCurrentStep || '',
        errorMessage: item.errorMessage || null,
        averageConfidence: typeof item.averageConfidence === 'number' ? item.averageConfidence : null,
        totalAwardedMarks: typeof item.totalAwardedMarks === 'number' ? item.totalAwardedMarks : null,
        totalMaximumMarks: typeof item.totalMaximumMarks === 'number' ? item.totalMaximumMarks : null,
        percentage: typeof item.percentage === 'number' ? item.percentage : null,
      }));

      setQueue(formatted);
      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    } catch (err: any) {
      if (!silent) {
        addToast(getErrorMessage(err, 'Failed to sync evaluation queue from server.'), 'error');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [statusFilter, examFilter, addToast]);

  useEffect(() => {
    fetchQueue(false);
  }, [fetchQueue]);

  useFacultyRealtimeUpdates(() => {
    fetchQueue(true);
  }, autoRefresh);

  // Poll every 10s only when autoRefresh is enabled and there are active processing items
  useEffect(() => {
    if (!autoRefresh) return;
    const hasActive = queue.some((q) =>
      ['PROCESSING', 'QUEUED', 'OCR_PROCESSING', 'EXTRACTING_TEXT', 'UPLOADED', 'PENDING'].includes(q.processingStatus) ||
      ['EVALUATING', 'IN_PROGRESS', 'QUEUED_FOR_EVALUATION', 'HWR_PROCESSING', 'PROCESSING'].includes(q.evaluationStatus)
    );
    if (!hasActive) return;

    const timer = setInterval(() => {
      fetchQueue(true);
    }, 10000);
    return () => clearInterval(timer);
  }, [autoRefresh, queue, fetchQueue]);

  const handleRetryOcr = async (itemId: string) => {
    try {
      setBusyMap((prev) => ({ ...prev, [itemId]: 'ocr' }));
      await answerSheetService.retryAnswerSheet(itemId);
      addToast('OCR & extraction retry triggered on backend worker.', 'success');
      await fetchQueue(true);
    } catch (err: any) {
      addToast(getErrorMessage(err, 'Failed to retry OCR processing.'), 'error');
    } finally {
      setBusyMap((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
    }
  };

  const handleTriggerEvaluation = async (itemId: string) => {
    try {
      setBusyMap((prev) => ({ ...prev, [itemId]: 'eval' }));
      await apiClient.post(`/v1/answer-sheets/${itemId}/evaluate`);
      addToast('AI evaluation pipeline queued on backend server.', 'success');
      await fetchQueue(true);
    } catch (err: any) {
      addToast(getErrorMessage(err, 'Failed to trigger AI evaluation.'), 'error');
    } finally {
      setBusyMap((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
    }
  };

  const getBadgeStyle = (status: string) => {
    const s = (status || '').toUpperCase();
    if (s.includes('FAIL') || s.includes('ERROR')) return 'bg-red-100 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-300';
    if (['COMPLETED', 'FINALIZED', 'APPROVED', 'EVALUATION_COMPLETED', 'FINAL_APPROVED', 'PUBLISHED', 'OCR_COMPLETED'].includes(s)) {
      return 'bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300';
    }
    if (s.includes('READY') || s.includes('REVIEW') || s.includes('AWAITING')) {
      return 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300';
    }
    if (s.includes('PROCESS') || s.includes('EVALUAT') || s.includes('QUEUE') || s.includes('EXTRACT')) {
      return 'bg-indigo-100 text-indigo-700 border-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-300';
    }
    return 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300';
  };

  const formatDateTime = (dateStr: string) => {
    if (!dateStr) return '—';
    try {
      const d = new Date(dateStr);
      return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '—';
    }
  };

  const counts = {
    total: queue.length,
    failed: queue.filter((q) => q.processingStatus === 'FAILED' || q.evaluationStatus === 'FAILED' || q.ocrStatus === 'FAILED').length,
    processing: queue.filter((q) =>
      ['PROCESSING', 'OCR_PROCESSING', 'EXTRACTING_TEXT', 'QUEUED'].includes(q.processingStatus) ||
      ['EVALUATING', 'IN_PROGRESS', 'QUEUED_FOR_EVALUATION'].includes(q.evaluationStatus)
    ).length,
    ready: queue.filter((q) => ['READY_FOR_FACULTY_REVIEW', 'REVIEW_IN_PROGRESS'].includes(q.reviewStatus)).length,
  };

  return (
    <div className="flex flex-col gap-6 text-left animate-fade-in pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-on-surface font-display">Evaluation Pipeline Queue</h2>
          <p className="text-sm text-on-surface-variant mt-1">
            Track live OCR extraction, digital answer sheet parsing, and AI grading jobs across your exams.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {lastSyncedAt && (
            <span className="text-[11px] text-outline font-semibold">Last synced: {lastSyncedAt}</span>
          )}
          <label className="flex items-center gap-2 text-xs font-semibold text-on-surface-variant cursor-pointer bg-surface-container px-3 py-1.5 rounded-xl border border-outline-variant/30">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="rounded border-outline-variant text-primary focus:ring-primary"
            />
            Auto-refresh (10s)
          </label>
          <button
            onClick={() => fetchQueue(false)}
            disabled={loading}
            className="px-3.5 py-2 bg-primary text-on-primary rounded-xl text-xs font-bold flex items-center gap-1.5 hover:opacity-95 transition-all cursor-pointer disabled:opacity-60"
          >
            <span className={`material-symbols-outlined text-sm ${loading ? 'animate-spin' : ''}`}>refresh</span>
            Refresh Queue
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-card p-4 rounded-2xl border border-outline-variant/20 bg-white dark:bg-surface-container">
          <span className="text-[10px] font-bold uppercase tracking-wider text-outline">Visible Items</span>
          <p className="text-2xl font-black text-on-surface mt-1">{counts.total}</p>
        </div>
        <div className="glass-card p-4 rounded-2xl border border-outline-variant/20 bg-white dark:bg-surface-container">
          <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600">Actively Processing</span>
          <p className="text-2xl font-black text-indigo-600 mt-1">{counts.processing}</p>
        </div>
        <div className="glass-card p-4 rounded-2xl border border-outline-variant/20 bg-white dark:bg-surface-container">
          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600">Ready for Review</span>
          <p className="text-2xl font-black text-amber-600 mt-1">{counts.ready}</p>
        </div>
        <div className="glass-card p-4 rounded-2xl border border-outline-variant/20 bg-white dark:bg-surface-container">
          <span className="text-[10px] font-bold uppercase tracking-wider text-red-600">Failed / Needs Retry</span>
          <p className="text-2xl font-black text-red-600 mt-1">{counts.failed}</p>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="glass-card p-4 rounded-2xl border border-outline-variant/20 bg-white dark:bg-surface-container flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap gap-2">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setStatusFilter(tab.key)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                statusFilter === tab.key
                  ? 'bg-primary text-on-primary shadow-sm'
                  : 'bg-surface-container text-on-surface-variant hover:bg-surface-container-high'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <select
          value={examFilter}
          onChange={(e) => setExamFilter(e.target.value)}
          className="px-3 py-2 border border-outline-variant/30 rounded-xl bg-surface-container text-xs font-semibold text-on-surface cursor-pointer focus:outline-none focus:border-primary"
        >
          <option value="">All Exams</option>
          {exams.map((ex) => (
            <option key={ex.id} value={ex.id}>
              {ex.examCode ? `${ex.examCode} — ` : ''}{ex.title}
            </option>
          ))}
        </select>
      </div>

      {/* Queue Table */}
      <div className="glass-card rounded-2xl border border-outline-variant/20 overflow-hidden bg-white dark:bg-surface-container shadow-sm">
        {loading && queue.length === 0 ? (
          <div className="p-14 text-center text-on-surface-variant text-xs flex flex-col items-center gap-2">
            <span className="material-symbols-outlined animate-spin text-2xl text-primary">progress_activity</span>
            Loading live pipeline records...
          </div>
        ) : queue.length === 0 ? (
          <div className="p-14 text-center text-on-surface-variant text-xs flex flex-col items-center gap-2">
            <span className="material-symbols-outlined text-4xl text-outline">inbox</span>
            <p className="font-bold text-sm text-on-surface">No Submissions Found</p>
            <p className="text-xs text-outline max-w-md">
              No student submissions match the current queue filter. Submitted answer sheets (PDF, image uploads, or digital answer pad responses) appear here automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto custom-scrollbar text-xs">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-container text-on-surface-variant font-bold border-b border-outline-variant/20 text-[10px] uppercase tracking-wider">
                  <th className="p-4 pl-6">Student & Submission</th>
                  <th className="p-4">Exam / Subject</th>
                  <th className="p-4">OCR & Extraction</th>
                  <th className="p-4">AI Evaluation</th>
                  <th className="p-4 text-center">Score / Confidence</th>
                  <th className="p-4 pr-6 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/10">
                {queue.map((item) => {
                  const isBusy = Boolean(busyMap[item.id]);
                  const hasFailed =
                    item.canonicalStatus === 'OCR Failed' ||
                    item.canonicalStatus === 'Evaluation Failed' ||
                    String(item.processingStatus).toUpperCase() === 'FAILED' ||
                    String(item.ocrStatus).toUpperCase() === 'FAILED' ||
                    String(item.evaluationStatus).toUpperCase().includes('FAILED');

                  return (
                    <tr key={item.id} className="hover:bg-primary/5 transition-colors align-top">
                      <td className="p-4 pl-6">
                        <div className="font-bold text-on-surface">
                          {item.studentName}
                          {item.enrollmentNumber ? <span className="text-[11px] font-semibold text-outline ml-1.5">({item.enrollmentNumber})</span> : null}
                        </div>
                        <div className="mt-1">
                          <span className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold ${getBadgeStyle(item.canonicalStatus || item.processingStatus)}`}>
                            {item.canonicalStatus || item.processingStatus}
                          </span>
                        </div>
                        <div className="text-[10px] text-outline mt-1 flex items-center gap-1.5 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded bg-surface-container font-bold uppercase text-[9px]">
                            {item.submissionType}
                          </span>
                          <span className="truncate max-w-[180px]" title={item.uploadedFileName || ''}>
                            {item.uploadedFileName || (item.submissionType === 'DIGITAL' ? 'Digital Answer Pad' : 'Answer Sheet')}
                          </span>
                        </div>
                        <div className="text-[10px] text-outline mt-1">{formatDateTime(item.submittedAt)}</div>
                      </td>

                      <td className="p-4">
                        <div className="font-semibold text-on-surface">{item.examTitle}</div>
                        {item.subjectCode && (
                          <div className="text-[10px] text-outline mt-0.5">{item.subjectCode}</div>
                        )}
                      </td>

                      <td className="p-4">
                        <span className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${getBadgeStyle(item.ocrStatus || item.processingStatus)}`}>
                          {item.ocrStatus || item.processingStatus}
                        </span>
                        {item.ocrProvider && (
                          <div className="text-[10px] text-outline mt-1">Engine: {item.ocrProvider}</div>
                        )}
                        {item.hasLowConfidenceOcr && (
                          <div className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-bold">
                            Unclear Handwriting {item.lowConfidenceQuestions?.length ? `(Q${item.lowConfidenceQuestions.join(', Q')})` : ''}
                          </div>
                        )}
                        {item.errorMessage && (
                          <div className="mt-1.5 p-2 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200/70 text-[10px] text-red-700 dark:text-red-300 max-w-[240px]">
                            {item.errorMessage}
                          </div>
                        )}
                      </td>

                      <td className="p-4">
                        <span className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${getBadgeStyle(item.evaluationStatus)}`}>
                          {item.evaluationStatus.replace(/_/g, ' ')}
                        </span>
                        <div className="text-[10px] text-outline mt-1">
                          Review: <span className="font-semibold text-on-surface">{item.reviewStatus.replace(/_/g, ' ')}</span>
                        </div>
                        {item.evaluationCurrentStep && (
                          <div className="text-[10px] text-outline mt-0.5">Step: {item.evaluationCurrentStep}</div>
                        )}
                      </td>

                      <td className="p-4 text-center">
                        <div className="font-black text-on-surface text-sm">
                          {item.totalAwardedMarks !== null && item.totalMaximumMarks !== null
                            ? `${item.totalAwardedMarks} / ${item.totalMaximumMarks}`
                            : '—'}
                        </div>
                        <div className="text-[10px] text-outline mt-0.5">
                          {item.percentage != null ? `${Math.round(item.percentage)}% • ` : ''}
                          Conf: {formatConfidence(item.averageConfidence)}
                        </div>
                      </td>

                      <td className="p-4 pr-6 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <Link
                            to={`/faculty/answer-sheets/${item.id}`}
                            className="px-2.5 py-1.5 bg-surface-container hover:bg-surface-container-high border border-outline-variant/30 rounded-lg font-bold text-[10px] text-on-surface"
                            title="Inspect scanned sheet & extracted OCR text"
                          >
                            Inspect
                          </Link>

                          <Link
                            to={`/faculty/pending/${item.id}`}
                            className="px-2.5 py-1.5 bg-secondary text-on-secondary rounded-lg font-bold text-[10px] hover:opacity-90"
                            title="Open faculty review & grading workspace"
                          >
                            Review
                          </Link>

                          {hasFailed && (
                            <button
                              onClick={() => handleRetryOcr(item.id)}
                              disabled={isBusy}
                              className="px-2.5 py-1.5 bg-amber-600 text-white rounded-lg font-bold text-[10px] hover:bg-amber-700 cursor-pointer disabled:opacity-60"
                            >
                              {busyMap[item.id] === 'ocr' ? 'Reprocessing...' : 'Reprocess'}
                            </button>
                          )}

                          <button
                            onClick={() => handleTriggerEvaluation(item.id)}
                            disabled={isBusy}
                            className="px-2.5 py-1.5 bg-primary text-on-primary rounded-lg font-bold text-[10px] hover:opacity-90 cursor-pointer disabled:opacity-60"
                          >
                            {busyMap[item.id] === 'eval' ? 'Queuing...' : item.evaluationId ? 'Re-evaluate' : 'Run AI Eval'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default EvaluationQueue;

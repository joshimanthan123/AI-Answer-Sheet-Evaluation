import React, { useEffect, useState, useCallback, useMemo } from 'react';
import aiAgentService, {
  AiAgentOverview,
  AiAgentSettings,
  AiAgentTask,
  AiAgentTaskStatus,
  BatchEvaluationResult,
  ExamWorkspace,
} from '../../services/aiAgent.service';
import { LoadingSpinner } from '../../components/ui/LoadingSpinner';
import { getErrorMessage } from '../../utils/fileDownload';

type AgentSection =
  | 'overview'
  | 'create'
  | 'evaluation'
  | 'history'
  | 'logs'
  | 'failed'
  | 'approval'
  | 'settings';

const SECTIONS: { id: AgentSection; label: string; icon: string }[] = [
  { id: 'overview', label: 'Agent Overview', icon: 'dashboard' },
  { id: 'create', label: 'Create Evaluation Task', icon: 'add_task' },
  { id: 'evaluation', label: 'Automated Evaluation', icon: 'psychology' },
  { id: 'history', label: 'Agent Execution History', icon: 'history' },
  { id: 'logs', label: 'Processing Logs', icon: 'terminal' },
  { id: 'failed', label: 'Failed Tasks and Retry', icon: 'error_outline' },
  { id: 'approval', label: 'Faculty Approval', icon: 'verified_user' },
  { id: 'settings', label: 'Agent Settings', icon: 'tune' },
];

const STATUS_BADGE: Record<AiAgentTaskStatus, string> = {
  Pending: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  Processing: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  Completed: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  Failed: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  'Review Required': 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
};

export const FacultyAIAgent: React.FC = () => {
  const [activeSection, setActiveSection] = useState<AgentSection>('overview');
  const [loading, setLoading] = useState(true);
  const [bannerError, setBannerError] = useState('');
  const [bannerSuccess, setBannerSuccess] = useState('');

  // Overview & Tasks state
  const [overview, setOverview] = useState<AiAgentOverview | null>(null);
  const [tasks, setTasks] = useState<AiAgentTask[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('all');

  // Create Task (Batch by Examination) state
  const [exams, setExams] = useState<any[]>([]);
  const [selectedExamId, setSelectedExamId] = useState('');
  const [examWorkspace, setExamWorkspace] = useState<ExamWorkspace | null>(null);
  const [loadingSheets, setLoadingSheets] = useState(false);
  const [workspaceError, setWorkspaceError] = useState('');
  const [selectedAnswerKeyId, setSelectedAnswerKeyId] = useState('');
  const [selectedPreviousYearIds, setSelectedPreviousYearIds] = useState<string[]>([]);
  const [sheetSearch, setSheetSearch] = useState('');
  const [sheetStatusFilter, setSheetStatusFilter] = useState<string>('all');
  const [sheetPage, setSheetPage] = useState(1);
  const [batchResult, setBatchResult] = useState<BatchEvaluationResult | null>(null);
  const [creatingTask, setCreatingTask] = useState(false);
  const [taskOptions, setTaskOptions] = useState({
    autoRunOcr: true,
    reEvaluate: false,
    confidenceThreshold: 0.75,
  });

  // Selected Task Inspection state
  const [selectedTaskId, setSelectedTaskId] = useState<string>('');
  const [taskDetail, setTaskDetail] = useState<{ task: AiAgentTask; evaluation: any } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Faculty Approval & Override state
  const [approvalNotes, setApprovalNotes] = useState('');
  const [approving, setApproving] = useState(false);
  const [overrideDrafts, setOverrideDrafts] = useState<Record<string, { marks: string; reason: string }>>({});

  // Settings state
  const [settings, setSettings] = useState<AiAgentSettings>({
    autoRunOcr: true,
    confidenceThreshold: 0.75,
    autoRetryOnFailure: false,
    maxRetries: 2,
    strictness: 'balanced',
    useReferenceAnswers: true,
  });
  const [savingSettings, setSavingSettings] = useState(false);

  const loadCoreData = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      setBannerError('');
      const [ov, taskListRes, examList, agentSettings] = await Promise.all([
        aiAgentService.getOverview(),
        aiAgentService.listTasks({ limit: 50 }),
        aiAgentService.getExams(),
        aiAgentService.getSettings(),
      ]);
      setOverview(ov);
      setTasks(taskListRes.tasks || []);
      setExams(examList);
      setSettings(agentSettings);
      setTaskOptions((prev) => ({
        ...prev,
        autoRunOcr: agentSettings.autoRunOcr,
        confidenceThreshold: agentSettings.confidenceThreshold,
      }));
    } catch (err) {
      if (!silent) setBannerError(getErrorMessage(err, 'Failed to load AI Agent workspace.'));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCoreData(false);
  }, [loadCoreData]);

  const loadExamWorkspace = useCallback(async (examId: string, silent = false) => {
    if (!examId) return;
    try {
      if (!silent) {
        setLoadingSheets(true);
        setWorkspaceError('');
      }
      const ws = await aiAgentService.getExamWorkspace(examId);
      setExamWorkspace(ws);

      if (!silent) {
        const approvedKey =
          ws.answerKeys.find((k) => k.uploadStatus === 'Approved' && k.isActive) ||
          ws.answerKeys.find((k) => k.uploadStatus === 'Approved');
        setSelectedAnswerKeyId(approvedKey ? approvedKey._id : '');

        const approvedPrevIds = ws.previousYearSheets
          .filter((r) => r.verificationStatus === 'APPROVED' || r.processingStatus === 'APPROVED')
          .map((r) => r._id);
        setSelectedPreviousYearIds(approvedPrevIds);
      }
    } catch (err) {
      if (!silent) {
        setWorkspaceError(getErrorMessage(err, 'Failed to load answer sheets for exam.'));
      }
    } finally {
      if (!silent) setLoadingSheets(false);
    }
  }, []);

  const isPollingNeeded = useMemo(() => {
    const hasActiveTasks = tasks.some((t) => t.status === 'Pending' || t.status === 'Processing');
    const hasActiveExamSheets = Boolean(
      selectedExamId && examWorkspace && examWorkspace.counts.processing > 0
    );
    return hasActiveTasks || hasActiveExamSheets;
  }, [tasks, selectedExamId, examWorkspace]);

  // Poll while any task or exam sheet is Pending or Processing
  useEffect(() => {
    if (!isPollingNeeded) return;

    const timer = setInterval(() => {
      loadCoreData(true);
      if (selectedExamId) {
        loadExamWorkspace(selectedExamId, true);
      }
      if (selectedTaskId) {
        aiAgentService
          .getTaskDetail(selectedTaskId)
          .then((res) => setTaskDetail(res))
          .catch(() => {});
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [isPollingNeeded, selectedTaskId, selectedExamId, loadCoreData, loadExamWorkspace]);

  const handleExamChange = async (examId: string) => {
    setSelectedExamId(examId);
    setExamWorkspace(null);
    setWorkspaceError('');
    setSelectedAnswerKeyId('');
    setSelectedPreviousYearIds([]);
    setSheetSearch('');
    setSheetStatusFilter('all');
    setSheetPage(1);
    setBatchResult(null);
    if (!examId) return;
    await loadExamWorkspace(examId, false);
  };

  const togglePreviousYearSheet = (id: string) => {
    setSelectedPreviousYearIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const inspectTask = async (taskId: string, targetSection?: AgentSection) => {
    setSelectedTaskId(taskId);
    if (targetSection) setActiveSection(targetSection);
    try {
      setLoadingDetail(true);
      const res = await aiAgentService.getTaskDetail(taskId);
      setTaskDetail(res);
    } catch (err) {
      setBannerError(getErrorMessage(err, 'Failed to load task details.'));
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleStartBatchEvaluation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExamId) {
      setBannerError('Please select an examination.');
      return;
    }
    try {
      setCreatingTask(true);
      setBannerError('');
      setBannerSuccess('');
      const result = await aiAgentService.startBatchEvaluation(selectedExamId, {
        answerKeyId: selectedAnswerKeyId || null,
        previousYearAnswerSheetIds: selectedPreviousYearIds,
        options: taskOptions,
      });
      setBatchResult(result);
      if (result.summary.queuedCount > 0) {
        setBannerSuccess(
          `Queued ${result.summary.queuedCount} answer sheet(s) for AI evaluation (${result.summary.skippedCount} skipped).`
        );
      } else {
        setBannerSuccess(
          `No new answer sheets were queued (${result.summary.skippedCount} skipped).`
        );
      }
      await Promise.all([loadCoreData(true), loadExamWorkspace(selectedExamId, true)]);
    } catch (err) {
      setBannerError(getErrorMessage(err, 'Failed to start AI evaluation.'));
    } finally {
      setCreatingTask(false);
    }
  };

  const handleRetryTask = async (taskId: string) => {
    try {
      setBannerError('');
      setBannerSuccess('');
      await aiAgentService.retryTask(taskId);
      setBannerSuccess('Task re-queued for execution.');
      await loadCoreData(true);
      if (selectedExamId) {
        await loadExamWorkspace(selectedExamId, true);
      }
      if (selectedTaskId === taskId) {
        await inspectTask(taskId);
      }
    } catch (err) {
      setBannerError(getErrorMessage(err, 'Failed to retry task.'));
    }
  };

  const handleApproveTask = async (taskId: string) => {
    try {
      setApproving(true);
      setBannerError('');
      setBannerSuccess('');
      await aiAgentService.approveTask(taskId, approvalNotes);
      setApprovalNotes('');
      setBannerSuccess('Evaluation results approved and finalized in MongoDB.');
      await loadCoreData(true);
      await inspectTask(taskId);
    } catch (err) {
      setBannerError(getErrorMessage(err, 'Failed to approve evaluation results.'));
    } finally {
      setApproving(false);
    }
  };

  const handleOverrideQuestion = async (taskId: string, qNum: string | number) => {
    const draft = overrideDrafts[String(qNum)];
    if (!draft || draft.marks === '') return;
    const numericMarks = Number(draft.marks);
    if (!Number.isFinite(numericMarks) || numericMarks < 0) {
      setBannerError('Please enter a valid non-negative mark.');
      return;
    }
    try {
      setBannerError('');
      await aiAgentService.overrideQuestion(taskId, qNum, {
        facultyMarks: numericMarks,
        overrideReason: draft.reason || 'Faculty adjustment in AI Agent',
      });
      setBannerSuccess(`Question ${qNum} marks updated.`);
      await inspectTask(taskId);
    } catch (err) {
      setBannerError(getErrorMessage(err, 'Failed to override question marks.'));
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSavingSettings(true);
      setBannerError('');
      setBannerSuccess('');
      const updated = await aiAgentService.updateSettings(settings);
      setSettings(updated);
      setBannerSuccess('AI Agent settings saved.');
    } catch (err) {
      setBannerError(getErrorMessage(err, 'Failed to save AI Agent settings.'));
    } finally {
      setSavingSettings(false);
    }
  };

  if (loading) {
    return <LoadingSpinner size="lg" className="py-20" />;
  }

  const failedTasks = tasks.filter((t) => t.status === 'Failed');
  const approvalCandidates = tasks.filter(
    (t) =>
      (t.status === 'Completed' || t.status === 'Review Required') &&
      t.facultyApproval?.status !== 'approved'
  );
  const filteredHistory =
    statusFilter === 'all' ? tasks : tasks.filter((t) => t.status === statusFilter);

  const activeTask = taskDetail?.task || tasks[0] || null;
  const activeEval = taskDetail?.evaluation || null;
  const activeQuestions: any[] = activeEval?.questions || activeEval?.questionEvaluations || [];

  return (
    <div className="space-y-6 text-left">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30 shadow-sm">
        <div>
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-primary text-2xl">smart_toy</span>
            <h1 className="text-2xl font-black font-display text-on-surface">
              AI Evaluation Agent
            </h1>
          </div>
          <p className="text-sm text-on-surface-variant mt-1">
            Autonomous question-by-question answer sheet evaluation, rubric matching, confidence scoring, and faculty approval.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => loadCoreData(false)}
            className="px-4 py-2 rounded-xl border border-outline-variant/40 hover:bg-surface-container-high text-xs font-semibold flex items-center gap-2 cursor-pointer"
          >
            <span className="material-symbols-outlined text-base">refresh</span>
            Refresh
          </button>
          <button
            onClick={() => setActiveSection('create')}
            className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold flex items-center gap-2 shadow-sm hover:opacity-95 cursor-pointer"
          >
            <span className="material-symbols-outlined text-base">add_task</span>
            New Evaluation Task
          </button>
        </div>
      </div>

      {/* Banners */}
      {bannerError && (
        <div className="p-4 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-sm flex items-center justify-between">
          <span>{bannerError}</span>
          <button onClick={() => setBannerError('')} className="text-xs font-bold underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}
      {bannerSuccess && (
        <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-sm flex items-center justify-between">
          <span>{bannerSuccess}</span>
          <button onClick={() => setBannerSuccess('')} className="text-xs font-bold underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Section Navigation */}
      <div className="flex flex-wrap gap-2 bg-white dark:bg-surface-container p-2 rounded-2xl border border-outline-variant/30">
        {SECTIONS.map((sec) => {
          const isActive = activeSection === sec.id;
          const badgeCount =
            sec.id === 'failed'
              ? failedTasks.length
              : sec.id === 'approval'
                ? approvalCandidates.length
                : 0;
          return (
            <button
              key={sec.id}
              onClick={() => setActiveSection(sec.id)}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                isActive
                  ? 'bg-primary text-on-primary shadow-sm'
                  : 'text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface'
              }`}
            >
              <span className="material-symbols-outlined text-base">{sec.icon}</span>
              <span>{sec.label}</span>
              {badgeCount > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                    isActive ? 'bg-white/20 text-white' : 'bg-primary/15 text-primary'
                  }`}
                >
                  {badgeCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 1. Agent Overview */}
      {activeSection === 'overview' && overview && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-surface-container p-5 rounded-2xl border border-outline-variant/30">
              <p className="text-xs text-outline font-semibold uppercase">Total Tasks</p>
              <p className="text-3xl font-black mt-2 text-on-surface">{overview.counts.total}</p>
            </div>
            <div className="bg-white dark:bg-surface-container p-5 rounded-2xl border border-outline-variant/30">
              <p className="text-xs text-outline font-semibold uppercase">Pending / Processing</p>
              <p className="text-3xl font-black mt-2 text-blue-600">
                {overview.counts.pending + overview.counts.processing}
              </p>
            </div>
            <div className="bg-white dark:bg-surface-container p-5 rounded-2xl border border-outline-variant/30">
              <p className="text-xs text-outline font-semibold uppercase">Completed / Approved</p>
              <p className="text-3xl font-black mt-2 text-emerald-600">
                {overview.counts.completed} <span className="text-sm font-semibold text-outline">({overview.counts.approved} approved)</span>
              </p>
            </div>
            <div className="bg-white dark:bg-surface-container p-5 rounded-2xl border border-outline-variant/30">
              <p className="text-xs text-outline font-semibold uppercase">Failed / Review Req.</p>
              <p className="text-3xl font-black mt-2 text-amber-600">
                {overview.counts.failed} / {overview.counts.reviewRequired}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white dark:bg-surface-container p-5 rounded-2xl border border-outline-variant/30">
              <h3 className="text-sm font-bold text-on-surface mb-2">Average Evaluation Confidence</h3>
              <p className="text-2xl font-black text-primary">
                {Math.round((overview.metrics.averageConfidence || 0) * 100)}%
              </p>
              <p className="text-xs text-on-surface-variant mt-1">
                Computed from persisted AI Agent evaluation tasks in MongoDB.
              </p>
            </div>
            <div className="bg-white dark:bg-surface-container p-5 rounded-2xl border border-outline-variant/30">
              <h3 className="text-sm font-bold text-on-surface mb-2">Average Evaluated Score</h3>
              <p className="text-2xl font-black text-emerald-600">
                {overview.metrics.averageScorePercentage}%
              </p>
              <p className="text-xs text-on-surface-variant mt-1">
                Mean score percentage across completed agent evaluations.
              </p>
            </div>
          </div>

          <div className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-on-surface">Recent Agent Tasks</h3>
              <button
                onClick={() => setActiveSection('history')}
                className="text-xs font-semibold text-primary hover:underline cursor-pointer"
              >
                View All History
              </button>
            </div>
            {overview.recentTasks.length === 0 ? (
              <p className="text-sm text-on-surface-variant">
                No AI Agent tasks have been executed yet. Create a task to begin automated evaluation.
              </p>
            ) : (
              <div className="divide-y divide-outline-variant/20">
                {overview.recentTasks.map((t) => (
                  <div key={t._id} className="py-3 flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-semibold text-on-surface">
                        {t.examId?.title || 'Exam'} — {t.studentId?.name || 'Student'}
                      </p>
                      <p className="text-xs text-on-surface-variant">
                        Stage: {t.currentStage} • Progress: {t.progress}%
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${STATUS_BADGE[t.status]}`}>
                        {t.status}
                      </span>
                      <button
                        onClick={() => inspectTask(t._id, 'evaluation')}
                        className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                      >
                        Inspect
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2. Create Evaluation Task */}
      {activeSection === 'create' && (() => {
        const allSheets = examWorkspace?.answerSheets || [];
        const searchLower = sheetSearch.trim().toLowerCase();
        const filteredSheets = allSheets.filter((s) => {
          if (sheetStatusFilter !== 'all' && s.normalizedEvaluationStatus !== sheetStatusFilter) {
            return false;
          }
          if (!searchLower) return true;
          const studentName = (s.student?.name || '').toLowerCase();
          const studentIdStr = (s.student?.rollNumber || s.student?.email || s.student?._id || s._id || '').toLowerCase();
          const fileName = (s.uploadedFileName || '').toLowerCase();
          return (
            studentName.includes(searchLower) ||
            studentIdStr.includes(searchLower) ||
            fileName.includes(searchLower)
          );
        });

        const pageSize = 10;
        const totalPages = Math.max(1, Math.ceil(filteredSheets.length / pageSize));
        const currentPage = Math.min(sheetPage, totalPages);
        const paginatedSheets = filteredSheets.slice((currentPage - 1) * pageSize, currentPage * pageSize);

        const hasValidAnswerKey = Boolean(
          selectedAnswerKeyId || examWorkspace?.exam?.hasEmbeddedModelAnswers
        );
        const eligiblePendingCount = allSheets.filter(
          (s) =>
            s.normalizedEvaluationStatus === 'Pending' &&
            s.normalizedOcrStatus !== 'Failed' &&
            (s.normalizedOcrStatus === 'Completed' || taskOptions.autoRunOcr)
        ).length;

        const ocrBadgeClass = (status: string) => {
          if (status === 'Completed') return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300';
          if (status === 'Processing') return 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300';
          if (status === 'Failed') return 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300';
          return 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
        };

        return (
          <div className="space-y-6">
            <form
              onSubmit={handleStartBatchEvaluation}
              className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30 space-y-5"
            >
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-on-surface">Create Evaluation Task</h2>
                  <p className="text-xs text-on-surface-variant mt-1">
                    Select an examination, official Answer Key, and previous-year reference answer sheets to automatically evaluate all eligible pending student answer sheets.
                  </p>
                </div>
                {selectedExamId && (
                  <button
                    type="button"
                    onClick={() => loadExamWorkspace(selectedExamId, false)}
                    disabled={loadingSheets}
                    className="px-3.5 py-2 rounded-xl border border-outline-variant/40 hover:bg-surface-container-high text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 self-start"
                  >
                    <span className="material-symbols-outlined text-base">refresh</span>
                    Refresh Exam Sheets
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* 1. Examination Selection */}
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-on-surface uppercase">
                    1. Select Examination
                  </label>
                  <select
                    aria-label="Select Examination"
                    value={selectedExamId}
                    onChange={(e) => handleExamChange(e.target.value)}
                    className="w-full p-3 rounded-xl border border-outline-variant/40 bg-background dark:bg-surface-container-low text-sm"
                    required
                  >
                    <option value="">-- Choose an Examination --</option>
                    {exams.map((exam) => (
                      <option key={exam._id} value={exam._id}>
                        {exam.title} ({exam.subjectName || 'Subject'}) — {exam.questionCount} Qs, {exam.answerSheetCount} Sheet(s)
                      </option>
                    ))}
                  </select>
                </div>

                {/* 2. Official Answer Key Selection */}
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-on-surface uppercase">
                    2. Official Answer Key
                  </label>
                  {!selectedExamId ? (
                    <select
                      disabled
                      className="w-full p-3 rounded-xl border border-outline-variant/40 bg-background dark:bg-surface-container-low text-sm opacity-50"
                    >
                      <option>-- Select an examination first --</option>
                    </select>
                  ) : loadingSheets ? (
                    <div className="p-3 rounded-xl border border-outline-variant/30 text-xs text-on-surface-variant">
                      Loading official answer keys...
                    </div>
                  ) : examWorkspace?.answerKeys && examWorkspace.answerKeys.length > 0 ? (
                    <select
                      aria-label="Official Answer Key"
                      value={selectedAnswerKeyId}
                      onChange={(e) => setSelectedAnswerKeyId(e.target.value)}
                      className="w-full p-3 rounded-xl border border-outline-variant/40 bg-background dark:bg-surface-container-low text-sm"
                    >
                      <option value="">
                        {examWorkspace.exam.hasEmbeddedModelAnswers
                          ? '-- Use Exam Embedded Model Answers --'
                          : '-- Choose Official Answer Key --'}
                      </option>
                      {examWorkspace.answerKeys.map((k) => (
                        <option key={k._id} value={k._id} disabled={k.uploadStatus !== 'Approved'}>
                          {k.fileName} (v{k.version} — {k.uploadStatus}{k.isActive ? ', Active' : ''})
                        </option>
                      ))}
                    </select>
                  ) : examWorkspace?.exam?.hasEmbeddedModelAnswers ? (
                    <div className="p-3 rounded-xl border border-emerald-300/60 bg-emerald-50/50 dark:bg-emerald-900/10 text-xs text-emerald-700 dark:text-emerald-300 font-semibold">
                      Using Exam Embedded Model Answers ({examWorkspace.exam.questionCount} questions configured)
                    </div>
                  ) : (
                    <div className="p-3 rounded-xl border border-amber-300 bg-amber-50/60 dark:bg-amber-900/15 text-xs text-amber-800 dark:text-amber-300">
                      No approved Official Answer Key found for this examination. Upload and approve an Answer Key before running evaluation.
                    </div>
                  )}
                </div>
              </div>

              {/* 3. Previous-Year Answer Sheets (Multi-Select) */}
              {selectedExamId && !loadingSheets && examWorkspace && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-bold text-on-surface uppercase">
                      3. Previous-Year Answer Sheets ({selectedPreviousYearIds.length} selected)
                    </label>
                    {examWorkspace.previousYearSheets.length > 0 && (
                      <div className="flex items-center gap-3 text-xs">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedPreviousYearIds(examWorkspace.previousYearSheets.map((r) => r._id))
                          }
                          className="text-primary font-semibold hover:underline cursor-pointer"
                        >
                          Select All
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedPreviousYearIds([])}
                          className="text-on-surface-variant font-semibold hover:underline cursor-pointer"
                        >
                          Clear
                        </button>
                      </div>
                    )}
                  </div>

                  {examWorkspace.previousYearSheets.length === 0 ? (
                    <p className="text-xs text-on-surface-variant p-3 rounded-xl border border-outline-variant/20 bg-background dark:bg-surface-container-low">
                      No previous-year reference answer sheets found for this examination or subject. Evaluation will use the official Answer Key and rubrics.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-48 overflow-y-auto p-3 rounded-xl border border-outline-variant/30 bg-background dark:bg-surface-container-low">
                      {examWorkspace.previousYearSheets.map((ref) => {
                        const checked = selectedPreviousYearIds.includes(ref._id);
                        return (
                          <label
                            key={ref._id}
                            className={`flex items-start gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                              checked
                                ? 'border-primary bg-primary/5'
                                : 'border-outline-variant/20 hover:bg-surface-container-high/50'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => togglePreviousYearSheet(ref._id)}
                              className="mt-0.5"
                            />
                            <div className="min-w-0">
                              <p className="font-semibold text-on-surface truncate">{ref.filename}</p>
                              <p className="text-[11px] text-on-surface-variant">
                                AY {ref.academicYear} • {ref.questionCount} Qs • {ref.verificationStatus}
                              </p>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Options */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
                <label className="flex items-center gap-2 text-xs font-semibold text-on-surface cursor-pointer">
                  <input
                    type="checkbox"
                    checked={taskOptions.autoRunOcr}
                    onChange={(e) => setTaskOptions((o) => ({ ...o, autoRunOcr: e.target.checked }))}
                  />
                  Auto-run OCR if pending
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-on-surface cursor-pointer">
                  <input
                    type="checkbox"
                    checked={taskOptions.reEvaluate}
                    onChange={(e) => setTaskOptions((o) => ({ ...o, reEvaluate: e.target.checked }))}
                  />
                  Re-evaluate already completed sheets
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-on-surface">Confidence Threshold:</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.1"
                    max="1.0"
                    value={taskOptions.confidenceThreshold}
                    onChange={(e) =>
                      setTaskOptions((o) => ({ ...o, confidenceThreshold: Number(e.target.value) }))
                    }
                    className="w-20 p-1.5 rounded-lg border border-outline-variant/40 text-xs bg-background"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-2">
                <button
                  type="submit"
                  disabled={
                    creatingTask ||
                    !selectedExamId ||
                    loadingSheets ||
                    !hasValidAnswerKey ||
                    (allSheets.length === 0)
                  }
                  className="px-6 py-2.5 rounded-xl bg-primary text-on-primary text-sm font-bold shadow-sm hover:opacity-95 disabled:opacity-50 cursor-pointer flex items-center gap-2"
                >
                  <span className="material-symbols-outlined text-base">play_arrow</span>
                  {creatingTask ? 'Starting AI Evaluation...' : 'Start AI Evaluation'}
                </button>
                {selectedExamId && !loadingSheets && examWorkspace && (
                  <span className="text-xs text-on-surface-variant">
                    {eligiblePendingCount} eligible pending sheet(s) ready for evaluation
                    {taskOptions.reEvaluate ? ' (re-evaluation enabled)' : ''}.
                  </span>
                )}
              </div>
            </form>

            {/* Batch Progress & Summary */}
            {batchResult && (
              <div className="bg-white dark:bg-surface-container p-5 rounded-2xl border border-primary/30 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-on-surface">
                    Batch Evaluation Summary ({batchResult.batchId})
                  </h3>
                  {examWorkspace && examWorkspace.counts.processing > 0 && (
                    <span className="text-xs font-semibold text-blue-600 animate-pulse">
                      Processing in progress ({examWorkspace.counts.processing} active)...
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-blue-50/70 dark:bg-blue-900/20">
                    <p className="text-outline font-bold uppercase">Queued</p>
                    <p className="text-lg font-black text-blue-600">{batchResult.summary.queuedCount}</p>
                  </div>
                  <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-900/20">
                    <p className="text-outline font-bold uppercase">Completed</p>
                    <p className="text-lg font-black text-emerald-600">
                      {examWorkspace?.counts.completed ?? 0}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-red-50/70 dark:bg-red-900/20">
                    <p className="text-outline font-bold uppercase">Failed</p>
                    <p className="text-lg font-black text-red-600">
                      {examWorkspace?.counts.failed ?? 0}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60">
                    <p className="text-outline font-bold uppercase">Skipped</p>
                    <p className="text-lg font-black text-on-surface">{batchResult.summary.skippedCount}</p>
                  </div>
                  <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-900/20">
                    <p className="text-outline font-bold uppercase">Review Required</p>
                    <p className="text-lg font-black text-amber-600">
                      {examWorkspace?.counts.reviewRequired ?? 0}
                    </p>
                  </div>
                </div>

                {batchResult.skipped.length > 0 && (
                  <div className="pt-2 border-t border-outline-variant/20">
                    <p className="text-xs font-bold text-on-surface mb-1.5">
                      Skipped Answer Sheets ({batchResult.skipped.length}):
                    </p>
                    <ul className="space-y-1 max-h-36 overflow-y-auto text-xs text-on-surface-variant">
                      {batchResult.skipped.map((sk) => (
                        <li key={sk.answerSheetId} className="flex items-center justify-between gap-2">
                          <span className="font-medium text-on-surface">
                            {sk.studentName} ({sk.fileName})
                          </span>
                          <span className="text-amber-700 dark:text-amber-300">{sk.reason}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Loading / Error / Exam Counts + Table */}
            {loadingSheets && (
              <div className="bg-white dark:bg-surface-container p-8 rounded-2xl border border-outline-variant/30 flex items-center justify-center">
                <LoadingSpinner size="md" />
              </div>
            )}

            {workspaceError && (
              <div className="p-4 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-sm">
                {workspaceError}
              </div>
            )}

            {!loadingSheets && selectedExamId && examWorkspace && (
              <>
                {/* Examination-wise Answer Sheet Counts */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  <div className="bg-white dark:bg-surface-container p-4 rounded-2xl border border-outline-variant/30">
                    <p className="text-[11px] text-outline font-bold uppercase">Total Answer Sheets</p>
                    <p className="text-2xl font-black mt-1 text-on-surface" data-testid="count-total">
                      {examWorkspace.counts.total}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-surface-container p-4 rounded-2xl border border-outline-variant/30">
                    <p className="text-[11px] text-outline font-bold uppercase">Pending Evaluation</p>
                    <p className="text-2xl font-black mt-1 text-slate-600 dark:text-slate-300" data-testid="count-pending">
                      {examWorkspace.counts.pending}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-surface-container p-4 rounded-2xl border border-outline-variant/30">
                    <p className="text-[11px] text-outline font-bold uppercase">Processing</p>
                    <p className="text-2xl font-black mt-1 text-blue-600" data-testid="count-processing">
                      {examWorkspace.counts.processing}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-surface-container p-4 rounded-2xl border border-outline-variant/30">
                    <p className="text-[11px] text-outline font-bold uppercase">Completed Evaluation</p>
                    <p className="text-2xl font-black mt-1 text-emerald-600" data-testid="count-completed">
                      {examWorkspace.counts.completed}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-surface-container p-4 rounded-2xl border border-outline-variant/30">
                    <p className="text-[11px] text-outline font-bold uppercase">Failed Evaluation</p>
                    <p className="text-2xl font-black mt-1 text-red-600" data-testid="count-failed">
                      {examWorkspace.counts.failed}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-surface-container p-4 rounded-2xl border border-outline-variant/30">
                    <p className="text-[11px] text-outline font-bold uppercase">Faculty Review Required</p>
                    <p className="text-2xl font-black mt-1 text-amber-600" data-testid="count-review">
                      {examWorkspace.counts.reviewRequired}
                    </p>
                  </div>
                </div>

                {/* All Student Answer Sheets Table */}
                <div className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30 space-y-4">
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                    <h3 className="text-base font-bold text-on-surface">
                      Student Answer Sheets ({filteredSheets.length})
                    </h3>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        placeholder="Search student, ID, or filename..."
                        value={sheetSearch}
                        onChange={(e) => {
                          setSheetSearch(e.target.value);
                          setSheetPage(1);
                        }}
                        className="p-2 rounded-xl border border-outline-variant/40 text-xs bg-background min-w-[200px]"
                      />
                      <select
                        aria-label="Filter by evaluation status"
                        value={sheetStatusFilter}
                        onChange={(e) => {
                          setSheetStatusFilter(e.target.value);
                          setSheetPage(1);
                        }}
                        className="p-2 rounded-xl border border-outline-variant/40 text-xs bg-background"
                      >
                        <option value="all">All Statuses</option>
                        <option value="Pending">Pending</option>
                        <option value="Processing">Processing</option>
                        <option value="Completed">Completed</option>
                        <option value="Failed">Failed</option>
                        <option value="Review Required">Review Required</option>
                      </select>
                    </div>
                  </div>

                  {allSheets.length === 0 ? (
                    <div className="py-8 text-center text-sm text-on-surface-variant">
                      No student answer sheets have been submitted for this examination yet.
                    </div>
                  ) : filteredSheets.length === 0 ? (
                    <div className="py-8 text-center text-sm text-on-surface-variant">
                      No answer sheets match the current search or status filter.
                    </div>
                  ) : (
                    <>
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead>
                            <tr className="border-b border-outline-variant/30 text-outline uppercase">
                              <th className="py-2.5 pr-3">Student</th>
                              <th className="py-2.5 pr-3">Answer Sheet</th>
                              <th className="py-2.5 pr-3">Submission Date</th>
                              <th className="py-2.5 pr-3">OCR Status</th>
                              <th className="py-2.5 pr-3">Evaluation Status</th>
                              <th className="py-2.5 pr-3">Marks</th>
                              <th className="py-2.5">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-outline-variant/15">
                            {paginatedSheets.map((s) => (
                              <tr key={s._id} className="hover:bg-surface-container-low/50">
                                <td className="py-3 pr-3">
                                  <p className="font-semibold text-on-surface">
                                    {s.student?.name || 'Unknown Student'}
                                  </p>
                                  <p className="text-[11px] text-on-surface-variant">
                                    {s.student?.rollNumber || s.student?.email || s.student?._id || s._id}
                                  </p>
                                </td>
                                <td className="py-3 pr-3 font-medium text-on-surface">
                                  {s.uploadedFileName || 'Digital Submission'}
                                </td>
                                <td className="py-3 pr-3 text-on-surface-variant">
                                  {s.submittedAt ? new Date(s.submittedAt).toLocaleString() : '—'}
                                </td>
                                <td className="py-3 pr-3">
                                  <span className={`px-2 py-0.5 rounded-full font-bold ${ocrBadgeClass(s.normalizedOcrStatus)}`}>
                                    {s.normalizedOcrStatus}
                                  </span>
                                </td>
                                <td className="py-3 pr-3">
                                  <span className={`px-2 py-0.5 rounded-full font-bold ${STATUS_BADGE[s.normalizedEvaluationStatus]}`}>
                                    {s.normalizedEvaluationStatus}
                                  </span>
                                </td>
                                <td className="py-3 pr-3 font-semibold text-on-surface">
                                  {s.marks ? `${s.marks.obtainedMarks} / ${s.marks.totalMarks}` : '—'}
                                </td>
                                <td className="py-3">
                                  <div className="flex items-center gap-2">
                                    {s.normalizedEvaluationStatus === 'Failed' && s.latestTaskId && (
                                      <button
                                        type="button"
                                        onClick={() => handleRetryTask(s.latestTaskId!)}
                                        className="px-2.5 py-1 rounded-lg bg-primary text-on-primary font-bold cursor-pointer"
                                      >
                                        Retry
                                      </button>
                                    )}
                                    {(s.activeAgentTaskId || s.latestTaskId) && (
                                      <button
                                        type="button"
                                        onClick={() => inspectTask((s.activeAgentTaskId || s.latestTaskId)!, 'evaluation')}
                                        className="text-primary font-semibold hover:underline cursor-pointer"
                                      >
                                        Inspect
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {totalPages > 1 && (
                        <div className="flex items-center justify-between pt-3 border-t border-outline-variant/20 text-xs">
                          <span className="text-on-surface-variant">
                            Page {currentPage} of {totalPages}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={currentPage <= 1}
                              onClick={() => setSheetPage((p) => Math.max(1, p - 1))}
                              className="px-3 py-1 rounded-lg border border-outline-variant/40 disabled:opacity-40 cursor-pointer"
                            >
                              Previous
                            </button>
                            <button
                              type="button"
                              disabled={currentPage >= totalPages}
                              onClick={() => setSheetPage((p) => Math.min(totalPages, p + 1))}
                              className="px-3 py-1 rounded-lg border border-outline-variant/40 disabled:opacity-40 cursor-pointer"
                            >
                              Next
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        );
      })()}

      {/* 3. Automated Evaluation */}
      {activeSection === 'evaluation' && (
        <div className="space-y-4">
          {loadingDetail ? (
            <LoadingSpinner size="md" className="py-10" />
          ) : !activeTask ? (
            <div className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30 text-sm text-on-surface-variant">
              Select a task from History or create a new AI Evaluation Task to inspect automated evaluation results.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30">
                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-on-surface">
                      {activeTask.examId?.title || 'Examination'} — {activeTask.studentId?.name || 'Student'}
                    </h2>
                    <p className="text-xs text-on-surface-variant mt-1">
                      Stage: <span className="font-semibold">{activeTask.currentStage}</span> • Attempts: {activeTask.attempts}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={`px-3 py-1 rounded-full text-xs font-bold ${STATUS_BADGE[activeTask.status]}`}>
                      {activeTask.status}
                    </span>
                    {activeTask.status === 'Failed' && (
                      <button
                        onClick={() => handleRetryTask(activeTask._id)}
                        className="px-3 py-1.5 rounded-xl bg-primary text-on-primary text-xs font-bold cursor-pointer"
                      >
                        Retry Task
                      </button>
                    )}
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="mt-4">
                  <div className="flex justify-between text-xs font-semibold mb-1">
                    <span>Execution Progress</span>
                    <span>{activeTask.progress}%</span>
                  </div>
                  <div className="w-full h-2.5 bg-outline-variant/20 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-primary transition-all duration-300"
                      style={{ width: `${activeTask.progress}%` }}
                    />
                  </div>
                </div>

                {/* Summary Metrics */}
                {activeTask.resultSummary && activeTask.resultSummary.questionsEvaluated > 0 && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-5 pt-4 border-t border-outline-variant/20">
                    <div>
                      <p className="text-[11px] text-outline uppercase font-bold">Total Marks</p>
                      <p className="text-lg font-black text-on-surface">
                        {activeTask.resultSummary.totalMarksAwarded} / {activeTask.resultSummary.totalMaxMarks} ({activeTask.resultSummary.percentage}%)
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-outline uppercase font-bold">Confidence</p>
                      <p className="text-lg font-black text-primary">
                        {Math.round((activeTask.resultSummary.averageConfidence || 0) * 100)}%
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-outline uppercase font-bold">Questions Evaluated</p>
                      <p className="text-lg font-black text-on-surface">{activeTask.resultSummary.questionsEvaluated}</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-outline uppercase font-bold">Missing Concepts</p>
                      <p className="text-lg font-black text-amber-600">{activeTask.resultSummary.missingConceptsCount}</p>
                    </div>
                  </div>
                )}
              </div>

              {/* Question-by-Question Breakdown */}
              {activeQuestions.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-on-surface uppercase tracking-wide">
                    Question-by-Question AI Evaluation
                  </h3>
                  {activeQuestions.map((q: any, idx: number) => {
                    const conf = q.confidence ?? q.aiEvaluation?.confidence ?? 0;
                    const confPct = conf > 1 ? Math.round(conf) : Math.round(conf * 100);
                    const missingConcepts: string[] =
                      (q.missingConcepts?.length ? q.missingConcepts : q.aiEvaluation?.missingConcepts) || [];
                    const matchedConcepts: string[] =
                      (q.matchedConcepts?.length ? q.matchedConcepts : q.aiEvaluation?.matchedConcepts) || [];
                    const marksAwarded = q.facultyMarks ?? q.aiMarks ?? q.aiAwardedMarks ?? 0;

                    return (
                      <div
                        key={q.questionId || idx}
                        className="bg-white dark:bg-surface-container p-5 rounded-2xl border border-outline-variant/30 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-black text-primary">
                            Question {q.questionNumber || idx + 1}
                          </span>
                          <div className="flex items-center gap-3 text-xs font-bold">
                            <span className="px-2.5 py-1 rounded-lg bg-primary/10 text-primary">
                              Marks: {marksAwarded} / {q.maximumMarks}
                            </span>
                            <span className="px-2.5 py-1 rounded-lg bg-surface-container-high text-on-surface">
                              Confidence: {confPct}%
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                          <div className="p-3 rounded-xl bg-background dark:bg-surface-container-low border border-outline-variant/20">
                            <p className="font-bold text-outline uppercase mb-1">OCR Extracted Answer</p>
                            <p className="text-on-surface whitespace-pre-wrap">
                              {q.studentAnswer || q.recognizedText || 'No answer text extracted.'}
                            </p>
                          </div>
                          <div className="p-3 rounded-xl bg-background dark:bg-surface-container-low border border-outline-variant/20">
                            <p className="font-bold text-outline uppercase mb-1">Reference Answer</p>
                            <p className="text-on-surface whitespace-pre-wrap">
                              {q.modelAnswer || 'Rubric / reference answer applied.'}
                            </p>
                          </div>
                        </div>

                        <div className="text-xs space-y-1.5">
                          <p className="font-bold text-on-surface">AI Explanation & Feedback:</p>
                          <p className="text-on-surface-variant">
                            {q.feedback || q.reason || q.aiEvaluation?.feedback || 'No detailed feedback recorded.'}
                          </p>
                        </div>

                        {(matchedConcepts.length > 0 || missingConcepts.length > 0) && (
                          <div className="flex flex-wrap gap-4 text-xs pt-1">
                            {matchedConcepts.length > 0 && (
                              <div>
                                <span className="font-bold text-emerald-600">Matched Concepts: </span>
                                <span className="text-on-surface-variant">{matchedConcepts.join(', ')}</span>
                              </div>
                            )}
                            {missingConcepts.length > 0 && (
                              <div>
                                <span className="font-bold text-amber-600">Missing Concepts: </span>
                                <span className="text-on-surface-variant">{missingConcepts.join(', ')}</span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. Agent Execution History */}
      {activeSection === 'history' && (
        <div className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2 className="text-lg font-bold text-on-surface">Agent Execution History</h2>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="p-2 rounded-xl border border-outline-variant/40 text-xs bg-background"
            >
              <option value="all">All Statuses</option>
              <option value="Pending">Pending</option>
              <option value="Processing">Processing</option>
              <option value="Completed">Completed</option>
              <option value="Review Required">Review Required</option>
              <option value="Failed">Failed</option>
            </select>
          </div>

          {filteredHistory.length === 0 ? (
            <p className="text-sm text-on-surface-variant">No execution history matches the selected filter.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-outline-variant/30 text-outline uppercase">
                    <th className="py-2 pr-3">Exam</th>
                    <th className="py-2 pr-3">Student</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Marks</th>
                    <th className="py-2 pr-3">Confidence</th>
                    <th className="py-2 pr-3">Approval</th>
                    <th className="py-2 pr-3">Created</th>
                    <th className="py-2">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/15">
                  {filteredHistory.map((t) => (
                    <tr key={t._id} className="hover:bg-surface-container-low/50">
                      <td className="py-3 pr-3 font-semibold">{t.examId?.title || 'Exam'}</td>
                      <td className="py-3 pr-3">{t.studentId?.name || 'Student'}</td>
                      <td className="py-3 pr-3">
                        <span className={`px-2 py-0.5 rounded-full font-bold ${STATUS_BADGE[t.status]}`}>
                          {t.status}
                        </span>
                      </td>
                      <td className="py-3 pr-3">
                        {t.resultSummary?.questionsEvaluated
                          ? `${t.resultSummary.totalMarksAwarded}/${t.resultSummary.totalMaxMarks}`
                          : '-'}
                      </td>
                      <td className="py-3 pr-3">
                        {t.resultSummary?.averageConfidence
                          ? `${Math.round(t.resultSummary.averageConfidence * 100)}%`
                          : '-'}
                      </td>
                      <td className="py-3 pr-3 capitalize">{t.facultyApproval?.status || 'pending'}</td>
                      <td className="py-3 pr-3">{new Date(t.createdAt).toLocaleString()}</td>
                      <td className="py-3 flex items-center gap-2">
                        <button
                          onClick={() => inspectTask(t._id, 'evaluation')}
                          className="text-primary font-semibold hover:underline cursor-pointer"
                        >
                          Results
                        </button>
                        <button
                          onClick={() => inspectTask(t._id, 'logs')}
                          className="text-on-surface-variant font-semibold hover:underline cursor-pointer"
                        >
                          Logs
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 5. Processing Logs */}
      {activeSection === 'logs' && (
        <div className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2 className="text-lg font-bold text-on-surface">Processing Logs</h2>
            <select
              value={activeTask?._id || ''}
              onChange={(e) => inspectTask(e.target.value)}
              className="p-2 rounded-xl border border-outline-variant/40 text-xs bg-background"
            >
              {tasks.map((t) => (
                <option key={t._id} value={t._id}>
                  {t.examId?.title || 'Exam'} — {t.studentId?.name || 'Student'} ({t.status})
                </option>
              ))}
            </select>
          </div>

          {!activeTask || !activeTask.logs?.length ? (
            <p className="text-sm text-on-surface-variant">No processing logs recorded yet.</p>
          ) : (
            <div className="bg-slate-950 text-slate-100 rounded-xl p-4 font-mono text-xs space-y-2 max-h-96 overflow-y-auto">
              {activeTask.logs.map((log, i) => (
                <div key={i} className="flex items-start gap-2">
                  <span className="text-slate-400 shrink-0">
                    [{new Date(log.timestamp).toLocaleTimeString()}]
                  </span>
                  <span
                    className={`uppercase font-bold shrink-0 ${
                      log.level === 'error'
                        ? 'text-red-400'
                        : log.level === 'warn'
                          ? 'text-amber-400'
                          : log.level === 'success'
                            ? 'text-emerald-400'
                            : 'text-sky-400'
                    }`}
                  >
                    [{log.stage}]
                  </span>
                  <span>{log.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 6. Failed Tasks and Retry */}
      {activeSection === 'failed' && (
        <div className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30 space-y-4">
          <h2 className="text-lg font-bold text-on-surface">Failed Tasks and Retry</h2>
          {failedTasks.length === 0 ? (
            <p className="text-sm text-on-surface-variant">No failed AI Agent tasks found.</p>
          ) : (
            <div className="space-y-3">
              {failedTasks.map((t) => (
                <div
                  key={t._id}
                  className="p-4 rounded-xl border border-red-200 dark:border-red-900/40 bg-red-50/40 dark:bg-red-900/10 flex flex-col md:flex-row md:items-center md:justify-between gap-3"
                >
                  <div>
                    <p className="text-sm font-bold text-on-surface">
                      {t.examId?.title || 'Exam'} — {t.studentId?.name || 'Student'}
                    </p>
                    <p className="text-xs text-red-600 dark:text-red-400 mt-1">
                      Failed at stage <span className="font-bold">{t.failedStage || 'unknown'}</span>: {t.lastError || 'Unknown error'}
                    </p>
                    <p className="text-[11px] text-on-surface-variant mt-0.5">Attempts: {t.attempts}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => inspectTask(t._id, 'logs')}
                      className="px-3 py-1.5 rounded-xl border border-outline-variant/40 text-xs font-semibold cursor-pointer"
                    >
                      View Logs
                    </button>
                    <button
                      onClick={() => handleRetryTask(t._id)}
                      className="px-4 py-1.5 rounded-xl bg-primary text-on-primary text-xs font-bold cursor-pointer"
                    >
                      Retry Task
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 7. Faculty Approval */}
      {activeSection === 'approval' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30 space-y-4">
            <h2 className="text-lg font-bold text-on-surface">Faculty Approval Queue</h2>
            {approvalCandidates.length === 0 ? (
              <p className="text-sm text-on-surface-variant">
                No completed or review-required AI Agent tasks are awaiting faculty approval.
              </p>
            ) : (
              <div className="space-y-3">
                {approvalCandidates.map((t) => (
                  <div
                    key={t._id}
                    className="p-4 rounded-xl border border-outline-variant/30 flex flex-col md:flex-row md:items-center md:justify-between gap-3"
                  >
                    <div>
                      <p className="text-sm font-bold text-on-surface">
                        {t.examId?.title || 'Exam'} — {t.studentId?.name || 'Student'}
                      </p>
                      <p className="text-xs text-on-surface-variant mt-1">
                        Score: {t.resultSummary?.totalMarksAwarded ?? 0}/{t.resultSummary?.totalMaxMarks ?? 0} • Confidence:{' '}
                        {Math.round((t.resultSummary?.averageConfidence || 0) * 100)}%
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${STATUS_BADGE[t.status]}`}>
                        {t.status}
                      </span>
                      <button
                        onClick={() => inspectTask(t._id)}
                        className="px-3 py-1.5 rounded-xl border border-outline-variant/40 text-xs font-semibold cursor-pointer"
                      >
                        Inspect & Override
                      </button>
                      <button
                        onClick={() => handleApproveTask(t._id)}
                        disabled={approving}
                        className="px-4 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        Approve & Finalize
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {activeTask && activeQuestions.length > 0 && (
            <div className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <h3 className="text-base font-bold text-on-surface">
                  Inspecting: {activeTask.examId?.title} — {activeTask.studentId?.name}
                </h3>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="Optional approval note..."
                    value={approvalNotes}
                    onChange={(e) => setApprovalNotes(e.target.value)}
                    className="p-2 rounded-xl border border-outline-variant/40 text-xs bg-background"
                  />
                  <button
                    onClick={() => handleApproveTask(activeTask._id)}
                    disabled={approving || activeTask.facultyApproval?.status === 'approved'}
                    className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {activeTask.facultyApproval?.status === 'approved' ? 'Already Approved' : 'Approve & Finalize'}
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                {activeQuestions.map((q: any, idx: number) => {
                  const qNum = String(q.questionNumber || idx + 1);
                  const draft = overrideDrafts[qNum] || {
                    marks: String(q.facultyMarks ?? q.aiMarks ?? 0),
                    reason: '',
                  };
                  return (
                    <div key={qNum} className="p-4 rounded-xl border border-outline-variant/20 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-primary">Question {qNum}</span>
                        <span>
                          Current: <strong>{q.facultyMarks ?? q.aiMarks ?? 0}</strong> / {q.maximumMarks}
                        </span>
                      </div>
                      <p className="text-on-surface-variant">{q.feedback || q.reason}</p>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          max={q.maximumMarks}
                          value={draft.marks}
                          onChange={(e) =>
                            setOverrideDrafts((prev) => ({
                              ...prev,
                              [qNum]: { ...draft, marks: e.target.value },
                            }))
                          }
                          className="w-20 p-1.5 rounded-lg border border-outline-variant/40 bg-background"
                        />
                        <input
                          type="text"
                          placeholder="Override reason..."
                          value={draft.reason}
                          onChange={(e) =>
                            setOverrideDrafts((prev) => ({
                              ...prev,
                              [qNum]: { ...draft, reason: e.target.value },
                            }))
                          }
                          className="flex-grow min-w-[180px] p-1.5 rounded-lg border border-outline-variant/40 bg-background"
                        />
                        <button
                          onClick={() => handleOverrideQuestion(activeTask._id, qNum)}
                          className="px-3 py-1.5 rounded-lg bg-primary text-on-primary font-bold cursor-pointer"
                        >
                          Save Mark
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 8. Agent Settings */}
      {activeSection === 'settings' && (
        <form
          onSubmit={handleSaveSettings}
          className="bg-white dark:bg-surface-container p-6 rounded-2xl border border-outline-variant/30 space-y-4 max-w-2xl"
        >
          <h2 className="text-lg font-bold text-on-surface">AI Agent Settings</h2>
          <p className="text-xs text-on-surface-variant">
            Configure default execution behavior for your AI Evaluation Agent tasks. Saved per faculty account in MongoDB.
          </p>

          <label className="flex items-center justify-between p-3 rounded-xl border border-outline-variant/20 cursor-pointer">
            <span className="text-sm font-semibold">Auto-run OCR when answer sheet OCR is pending</span>
            <input
              type="checkbox"
              checked={settings.autoRunOcr}
              onChange={(e) => setSettings((s) => ({ ...s, autoRunOcr: e.target.checked }))}
            />
          </label>

          <label className="flex items-center justify-between p-3 rounded-xl border border-outline-variant/20 cursor-pointer">
            <span className="text-sm font-semibold">Include Reference Answers & Rubrics</span>
            <input
              type="checkbox"
              checked={settings.useReferenceAnswers}
              onChange={(e) => setSettings((s) => ({ ...s, useReferenceAnswers: e.target.checked }))}
            />
          </label>

          <label className="flex items-center justify-between p-3 rounded-xl border border-outline-variant/20 cursor-pointer">
            <span className="text-sm font-semibold">Auto-retry failed tasks</span>
            <input
              type="checkbox"
              checked={settings.autoRetryOnFailure}
              onChange={(e) => setSettings((s) => ({ ...s, autoRetryOnFailure: e.target.checked }))}
            />
          </label>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold uppercase mb-1">Confidence Threshold</label>
              <input
                type="number"
                step="0.05"
                min="0.1"
                max="1.0"
                value={settings.confidenceThreshold}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, confidenceThreshold: Number(e.target.value) }))
                }
                className="w-full p-2.5 rounded-xl border border-outline-variant/40 text-sm bg-background"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase mb-1">Max Retries</label>
              <input
                type="number"
                min="0"
                max="5"
                value={settings.maxRetries}
                onChange={(e) => setSettings((s) => ({ ...s, maxRetries: Number(e.target.value) }))}
                className="w-full p-2.5 rounded-xl border border-outline-variant/40 text-sm bg-background"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase mb-1">Evaluation Strictness</label>
              <select
                value={settings.strictness}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    strictness: e.target.value as AiAgentSettings['strictness'],
                  }))
                }
                className="w-full p-2.5 rounded-xl border border-outline-variant/40 text-sm bg-background"
              >
                <option value="strict">Strict</option>
                <option value="balanced">Balanced</option>
                <option value="lenient">Lenient</option>
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={savingSettings}
            className="px-6 py-2.5 rounded-xl bg-primary text-on-primary text-sm font-bold shadow-sm hover:opacity-95 disabled:opacity-50 cursor-pointer"
          >
            {savingSettings ? 'Saving Settings...' : 'Save Settings'}
          </button>
        </form>
      )}
    </div>
  );
};

export default FacultyAIAgent;

import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useNotifications } from '../../context/NotificationContext';
import { subjectService } from '../../services/subject.service';
import { Subject } from '../../types';
import { examService, Exam } from '../../services/exam.service';
import { resultsService, ExamAnalytics, ResultSummary } from '../../services/results.service';
import analyticsService from '../../services/analytics.service';
import { LoadingSpinner } from '../../components/ui/LoadingSpinner';
import { EmptyState } from '../../components/ui/EmptyState';
import { getErrorMessage } from '../../utils/fileDownload';

export const FacultyReports: React.FC = () => {
  const { addToast } = useNotifications();
  const navigate = useNavigate();

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('');
  const [selectedExamId, setSelectedExamId] = useState<string>('');

  const [analytics, setAnalytics] = useState<ExamAnalytics | null>(null);
  const [results, setResults] = useState<ResultSummary[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'finalized' | 'pending_finalization'>('all');

  const [loadingInit, setLoadingInit] = useState(true);
  const [loadingReport, setLoadingReport] = useState(false);
  const [exportingKey, setExportingKey] = useState<string | null>(null);

  useEffect(() => {
    const loadBaseData = async () => {
      try {
        setLoadingInit(true);
        const [subjectList, examList] = await Promise.all([
          subjectService.getSubjects().catch(() => []),
          examService.getExams(),
        ]);
        const safeSubjects = Array.isArray(subjectList) ? subjectList : [];
        const safeExams = Array.isArray(examList) ? examList : [];
        setSubjects(safeSubjects);
        setExams(safeExams);

        if (safeExams.length > 0) {
          setSelectedExamId(safeExams[0].id || safeExams[0]._id || '');
        }
      } catch (err: any) {
        addToast(getErrorMessage(err, 'Failed to load subjects and exams for academic reports.'), 'error');
      } finally {
        setLoadingInit(false);
      }
    };
    loadBaseData();
  }, [addToast]);

  const filteredExams = useMemo(() => {
    if (!selectedSubjectId) return exams;
    return exams.filter((ex) => {
      const subRef: any = ex.subject || (ex as any).subjectId;
      const subId = typeof subRef === 'object' ? subRef?._id || subRef?.id : subRef;
      return subId === selectedSubjectId;
    });
  }, [exams, selectedSubjectId]);

  useEffect(() => {
    if (filteredExams.length === 0) {
      setSelectedExamId('');
      setAnalytics(null);
      setResults([]);
      return;
    }
    const stillValid = filteredExams.some((ex) => (ex.id || ex._id) === selectedExamId);
    if (!stillValid) {
      setSelectedExamId(filteredExams[0].id || filteredExams[0]._id || '');
    }
  }, [filteredExams, selectedExamId]);

  useEffect(() => {
    if (!selectedExamId) return;

    const loadExamReportData = async () => {
      try {
        setLoadingReport(true);
        const [analyticsRes, resultsRes] = await Promise.all([
          resultsService.getExamAnalytics(selectedExamId),
          resultsService.getExamResults(selectedExamId, { limit: 100 }),
        ]);
        setAnalytics(analyticsRes);
        setResults(Array.isArray(resultsRes?.data) ? resultsRes.data : []);
      } catch (err: any) {
        setAnalytics(null);
        setResults([]);
        addToast(getErrorMessage(err, 'Failed to load academic report metrics for this exam.'), 'error');
      } finally {
        setLoadingReport(false);
      }
    };

    loadExamReportData();
  }, [selectedExamId, addToast]);

  const selectedExam = useMemo(
    () => exams.find((ex) => (ex.id || ex._id) === selectedExamId) || null,
    [exams, selectedExamId]
  );

  const visibleResults = useMemo(() => {
    return results.filter((r) => {
      if (statusFilter === 'finalized' && !r.isFinalized) return false;
      if (statusFilter === 'pending_finalization' && r.isFinalized) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        (r.studentName || '').toLowerCase().includes(q) ||
        (r.studentIdentifier || '').toLowerCase().includes(q)
      );
    });
  }, [results, statusFilter, searchQuery]);

  const runExport = async (key: string, fn: () => Promise<void>, successMessage: string) => {
    try {
      setExportingKey(key);
      await fn();
      addToast(successMessage, 'success');
    } catch (err: any) {
      addToast(getErrorMessage(err, 'Failed to download report.'), 'error');
    } finally {
      setExportingKey(null);
    }
  };

  if (loadingInit) {
    return <LoadingSpinner size="lg" className="py-24" />;
  }

  return (
    <div className="flex flex-col gap-6 text-left animate-fade-in">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-outline-variant/30 pb-5">
        <div>
          <h2 className="text-2xl font-black text-on-surface font-display">Academic Reports &amp; Exports</h2>
          <p className="text-xs text-outline mt-1">
            Official finalized exam performance summaries, student scorecards, and downloadable CSV, Excel, and PDF reports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Subject Filter */}
          <select
            value={selectedSubjectId}
            onChange={(e) => setSelectedSubjectId(e.target.value)}
            className="px-3 py-2 text-xs font-bold bg-white dark:bg-surface-container border border-outline-variant/40 rounded-xl text-on-surface focus:outline-none focus:border-primary"
          >
            <option value="">All Subjects ({subjects.length})</option>
            {subjects.map((sub) => (
              <option key={sub.id || sub._id} value={sub.id || sub._id}>
                {sub.code} — {sub.name}
              </option>
            ))}
          </select>

          {/* Exam Selector */}
          <select
            value={selectedExamId}
            onChange={(e) => setSelectedExamId(e.target.value)}
            disabled={filteredExams.length === 0}
            className="px-3 py-2 text-xs font-bold bg-white dark:bg-surface-container border border-outline-variant/40 rounded-xl text-on-surface focus:outline-none focus:border-primary max-w-xs"
          >
            {filteredExams.length === 0 ? (
              <option value="">No exams in subject</option>
            ) : (
              filteredExams.map((ex) => (
                <option key={ex.id || ex._id} value={ex.id || ex._id}>
                  {ex.title} ({ex.totalMarks} Marks)
                </option>
              ))
            )}
          </select>

          <Link
            to="/faculty/analytics"
            className="px-3.5 py-2 border border-outline-variant/40 text-on-surface hover:bg-surface-container-high rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition"
          >
            <span className="material-symbols-outlined text-sm text-primary">monitoring</span>
            Open Analytics
          </Link>
        </div>
      </div>

      {!selectedExamId ? (
        <EmptyState
          title="No Examinations Found"
          description="Create an examination and evaluate submissions to generate official academic reports."
          actionText="Manage Examinations"
          onAction={() => navigate('/faculty/exams')}
        />
      ) : loadingReport ? (
        <LoadingSpinner size="lg" className="py-20" />
      ) : (
        <>
          {/* Exam Export Action Bar */}
          <div className="glass-card p-5 rounded-2xl border border-outline-variant/30 bg-white dark:bg-surface-container flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm">
            <div>
              <span className="text-[10px] font-black uppercase tracking-wider text-primary">Selected Examination Report</span>
              <h3 className="text-lg font-extrabold text-on-surface mt-0.5">
                {selectedExam?.title || 'Examination'}
              </h3>
              <p className="text-xs text-outline">
                Max Marks: {selectedExam?.totalMarks ?? analytics?.averageMarks ?? 0}
                {analytics?.hasPassingRule && ` • Passing Marks: ${analytics.passingMarks}`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                onClick={() =>
                  runExport(
                    'csv',
                    () => resultsService.exportExamResultsCSV(selectedExamId),
                    'Exam results CSV downloaded.'
                  )
                }
                disabled={exportingKey !== null}
                className="px-3.5 py-2 border border-outline-variant/40 text-on-surface hover:bg-surface-container-low rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-sm text-emerald-600">csv</span>
                {exportingKey === 'csv' ? 'Exporting...' : 'Results CSV'}
              </button>

              <button
                onClick={() =>
                  runExport(
                    'excel',
                    () => analyticsService.exportExcel(selectedExamId),
                    'Analytics Excel workbook downloaded.'
                  )
                }
                disabled={exportingKey !== null}
                className="px-3.5 py-2 border border-outline-variant/40 text-on-surface hover:bg-surface-container-low rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-sm text-blue-600">table_chart</span>
                {exportingKey === 'excel' ? 'Exporting...' : 'Analytics Excel'}
              </button>

              <button
                onClick={() =>
                  runExport(
                    'summary-pdf',
                    () => resultsService.downloadExamSummaryReport(selectedExamId),
                    'Exam summary report downloaded.'
                  )
                }
                disabled={exportingKey !== null}
                className="px-3.5 py-2 bg-primary text-on-primary hover:bg-primary/90 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-sm"
              >
                <span className="material-symbols-outlined text-sm">picture_as_pdf</span>
                {exportingKey === 'summary-pdf' ? 'Downloading...' : 'Summary Report'}
              </button>

              <Link
                to={`/faculty/exams/${selectedExamId}/results`}
                className="px-3.5 py-2 bg-secondary/10 text-secondary border border-secondary/20 hover:bg-secondary/20 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition"
              >
                <span className="material-symbols-outlined text-sm">open_in_new</span>
                Detailed Results
              </Link>
            </div>
          </div>

          {/* Real KPI Summary Cards */}
          {analytics && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="glass-card p-5 rounded-2xl border border-outline-variant/30 bg-white dark:bg-surface-container shadow-sm">
                <p className="text-[10px] font-black uppercase tracking-wider text-outline">Total Submissions</p>
                <p className="text-2xl font-black text-on-surface mt-1">{analytics.totalAnswerSheets}</p>
                <p className="text-[11px] text-outline mt-1">
                  <span className="text-emerald-600 font-bold">{analytics.finalizedResults} Finalized</span> •{' '}
                  <span className="text-amber-600 font-bold">{analytics.pendingReview} Pending</span>
                </p>
              </div>

              <div className="glass-card p-5 rounded-2xl border border-outline-variant/30 bg-white dark:bg-surface-container shadow-sm">
                <p className="text-[10px] font-black uppercase tracking-wider text-outline">Class Average</p>
                <p className="text-2xl font-black text-primary mt-1">{analytics.averagePercentage}%</p>
                <p className="text-[11px] text-outline mt-1">
                  Final Avg: {analytics.averageMarks} / {selectedExam?.totalMarks ?? '-'}
                </p>
              </div>

              <div className="glass-card p-5 rounded-2xl border border-outline-variant/30 bg-white dark:bg-surface-container shadow-sm">
                <p className="text-[10px] font-black uppercase tracking-wider text-outline">Highest / Lowest</p>
                <p className="text-2xl font-black text-emerald-600 mt-1">
                  {analytics.highestScore}{' '}
                  <span className="text-base text-outline font-semibold">/ {analytics.lowestScore}</span>
                </p>
                <p className="text-[11px] text-outline mt-1">
                  AI Avg: {analytics.aiFacultyComparison?.averageAIMarks ?? 0} pts
                </p>
              </div>

              <div className="glass-card p-5 rounded-2xl border border-outline-variant/30 bg-white dark:bg-surface-container shadow-sm">
                <p className="text-[10px] font-black uppercase tracking-wider text-outline">Pass Rate</p>
                {analytics.hasPassingRule ? (
                  <>
                    <p className="text-2xl font-black text-on-surface mt-1">{analytics.passPercentage}%</p>
                    <p className="text-[11px] text-outline mt-1">
                      <span className="text-emerald-600 font-bold">{analytics.passCount} Pass</span> •{' '}
                      <span className="text-rose-600 font-bold">{analytics.failCount} Fail</span>
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-base font-bold text-amber-600 mt-2">No Pass Threshold</p>
                    <p className="text-[11px] text-outline mt-1">Configure passing marks in exam settings</p>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Student Scorecards & Individual Downloads */}
          <div className="glass-card p-6 rounded-2xl border border-outline-variant/30 bg-white dark:bg-surface-container space-y-4 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-outline-variant/20 pb-4">
              <div>
                <h3 className="text-base font-extrabold text-on-surface">Candidate Academic Scorecards</h3>
                <p className="text-xs text-outline">
                  Inspect official finalized results or download individual candidate evaluation reports.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <span className="material-symbols-outlined text-sm text-outline absolute left-3 top-2.5">search</span>
                  <input
                    type="text"
                    placeholder="Search student or ID..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-8 pr-3 py-1.5 text-xs bg-surface-container-low border border-outline-variant/40 rounded-xl text-on-surface focus:outline-none focus:border-primary"
                  />
                </div>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as any)}
                  className="px-3 py-1.5 text-xs font-bold bg-surface-container-low border border-outline-variant/40 rounded-xl text-on-surface focus:outline-none"
                >
                  <option value="all">All Records ({results.length})</option>
                  <option value="finalized">Finalized Only</option>
                  <option value="pending_finalization">Pending Review</option>
                </select>
              </div>
            </div>

            {visibleResults.length === 0 ? (
              <div className="py-12 text-center text-xs text-outline">
                No candidate report records match the selected exam or filter criteria.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-outline-variant/20 text-[10px] font-black uppercase text-outline tracking-wider">
                      <th className="py-3 px-3">Student ID</th>
                      <th className="py-3 px-3">Candidate Name</th>
                      <th className="py-3 px-3 text-right">AI Marks</th>
                      <th className="py-3 px-3 text-right">Final Marks</th>
                      <th className="py-3 px-3 text-right">Percentage</th>
                      <th className="py-3 px-3 text-center">Status</th>
                      <th className="py-3 px-3 text-right">Report Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/10">
                    {visibleResults.map((row) => (
                      <tr key={row.evaluationId || row.answerSheetId} className="hover:bg-surface-container-low/40 transition">
                        <td className="py-3 px-3 font-bold text-primary">{row.studentIdentifier}</td>
                        <td className="py-3 px-3 font-semibold text-on-surface">{row.studentName}</td>
                        <td className="py-3 px-3 text-right text-outline">{row.aiTotalMarks ?? '—'}</td>
                        <td className="py-3 px-3 text-right font-black text-on-surface">
                          {row.isFinalized ? `${row.obtainedMarks} / ${row.totalMarks}` : 'Pending'}
                        </td>
                        <td className="py-3 px-3 text-right font-bold text-on-surface">
                          {row.isFinalized ? `${row.percentage}%` : '—'}
                        </td>
                        <td className="py-3 px-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              row.isFinalized
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200'
                            }`}
                          >
                            {row.isFinalized ? row.resultStatus || 'Finalized' : 'Pending Review'}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right">
                          <div className="inline-flex items-center gap-2">
                            {row.isFinalized && row.evaluationId ? (
                              <>
                                <Link
                                  to={`/faculty/results/${row.evaluationId}`}
                                  className="px-2.5 py-1 bg-primary/10 text-primary hover:bg-primary/20 rounded-lg font-bold text-[11px] transition"
                                >
                                  View
                                </Link>
                                <button
                                  onClick={() =>
                                    runExport(
                                      `ind-${row.evaluationId}`,
                                      () => resultsService.downloadIndividualReport(row.evaluationId),
                                      `Downloaded report for ${row.studentName}.`
                                    )
                                  }
                                  disabled={exportingKey !== null}
                                  className="px-2.5 py-1 border border-outline-variant/40 text-on-surface hover:bg-surface-container-high rounded-lg font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <span className="material-symbols-outlined text-xs">download</span>
                                  {exportingKey === `ind-${row.evaluationId}` ? '...' : 'Report'}
                                </button>
                              </>
                            ) : (
                              <Link
                                to={`/faculty/pending/${row.answerSheetId}`}
                                className="px-2.5 py-1 border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 rounded-lg font-bold text-[11px] transition"
                              >
                                Review &amp; Finalize
                              </Link>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default FacultyReports;

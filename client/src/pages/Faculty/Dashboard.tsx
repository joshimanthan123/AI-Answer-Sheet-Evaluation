import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { facultyService } from '../../services/faculty.service';
import subjectService from '../../services/subject.service';
import { Subject } from '../../types';
import { LoadingSpinner } from '../../components/ui/LoadingSpinner';
import { getErrorMessage } from '../../utils/fileDownload';
import WorkAgentPanel from '../../components/WorkAgentPanel';
import { useFacultyRealtimeUpdates } from '../../hooks/useFacultyRealtimeUpdates';

export const FacultyDashboard: React.FC = () => {
  const { user } = useAuth();
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [selectedSubId, setSelectedSubId] = useState('');
  const [dashboardData, setDashboardData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorRec, setErrorRec] = useState('');

  useEffect(() => {
    subjectService
      .getSubjects()
      .then((subs) => setSubjects(subs))
      .catch(() => setSubjects([]));
  }, []);

  const loadDashboard = useCallback(async (silent = false) => {
    try {
      setErrorRec('');
      if (silent) setRefreshing(true);
      else setLoading(true);
      const dash = await facultyService.getDashboardData(selectedSubId || undefined);
      setDashboardData(dash);
    } catch (err: any) {
      console.error('Faculty Dashboard Data Retrieval Error:', err);
      const status = err?.statusCode || err?.response?.status;
      if (status === 401) {
        setErrorRec('Authentication error. Session expired or invalid credentials.');
      } else if (status === 403) {
        setErrorRec('Access Denied. You do not have faculty authorization.');
      } else if (!silent) {
        setErrorRec(getErrorMessage(err, 'Failed to retrieve dashboard data from server.'));
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [selectedSubId]);

  useEffect(() => {
    loadDashboard(Boolean(dashboardData));
  }, [selectedSubId]);

  useFacultyRealtimeUpdates(() => {
    loadDashboard(true);
  });

  if (loading) return <LoadingSpinner size="lg" className="py-20" />;

  const stats = dashboardData?.statistics || {
    totalSubjects: 0,
    totalExams: 0,
    totalAnswerSheets: 0,
    pendingEvaluations: 0,
    completedEvaluations: 0,
    failedEvaluations: 0,
    discrepancyFlags: 0,
    averageClassMarks: '0'
  };

  const distributionData = dashboardData?.chartData?.markDistribution || [
    { label: '<40%', amt: 0, color: 'bg-red-500' },
    { label: '40-60%', amt: 0, color: 'bg-amber-500' },
    { label: '60-80%', amt: 0, color: 'bg-primary' },
    { label: '80-100%', amt: 0, color: 'bg-green-600' }
  ];

  const hasChartData = distributionData.some((d: any) => d.amt > 0);
  const recentSubmissions = dashboardData?.recentSubmissions || [];

  const formatActivityTime = (dateString: string) => {
    try {
      const date = new Date(dateString);
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' - ' + date.toLocaleDateString([], { month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  };

  return (
    <div className="flex flex-col gap-8 text-left animate-fade-in pb-12">
      {/* Intro & filter header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-on-surface font-display">
            Welcome back, {user?.name || 'Evaluator'}
          </h2>
          <p className="text-sm text-on-surface-variant mt-1">Manage exams, reference answers, AI evaluations, and student grading workflows.</p>
        </div>

        <div className="flex items-center gap-3">
          {refreshing && (
            <span className="material-symbols-outlined animate-spin text-primary text-base">progress_activity</span>
          )}
          <span className="text-xs font-semibold text-outline uppercase tracking-wider">Focus Subject:</span>
          <select 
            value={selectedSubId}
            onChange={(e) => setSelectedSubId(e.target.value)}
            className="px-3 py-1.5 border border-outline-variant/60 rounded-xl bg-white dark:bg-surface-container text-xs font-bold text-on-surface cursor-pointer focus:outline-none focus:border-primary"
          >
            <option value="">All Subjects</option>
            {subjects.map(sub => (
              <option key={sub.id} value={sub.id}>{sub.code} - {sub.name}</option>
            ))}
          </select>
        </div>
      </div>

      {errorRec && (
        <div className="p-4 bg-error-container/30 border border-error/20 text-error rounded-xl text-xs font-semibold">
          {errorRec}
        </div>
      )}

      <WorkAgentPanel />

      {/* Live Automatic Evaluation Pipeline Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <Link to="/faculty/evaluation-queue" className="glass-card p-4 rounded-2xl border border-outline-variant/25 bg-white dark:bg-surface-container hover:border-primary/40 transition-all">
          <span className="text-[10px] font-bold text-outline uppercase tracking-wider">Pending Submissions</span>
          <h3 className="text-2xl font-black text-slate-800 dark:text-on-surface mt-1 tabular-nums">{stats.pendingSubmissions ?? 0}</h3>
        </Link>
        <Link to="/faculty/evaluation-queue" className="glass-card p-4 rounded-2xl border border-outline-variant/25 bg-white dark:bg-surface-container hover:border-indigo-400 transition-all">
          <span className="text-[10px] font-bold text-indigo-600 uppercase tracking-wider">Currently Processing</span>
          <h3 className="text-2xl font-black text-indigo-600 mt-1 tabular-nums">{stats.currentlyProcessing ?? 0}</h3>
        </Link>
        <Link to="/faculty/evaluations?view=pending" className="glass-card p-4 rounded-2xl border border-outline-variant/25 bg-white dark:bg-surface-container hover:border-amber-400 transition-all">
          <span className="text-[10px] font-bold text-amber-600 uppercase tracking-wider">Awaiting Faculty Review</span>
          <h3 className="text-2xl font-black text-amber-600 mt-1 tabular-nums">{stats.awaitingFacultyReview ?? 0}</h3>
        </Link>
        <Link to="/faculty/evaluations" className="glass-card p-4 rounded-2xl border border-outline-variant/25 bg-white dark:bg-surface-container hover:border-emerald-400 transition-all">
          <span className="text-[10px] font-bold text-emerald-600 uppercase tracking-wider">Approved Evaluations</span>
          <h3 className="text-2xl font-black text-emerald-600 mt-1 tabular-nums">{stats.approvedEvaluations ?? 0}</h3>
        </Link>
        <Link to="/faculty/evaluation-queue" className="glass-card p-4 rounded-2xl border border-outline-variant/25 bg-white dark:bg-surface-container hover:border-red-400 transition-all">
          <span className="text-[10px] font-bold text-red-600 uppercase tracking-wider">Failed Evaluations</span>
          <h3 className="text-2xl font-black text-red-600 mt-1 tabular-nums">{stats.failedEvaluations ?? 0}</h3>
        </Link>
      </div>

      {Number(stats.failedEvaluations || 0) > 0 && (
        <div className="p-4 bg-amber-50 dark:bg-amber-950/20 border border-amber-300/60 dark:border-amber-700/40 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-amber-800 dark:text-amber-300 text-xs font-semibold">
            <span className="material-symbols-outlined text-lg">error</span>
            <span>
              {stats.failedEvaluations} submission(s) encountered OCR or AI evaluation failures and require attention.
            </span>
          </div>
          <Link
            to="/faculty/evaluation-queue"
            className="px-3 py-1.5 bg-amber-600 text-white rounded-xl text-[11px] font-bold hover:bg-amber-700 transition-colors shrink-0 text-center"
          >
            Inspect Failed Items
          </Link>
        </div>
      )}

      {/* Bento Grid Analytics (5 clickable slots) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-6">
        <Link
          to="/faculty/subjects"
          className="glass-card p-6 rounded-2xl border-outline-variant/30 flex flex-col justify-between bg-white dark:bg-surface-container hover:border-primary/40 hover:shadow-md transition-all"
        >
          <div>
            <span className="text-[10px] font-bold text-outline uppercase tracking-wider">Total Subjects</span>
            <h3 className="text-3xl font-black text-primary mt-2 font-display">{stats.totalSubjects}</h3>
          </div>
          <p className="text-xs text-on-surface-variant mt-4 flex items-center justify-between">
            <span>Assigned to your profile</span>
            <span className="material-symbols-outlined text-sm text-primary">arrow_forward</span>
          </p>
        </Link>

        <Link
          to={selectedSubId ? `/faculty/exams?subjectId=${selectedSubId}` : '/faculty/exams'}
          className="glass-card p-6 rounded-2xl border-outline-variant/30 flex flex-col justify-between bg-white dark:bg-surface-container hover:border-secondary/40 hover:shadow-md transition-all"
        >
          <div>
            <span className="text-[10px] font-bold text-outline uppercase tracking-wider">Total Exams</span>
            <h3 className="text-3xl font-black text-secondary mt-2 font-display">{stats.totalExams}</h3>
          </div>
          <p className="text-xs text-on-surface-variant mt-4 flex items-center justify-between">
            <span>Active and draft exams</span>
            <span className="material-symbols-outlined text-sm text-secondary">arrow_forward</span>
          </p>
        </Link>

        <Link
          to="/faculty/evaluation-queue"
          className="glass-card p-6 rounded-2xl border-outline-variant/30 flex flex-col justify-between bg-white dark:bg-surface-container hover:border-green-500/40 hover:shadow-md transition-all"
        >
          <div>
            <span className="text-[10px] font-bold text-outline uppercase tracking-wider">Total Answer Sheets</span>
            <h3 className="text-3xl font-black text-green-700 mt-2 font-display">{stats.totalAnswerSheets}</h3>
          </div>
          <p className="text-xs text-on-surface-variant mt-4 flex items-center justify-between">
            <span>{stats.completedEvaluations || 0} completed</span>
            <span className="material-symbols-outlined text-sm text-green-700">arrow_forward</span>
          </p>
        </Link>

        <Link
          to="/faculty/evaluations?view=pending"
          className="glass-card p-6 rounded-2xl border-outline-variant/30 flex flex-col justify-between bg-white dark:bg-surface-container hover:border-orange-500/40 hover:shadow-md transition-all"
        >
          <div>
            <span className="text-[10px] font-bold text-outline uppercase tracking-wider">Pending Evaluations</span>
            <h3 className="text-3xl font-black text-orange-600 mt-2 font-display">{stats.pendingEvaluations}</h3>
          </div>
          <p className="text-xs text-on-surface-variant mt-4 flex items-center justify-between">
            <span>Awaiting review or OCR</span>
            <span className="material-symbols-outlined text-sm text-orange-600">arrow_forward</span>
          </p>
        </Link>

        <Link
          to="/faculty/analytics"
          className="glass-card p-6 rounded-2xl border-outline-variant/30 flex flex-col justify-between bg-white dark:bg-surface-container hover:border-purple-500/40 hover:shadow-md transition-all"
        >
          <div>
            <span className="text-[10px] font-bold text-outline uppercase tracking-wider">Average Class Marks</span>
            <h3 className="text-3xl font-black text-purple-700 mt-2 font-display">{stats.averageClassMarks}%</h3>
          </div>
          <p className="text-xs text-on-surface-variant mt-4 flex items-center justify-between">
            <span>Across graded evaluations</span>
            <span className="material-symbols-outlined text-sm text-purple-700">arrow_forward</span>
          </p>
        </Link>
      </div>

      {/* Distribution charts rendering block */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Class distribution metrics bars */}
        <div className="lg:col-span-2 glass-card p-6 rounded-2xl border-outline-variant/30 bg-white dark:bg-surface-container">
          <h3 className="text-base font-bold text-on-surface mb-6 flex items-center gap-2 font-display">
            <span className="material-symbols-outlined text-primary text-xl">analytics</span> Mark Distribution Ranges
          </h3>
          
          {!hasChartData ? (
            <div className="h-44 flex flex-col items-center justify-center text-xs text-outline gap-2">
              <span className="material-symbols-outlined text-3xl text-outline/50">bar_chart</span>
              No evaluated mark distribution data available yet
            </div>
          ) : (
            <div className="h-44 flex items-end justify-between px-6 pb-2">
              {distributionData.map((d: any) => {
                const maxVal = Math.max(...distributionData.map((x: any) => x.amt), 1);
                const heightPct = d.amt > 0 ? Math.max((d.amt / maxVal) * 80 + 8, 12) : 0;
                return (
                  <div key={d.label} className="flex flex-col items-center gap-2 flex-grow">
                    <div className="w-12 bg-outline-variant/10 rounded-t-lg h-32 relative">
                      <div 
                        className={`absolute bottom-0 w-full rounded-t-lg transition-all duration-700 ease-out ${d.color}`}
                        style={{ height: `${heightPct}%` }}
                      >
                        <span className="absolute -top-6 left-1/2 -translate-x-1/2 text-[10px] font-bold text-on-surface">
                          {d.amt}
                        </span>
                      </div>
                    </div>
                    <span className="text-[10px] font-bold text-outline uppercase mt-1">{d.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Action Panel and Logs split */}
        <div className="flex flex-col gap-4">
          {/* Recent Activity Log */}
          <div className="glass-card p-5 rounded-2xl border-outline-variant/30 text-left bg-white dark:bg-surface-container flex flex-col gap-4 flex-grow max-h-[170px] overflow-y-auto custom-scrollbar">
            <h4 className="font-bold text-xs text-on-surface flex items-center gap-1.5 font-display uppercase tracking-wider">
              <span className="material-symbols-outlined text-[16px] text-primary">history</span> Recent Activity
            </h4>
            
            {!dashboardData?.recentActivity || dashboardData.recentActivity.length === 0 ? (
              <p className="text-[11px] text-outline italic py-4 text-center">No recent activity</p>
            ) : (
              <div className="flex flex-col gap-3">
                {dashboardData.recentActivity.map((act: any, idx: number) => (
                  <div key={idx} className="flex gap-2.5 text-[11px] items-start border-l-2 border-primary/20 pl-2">
                    <div className="flex-grow">
                      <p className="text-on-surface font-semibold leading-tight">{act.message}</p>
                      <span className="text-[9px] text-outline mt-0.5 block">{formatActivityTime(act.createdAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex gap-4">
            <Link 
              to="/faculty/reference-answers" 
              className="flex-1 py-3 bg-primary/10 text-primary border border-primary/20 font-black text-[10px] text-center rounded-xl hover:bg-primary/20 transition-all shadow-sm active:scale-95 flex items-center justify-center gap-1 uppercase tracking-wider"
            >
              <span className="material-symbols-outlined text-sm">menu_book</span> Reference Answers
            </Link>
            
            <Link 
              to="/faculty/evaluation-queue" 
              className="flex-1 py-3 bg-secondary text-on-secondary font-black text-[10px] text-center rounded-xl hover:shadow-md transition-all shadow-sm active:scale-95 flex items-center justify-center gap-1 uppercase tracking-wider"
            >
              <span className="material-symbols-outlined text-sm">pipeline</span> Evaluation Queue
            </Link>
          </div>
        </div>
      </div>

      {/* Pending Evaluations list table */}
      <div className="glass-card rounded-2xl border-outline-variant/30 overflow-hidden shadow-sm bg-white dark:bg-surface-container">
        <div className="px-6 py-4 border-b border-outline-variant/30 bg-surface-container-low flex justify-between items-center">
          <h3 className="font-bold text-sm">Actionable Review Queue</h3>
          <Link to="/faculty/evaluations?view=pending" className="text-xs text-primary font-bold hover:underline">
            All pending submissions ({stats.pendingEvaluations})
          </Link>
        </div>

        {recentSubmissions.length === 0 ? (
          <p className="p-8 text-xs text-outline text-center">No pending answer sheets flagged for review under the selected subject filter.</p>
        ) : (
          <div className="overflow-x-auto custom-scrollbar">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-container text-on-surface-variant font-semibold text-[11px] uppercase tracking-wider border-b border-outline-variant/20">
                  <th className="px-6 py-3">Student Name</th>
                  <th className="px-6 py-3">Subject</th>
                  <th className="px-6 py-3">Submission Status</th>
                  <th className="px-6 py-3 text-right">Audit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/10 text-xs text-on-surface-variant">
                {recentSubmissions.map((s: any) => (
                  <tr key={s._id} className="hover:bg-primary/5 transition-colors">
                    <td className="px-6 py-4">
                      <span className="font-bold text-on-surface block">
                        {s.student?.name || 'Student'}
                        {(s.enrollmentNumber || s.student?.rollNo) ? ` (${s.enrollmentNumber || s.student?.rollNo})` : ''}
                      </span>
                      <span className="text-[10px] text-outline mt-0.5">{s.uploadedFileName || (s.submissionType === 'DIGITAL' ? 'Digital Answer Pad' : 'Uploaded Answer Sheet')}</span>
                    </td>
                    <td className="px-6 py-4 font-semibold text-on-surface">{s.exam?.title || s.subject?.code || s.subject?.name || 'N/A'}</td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${
                          String(s.canonicalStatus || s.submissionStatus).includes('Failed') ? 'bg-red-500' :
                          String(s.canonicalStatus || s.submissionStatus) === 'Approved' ? 'bg-emerald-500' :
                          String(s.canonicalStatus || s.submissionStatus).includes('Review') ? 'bg-amber-500' :
                          'bg-indigo-500'
                        }`} />
                        <span className="font-semibold text-on-surface">{s.canonicalStatus || s.submissionStatus || s.processingStatus}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <Link
                          to={`/faculty/answer-sheets/${s._id}`}
                          className="px-2.5 py-1.5 bg-surface-container border border-outline-variant/40 text-on-surface rounded-xl font-bold text-[11px] hover:border-primary"
                        >
                          Inspect Scan
                        </Link>
                        <Link 
                          to={`/faculty/pending/${s._id}`} 
                          className="px-3 py-1.5 bg-secondary text-white rounded-xl font-bold text-[11px]"
                        >
                          Grade & Verify
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default FacultyDashboard;

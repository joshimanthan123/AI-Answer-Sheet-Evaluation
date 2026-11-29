import React, { useEffect, useState, useCallback } from 'react';
import { studentService } from '../../services/student.service';
import { Evaluation } from '../../types';
import { LoadingSpinner } from '../../components/ui/LoadingSpinner';
import EmptyState from '../../components/ui/EmptyState';
import { Link } from 'react-router-dom';

export const StudentResults: React.FC = () => {
  const [results, setResults] = useState<Evaluation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadResults = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await studentService.getResults();
      setResults(Array.isArray(data) ? data : []);
    } catch (err: any) {
      console.error('Failed to fetch student results:', err);
      setError(
        err?.response?.data?.message ||
          err?.message ||
          'Unable to load published results. Please try again.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadResults();
  }, [loadResults]);

  if (loading) return <LoadingSpinner size="lg" className="py-20" />;

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center gap-4 animate-fade-in">
        <span className="material-symbols-outlined text-red-500 text-5xl">error</span>
        <h3 className="text-lg font-bold text-on-surface">Unable to Load Results</h3>
        <p className="text-xs text-on-surface-variant max-w-md">{error}</p>
        <button
          type="button"
          onClick={loadResults}
          className="px-6 py-2.5 bg-primary text-on-primary rounded-xl text-xs font-bold hover:shadow-md transition-all cursor-pointer active:scale-95"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 text-left animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-on-surface font-display">Published Results</h2>
          <p className="text-sm text-on-surface-variant mt-1">
            Check finalized exam-wise marks, percentages, question-wise breakdowns, and faculty feedback.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/student/upload-answer-sheet"
            className="px-3.5 py-2 bg-surface-container-low hover:bg-surface-container border border-outline-variant/30 rounded-xl text-xs font-bold text-on-surface transition-all"
          >
            Check Pending Submissions
          </Link>
          <button
            type="button"
            onClick={loadResults}
            className="px-3.5 py-2 bg-primary/10 hover:bg-primary/20 text-primary rounded-xl text-xs font-bold flex items-center gap-1 cursor-pointer transition-all"
          >
            <span className="material-symbols-outlined text-sm">refresh</span>
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {results.length === 0 ? (
        <div className="space-y-4">
          <EmptyState
            title="No results published yet"
            description="Results appear here only after AI evaluation and faculty review are finalized and officially released."
          />
          <div className="text-center">
            <Link
              to="/student/upload-answer-sheet"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:underline"
            >
              <span>Track pending evaluations in Submission History</span>
              <span className="material-symbols-outlined text-sm">arrow_forward</span>
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {results.map((res: any, idx: number) => {
            const examName = res.examName || 'Examination';
            const subjectName = res.subjectName || res.examName || 'Subject';
            const finalScore = Number(res.finalScore ?? 0);
            const totalScore = Number(res.totalScore ?? 100);
            const percentage =
              res.percentage !== undefined && res.percentage !== null
                ? Number(res.percentage).toFixed(1)
                : totalScore > 0
                ? ((finalScore / totalScore) * 100).toFixed(1)
                : '0.0';
            const isPassing = Number(percentage) >= 40;
            const resId = res.id || res.answerSheetId || `res-${idx}`;

            return (
              <div
                key={resId}
                className="glass-card p-6 rounded-2xl border border-outline-variant/20 flex flex-col justify-between bg-white dark:bg-surface-container hover:shadow-md transition-shadow"
              >
                <div className="flex justify-between items-start gap-4">
                  <div className="text-left flex-grow">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[10px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-full uppercase">
                        Grade {res.grade || 'P'}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                          isPassing
                            ? 'bg-green-100 text-green-700'
                            : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {res.resultStatus || (isPassing ? 'PASS' : 'FAIL')}
                      </span>
                    </div>
                    <h4 className="text-base font-bold text-on-surface mt-2 font-display">
                      {examName}
                    </h4>
                    <p className="text-xs text-on-surface-variant font-medium mt-0.5">
                      {subjectName} {res.subjectCode ? `(${res.subjectCode})` : ''}
                    </p>
                    <p className="text-[11px] text-outline mt-1 font-semibold">
                      Evaluation ID: #{String(resId).substring(0, 12)}
                    </p>
                  </div>

                  <div className="text-right shrink-0">
                    <span className="text-2xl font-black text-primary font-display">
                      {finalScore}
                    </span>
                    <span className="text-xs text-outline font-semibold"> / {totalScore}</span>
                    <p className="text-[11px] text-outline font-bold mt-1">{percentage}% Score</p>
                  </div>
                </div>

                <div className="mt-6 pt-4 border-t border-outline-variant/15 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-col gap-1 text-[11px] text-on-surface-variant">
                    <p className="flex items-center gap-1">
                      <span className="material-symbols-outlined text-xs">calendar_today</span>
                      Published: {res.date || 'N/A'}
                    </p>
                    <p className="flex items-center gap-1">
                      <span className="material-symbols-outlined text-xs">verified_user</span>
                      Faculty Status:
                      <span
                        className={`font-bold uppercase text-[9px] px-1.5 py-0.5 ml-1 rounded ${
                          res.status === 'approved'
                            ? 'bg-green-100 text-green-700'
                            : 'bg-amber-100 text-amber-700'
                        }`}
                      >
                        {res.status === 'approved' ? 'Verified & Released' : 'Pending Review'}
                      </span>
                    </p>
                  </div>

                  <Link
                    to={`/student/results/${resId}`}
                    className="px-4 py-2 border border-primary hover:bg-primary/5 text-primary rounded-xl text-xs font-black transition-all text-center flex items-center justify-center gap-1 active:scale-95 cursor-pointer"
                  >
                    View Detailed Report{' '}
                    <span className="material-symbols-outlined text-sm">arrow_forward</span>
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default StudentResults;

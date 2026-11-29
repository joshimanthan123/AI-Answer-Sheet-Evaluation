import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  analyticsService,
  StudentMeAnalytics,
  StudentTrendItem,
  StudentExamDetails,
} from '../../services/analytics.service';
import { LoadingSpinner } from '../../components/ui/LoadingSpinner';
import EmptyState from '../../components/ui/EmptyState';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';

export const Analytics: React.FC = () => {
  const [summary, setSummary] = useState<StudentMeAnalytics | null>(null);
  const [trends, setTrends] = useState<StudentTrendItem[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string | null>(null);
  const [examDetails, setExamDetails] = useState<StudentExamDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [examLoading, setExamLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadExamDetails = useCallback(async (examId: string) => {
    if (!examId) return;
    try {
      setExamLoading(true);
      const details = await analyticsService.getStudentMeExamDetails(examId);
      setExamDetails(details || null);
    } catch (err) {
      console.error('Error loading exam question details:', err);
      setExamDetails(null);
    } finally {
      setExamLoading(false);
    }
  }, []);

  const loadStudentAnalytics = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [sumData, trendData] = await Promise.all([
        analyticsService.getStudentMeAnalytics(),
        analyticsService.getStudentMeTrends(),
      ]);
      const safeTrends = Array.isArray(trendData) ? trendData : [];
      setSummary(sumData || null);
      setTrends(safeTrends);

      if (safeTrends.length > 0) {
        const firstWithExam = safeTrends.find((t) => Boolean(t?.examId)) || safeTrends[0];
        const firstExamId = firstWithExam?.examId || null;
        if (firstExamId) {
          setSelectedExamId(firstExamId);
          loadExamDetails(firstExamId);
        }
      }
    } catch (err: any) {
      console.error('Error loading student analytics:', err);
      setError(err?.message || 'Failed to load performance analytics.');
    } finally {
      setLoading(false);
    }
  }, [loadExamDetails]);

  useEffect(() => {
    loadStudentAnalytics();
  }, [loadStudentAnalytics]);

  const handleExamChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const examId = e.target.value;
    setSelectedExamId(examId);
    if (examId) {
      loadExamDetails(examId);
    }
  };

  // Compute subject-wise performance safely from real student trend items
  const subjectPerformance = useMemo(() => {
    const map = new Map<
      string,
      {
        subjectKey: string;
        subjectName: string;
        subjectCode: string;
        examsAttempted: number;
        totalObtained: number;
        totalMax: number;
        percentages: number[];
      }
    >();

    trends.forEach((t) => {
      if (!t) return;
      const code = (t.subjectCode || 'GEN').trim();
      const name = (t.subjectName || code || 'General Subject').trim();
      const key = `${code}::${name}`;
      const existing = map.get(key) || {
        subjectKey: key,
        subjectName: name,
        subjectCode: code,
        examsAttempted: 0,
        totalObtained: 0,
        totalMax: 0,
        percentages: [],
      };
      const obtained = Number(t.obtainedMarks ?? 0);
      const max = Number(t.totalMarks ?? 0);
      const pct =
        typeof t.percentage === 'number' && !Number.isNaN(t.percentage)
          ? t.percentage
          : max > 0
          ? Number(((obtained / max) * 100).toFixed(2))
          : 0;

      existing.examsAttempted += 1;
      existing.totalObtained += Number.isNaN(obtained) ? 0 : obtained;
      existing.totalMax += Number.isNaN(max) ? 0 : max;
      existing.percentages.push(Number.isNaN(pct) ? 0 : pct);
      map.set(key, existing);
    });

    return Array.from(map.values()).map((item) => {
      const avgPct =
        item.percentages.length > 0
          ? Number(
              (
                item.percentages.reduce((acc, v) => acc + v, 0) /
                item.percentages.length
              ).toFixed(2)
            )
          : 0;
      const highestPct =
        item.percentages.length > 0
          ? Number(Math.max(...item.percentages).toFixed(2))
          : 0;
      return {
        ...item,
        averagePercentage: avgPct,
        highestPercentage: highestPct,
      };
    });
  }, [trends]);

  // Compute total marks statistics across attempted exams
  const marksAggregate = useMemo(() => {
    if (!trends.length) {
      return { totalObtained: 0, totalMax: 0, avgObtained: 0, highestObtained: 0 };
    }
    let totalObtained = 0;
    let totalMax = 0;
    let highestObtained = 0;
    trends.forEach((t) => {
      const obt = Number(t?.obtainedMarks ?? 0);
      const max = Number(t?.totalMarks ?? 0);
      if (!Number.isNaN(obt)) {
        totalObtained += obt;
        if (obt > highestObtained) highestObtained = obt;
      }
      if (!Number.isNaN(max)) {
        totalMax += max;
      }
    });
    return {
      totalObtained: Number(totalObtained.toFixed(2)),
      totalMax: Number(totalMax.toFixed(2)),
      avgObtained: Number((totalObtained / trends.length).toFixed(2)),
      highestObtained: Number(highestObtained.toFixed(2)),
    };
  }, [trends]);

  if (loading) {
    return <LoadingSpinner size="lg" className="py-20" />;
  }

  if (error) {
    return (
      <div className="flex flex-col gap-6 text-left animate-fade-in">
        <div>
          <h2 className="text-2xl font-black text-on-surface font-display">Performance Analytics</h2>
          <p className="text-sm text-on-surface-variant mt-1">Review historical academic grades and comparative metrics.</p>
        </div>
        <div className="glass-card p-8 rounded-2xl border border-error/30 bg-error/5 text-center flex flex-col items-center gap-3">
          <span className="material-symbols-outlined text-4xl text-error">error</span>
          <h3 className="text-lg font-bold text-on-surface">Unable to Load Analytics</h3>
          <p className="text-xs text-on-surface-variant max-w-md">{error}</p>
          <button
            onClick={loadStudentAnalytics}
            className="mt-2 px-4 py-2 bg-primary text-on-primary rounded-xl text-xs font-bold hover:bg-primary/90 transition-all cursor-pointer"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!summary || !summary.hasResults || trends.length === 0) {
    return (
      <div className="flex flex-col gap-6 text-left animate-fade-in">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-black text-on-surface font-display">Performance Analytics</h2>
            <p className="text-sm text-on-surface-variant mt-1">Review historical academic grades and comparative metrics.</p>
          </div>
          <button
            onClick={loadStudentAnalytics}
            className="px-3.5 py-2 rounded-xl border border-outline-variant/30 bg-white dark:bg-surface-container hover:bg-surface-container-low text-xs font-bold text-on-surface flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <span className="material-symbols-outlined text-base">refresh</span>
            Refresh
          </button>
        </div>
        <EmptyState 
          title="No analytics available" 
          description="Analytics will populate once your exam submissions have been graded and published by faculty." 
        />
      </div>
    );
  }

  // Format data for trend chart
  const chartData = trends.map((t, idx) => ({
    name: t?.examTitle || `Exam ${idx + 1}`,
    percentage: Number(t?.percentage ?? 0),
    obtainedMarks: Number(t?.obtainedMarks ?? 0),
    totalMarks: Number(t?.totalMarks ?? 0),
    subject: t?.subjectCode || t?.subjectName || 'N/A',
  }));

  return (
    <div className="flex flex-col gap-6 text-left animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black text-on-surface font-display">My Performance Analytics</h2>
          <p className="text-sm text-on-surface-variant mt-1">
            Dynamically calculated academic performance metrics from your published evaluations.
          </p>
        </div>
        <button
          onClick={loadStudentAnalytics}
          className="self-start sm:self-auto px-3.5 py-2 rounded-xl border border-outline-variant/30 bg-white dark:bg-surface-container hover:bg-surface-container-low text-xs font-bold text-on-surface flex items-center gap-1.5 transition-all cursor-pointer"
        >
          <span className="material-symbols-outlined text-base">refresh</span>
          Refresh Analytics
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        <div className="glass-card p-6 rounded-2xl border border-outline-variant/20 flex flex-col justify-between bg-white dark:bg-surface-container shadow-sm">
          <div>
            <span className="text-[10px] font-bold text-outline uppercase tracking-wider">Total Exams Attempted</span>
            <h3 className="text-3xl font-black text-primary mt-2 font-display">{summary.totalExams ?? trends.length}</h3>
          </div>
          <p className="text-xs text-on-surface-variant mt-4">
            Total Marks Scored: {marksAggregate.totalObtained} / {marksAggregate.totalMax}
          </p>
        </div>

        <div className="glass-card p-6 rounded-2xl border border-outline-variant/20 flex flex-col justify-between bg-white dark:bg-surface-container shadow-sm">
          <div>
            <span className="text-[10px] font-bold text-outline uppercase tracking-wider">Average Score</span>
            <h3 className="text-3xl font-black text-secondary mt-2 font-display">{summary.averagePercentage ?? 0}%</h3>
          </div>
          <p className="text-xs text-on-surface-variant mt-4">
            Avg Marks: {marksAggregate.avgObtained} per exam
          </p>
        </div>

        <div className="glass-card p-6 rounded-2xl border border-outline-variant/20 flex flex-col justify-between bg-white dark:bg-surface-container shadow-sm">
          <div>
            <span className="text-[10px] font-bold text-outline uppercase tracking-wider">Highest Score</span>
            <h3 className="text-3xl font-black text-green-600 mt-2 font-display">{summary.highestPercentage ?? 0}%</h3>
          </div>
          <p className="text-xs text-on-surface-variant mt-4">
            Peak Marks: {marksAggregate.highestObtained}
          </p>
        </div>

        <div className="glass-card p-6 rounded-2xl border border-outline-variant/20 flex flex-col justify-between bg-white dark:bg-surface-container shadow-sm">
          <div>
            <span className="text-[10px] font-bold text-outline uppercase tracking-wider">Lowest Score</span>
            <h3 className="text-3xl font-black text-amber-600 mt-2 font-display">{summary.lowestPercentage ?? 0}%</h3>
          </div>
          <p className="text-xs text-on-surface-variant mt-4">Lowest recorded percentage result.</p>
        </div>
      </div>

      {/* Subject-Wise Performance & Exam-Wise Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Subject-Wise Performance */}
        <div className="glass-card p-6 rounded-2xl border border-outline-variant/20 bg-white dark:bg-surface-container shadow-sm flex flex-col gap-4">
          <div>
            <h3 className="text-base font-bold text-on-surface flex items-center gap-2">
              <span className="material-symbols-outlined text-primary">menu_book</span> Subject-Wise Performance
            </h3>
            <p className="text-xs text-on-surface-variant mt-0.5">Aggregated marks and average percentage across subjects.</p>
          </div>
          <div className="space-y-3">
            {subjectPerformance.map((subj) => (
              <div
                key={subj.subjectKey}
                className="p-4 rounded-xl bg-surface-container-low border border-outline-variant/15 flex flex-col gap-2"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[10px] font-bold text-primary uppercase tracking-wider">{subj.subjectCode}</span>
                    <h4 className="text-sm font-bold text-on-surface">{subj.subjectName}</h4>
                  </div>
                  <div className="text-right">
                    <span className="text-base font-black text-primary font-display">{subj.averagePercentage}%</span>
                    <p className="text-[10px] text-outline">
                      {subj.totalObtained} / {subj.totalMax} marks ({subj.examsAttempted} {subj.examsAttempted === 1 ? 'exam' : 'exams'})
                    </p>
                  </div>
                </div>
                <div className="w-full bg-outline-variant/20 rounded-full h-2">
                  <div
                    className={`h-2 rounded-full transition-all duration-500 ${
                      subj.averagePercentage >= 75
                        ? 'bg-green-600'
                        : subj.averagePercentage >= 50
                        ? 'bg-primary'
                        : 'bg-amber-500'
                    }`}
                    style={{ width: `${Math.min(Math.max(subj.averagePercentage, 0), 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Exam-Wise Performance Table */}
        <div className="glass-card p-6 rounded-2xl border border-outline-variant/20 bg-white dark:bg-surface-container shadow-sm flex flex-col gap-4">
          <div>
            <h3 className="text-base font-bold text-on-surface flex items-center gap-2">
              <span className="material-symbols-outlined text-secondary">assignment_turned_in</span> Exam-Wise Performance
            </h3>
            <p className="text-xs text-on-surface-variant mt-0.5">Individual exam scores, percentages, and grades.</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-outline-variant/20 text-[10px] font-bold uppercase text-outline tracking-wider">
                  <th className="py-2 pr-3">Exam</th>
                  <th className="py-2 px-3">Subject</th>
                  <th className="py-2 px-3 text-right">Marks</th>
                  <th className="py-2 pl-3 text-right">Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/10 text-xs">
                {trends.map((t, idx) => (
                  <tr
                    key={t.evaluationId || t.examId || idx}
                    onClick={() => {
                      if (t.examId) {
                        setSelectedExamId(t.examId);
                        loadExamDetails(t.examId);
                      }
                    }}
                    className={`hover:bg-surface-container-low transition-colors ${
                      t.examId ? 'cursor-pointer' : ''
                    } ${selectedExamId && t.examId === selectedExamId ? 'bg-primary/5' : ''}`}
                  >
                    <td className="py-2.5 pr-3 font-bold text-on-surface">{t.examTitle || `Exam ${idx + 1}`}</td>
                    <td className="py-2.5 px-3 text-on-surface-variant">{t.subjectCode || t.subjectName || 'N/A'}</td>
                    <td className="py-2.5 px-3 text-right font-semibold text-on-surface">
                      {t.obtainedMarks ?? 0} / {t.totalMarks ?? 0}
                    </td>
                    <td className="py-2.5 pl-3 text-right font-black text-primary">
                      {t.percentage ?? 0}% {t.grade ? `(${t.grade})` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Performance Trend Line Chart */}
      <div className="glass-card p-6 rounded-2xl border border-outline-variant/20 bg-white dark:bg-surface-container shadow-sm">
        <h3 className="text-base font-bold text-on-surface mb-6 flex items-center gap-2">
          <span className="material-symbols-outlined text-primary">trending_up</span> Exam Performance Trend Over Time
        </h3>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 10, right: 30, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
              <XAxis dataKey="name" stroke="#888888" fontSize={12} tickLine={false} />
              <YAxis domain={[0, 100]} stroke="#888888" fontSize={12} tickFormatter={(v) => `${v}%`} />
              <Tooltip
                formatter={(value: any) => [`${value}%`, 'Score Percentage']}
                contentStyle={{ borderRadius: '12px', border: '1px solid rgba(0,0,0,0.1)' }}
              />
              <Line
                type="monotone"
                dataKey="percentage"
                stroke="#2563eb"
                strokeWidth={3}
                dot={{ r: 6, fill: '#2563eb' }}
                activeDot={{ r: 8 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Question Performance Breakdown for Selected Exam */}
      <div className="glass-card p-6 rounded-2xl border border-outline-variant/20 bg-white dark:bg-surface-container shadow-sm flex flex-col gap-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-on-surface flex items-center gap-2">
              <span className="material-symbols-outlined text-secondary">analytics</span> Question-Wise Exam Breakdown
            </h3>
            <p className="text-xs text-on-surface-variant mt-0.5">Select an exam to inspect detailed question scores and matched concepts.</p>
          </div>

          <div className="min-w-[220px]">
            <select
              value={selectedExamId || ''}
              onChange={handleExamChange}
              aria-label="Select exam for question breakdown"
              className="w-full px-3 py-2 text-sm bg-surface-container-low border border-outline-variant/30 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary font-medium"
            >
              {trends.map((t, idx) => (
                <option key={t.examId || t.evaluationId || idx} value={t.examId || ''}>
                  {t.examTitle} ({t.percentage}%)
                </option>
              ))}
            </select>
          </div>
        </div>

        {examLoading ? (
          <LoadingSpinner size="md" className="py-12" />
        ) : examDetails && Array.isArray(examDetails.questions) && examDetails.questions.length > 0 ? (
          <div className="space-y-4">
            <div className="p-4 bg-primary/5 rounded-xl border border-primary/10 flex items-center justify-between">
              <div>
                <span className="text-xs font-bold text-primary uppercase">{examDetails.subjectCode} — {examDetails.subjectName}</span>
                <h4 className="text-lg font-black text-on-surface font-display">{examDetails.examTitle}</h4>
              </div>
              <div className="text-right">
                <span className="text-2xl font-black text-primary">{examDetails.obtainedMarks} / {examDetails.totalMarks}</span>
                <p className="text-xs font-bold text-on-surface-variant">{examDetails.percentage}% ({examDetails.grade})</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {examDetails.questions.map((q, idx) => (
                <div key={q.questionId || idx} className="p-4 bg-surface-container-low rounded-xl border border-outline-variant/15 flex flex-col gap-3">
                  <div className="flex justify-between items-start">
                    <div>
                      <h5 className="text-sm font-bold text-on-surface">Question {q.questionNumber}</h5>
                      {q.questionText && <p className="text-xs text-on-surface-variant line-clamp-2 mt-0.5">{q.questionText}</p>}
                    </div>
                    <span className="text-sm font-black text-primary whitespace-nowrap ml-2">
                      {q.obtainedMarks} / {q.maximumMarks}
                    </span>
                  </div>

                  <div className="w-full bg-outline-variant/15 rounded-full h-2">
                    <div
                      className={`h-2 rounded-full transition-all duration-500 ${
                        (q.percentage ?? 0) >= 75 ? 'bg-green-600' : (q.percentage ?? 0) >= 50 ? 'bg-amber-500' : 'bg-red-500'
                      }`}
                      style={{ width: `${Math.min(Math.max(q.percentage ?? 0, 0), 100)}%` }}
                    />
                  </div>

                  {q.feedback && (
                    <p className="text-xs text-on-surface-variant italic bg-white/50 dark:bg-black/20 p-2 rounded-lg">
                      "{q.feedback}"
                    </p>
                  )}

                  {((Array.isArray(q.matchedConcepts) && q.matchedConcepts.length > 0) ||
                    (Array.isArray(q.missingConcepts) && q.missingConcepts.length > 0)) && (
                    <div className="flex flex-wrap gap-1.5 mt-1 text-[10px]">
                      {Array.isArray(q.matchedConcepts) &&
                        q.matchedConcepts.map((mc, mIdx) => (
                          <span key={`mc-${mIdx}`} className="px-2 py-0.5 bg-green-100 text-green-800 dark:bg-green-950/40 dark:text-green-300 rounded-md font-medium">
                            ✓ {mc}
                          </span>
                        ))}
                      {Array.isArray(q.missingConcepts) &&
                        q.missingConcepts.map((mic, miIdx) => (
                          <span key={`mic-${miIdx}`} className="px-2 py-0.5 bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 rounded-md font-medium">
                            ! {mic}
                          </span>
                        ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <EmptyState
            title="No question breakdown"
            description="Detailed question analytics for this selected exam could not be loaded."
          />
        )}
      </div>
    </div>
  );
};

export default Analytics;

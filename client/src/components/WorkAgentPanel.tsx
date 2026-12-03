import React, { useEffect, useState } from 'react';
import { facultyService, WorkAgentSnapshot } from '../services/faculty.service';

const statusTone: Record<string, string> = {
  completed: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300',
  completed_with_attention: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  failed: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300',
  running: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300',
  paused: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  cancelled: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
};

const terminal = (status?: string) =>
  ['completed', 'completed_with_attention', 'failed', 'cancelled'].includes(String(status || ''));

export const WorkAgentPanel: React.FC = () => {
  const [snapshot, setSnapshot] = useState<WorkAgentSnapshot | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    facultyService.getActiveWorkAgent()
      .then((current) => { if (active && current?.run?._id) setSnapshot(current); })
      .catch((err: any) => { if (active) setError(err?.message || 'Unable to restore active Work Agent.'); });
    return () => { active = false; };
  }, []);

  const start = async () => {
    try {
      setStarting(true);
      setError('');
      const result = await facultyService.startWorkAgent();
      setSnapshot(result);
    } catch (err: any) {
      setError(err?.message || err?.error || 'Unable to start Work Agent. Please try again.');
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => {
    const runId = snapshot?.run?._id;
    if (!runId || terminal(snapshot.run.status)) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const next = await facultyService.getWorkAgentRun(runId);
        if (!cancelled) setSnapshot(next);
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'Unable to refresh Work Agent progress.');
      }
    };
    const timer = window.setInterval(poll, 2500);
    poll();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [snapshot?.run?._id, snapshot?.run?.status]);

  const control = async (action: 'pause' | 'resume' | 'cancel') => {
    if (!snapshot?.run?._id) return;
    try {
      setError('');
      const next = await facultyService.workAgentAction(snapshot.run._id, action);
      setSnapshot(next);
    } catch (err: any) {
      setError(err?.message || `Unable to ${action} Work Agent.`);
    }
  };

  const run = snapshot?.run;
  const tasks = snapshot?.tasks || [];
  const total = Number(run?.totalTasks || 0);
  const completed = Number(run?.completedTasks || 0);
  const failed = Number(run?.failedTasks || 0);
  const review = Number(run?.reviewTasks || 0);
  const progress = total ? Math.min(100, Math.round(((completed + failed + review) / total) * 100)) : run?.status === 'completed' ? 100 : 0;

  return (
    <section className="glass-card rounded-2xl border border-outline-variant/30 bg-white dark:bg-surface-container p-5 md:p-6 flex flex-col gap-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
            <span className="material-symbols-outlined text-2xl">smart_toy</span>
          </div>
          <div>
            <h3 className="font-black text-base text-on-surface">Faculty Work Agent</h3>
            <p className="text-xs text-on-surface-variant mt-0.5">Automatically process eligible pending answer sheets.</p>
          </div>
        </div>
        {run && (
          <span className={`px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wide ${statusTone[run.status] || statusTone.paused}`}>
            {String(run.status).replaceAll('_', ' ')}
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={start}
          disabled={starting || run?.status === 'running' || run?.status === 'paused'}
          className="px-4 py-2.5 rounded-xl bg-primary text-white text-xs font-bold hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-2"
        >
          <span className="material-symbols-outlined text-base">{starting ? 'progress_activity' : 'play_arrow'}</span>
          {starting ? 'Starting…' : 'Start Work Agent'}
        </button>
        {run?.status === 'running' && (
          <>
            <button type="button" onClick={() => control('pause')} className="px-4 py-2.5 rounded-xl border border-outline-variant text-xs font-bold text-on-surface">Pause</button>
            <button type="button" onClick={() => control('cancel')} className="px-4 py-2.5 rounded-xl border border-error/40 text-error text-xs font-bold">Cancel</button>
          </>
        )}
        {run?.status === 'paused' && (
          <button type="button" onClick={() => control('resume')} className="px-4 py-2.5 rounded-xl bg-primary/10 text-primary text-xs font-bold">Resume</button>
        )}
      </div>

      {error && <div role="alert" className="rounded-xl bg-error-container/30 border border-error/20 text-error p-3 text-xs">{error}</div>}

      {run && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: 'Discovered', value: total },
              { label: 'Completed', value: completed },
              { label: 'Failed', value: failed },
              { label: 'Faculty review', value: review },
            ].map((item) => (
              <div key={item.label} className="rounded-xl bg-surface-container-low dark:bg-surface p-3">
                <div className="text-2xl font-black text-on-surface tabular-nums">{item.value}</div>
                <div className="text-[10px] font-semibold text-on-surface-variant uppercase tracking-wide">{item.label}</div>
              </div>
            ))}
          </div>
          <div>
            <div className="flex justify-between text-xs font-semibold text-on-surface mb-2">
              <span>Execution progress</span><span>{progress}%</span>
            </div>
            <div className="h-2 rounded-full bg-outline-variant/30 overflow-hidden">
              <div className="h-full bg-primary rounded-full transition-all duration-500" style={{ width: `${progress}%` }} />
            </div>
          </div>
          {tasks.length > 0 && (
            <div className="border border-outline-variant/30 rounded-xl overflow-hidden">
              <div className="px-3 py-2 bg-surface-container-low text-[10px] font-bold uppercase tracking-wide text-on-surface-variant">Task activity</div>
              <div className="divide-y divide-outline-variant/20 max-h-56 overflow-y-auto">
                {tasks.map((task) => {
                  const sheetRef = task.answerSheetId;
                  const sheetLabel = typeof sheetRef === 'object' && sheetRef
                    ? (sheetRef.uploadedFileName || sheetRef._id || 'Answer sheet')
                    : (sheetRef || 'Answer sheet');
                  return (
                  <div key={task._id} className="px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-on-surface truncate">{sheetLabel}</div>
                      <div className="text-[10px] text-on-surface-variant">{String(task.stage).replaceAll('_', ' ')}{task.reviewReason ? ` · ${task.reviewReason}` : ''}</div>
                      {task.lastError && <div className="text-[10px] text-error">{task.lastError}</div>}
                    </div>
                    <span className={`shrink-0 text-[10px] font-bold uppercase ${task.status === 'completed' ? 'text-green-600' : task.status === 'failed' ? 'text-error' : task.status === 'review_required' ? 'text-amber-600' : 'text-primary'}`}>{String(task.status).replaceAll('_', ' ')}</span>
                  </div>
                  );
                })}
              </div>
            </div>
          )}
          {terminal(run.status) && (
            <div className="rounded-xl bg-surface-container-low p-3 text-xs text-on-surface">
              Run finished. {completed} completed, {failed} failed, {review} requiring faculty review.
              AI evaluation does not publish or finalize marks; faculty approval remains required.
            </div>
          )}
        </>
      )}
    </section>
  );
};

export default WorkAgentPanel;

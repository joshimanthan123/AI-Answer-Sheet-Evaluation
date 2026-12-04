import { useEffect, useRef } from 'react';

export interface SubmissionRealtimeEvent {
  type: string;
  answerSheetId?: string;
  studentId?: string;
  examId?: string;
  canonicalStatus?: string;
  processingStatus?: string;
  ocrStatus?: string;
  evaluationStatus?: string;
  reviewStatus?: string;
  errorMessage?: string;
  timestamp?: string;
}

/**
 * Subscribes to Server-Sent Events (/api/v1/faculty/events) so Faculty Dashboard,
 * Evaluation Queue, and Review views update automatically without manual browser refresh.
 */
export function useFacultyRealtimeUpdates(
  onUpdate: (event: SubmissionRealtimeEvent) => void,
  enabled = true
) {
  const callbackRef = useRef(onUpdate);
  callbackRef.current = onUpdate;

  useEffect(() => {
    if (!enabled) return;

    const token = localStorage.getItem('gradeai_token');
    if (!token) return;

    const apiBase = (import.meta.env.VITE_API_URL || '/api').replace(/\/+$/, '');
    const streamUrl = `${apiBase}/v1/faculty/events?token=${encodeURIComponent(token)}`;

    let es: EventSource | null = null;
    let debounceTimer: number | null = null;

    try {
      es = new EventSource(streamUrl);
      es.addEventListener('submission_update', (evt: MessageEvent) => {
        try {
          const parsed: SubmissionRealtimeEvent = JSON.parse(evt.data);
          if (debounceTimer) window.clearTimeout(debounceTimer);
          debounceTimer = window.setTimeout(() => {
            callbackRef.current(parsed);
          }, 250);
        } catch {
          // Ignore malformed SSE payload
        }
      });
    } catch {
      // Fallback polling in views handles environments without EventSource
    }

    return () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      if (es) es.close();
    };
  }, [enabled]);
}

export default useFacultyRealtimeUpdates;

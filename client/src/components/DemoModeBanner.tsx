import React, { useEffect, useState } from 'react';
import apiClient from '../api/axios';

interface SystemMode {
  demoMode: boolean;
  label: string;
  ocrProvider: string;
  llmMode: string;
}

export const DemoModeBanner: React.FC = () => {
  const [mode, setMode] = useState<SystemMode | null>(null);

  useEffect(() => {
    let mounted = true;
    apiClient
      .get<any, any>('/v1/system/mode')
      .then((res) => {
        const data = res?.data || res;
        if (mounted && data?.demoMode) {
          setMode(data);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  if (!mode?.demoMode) return null;

  return (
    <div
      data-testid="demo-mode-banner"
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900 shadow-xs"
    >
      <div className="flex items-center gap-2">
        <span className="inline-flex items-center rounded-md bg-amber-600 px-2 py-0.5 text-[11px] font-bold tracking-wide text-white">
          DEMO MODE – PREPARED SAMPLE DATA
        </span>
        <span>
          Live OCR ({mode.ocrProvider === 'paddle' ? 'PaddleOCR' : mode.ocrProvider}) + Prepared Demo AI Evaluation
        </span>
      </div>
      <span className="text-[11px] text-amber-800">
        Isolated competition dataset
      </span>
    </div>
  );
};

export default DemoModeBanner;


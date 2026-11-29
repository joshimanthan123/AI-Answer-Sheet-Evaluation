import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { studentService } from '../../services/student.service';
import { LoadingSpinner } from '../../components/ui/LoadingSpinner';
import {
  PadPoint,
  PadStroke,
  PadPage,
  LOGICAL_PAGE_WIDTH,
  LOGICAL_PAGE_HEIGHT,
  renderStrokesSmooth,
  renderPageToHighResDataUrl,
  downloadPageAsPNG,
  exportPagesToMultiPagePDF,
} from '../../utils/digitalPadExport';

interface Question {
  id: string;
  questionNumber: number;
  questionText: string;
  maximumMarks: number;
  required: boolean;
}

interface WorkspaceExam {
  id: string;
  title: string;
  subject: string;
  subjectCode: string;
  duration: number;
  totalMarks: number;
  startTime: string;
  endTime: string;
  instructions: string[];
}

type ToolMode = 'pen' | 'eraser' | 'pan';
type PaperStyle = 'ruled' | 'grid' | 'blank';

function createBlankPage(pageNumber = 1): PadPage {
  return {
    pageNumber,
    strokes: [],
    redoStack: [],
    updatedAt: new Date().toISOString(),
  };
}

function countNonEmptyStrokes(pages: PadPage[] | undefined): number {
  if (!Array.isArray(pages)) return 0;
  return pages.reduce((sum, pg) => sum + (pg.strokes?.length || 0), 0);
}

function normalizeLoadedPages(raw: any): PadPage[] {
  if (!raw) return [createBlankPage(1)];
  if (Array.isArray(raw)) {
    // Legacy localStorage format: Stroke[] directly
    if (raw.length > 0 && Array.isArray(raw[0]?.points)) {
      return [{ pageNumber: 1, strokes: raw as PadStroke[], redoStack: [] }];
    }
    // Modern PadPage[] format
    if (raw.length > 0 && Array.isArray(raw[0]?.strokes)) {
      return raw.map((pg: any, idx: number) => ({
        pageNumber: Number(pg.pageNumber) || idx + 1,
        strokes: Array.isArray(pg.strokes) ? pg.strokes : [],
        redoStack: [],
        imageDataUrl: pg.imageDataUrl,
        updatedAt: pg.updatedAt,
      }));
    }
    return [createBlankPage(1)];
  }
  if (typeof raw === 'object') {
    if (Array.isArray(raw.pages) && raw.pages.length > 0) {
      return raw.pages.map((pg: any, idx: number) => ({
        pageNumber: Number(pg.pageNumber) || idx + 1,
        strokes: Array.isArray(pg.strokes) ? pg.strokes : [],
        redoStack: [],
        imageDataUrl: pg.imageDataUrl,
        updatedAt: pg.updatedAt,
      }));
    }
    if (Array.isArray(raw.strokes)) {
      return [{ pageNumber: 1, strokes: raw.strokes, redoStack: [], imageDataUrl: raw.imageDataUrl }];
    }
  }
  return [createBlankPage(1)];
}

export const ExamWorkspace: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  // Exam & question state
  const [exam, setExam] = useState<WorkspaceExam | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [submissionId, setSubmissionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorHeader, setErrorHeader] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);

  // Navigation state
  const [activeQuestionIdx, setActiveQuestionIdx] = useState(0);
  const [activePageByQuestion, setActivePageByQuestion] = useState<Record<string, number>>({});

  // Multi-page stroke storage per question: [questionId] -> PadPage[]
  const [questionPages, setQuestionPages] = useState<Record<string, PadPage[]>>({});
  const questionPagesRef = useRef<Record<string, PadPage[]>>({});
  questionPagesRef.current = questionPages;

  // Autosave & connectivity state
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('saved');
  const [lastSavedTime, setLastSavedTime] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [timeLeft, setTimeLeft] = useState<number>(0);
  const [serverTimeOffset, setServerTimeOffset] = useState<number>(0);

  // Modals
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [clearPageModalOpen, setClearPageModalOpen] = useState(false);
  const [deletePageModalOpen, setDeletePageModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  // Digital Pad tools & preferences
  const [toolMode, setToolMode] = useState<ToolMode>('pen');
  const [pencilColor, setPencilColor] = useState('#1E3A8A'); // Deep ink blue
  const [pencilWidth, setPencilWidth] = useState(3);
  const [eraserWidth, setEraserWidth] = useState(22);
  const [pressureEnabled, setPressureEnabled] = useState(true);
  const [stylusOnlyMode, setStylusOnlyMode] = useState(false); // Palm rejection toggle
  const [paperStyle, setPaperStyle] = useState<PaperStyle>('ruled');
  const [lastPointerType, setLastPointerType] = useState<string>('mouse');

  // Zoom & Pan state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isSpacePanning, setIsSpacePanning] = useState(false);
  const panDragRef = useRef<{ startClientX: number; startClientY: number; origPanX: number; origPanY: number } | null>(null);

  // Canvas & drawing refs
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const paperCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingStrokeRef = useRef<PadStroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);

  // Save queue refs
  const saveTimeoutRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const inFlightSavesRef = useRef<Record<string, Promise<any> | null>>({});
  const pendingSavesRef = useRef<Record<string, boolean>>({});

  const getLocalStorageKey = useCallback(
    (subId: string) => `gradeai:draft:v2:student:${id}:${subId}`,
    [id]
  );

  const currentQ = questions[activeQuestionIdx];
  const currentQId = currentQ?.id;
  const currentPages: PadPage[] = currentQId
    ? questionPages[currentQId]?.length
      ? questionPages[currentQId]
      : [createBlankPage(1)]
    : [createBlankPage(1)];
  const activePageIdx = Math.min(
    currentQId ? activePageByQuestion[currentQId] ?? 0 : 0,
    Math.max(currentPages.length - 1, 0)
  );
  const activePage = currentPages[activePageIdx] || createBlankPage(1);

  // 1. Initial Access check & Start/Resume Exam Setup
  useEffect(() => {
    const fetchWorkspaceInfo = async () => {
      if (!id) {
        setErrorHeader('No Exam Selected');
        setErrorDetail('Please select an active exam from your exam list to enter the workspace.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setErrorHeader(null);
      setErrorDetail(null);
      try {
        const workspaceData = await studentService.getExamWorkspace(id);
        const rawExam = workspaceData?.exam || {};
        const normalizedExam: WorkspaceExam = {
          ...rawExam,
          id: rawExam.id || rawExam._id || id,
          title: rawExam.title || rawExam.name || 'Examination',
          subject:
            typeof rawExam.subject === 'object' && rawExam.subject !== null
              ? rawExam.subject.name || rawExam.subjectName || 'Subject'
              : rawExam.subject || rawExam.subjectName || 'Subject',
          subjectCode:
            rawExam.subjectCode ||
            (typeof rawExam.subject === 'object' && rawExam.subject !== null ? rawExam.subject.code : '') ||
            'EXAM',
          duration: rawExam.duration || 60,
          totalMarks: rawExam.totalMarks || 100,
          startTime: rawExam.startTime || new Date().toISOString(),
          endTime: rawExam.endTime || new Date(Date.now() + 60 * 60000).toISOString(),
          instructions: Array.isArray(rawExam.instructions) ? rawExam.instructions : [],
        };
        setExam(normalizedExam);
        const rawQuestions: Question[] = Array.isArray(workspaceData?.questions)
          ? workspaceData.questions
          : Array.isArray(rawExam.questions)
          ? rawExam.questions.map((q: any) => ({
              id: q.id || q._id || String(q.questionNumber),
              questionNumber: q.questionNumber,
              questionText: q.questionText,
              maximumMarks: q.maximumMarks || q.marks || 10,
              required: q.required !== false,
            }))
          : [];
        setQuestions(rawQuestions);

        const serverTime = workspaceData?.serverTime ? new Date(workspaceData.serverTime).getTime() : Date.now();
        setServerTimeOffset(isNaN(serverTime) ? 0 : serverTime - Date.now());

        const startResult = await studentService.startExam(id);
        const subId =
          startResult?.id ||
          startResult?._id ||
          workspaceData?.submission?.id ||
          workspaceData?.submission?._id ||
          `sub-${id}`;
        setSubmissionId(subId);

        const loadedPages: Record<string, PadPage[]> = {};
        if (workspaceData?.submission?.answers) {
          workspaceData.submission.answers.forEach((ans: any) => {
            if (!ans?.questionId) return;
            const qKey = String(ans.questionId);
            if (ans.handwrittenData) {
              try {
                const parsed =
                  typeof ans.handwrittenData === 'string'
                    ? JSON.parse(ans.handwrittenData)
                    : ans.handwrittenData;
                loadedPages[qKey] = normalizeLoadedPages(parsed);
              } catch {
                loadedPages[qKey] = [createBlankPage(1)];
              }
            }
          });
        }

        // Merge with localStorage recovery (both v2 multi-page and v1 legacy key)
        const v2Key = getLocalStorageKey(subId);
        const legacyKey = `gradeai:draft:student:${id}:${subId}`;
        const localRaw = localStorage.getItem(v2Key) || localStorage.getItem(legacyKey);
        if (localRaw) {
          try {
            const localObj = JSON.parse(localRaw);
            Object.keys(localObj).forEach((qKey) => {
              const localQPages = normalizeLoadedPages(localObj[qKey]);
              if (countNonEmptyStrokes(localQPages) > countNonEmptyStrokes(loadedPages[qKey])) {
                loadedPages[qKey] = localQPages;
              }
            });
          } catch (e) {
            console.error('Failed to parse local recovery draft:', e);
          }
        }

        // Guarantee every question has at least Page 1 initialized
        rawQuestions.forEach((q) => {
          if (!loadedPages[q.id] || loadedPages[q.id].length === 0) {
            loadedPages[q.id] = [createBlankPage(1)];
          }
        });

        setQuestionPages(loadedPages);
        questionPagesRef.current = loadedPages;
      } catch (err: any) {
        console.error('Access check failed:', err);
        const status = err?.response?.status;
        const msg = err?.response?.data?.message || err?.message || 'Access Forbidden';
        if (status === 403) {
          setErrorHeader('Exam Access Blocked');
          setErrorDetail(msg);
        } else if (status === 404) {
          setErrorHeader('Exam Not Found');
          setErrorDetail('The requested examination does not exist in the database.');
        } else {
          setErrorHeader('Network/Server Connection Error');
          setErrorDetail(msg);
        }
      } finally {
        setLoading(false);
      }
    };
    fetchWorkspaceInfo();
  }, [id, getLocalStorageKey]);

  // 2. Timer Loop
  useEffect(() => {
    if (!exam || !exam.endTime) return;
    const calculateTime = () => {
      const estimatedServerNow = Date.now() + serverTimeOffset;
      const endMs = new Date(exam.endTime).getTime();
      const diffSecs = Math.max(0, Math.floor((endMs - estimatedServerNow) / 1000));
      setTimeLeft(diffSecs);
    };
    calculateTime();
    const timerInterval = setInterval(calculateTime, 1000);
    return () => clearInterval(timerInterval);
  }, [exam, serverTimeOffset]);

  // 3. Persistence helpers (zero stale closure via ref)
  const saveAllToLocalRecovery = useCallback(
    (pagesMap: Record<string, PadPage[]>) => {
      if (!submissionId) return;
      const key = getLocalStorageKey(submissionId);
      try {
        // Strip heavy imageDataUrl before localStorage write so quota is never exceeded
        const compact: Record<string, Array<{ pageNumber: number; strokes: PadStroke[]; updatedAt?: string }>> = {};
        Object.keys(pagesMap).forEach((qKey) => {
          compact[qKey] = (pagesMap[qKey] || []).map((pg) => ({
            pageNumber: pg.pageNumber,
            strokes: pg.strokes || [],
            updatedAt: pg.updatedAt,
          }));
        });
        localStorage.setItem(key, JSON.stringify(compact));
      } catch (e) {
        console.error('Failed writing local recovery draft:', e);
      }
    },
    [submissionId, getLocalStorageKey]
  );

  // Flush draft to localStorage before browser reload / tab close
  useEffect(() => {
    const handleBeforeUnload = () => {
      saveAllToLocalRecovery(questionPagesRef.current);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [saveAllToLocalRecovery]);

  // 4. Separate Paper Layer + HiDPI Ink Layer rendering
  const drawPaperLayer = useCallback(() => {
    const canvas = paperCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(LOGICAL_PAGE_WIDTH * dpr);
    const targetH = Math.round(LOGICAL_PAGE_HEIGHT * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, LOGICAL_PAGE_WIDTH, LOGICAL_PAGE_HEIGHT);

    if (paperStyle === 'ruled') {
      // Subtle margin rule + horizontal college-ruled lines
      ctx.strokeStyle = '#FECACA';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(76, 0);
      ctx.lineTo(76, LOGICAL_PAGE_HEIGHT);
      ctx.stroke();

      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 0.85;
      for (let y = 52; y < LOGICAL_PAGE_HEIGHT; y += 36) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(LOGICAL_PAGE_WIDTH, y);
        ctx.stroke();
      }
    } else if (paperStyle === 'grid') {
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 0.75;
      const step = 30;
      for (let x = step; x < LOGICAL_PAGE_WIDTH; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, LOGICAL_PAGE_HEIGHT);
        ctx.stroke();
      }
      for (let y = step; y < LOGICAL_PAGE_HEIGHT; y += step) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(LOGICAL_PAGE_WIDTH, y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }, [paperStyle]);

  const drawInkLayer = useCallback(
    (strokesToDraw: PadStroke[], activeStroke: PadStroke | null = null) => {
      const canvas = inkCanvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(LOGICAL_PAGE_WIDTH * dpr);
      const targetH = Math.round(LOGICAL_PAGE_HEIGHT * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const all = activeStroke ? [...strokesToDraw, activeStroke] : strokesToDraw;
      renderStrokesSmooth(ctx, all, {
        scaleX: 1,
        scaleY: 1,
        useDestinationOutForEraser: true,
      });
      ctx.restore();
    },
    []
  );

  useEffect(() => {
    if (!loading && questions.length > 0) {
      drawPaperLayer();
    }
  }, [loading, questions.length, drawPaperLayer, activeQuestionIdx, activePageIdx]);

  useEffect(() => {
    if (!loading && questions.length > 0) {
      drawInkLayer(activePage.strokes || [], drawingStrokeRef.current);
    }
  }, [loading, questions.length, activePage, drawInkLayer]);

  // 5. Server Autosave Engine
  const performServerSave = useCallback(
    async (qId: string) => {
      if (!id || !submissionId) return;

      if (inFlightSavesRef.current[qId]) {
        pendingSavesRef.current[qId] = true;
        try {
          await inFlightSavesRef.current[qId];
        } catch {
          // Proceed with latest snapshot
        }
        return;
      }

      setSaveStatus('saving');
      const pagesForQ = questionPagesRef.current[qId] || [createBlankPage(1)];
      const flatStrokes = pagesForQ.flatMap((pg) => pg.strokes || []);

      // Render high-res white-background PNG per non-empty page for OCR & Pipeline Viewer
      const serializedPages = pagesForQ.map((pg, idx) => {
        const hasInk = (pg.strokes || []).length > 0;
        const imgUrl = hasInk
          ? renderPageToHighResDataUrl(pg.strokes, {
              scale: 2,
              mimeType: 'image/png',
              forceDarkInkForOcr: true,
            })
          : '';
        return {
          pageNumber: idx + 1,
          strokes: pg.strokes || [],
          imageDataUrl: imgUrl,
          updatedAt: pg.updatedAt || new Date().toISOString(),
        };
      });

      const primaryImageUrl = serializedPages.find((p) => p.imageDataUrl)?.imageDataUrl || '';

      const payload = {
        questionId: qId,
        originalImageReference: primaryImageUrl,
        handwrittenData: {
          strokes: flatStrokes,
          pages: serializedPages,
          canvasWidth: LOGICAL_PAGE_WIDTH,
          canvasHeight: LOGICAL_PAGE_HEIGHT,
          imageDataUrl: primaryImageUrl,
        },
      };

      const promise = studentService.autosaveExamAnswer(id, payload);
      inFlightSavesRef.current[qId] = promise;

      try {
        await promise;
        setSaveStatus('saved');
        setLastSavedTime(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      } catch (err) {
        console.error('Autosave backend update failed:', err);
        setSaveStatus('error');
      } finally {
        inFlightSavesRef.current[qId] = null;
        if (pendingSavesRef.current[qId]) {
          pendingSavesRef.current[qId] = false;
          await performServerSave(qId);
        }
      }
    },
    [id, submissionId]
  );

  const triggerBackgroundSave = useCallback(
    (qId: string) => {
      if (saveTimeoutRef.current[qId]) {
        clearTimeout(saveTimeoutRef.current[qId]);
      }
      setSaveStatus('idle');
      saveTimeoutRef.current[qId] = setTimeout(() => {
        performServerSave(qId);
      }, 1500);
    },
    [performServerSave]
  );

  const forceImmediateSave = useCallback(
    async (qId: string) => {
      if (saveTimeoutRef.current[qId]) {
        clearTimeout(saveTimeoutRef.current[qId]);
        delete saveTimeoutRef.current[qId];
      }
      if (inFlightSavesRef.current[qId]) {
        try {
          await inFlightSavesRef.current[qId];
        } catch {
          // continue
        }
      }
      await performServerSave(qId);
    },
    [performServerSave]
  );

  // Online / Offline sync
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      Object.keys(questionPagesRef.current).forEach((qKey) => {
        if (countNonEmptyStrokes(questionPagesRef.current[qKey]) > 0) {
          triggerBackgroundSave(qKey);
        }
      });
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [triggerBackgroundSave]);

  // Helper to mutate active page strokes cleanly
  const updateActivePage = useCallback(
    (mutator: (page: PadPage) => PadPage) => {
      if (!currentQId) return;
      setQuestionPages((prev) => {
        const list = prev[currentQId]?.length ? [...prev[currentQId]] : [createBlankPage(1)];
        const safeIdx = Math.min(activePageIdx, list.length - 1);
        list[safeIdx] = {
          ...mutator(list[safeIdx]),
          updatedAt: new Date().toISOString(),
        };
        const nextMap = { ...prev, [currentQId]: list };
        questionPagesRef.current = nextMap;
        saveAllToLocalRecovery(nextMap);
        return nextMap;
      });
      triggerBackgroundSave(currentQId);
    },
    [currentQId, activePageIdx, saveAllToLocalRecovery, triggerBackgroundSave]
  );

  // 6. Pointer & Stylus Drawing + Pan Handlers
  const mapEventToLogicalPoint = (clientX: number, clientY: number, pressure: number, pointerType: string): PadPoint => {
    const canvas = inkCanvasRef.current;
    if (!canvas) return { x: 0, y: 0, pressure: 0.5, time: Date.now(), pointerType };
    const rect = canvas.getBoundingClientRect();
    const scaleX = LOGICAL_PAGE_WIDTH / Math.max(rect.width, 1);
    const scaleY = LOGICAL_PAGE_HEIGHT / Math.max(rect.height, 1);
    return {
      x: Number(((clientX - rect.left) * scaleX).toFixed(2)),
      y: Number(((clientY - rect.top) * scaleY).toFixed(2)),
      pressure: pressureEnabled && pressure > 0 ? Number(Math.min(1, Math.max(0.15, pressure)).toFixed(3)) : 0.5,
      time: Date.now(),
      pointerType,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return; // Ignore right-click
    const ptrType = e.pointerType || 'mouse';
    setLastPointerType(ptrType);

    // Pan mode or Spacebar hold or middle mouse button
    if (toolMode === 'pan' || isSpacePanning || e.button === 1) {
      e.currentTarget.setPointerCapture(e.pointerId);
      activePointerIdRef.current = e.pointerId;
      panDragRef.current = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        origPanX: pan.x,
        origPanY: pan.y,
      };
      return;
    }

    if (timeLeft <= 0) return;

    // Palm rejection: when Stylus-Only mode is enabled, ignore touch events (finger/palm)
    if (stylusOnlyMode && ptrType === 'touch') {
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    activePointerIdRef.current = e.pointerId;
    setIsDrawing(true);
    setSaveStatus('idle');

    // Automatically honor stylus barrel eraser button (button 5) if hardware provides it
    const effectiveEraser = toolMode === 'eraser' || e.button === 5;
    const pt = mapEventToLogicalPoint(e.clientX, e.clientY, e.pressure, ptrType);
    const existingCount = activePage.strokes?.length || 0;

    drawingStrokeRef.current = {
      points: [pt],
      color: effectiveEraser ? '#FFFFFF' : pencilColor,
      width: effectiveEraser ? eraserWidth : pencilWidth,
      order: existingCount,
      isEraser: effectiveEraser,
      pressureEnabled: pressureEnabled && ptrType === 'pen',
    };

    drawInkLayer(activePage.strokes || [], drawingStrokeRef.current);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

    if (panDragRef.current) {
      const dx = e.clientX - panDragRef.current.startClientX;
      const dy = e.clientY - panDragRef.current.startClientY;
      setPan({
        x: Math.round(panDragRef.current.origPanX + dx),
        y: Math.round(panDragRef.current.origPanY + dy),
      });
      return;
    }

    if (!isDrawing || !drawingStrokeRef.current) return;

    // Collect high-frequency coalesced stylus/mouse points when available
    const nativeEvt = e.nativeEvent as PointerEvent;
    const coalesced =
      typeof nativeEvt.getCoalescedEvents === 'function' ? nativeEvt.getCoalescedEvents() : [];
    const eventsToProcess = coalesced.length > 0 ? coalesced : [nativeEvt];

    for (const pe of eventsToProcess) {
      const pt = mapEventToLogicalPoint(pe.clientX, pe.clientY, pe.pressure, pe.pointerType || e.pointerType);
      const pts = drawingStrokeRef.current.points;
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 1.2) {
        pts.push(pt);
      }
    }

    drawInkLayer(activePage.strokes || [], drawingStrokeRef.current);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    activePointerIdRef.current = null;

    if (panDragRef.current) {
      panDragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      return;
    }

    if (!isDrawing) return;
    setIsDrawing(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (drawingStrokeRef.current && currentQId) {
      const finishedStroke = drawingStrokeRef.current;
      drawingStrokeRef.current = null;
      updateActivePage((pg) => ({
        ...pg,
        strokes: [...(pg.strokes || []), finishedStroke],
        redoStack: [],
      }));
    }
  };

  // Zoom via wheel (Ctrl/Cmd + scroll)
  const handleWheelZoom = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.12 : -0.12;
      setZoom((z) => Number(Math.min(2.5, Math.max(0.5, z + delta)).toFixed(2)));
    }
  };

  // 7. Undo / Redo / Clear / Multi-Page Controls
  const handleUndo = useCallback(() => {
    if (!currentQId || timeLeft <= 0 || (activePage.strokes?.length || 0) === 0) return;
    updateActivePage((pg) => {
      const strokes = [...(pg.strokes || [])];
      const popped = strokes.pop();
      const redo = [...(pg.redoStack || [])];
      if (popped) redo.push(popped);
      return { ...pg, strokes, redoStack: redo };
    });
  }, [currentQId, timeLeft, activePage.strokes, updateActivePage]);

  const handleRedo = useCallback(() => {
    if (!currentQId || timeLeft <= 0 || (activePage.redoStack?.length || 0) === 0) return;
    updateActivePage((pg) => {
      const redo = [...(pg.redoStack || [])];
      const restored = redo.pop();
      const strokes = [...(pg.strokes || [])];
      if (restored) strokes.push(restored);
      return { ...pg, strokes, redoStack: redo };
    });
  }, [currentQId, timeLeft, activePage.redoStack, updateActivePage]);

  const confirmClearCurrentPage = () => {
    if (!currentQId || timeLeft <= 0) return;
    updateActivePage((pg) => ({
      ...pg,
      strokes: [],
      redoStack: [],
    }));
    setClearPageModalOpen(false);
  };

  const handleAddPage = async () => {
    if (!currentQId || timeLeft <= 0) return;
    const nextPageNum = currentPages.length + 1;
    setQuestionPages((prev) => {
      const list = prev[currentQId]?.length ? [...prev[currentQId]] : [createBlankPage(1)];
      list.push(createBlankPage(nextPageNum));
      const nextMap = { ...prev, [currentQId]: list };
      questionPagesRef.current = nextMap;
      saveAllToLocalRecovery(nextMap);
      return nextMap;
    });
    setActivePageByQuestion((prev) => ({ ...prev, [currentQId]: nextPageNum - 1 }));
    setPan({ x: 0, y: 0 });
    triggerBackgroundSave(currentQId);
  };

  const handleSwitchPage = async (targetPageIdx: number) => {
    if (!currentQId || targetPageIdx < 0 || targetPageIdx >= currentPages.length) return;
    if (targetPageIdx === activePageIdx) return;
    await forceImmediateSave(currentQId);
    setActivePageByQuestion((prev) => ({ ...prev, [currentQId]: targetPageIdx }));
    setPan({ x: 0, y: 0 });
  };

  const confirmDeleteCurrentPage = () => {
    if (!currentQId || currentPages.length <= 1 || timeLeft <= 0) return;
    setQuestionPages((prev) => {
      const list = [...(prev[currentQId] || [createBlankPage(1)])];
      list.splice(activePageIdx, 1);
      const reindexed = list.map((pg, idx) => ({ ...pg, pageNumber: idx + 1 }));
      const nextMap = { ...prev, [currentQId]: reindexed };
      questionPagesRef.current = nextMap;
      saveAllToLocalRecovery(nextMap);
      return nextMap;
    });
    setActivePageByQuestion((prev) => ({
      ...prev,
      [currentQId]: Math.max(0, activePageIdx - 1),
    }));
    setDeletePageModalOpen(false);
    triggerBackgroundSave(currentQId);
  };

  // Keyboard shortcuts (Ctrl/Cmd+Z, Ctrl/Cmd+Y, Spacebar pan)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if (e.code === 'Space' && !submitModalOpen && !clearPageModalOpen && !deletePageModalOpen) {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'BUTTON') {
          e.preventDefault();
          setIsSpacePanning(true);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setIsSpacePanning(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [handleUndo, handleRedo, submitModalOpen, clearPageModalOpen, deletePageModalOpen]);

  // 8. Export High-Res PNG & Multi-Page PDF
  const handleExportCurrentPagePNG = () => {
    if (!currentQ) return;
    const safeCode = (exam?.subjectCode || 'Exam').replace(/[^a-zA-Z0-9_-]/g, '_');
    downloadPageAsPNG(
      activePage.strokes || [],
      `${safeCode}_Q${currentQ.questionNumber}_Page${activePageIdx + 1}.png`,
      {
        scale: 2,
        headerLabel: `${exam?.title || 'Exam'} — Question ${currentQ.questionNumber} (Page ${activePageIdx + 1})`,
      }
    );
    setExportFeedback(`Exported Q${currentQ.questionNumber} Page ${activePageIdx + 1} as high-res PNG`);
    setTimeout(() => setExportFeedback(null), 3200);
  };

  const handleExportBookletPDF = () => {
    const pagesToExport: Array<{ strokes: PadStroke[]; label: string }> = [];
    questions.forEach((q) => {
      const qPages = questionPagesRef.current[q.id] || [];
      qPages.forEach((pg, idx) => {
        if ((pg.strokes?.length || 0) > 0 || (q.id === currentQId && idx === activePageIdx)) {
          pagesToExport.push({
            strokes: pg.strokes || [],
            label: `${exam?.subjectCode || 'EXAM'} | Q${q.questionNumber} — Page ${idx + 1} of ${qPages.length}`,
          });
        }
      });
    });

    if (pagesToExport.length === 0) {
      pagesToExport.push({
        strokes: activePage.strokes || [],
        label: `${exam?.subjectCode || 'EXAM'} | Q${currentQ?.questionNumber || 1} — Page 1`,
      });
    }

    const safeCode = (exam?.subjectCode || 'Exam').replace(/[^a-zA-Z0-9_-]/g, '_');
    exportPagesToMultiPagePDF(pagesToExport, `${safeCode}_Answer_Booklet.pdf`, { scale: 2 });
    setExportFeedback(`Exported ${pagesToExport.length}-page answer booklet PDF`);
    setTimeout(() => setExportFeedback(null), 3200);
  };

  // 9. Navigation & Final Submit (captures high-res PNG for EVERY answered page across ALL questions)
  const navigateToQuestion = async (targetIdx: number) => {
    if (targetIdx < 0 || targetIdx >= questions.length || targetIdx === activeQuestionIdx) return;
    if (currentQId) {
      await forceImmediateSave(currentQId);
    }
    setActiveQuestionIdx(targetIdx);
    setPan({ x: 0, y: 0 });
  };

  const handleFinalSubmit = async () => {
    if (!id || !submissionId || submitting) return;
    setSubmitting(true);
    setSaveStatus('saving');
    try {
      const latestMap = questionPagesRef.current;

      // Flush pending saves for every answered question
      for (const q of questions) {
        if (countNonEmptyStrokes(latestMap[q.id]) > 0 || saveTimeoutRef.current[q.id]) {
          await forceImmediateSave(q.id);
        }
      }

      // Build complete multi-page payload with crisp 2x white-background PNG per page for OCR
      const finalAnswersPayload = questions
        .map((q) => {
          const qPages = latestMap[q.id] || [];
          if (countNonEmptyStrokes(qPages) === 0) return null;

          const serializedPages = qPages
            .map((pg, idx) => {
              const hasInk = (pg.strokes || []).length > 0;
              const imgUrl = hasInk
                ? renderPageToHighResDataUrl(pg.strokes, {
                    scale: 2,
                    mimeType: 'image/png',
                    forceDarkInkForOcr: true,
                  })
                : '';
              return {
                pageNumber: idx + 1,
                strokes: pg.strokes || [],
                imageDataUrl: imgUrl,
              };
            })
            .filter((pg) => pg.strokes.length > 0);

          const flatStrokes = serializedPages.flatMap((pg) => pg.strokes);
          const primaryImageUrl = serializedPages[0]?.imageDataUrl || '';

          return {
            questionId: q.id,
            questionNumber: q.questionNumber,
            originalImageReference: primaryImageUrl,
            handwrittenData: {
              strokes: flatStrokes,
              pages: serializedPages,
              canvasWidth: LOGICAL_PAGE_WIDTH,
              canvasHeight: LOGICAL_PAGE_HEIGHT,
              imageDataUrl: primaryImageUrl,
            },
          };
        })
        .filter(Boolean);

      await studentService.submitExam(id, { answers: finalAnswersPayload });

      localStorage.removeItem(getLocalStorageKey(submissionId));
      localStorage.removeItem(`gradeai:draft:student:${id}:${submissionId}`);

      navigate('/student/exams', { state: { submissionSuccess: true } });
    } catch (err: any) {
      console.error('Final exam submission failed:', err);
      setSaveStatus('error');
    } finally {
      setSubmitting(false);
      setSubmitModalOpen(false);
    }
  };

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      Object.values(saveTimeoutRef.current).forEach((t) => clearTimeout(t));
    };
  }, []);

  const formatTime = (secs: number) => {
    const hrs = Math.floor(secs / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const getAnsweredCount = () =>
    questions.filter((q) => countNonEmptyStrokes(questionPages[q.id]) > 0).length;

  const getTotalPagesCount = () =>
    questions.reduce((acc, q) => acc + Math.max(questionPages[q.id]?.length || 1, 1), 0);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-40 gap-4">
        <LoadingSpinner size="lg" />
        <p className="text-xs text-outline font-semibold">Validating eligibility and preparing Digital Pad...</p>
      </div>
    );
  }

  if (errorHeader) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center max-w-lg mx-auto gap-4">
        <span className="material-symbols-outlined text-red-500 text-6xl">lock</span>
        <h2 className="text-xl font-black text-on-surface font-display">{errorHeader}</h2>
        <p className="text-xs text-on-surface-variant leading-relaxed">{errorDetail}</p>
        <div className="flex gap-4 mt-4">
          <Link
            to="/student/exams"
            className="px-6 py-2.5 bg-outline-variant/20 hover:bg-outline-variant/30 text-outline rounded-xl text-xs font-bold transition-all"
          >
            My Exams
          </Link>
          <button
            onClick={() => window.location.reload()}
            className="px-6 py-2.5 bg-primary text-on-primary rounded-xl text-xs font-bold hover:shadow-md transition-all"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (!exam || questions.length === 0 || !currentQ) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center gap-4">
        <span className="material-symbols-outlined text-outline text-5xl">warning</span>
        <h3 className="text-sm font-bold text-on-surface">No questions found</h3>
        <p className="text-xs text-outline max-w-sm">No exam questions are currently loaded in this session.</p>
        <Link to="/student/exams" className="px-6 py-2 bg-primary text-on-primary rounded-xl text-xs font-bold mt-2">
          Exit Workspace
        </Link>
      </div>
    );
  }

  const effectivePanCursor = toolMode === 'pan' || isSpacePanning;

  return (
    <div className="flex flex-col gap-4 text-left h-[calc(100vh-5.5rem)] relative animate-fade-in">
      {!isOnline && (
        <div className="bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300 text-xs font-bold py-2 px-4 rounded-xl flex items-center gap-2 select-none">
          <span className="material-symbols-outlined text-base">wifi_off</span>
          <span>Offline mode active — all pages and strokes are cached locally and will sync automatically when reconnected.</span>
        </div>
      )}

      {exportFeedback && (
        <div className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-lg flex items-center gap-2">
          <span className="material-symbols-outlined text-emerald-400 text-base">check_circle</span>
          <span>{exportFeedback}</span>
        </div>
      )}

      {/* Workspace Header Bar */}
      <div className="glass-card px-4 py-3 rounded-2xl border border-outline-variant/20 flex flex-wrap items-center justify-between gap-3 bg-surface-container-lowest">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-sm md:text-base font-black font-display text-on-surface leading-tight truncate">{exam.title}</h2>
            <span className="text-[11px] font-bold text-primary whitespace-nowrap">{exam.subjectCode}</span>
            <span className="text-outline-variant">•</span>
            <span className="text-[11px] text-outline font-semibold truncate">{exam.subject}</span>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-outline font-medium mt-0.5 tabular-nums">
            <span className={isOnline ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-red-600 font-semibold'}>
              {isOnline ? 'Synced' : 'Local Cache Only'}
            </span>
            <span>•</span>
            <span>Input: {lastPointerType === 'pen' ? 'Stylus' : lastPointerType === 'touch' ? 'Touch' : 'Mouse'}</span>
            <span>•</span>
            <span>{getTotalPagesCount()} Sheet Page(s)</span>
          </div>
        </div>

        <div className="flex items-center gap-4 flex-wrap">
          {/* Autosave status */}
          <div className="flex items-center gap-1.5 text-[11px] font-bold whitespace-nowrap">
            {saveStatus === 'saving' && (
              <>
                <span className="material-symbols-outlined text-sm text-primary animate-spin">sync</span>
                <span className="text-outline">Saving...</span>
              </>
            )}
            {saveStatus === 'saved' && (
              <>
                <span className="material-symbols-outlined text-sm text-emerald-600">cloud_done</span>
                <span className="text-emerald-700 dark:text-emerald-400">
                  Saved{lastSavedTime ? ` · ${lastSavedTime}` : ''}
                </span>
              </>
            )}
            {saveStatus === 'error' && (
              <>
                <span className="material-symbols-outlined text-sm text-red-500">sync_problem</span>
                <span className="text-red-600">Saved locally (retrying)</span>
              </>
            )}
            {saveStatus === 'idle' && (
              <>
                <span className="material-symbols-outlined text-sm text-outline">edit_note</span>
                <span className="text-outline">Unsaved edits queued</span>
              </>
            )}
          </div>

          {/* Countdown */}
          <div
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-mono text-xs font-bold border tabular-nums ${
              timeLeft < 600
                ? 'bg-red-500/10 border-red-500/30 text-red-600 animate-pulse'
                : 'bg-surface-container border-outline-variant/30 text-on-surface'
            }`}
          >
            <span className="material-symbols-outlined text-sm">schedule</span>
            <span>{formatTime(timeLeft)}</span>
          </div>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="flex-grow grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-0">
        {/* Left Navigation & Booklet Overview */}
        <div className="glass-card p-4 rounded-2xl border border-outline-variant/20 flex flex-col justify-between gap-4 lg:col-span-3 lg:max-h-full overflow-y-auto bg-surface-container-lowest">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-outline-variant/15 pb-2">
              <h3 className="text-[11px] font-black text-outline uppercase tracking-wider">Questions</h3>
              <span className="text-[11px] font-bold text-primary tabular-nums">
                {getAnsweredCount()} / {questions.length} Answered
              </span>
            </div>

            <div className="grid grid-cols-4 sm:grid-cols-6 lg:grid-cols-4 gap-2">
              {questions.map((q, idx) => {
                const isActive = idx === activeQuestionIdx;
                const qPages = questionPages[q.id] || [createBlankPage(1)];
                const isAnswered = countNonEmptyStrokes(qPages) > 0;
                const pgCount = qPages.length;

                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => navigateToQuestion(idx)}
                    className={`relative h-10 rounded-xl text-xs font-black transition-all flex items-center justify-center cursor-pointer border tabular-nums ${
                      isActive
                        ? 'bg-primary text-on-primary border-primary shadow-sm'
                        : isAnswered
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/15'
                        : 'bg-surface-container border-outline-variant/20 text-on-surface hover:bg-surface-container-high'
                    }`}
                  >
                    <span>Q{q.questionNumber}</span>
                    {pgCount > 1 && (
                      <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-slate-800 text-white text-[9px] font-bold flex items-center justify-center">
                        {pgCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Active Question Pages List */}
            <div className="pt-3 border-t border-outline-variant/15 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black text-outline uppercase tracking-wider">
                  Q{currentQ.questionNumber} Pages
                </span>
                <button
                  type="button"
                  onClick={handleAddPage}
                  disabled={timeLeft <= 0}
                  className="text-[11px] font-bold text-primary hover:underline flex items-center gap-0.5 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  <span className="material-symbols-outlined text-sm">add</span> Add Page
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {currentPages.map((pg, pIdx) => {
                  const isCurrPage = pIdx === activePageIdx;
                  const strokeCount = pg.strokes?.length || 0;
                  return (
                    <button
                      key={`q-${currentQ.id}-pg-${pIdx}`}
                      type="button"
                      onClick={() => handleSwitchPage(pIdx)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                        isCurrPage
                          ? 'bg-primary/10 border-primary text-primary'
                          : 'bg-surface-container/60 border-outline-variant/25 text-on-surface-variant hover:bg-surface-container'
                      }`}
                    >
                      P{pIdx + 1}
                      {strokeCount > 0 ? ` (${strokeCount})` : ''}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="border-t border-outline-variant/20 pt-3 flex flex-col gap-2.5">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleExportCurrentPagePNG}
                className="py-2 px-2.5 bg-surface-container hover:bg-surface-container-high border border-outline-variant/30 text-on-surface rounded-xl text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                title="Download current page as high-resolution PNG"
              >
                <span className="material-symbols-outlined text-sm">image</span> PNG
              </button>
              <button
                type="button"
                onClick={handleExportBookletPDF}
                className="py-2 px-2.5 bg-surface-container hover:bg-surface-container-high border border-outline-variant/30 text-on-surface rounded-xl text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                title="Download all written pages as multi-page PDF"
              >
                <span className="material-symbols-outlined text-sm">picture_as_pdf</span> PDF
              </button>
            </div>

            <button
              onClick={() => setSubmitModalOpen(true)}
              type="button"
              className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-sm">publish</span> Submit Exam
            </button>

            <button
              type="button"
              onClick={async () => {
                if (currentQId) await forceImmediateSave(currentQId);
                navigate('/student/exams');
              }}
              className="w-full py-2 border border-outline-variant/40 hover:bg-surface-container-low text-on-surface rounded-xl text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              Exit Workspace
            </button>
          </div>
        </div>

        {/* Right Side Enhanced Digital Pad Canvas */}
        <div className="lg:col-span-9 flex flex-col gap-3 min-h-0 bg-white dark:bg-surface-container-lowest rounded-2xl border border-outline-variant/20 p-4 shadow-sm overflow-hidden text-left">
          {/* Question Prompt */}
          <div className="border-b border-outline-variant/15 pb-2.5 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[11px] font-bold text-outline">
                <span>
                  Question {currentQ.questionNumber} of {questions.length}
                </span>
                <span>•</span>
                <span className="text-primary">
                  Page {activePageIdx + 1} of {currentPages.length}
                </span>
                {currentQ.required && <span>• Required</span>}
              </div>
              <h4 className="mt-1 text-sm font-bold text-on-surface leading-snug">{currentQ.questionText}</h4>
            </div>
            <span className="shrink-0 text-xs font-black text-primary tabular-nums whitespace-nowrap">
              {currentQ.maximumMarks} Marks
            </span>
          </div>

          {/* Digital Pad Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-outline-variant/15">
            {/* Primary Tool Selector */}
            <div className="flex items-center gap-1 bg-surface-container/60 p-1 rounded-xl border border-outline-variant/20">
              <button
                type="button"
                onClick={() => setToolMode('pen')}
                className={`px-2.5 py-1 text-[11px] font-bold rounded-lg transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  toolMode === 'pen' ? 'bg-primary text-on-primary shadow-xs' : 'text-on-surface-variant hover:bg-surface-container'
                }`}
              >
                <span className="material-symbols-outlined text-sm">edit</span> Pen
              </button>
              <button
                type="button"
                onClick={() => setToolMode('eraser')}
                className={`px-2.5 py-1 text-[11px] font-bold rounded-lg transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  toolMode === 'eraser' ? 'bg-primary text-on-primary shadow-xs' : 'text-on-surface-variant hover:bg-surface-container'
                }`}
              >
                <span className="material-symbols-outlined text-sm">ink_eraser</span> Eraser
              </button>
              <button
                type="button"
                onClick={() => setToolMode('pan')}
                className={`px-2.5 py-1 text-[11px] font-bold rounded-lg transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  toolMode === 'pan' ? 'bg-primary text-on-primary shadow-xs' : 'text-on-surface-variant hover:bg-surface-container'
                }`}
                title="Pan canvas (or hold Spacebar)"
              >
                <span className="material-symbols-outlined text-sm">pan_tool</span> Pan
              </button>
            </div>

            {/* Pen Colors + Adjustable Thickness Slider */}
            {toolMode === 'pen' && (
              <div className="flex items-center gap-3 flex-wrap">
                <div className="flex items-center gap-1.5">
                  {[
                    { hex: '#1E3A8A', label: 'Ink Blue' },
                    { hex: '#0F172A', label: 'Carbon Black' },
                    { hex: '#047857', label: 'Forest Green' },
                    { hex: '#B91C1C', label: 'Crimson Red' },
                  ].map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      title={c.label}
                      aria-label={c.label}
                      onClick={() => {
                        setPencilColor(c.hex);
                        setToolMode('pen');
                      }}
                      className={`w-5 h-5 rounded-full border border-white/80 shadow-xs transition-transform cursor-pointer ${
                        pencilColor === c.hex ? 'scale-115 ring-2 ring-primary ring-offset-1' : 'opacity-80 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: c.hex }}
                    />
                  ))}
                </div>

                <label className="flex items-center gap-1.5 text-[11px] font-bold text-outline whitespace-nowrap">
                  <span>Size</span>
                  <input
                    type="range"
                    min={1}
                    max={14}
                    step={1}
                    value={pencilWidth}
                    onChange={(e) => setPencilWidth(Number(e.target.value))}
                    className="w-16 accent-primary cursor-pointer"
                  />
                  <span className="w-6 text-right font-mono text-on-surface tabular-nums">{pencilWidth}px</span>
                </label>

                <button
                  type="button"
                  onClick={() => setPressureEnabled((v) => !v)}
                  className={`px-2 py-1 rounded-lg border text-[10px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    pressureEnabled
                      ? 'border-primary/40 bg-primary/10 text-primary'
                      : 'border-outline-variant/30 text-outline hover:bg-surface-container'
                  }`}
                  title="Modulate pen stroke thickness using stylus pressure"
                >
                  Pressure: {pressureEnabled ? 'ON' : 'OFF'}
                </button>

                <button
                  type="button"
                  onClick={() => setStylusOnlyMode((v) => !v)}
                  className={`px-2 py-1 rounded-lg border text-[10px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    stylusOnlyMode
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700'
                      : 'border-outline-variant/30 text-outline hover:bg-surface-container'
                  }`}
                  title="Ignore finger/palm touches while writing with a stylus"
                >
                  Palm Reject: {stylusOnlyMode ? 'ON' : 'OFF'}
                </button>
              </div>
            )}

            {toolMode === 'eraser' && (
              <label className="flex items-center gap-2 text-[11px] font-bold text-outline whitespace-nowrap">
                <span>Eraser Size</span>
                <input
                  type="range"
                  min={8}
                  max={48}
                  step={2}
                  value={eraserWidth}
                  onChange={(e) => setEraserWidth(Number(e.target.value))}
                  className="w-24 accent-primary cursor-pointer"
                />
                <span className="w-8 font-mono text-on-surface tabular-nums">{eraserWidth}px</span>
              </label>
            )}

            {/* Paper Style, Zoom, Undo/Redo, Clear */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {/* Paper template */}
              <select
                value={paperStyle}
                onChange={(e) => setPaperStyle(e.target.value as PaperStyle)}
                aria-label="Paper style"
                className="px-2 py-1 text-[11px] font-bold rounded-lg border border-outline-variant/30 bg-surface-container/50 text-on-surface cursor-pointer"
              >
                <option value="ruled">Ruled</option>
                <option value="grid">Grid</option>
                <option value="blank">Blank</option>
              </select>

              {/* Zoom controls */}
              <div className="flex items-center border border-outline-variant/30 rounded-lg overflow-hidden">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Number(Math.max(0.5, z - 0.2).toFixed(2)))}
                  className="px-1.5 py-1 hover:bg-surface-container text-on-surface text-xs font-bold cursor-pointer"
                  title="Zoom out"
                >
                  −
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  className="px-2 py-1 text-[10px] font-mono font-bold text-on-surface hover:bg-surface-container tabular-nums cursor-pointer"
                  title="Reset zoom and pan"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Number(Math.min(2.5, z + 0.2).toFixed(2)))}
                  className="px-1.5 py-1 hover:bg-surface-container text-on-surface text-xs font-bold cursor-pointer"
                  title="Zoom in"
                >
                  +
                </button>
              </div>

              <button
                type="button"
                onClick={handleUndo}
                disabled={timeLeft <= 0 || (activePage.strokes?.length || 0) === 0}
                className="px-2 py-1 border border-outline-variant/30 hover:bg-surface-container rounded-lg disabled:opacity-40 text-on-surface text-[11px] font-bold flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                title="Undo (Ctrl+Z)"
              >
                <span className="material-symbols-outlined text-sm">undo</span>
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={timeLeft <= 0 || (activePage.redoStack?.length || 0) === 0}
                className="px-2 py-1 border border-outline-variant/30 hover:bg-surface-container rounded-lg disabled:opacity-40 text-on-surface text-[11px] font-bold flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                title="Redo (Ctrl+Y)"
              >
                <span className="material-symbols-outlined text-sm">redo</span>
              </button>
              <button
                type="button"
                onClick={() => setClearPageModalOpen(true)}
                disabled={timeLeft <= 0 || (activePage.strokes?.length || 0) === 0}
                className="px-2.5 py-1 border border-red-200 hover:bg-red-50 text-red-600 rounded-lg disabled:opacity-40 text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                title="Clear current page"
              >
                <span className="material-symbols-outlined text-sm">delete_sweep</span> Clear
              </button>
            </div>
          </div>

          {/* Interactive Zoomable & Pannable Dual-Layer Canvas Stage */}
          <div
            ref={viewportRef}
            onWheel={handleWheelZoom}
            className="flex-grow bg-slate-100 dark:bg-slate-900/50 border border-outline-variant/20 rounded-xl overflow-hidden relative select-none min-h-[260px] flex items-center justify-center"
          >
            <div
              className="relative shadow-md bg-white origin-center will-change-transform"
              style={{
                width: '100%',
                maxWidth: `${LOGICAL_PAGE_WIDTH}px`,
                aspectRatio: `${LOGICAL_PAGE_WIDTH} / ${LOGICAL_PAGE_HEIGHT}`,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                cursor: effectivePanCursor ? 'grab' : toolMode === 'eraser' ? 'cell' : 'crosshair',
              }}
            >
              {/* Static ruled/grid/blank paper layer — unaffected by eraser */}
              <canvas
                ref={paperCanvasRef}
                className="absolute inset-0 w-full h-full block pointer-events-none"
              />
              {/* Interactive ink layer — destination-out eraser only clears ink */}
              <canvas
                ref={inkCanvasRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className="absolute inset-0 w-full h-full block bg-transparent"
                style={{ touchAction: 'none' }}
              />
            </div>

            {timeLeft <= 0 && (
              <div className="absolute inset-0 bg-black/55 backdrop-blur-xs flex items-center justify-center p-6 text-center select-none z-10">
                <div className="glass-card max-w-sm rounded-2xl p-6 bg-surface-container-lowest border border-outline-variant/30 text-center flex flex-col gap-2">
                  <span className="material-symbols-outlined text-error text-3xl">timer_off</span>
                  <h4 className="font-bold text-on-surface text-sm">Exam time has ended</h4>
                  <p className="text-[11px] text-outline">Canvas editing has been locked.</p>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Page + Question Navigation Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant/15 pt-2.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleSwitchPage(activePageIdx - 1)}
                disabled={activePageIdx === 0}
                className="px-2.5 py-1.5 border border-outline-variant/30 hover:bg-surface-container rounded-lg text-[11px] font-bold disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                Prev Page
              </button>
              <span className="text-[11px] font-bold text-outline px-1.5 tabular-nums whitespace-nowrap">
                Page {activePageIdx + 1} / {currentPages.length}
              </span>
              <button
                type="button"
                onClick={() => handleSwitchPage(activePageIdx + 1)}
                disabled={activePageIdx >= currentPages.length - 1}
                className="px-2.5 py-1.5 border border-outline-variant/30 hover:bg-surface-container rounded-lg text-[11px] font-bold disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                Next Page
              </button>
              <button
                type="button"
                onClick={handleAddPage}
                disabled={timeLeft <= 0}
                className="px-2.5 py-1.5 bg-primary/10 hover:bg-primary/20 text-primary rounded-lg text-[11px] font-bold disabled:opacity-40 flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-sm">note_add</span> New Page
              </button>
              {currentPages.length > 1 && (
                <button
                  type="button"
                  onClick={() => setDeletePageModalOpen(true)}
                  disabled={timeLeft <= 0}
                  className="px-2 py-1.5 border border-red-200 hover:bg-red-50 text-red-600 rounded-lg text-[11px] font-bold disabled:opacity-40 cursor-pointer whitespace-nowrap"
                  title="Remove current page"
                >
                  Remove Page
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => navigateToQuestion(activeQuestionIdx - 1)}
                disabled={activeQuestionIdx === 0}
                className="px-3 py-1.5 border border-outline-variant/30 hover:bg-surface-container rounded-xl text-xs font-bold disabled:opacity-40 flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-xs">arrow_back_ios</span> Prev Q
              </button>
              <button
                type="button"
                onClick={() => navigateToQuestion(activeQuestionIdx + 1)}
                disabled={activeQuestionIdx === questions.length - 1}
                className="px-3 py-1.5 bg-primary text-on-primary hover:opacity-95 disabled:opacity-40 rounded-xl text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                Next Q <span className="material-symbols-outlined text-xs">arrow_forward_ios</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Clear Page Confirmation Modal */}
      {clearPageModalOpen && (
        <div className="fixed inset-0 bg-black/55 backdrop-blur-xs flex items-center justify-center p-6 z-50">
          <div className="glass-card max-w-sm w-full rounded-2xl p-6 bg-surface-container-lowest border border-outline-variant/30 text-left flex flex-col gap-4 shadow-xl">
            <div className="flex items-center gap-2 text-red-600 font-black">
              <span className="material-symbols-outlined text-2xl">delete_sweep</span>
              <h3 className="font-display font-black text-sm text-on-surface">
                Clear Page {activePageIdx + 1} of Q{currentQ.questionNumber}?
              </h3>
            </div>
            <p className="text-xs text-outline leading-relaxed">
              This will remove all handwriting strokes on Page {activePageIdx + 1}. Other pages and questions will remain untouched.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setClearPageModalOpen(false)}
                className="px-4 py-2 border border-outline-variant/40 rounded-xl text-xs font-bold text-on-surface hover:bg-surface-container cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmClearCurrentPage}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                Clear Page
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Remove Page Confirmation Modal */}
      {deletePageModalOpen && (
        <div className="fixed inset-0 bg-black/55 backdrop-blur-xs flex items-center justify-center p-6 z-50">
          <div className="glass-card max-w-sm w-full rounded-2xl p-6 bg-surface-container-lowest border border-outline-variant/30 text-left flex flex-col gap-4 shadow-xl">
            <div className="flex items-center gap-2 text-red-600 font-black">
              <span className="material-symbols-outlined text-2xl">delete</span>
              <h3 className="font-display font-black text-sm text-on-surface">
                Remove Page {activePageIdx + 1}?
              </h3>
            </div>
            <p className="text-xs text-outline leading-relaxed">
              Page {activePageIdx + 1} and its {activePage.strokes?.length || 0} stroke(s) will be permanently removed from Question {currentQ.questionNumber}.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setDeletePageModalOpen(false)}
                className="px-4 py-2 border border-outline-variant/40 rounded-xl text-xs font-bold text-on-surface hover:bg-surface-container cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDeleteCurrentPage}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                Remove Page
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Submit Exam Confirmation Modal */}
      {submitModalOpen && (
        <div className="fixed inset-0 bg-black/55 backdrop-blur-xs flex items-center justify-center p-6 text-center select-none z-50">
          <div className="glass-card max-w-sm w-full rounded-2xl p-6 bg-surface-container-lowest border border-outline-variant/30 text-left flex flex-col gap-4 shadow-xl">
            <div className="flex items-center gap-2 text-primary font-black">
              <span className="material-symbols-outlined text-2xl text-red-600">publish</span>
              <h3 className="font-display font-black text-sm text-on-surface">Submit Examination</h3>
            </div>
            <p className="text-xs text-outline leading-relaxed">
              Your handwritten pages will be exported at high resolution and processed through the OCR and evaluation pipeline. You cannot edit after submission.
            </p>
            <div className="p-3 bg-surface-container/40 border border-outline-variant/15 rounded-xl text-[11px] font-bold text-outline space-y-1.5 tabular-nums">
              <div className="flex justify-between">
                <span>Total Questions</span>
                <span className="text-on-surface">{questions.length}</span>
              </div>
              <div className="flex justify-between text-emerald-700">
                <span>Answered</span>
                <span>{getAnsweredCount()}</span>
              </div>
              <div className="flex justify-between text-amber-700">
                <span>Unanswered</span>
                <span>{questions.length - getAnsweredCount()}</span>
              </div>
              <div className="flex justify-between border-t border-outline-variant/15 pt-1.5">
                <span>Total Digital Pad Pages</span>
                <span className="text-on-surface">{getTotalPagesCount()}</span>
              </div>
            </div>
            {questions.length - getAnsweredCount() > 0 && (
              <div className="flex gap-2 p-2.5 bg-amber-500/10 border border-amber-500/20 rounded-lg text-[11px] text-amber-800 dark:text-amber-300 font-medium">
                <span className="material-symbols-outlined text-sm shrink-0">warning</span>
                <span>Some questions have no written strokes yet. Are you sure you want to submit now?</span>
              </div>
            )}
            <div className="flex justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setSubmitModalOpen(false)}
                className="px-4 py-2 border border-outline-variant/40 rounded-xl text-xs font-bold text-on-surface hover:bg-surface-container cursor-pointer disabled:opacity-50"
              >
                Review More
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleFinalSubmit}
                className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <span className="material-symbols-outlined text-sm animate-spin">sync</span>
                    Submitting...
                  </>
                ) : (
                  'Confirm Submit'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ExamWorkspace;

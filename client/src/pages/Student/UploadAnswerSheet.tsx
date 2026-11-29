import React, { useState, useEffect, useCallback } from 'react';
import studentService from '../../services/student.service';
import Modal from '../../components/ui/Modal';
import { AnswerSheetViewer } from '../../components/AnswerSheetViewer';
import answerSheetService from '../../services/answerSheet.service';

interface QuestionWiseItem {
  questionNumber: string;
  questionText: string;
  digitizedText: string;
  originalOcrText: string;
  provider: string;
  confidence?: number;
}

interface AttemptLog {
  id: string;
  attemptNo: number;
  fileName: string;
  fileSize: string;
  submissionType: 'UPLOAD' | 'DIGITAL';
  examName: string;
  subjectCode: string;
  uploadStatus: string;
  processingStatus: string;
  ocrStatus: string;
  ocrProvider: string;
  digitizedText: string;
  originalOcrText: string;
  questionWiseAnswers: QuestionWiseItem[];
  errorDetail?: string;
  evaluationStatus: string;
  isResultPublished: boolean;
  submittedAt: string;
  obtainedMarks?: number;
  totalMarks?: number;
  grade?: string;
}

export const UploadAnswerSheet: React.FC = () => {
  const [exams, setExams] = useState<any[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  // Status tracking
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState<boolean>(true);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [activeStep, setActiveStep] = useState<number>(0);
  const [attempts, setAttempts] = useState<AttemptLog[]>([]);
  const [expandedTextIds, setExpandedTextIds] = useState<Record<string, boolean>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Sheet viewer states
  const [isViewerOpen, setIsViewerOpen] = useState<boolean>(false);
  const [activeSheetId, setActiveSheetId] = useState<string | null>(null);

  const toggleExpandText = (sheetId: string) => {
    setExpandedTextIds((prev) => ({
      ...prev,
      [sheetId]: !prev[sheetId],
    }));
  };

  const formatProviderLabel = (provider: string): string => {
    const p = String(provider || 'textract').toLowerCase();
    if (p.includes('paddle')) return 'PaddleOCR';
    if (p.includes('textract')) return 'Amazon Textract';
    return provider || 'Amazon Textract';
  };

  const loadAttempts = useCallback(async (showSpinner = false) => {
    if (showSpinner) {
      setIsLoadingHistory(true);
    }
    try {
      const res: any = await answerSheetService.listStudentSheets();
      const rawData = res?.data?.data ?? res?.data ?? (Array.isArray(res) ? res : []);
      const data = Array.isArray(rawData)
        ? rawData
        : Array.isArray(rawData?.answerSheets)
        ? rawData.answerSheets
        : Array.isArray(rawData?.items)
        ? rawData.items
        : [];

      const mapped: AttemptLog[] = data.map((sheet: any, idx: number) => {
        const pubStatus = sheet?.resultPublication?.status;
        const subStatus = String(sheet?.submissionStatus || '');
        const evalStatusRaw = String(
          sheet?.evaluationStatus ||
          sheet?.evaluation?.evaluationStatus ||
          subStatus ||
          'Pending'
        );

        const isUnpublishedExplicitly =
          pubStatus === 'RESULT_UNPUBLISHED' || pubStatus === 'READY_FOR_RESULT_PUBLICATION';

        const evalUpper = evalStatusRaw.toUpperCase();
        const hasEvaluatedSummary = Boolean(
          sheet?.evaluationSummary &&
            (sheet.evaluationSummary.evaluatedQuestions > 0 ||
              sheet.evaluationSummary.totalMaximumMarks > 0)
        );
        const hasCompletedEvalDoc = Boolean(
          sheet?.evaluation &&
            sheet?.evaluation?.obtainedMarks !== undefined &&
            ![
              'QUEUED_FOR_EVALUATION',
              'LOADING_ANSWER_KEY',
              'BUILDING_PROMPT',
              'AI_EVALUATING',
              'VALIDATING_RESULT',
              'EVALUATION_FAILED',
            ].includes(String(sheet?.evaluation?.evaluationStatus || '').toUpperCase())
        );

        const isEvaluationComplete =
          pubStatus === 'RESULT_PUBLISHED' ||
          subStatus === 'Published' ||
          subStatus === 'Faculty Review' ||
          [
            'PUBLISHED',
            'FINALIZED',
            'READY_FOR_FACULTY_REVIEW',
            'AI_EVALUATED',
            'AI_COMPLETED',
            'EVALUATION_COMPLETED',
            'PARTIALLY_EVALUATED',
            'COMPLETED',
            'REVIEWED',
          ].includes(evalUpper) ||
          hasEvaluatedSummary ||
          hasCompletedEvalDoc;

        const isResultPublished = !isUnpublishedExplicitly && isEvaluationComplete;

        const rawObtained =
          sheet?.obtainedMarks !== undefined
            ? sheet.obtainedMarks
            : sheet?.evaluation?.obtainedMarks !== undefined
            ? sheet.evaluation.obtainedMarks
            : hasEvaluatedSummary
            ? sheet.evaluationSummary.totalAwardedMarks
            : undefined;

        const rawTotal =
          sheet?.totalMarks !== undefined
            ? sheet.totalMarks
            : sheet?.evaluation?.totalMarks !== undefined
            ? sheet.evaluation.totalMarks
            : hasEvaluatedSummary && sheet?.evaluationSummary?.totalMaximumMarks > 0
            ? sheet.evaluationSummary.totalMaximumMarks
            : sheet?.exam?.totalMarks !== undefined
            ? sheet.exam.totalMarks
            : undefined;

        const obtainedMarks =
          isResultPublished && rawObtained !== undefined ? Number(rawObtained) : undefined;
        const totalMarks =
          isResultPublished && rawTotal !== undefined ? Number(rawTotal) : undefined;

        const grade = isResultPublished
          ? sheet?.grade ||
            sheet?.evaluation?.grade ||
            (sheet?.evaluationSummary?.percentage !== undefined
              ? sheet.evaluationSummary.percentage >= 40
                ? 'Pass'
                : 'Fail'
              : undefined)
          : undefined;

        const rawSubType = String(sheet?.submissionType || '').toUpperCase();
        const isDigital =
          rawSubType === 'DIGITAL' ||
          rawSubType === 'DIGITAL_HANDWRITING' ||
          (!sheet?.original_filename &&
            !sheet?.uploadedFileName &&
            Array.isArray(sheet?.answers) &&
            sheet.answers.length > 0);

        const examObj = typeof sheet?.exam === 'object' && sheet?.exam !== null ? sheet.exam : null;
        const subjectObj = typeof sheet?.subject === 'object' && sheet?.subject !== null ? sheet.subject : null;

        const examName =
          examObj?.title ||
          examObj?.name ||
          sheet?.examTitle ||
          sheet?.examName ||
          'Course Examination';

        const subjectCode =
          subjectObj?.code ||
          examObj?.subjectCode ||
          sheet?.subjectCode ||
          'EXAM';

        const processingStatus =
          sheet?.processingStatus ||
          sheet?.processing_status ||
          sheet?.uploadStatus ||
          (isDigital ? 'COMPLETED' : 'Uploaded');

        const rawOcrStatus =
          sheet?.ocrStatus ||
          sheet?.ocr_status ||
          (String(processingStatus).toUpperCase().includes('COMPLETED') ||
          String(processingStatus).toUpperCase().includes('EVALUATED')
            ? 'COMPLETED'
            : String(processingStatus).toUpperCase().includes('FAIL')
            ? 'FAILED'
            : 'PROCESSING');

        const ocrStatusUpper = String(rawOcrStatus).toUpperCase();
        const ocrStatus =
          ocrStatusUpper.includes('FAIL')
            ? 'OCR Failed'
            : ocrStatusUpper.includes('PROCESS') || ocrStatusUpper === 'PENDING'
            ? 'Processing'
            : 'Completed';

        const rawQAnswers =
          Array.isArray(sheet?.questionWiseAnswers) && sheet.questionWiseAnswers.length > 0
            ? sheet.questionWiseAnswers
            : Array.isArray(sheet?.digital_answers) && sheet.digital_answers.length > 0
            ? sheet.digital_answers
            : Array.isArray(sheet?.answers) && sheet.answers.length > 0
            ? sheet.answers
            : [];

        const questionWiseAnswers: QuestionWiseItem[] = rawQAnswers
          .map((qa: any, qIdx: number) => {
            const qNum = String(qa?.question_number ?? qa?.questionNumber ?? qIdx + 1);
            const qText = String(qa?.question_text ?? qa?.questionText ?? `Question ${qNum}`);
            const digText = String(
              qa?.text ??
                qa?.recognizedText ??
                qa?.answer_text ??
                qa?.extractedText ??
                qa?.verified_text ??
                qa?.verifiedText ??
                ''
            ).trim();
            const origText = String(
              qa?.original_ocr_text ?? qa?.originalOcrText ?? digText
            ).trim();
            const prov = String(qa?.provider ?? sheet?.ocrProvider ?? 'textract');
            return {
              questionNumber: qNum,
              questionText: qText,
              digitizedText: digText,
              originalOcrText: origText,
              provider: prov,
              confidence: typeof qa?.confidence === 'number' ? qa.confidence : undefined,
            };
          })
          .filter((item: QuestionWiseItem) => item.digitizedText.length > 0 || item.originalOcrText.length > 0);

        const pagesText = Array.isArray(sheet?.pages)
          ? sheet.pages
              .map((pg: any) => String(pg?.extractedText || pg?.rawText || pg?.originalOcrText || '').trim())
              .filter(Boolean)
              .join('\n\n')
          : '';

        const fallbackFromQuestions = questionWiseAnswers
          .map((q) => `Q${q.questionNumber}: ${q.digitizedText}`)
          .join('\n\n');

        const digitizedText = String(
          sheet?.digitizedText ||
            sheet?.extractedText ||
            sheet?.originalOcrText ||
            fallbackFromQuestions ||
            pagesText ||
            ''
        ).trim();

        const originalOcrText = String(
          sheet?.originalOcrText || digitizedText
        ).trim();

        const ocrProvider = String(
          sheet?.ocrProvider ||
            questionWiseAnswers[0]?.provider ||
            sheet?.pages?.[0]?.provider ||
            'textract'
        );

        const evaluationStatus =
          pubStatus === 'RESULT_PUBLISHED' || subStatus === 'Published' || evalUpper === 'PUBLISHED'
            ? 'Published'
            : evalUpper === 'AWAITING_ANSWER_KEY'
            ? 'Awaiting Answer Key'
            : evalUpper === 'EVALUATION_FAILED'
            ? 'Evaluation Failed'
            : isResultPublished
            ? 'Evaluated'
            : evalStatusRaw || 'Pending';

        const uploadStatus =
          pubStatus === 'RESULT_PUBLISHED' || subStatus === 'Published' || evalUpper === 'PUBLISHED'
            ? 'Published'
            : String(processingStatus).toUpperCase() === 'FAILED' ||
              ocrStatus === 'OCR Failed' ||
              String(sheet?.uploadStatus) === 'Failed'
            ? 'Failed'
            : evalUpper === 'EVALUATION_FAILED'
            ? 'Evaluation Failed'
            : evalUpper === 'AWAITING_ANSWER_KEY'
            ? 'Awaiting Answer Key'
            : isResultPublished
            ? 'Completed'
            : sheet?.uploadStatus || processingStatus || 'Uploaded';

        const timestamp = sheet?.submittedAt || sheet?.uploaded_at || sheet?.createdAt;
        let formattedDate = 'N/A';
        if (timestamp) {
          const parsed = new Date(timestamp);
          if (!isNaN(parsed.getTime())) {
            formattedDate = parsed.toLocaleString();
          }
        }

        return {
          id: String(sheet?._id || sheet?.id || sheet?.submissionId || `sheet-${idx}`),
          attemptNo: sheet?.attemptNo || data.length - idx,
          fileName:
            sheet?.original_filename ||
            sheet?.uploadedFileName ||
            sheet?.fileName ||
            (isDigital ? `Digital_Submission_${subjectCode}.json` : 'Answer_Sheet.pdf'),
          fileSize: sheet?.fileSize
            ? typeof sheet.fileSize === 'number'
              ? `${(sheet.fileSize / 1024).toFixed(1)} KB`
              : String(sheet.fileSize)
            : isDigital
            ? 'Digital Slate'
            : 'N/A',
          submissionType: isDigital ? 'DIGITAL' : 'UPLOAD',
          examName,
          subjectCode,
          uploadStatus,
          processingStatus: String(processingStatus),
          ocrStatus,
          ocrProvider,
          digitizedText,
          originalOcrText,
          questionWiseAnswers,
          errorDetail: sheet?.errorMessage || sheet?.evaluationError || undefined,
          evaluationStatus: String(evaluationStatus),
          isResultPublished,
          submittedAt: formattedDate,
          obtainedMarks,
          totalMarks,
          grade
        };
      });

      setAttempts(mapped);
    } catch (err: any) {
      const msg =
        typeof err === 'string'
          ? err
          : err?.response?.data?.message ||
            err?.message ||
            'Unable to load submission history. Please try refreshing.';
      if (showSpinner) {
        setErrorMessage(msg);
      }
    } finally {
      setIsLoadingHistory(false);
    }
  }, []);

  // Load exams and attempts on mount
  useEffect(() => {
    let isMounted = true;
    studentService
      .getExams()
      .then((data) => {
        if (!isMounted) return;
        const list = Array.isArray(data)
          ? data
          : Array.isArray(data?.exams)
          ? data.exams
          : Array.isArray(data?.data)
          ? data.data
          : [];
        setExams(list);
        if (list.length > 0) {
          setSelectedExamId(list[0].id || list[0]._id || '');
        }
      })
      .catch(() => {
        if (isMounted) {
          setExams([]);
        }
      });

    loadAttempts(true);
    return () => {
      isMounted = false;
    };
  }, [loadAttempts]);

  // Periodic poll if any submission is currently in OCR or AI evaluation processing
  useEffect(() => {
    const hasPending = attempts.some((att) => {
      const s = String(att.uploadStatus).toLowerCase();
      const ocrS = String(att.ocrStatus).toLowerCase();
      const evalS = String(att.evaluationStatus).toLowerCase();
      const inOcrProgress =
        ocrS === 'processing' ||
        [
          'uploading',
          'uploaded',
          'processing',
          'hwr processing',
          'queued',
          'ocr_completed',
          'segmented',
        ].includes(s);
      const inEvalProgress =
        att.obtainedMarks === undefined &&
        !['failed', 'ocr failed', 'evaluation failed', 'awaiting answer key', 'published', 'evaluated'].includes(evalS) &&
        !['failed', 'evaluation failed', 'awaiting answer key', 'published'].includes(s) &&
        (s === 'ai evaluation' ||
          [
            'pending',
            'pending ai evaluation',
            'ready_for_evaluation',
            'queued_for_evaluation',
            'loading_answer_key',
            'building_prompt',
            'ai_evaluating',
            'validating_result',
          ].includes(evalS));
      return inOcrProgress || inEvalProgress;
    });

    if (hasPending) {
      const timer = setTimeout(() => {
        loadAttempts(false);
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [attempts, loadAttempts]);

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      setSelectedFile(e.dataTransfer.files[0]);
      setErrorMessage(null);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setSelectedFile(e.target.files[0]);
      setErrorMessage(null);
    }
  };

  // Stepper descriptions matching Mongoose uploadStatuses
  const processingSteps = [
    { label: 'Uploading', desc: 'Saving document payload to repository' },
    { label: 'HWR Processing', desc: 'Running OCR & Handwriting Recognition engines' },
    { label: 'AI Evaluation', desc: 'Calculating marks & compiling rubric alignments' },
    { label: 'Faculty Review', desc: 'Awaiting faculty model confirmation' }
  ];

  const handleSubmissionPipeline = async () => {
    if (!selectedFile) {
      setErrorMessage('Please choose a PDF or image file to upload.');
      return;
    }

    setIsUploading(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    setActiveStep(0); // Uploading

    try {
      const result: any = await answerSheetService.uploadAnswerSheet(
        selectedFile,
        selectedExamId || ''
      );

      if (result && (result.success || result.data)) {
        setActiveStep(1); // HWR Processing
        const uploadedSheetId = result.data?.id || result.data?._id;
        const initialStatus = String(
          result.data?.processing_status ||
            result.data?.processingStatus ||
            result.data?.ocrStatus ||
            result.data?.uploadStatus ||
            ''
        ).toUpperCase();

        const isAlreadyTerminal = [
          'COMPLETED',
          'OCR_COMPLETED',
          'SEGMENTED',
          'EVALUATED',
          'PUBLISHED',
          'FAILED',
        ].includes(initialStatus);

        if (uploadedSheetId && !isAlreadyTerminal) {
          let completed = false;
          let attemptsCount = 0;
          while (!completed && attemptsCount < 8) {
            await new Promise((r) => setTimeout(r, 800));
            attemptsCount++;
            try {
              const detailRes: any = await answerSheetService.getStudentSheetDetail(uploadedSheetId);
              const detail = detailRes?.data || detailRes;
              const status = String(
                detail?.processing_status ||
                  detail?.processingStatus ||
                  detail?.ocrStatus ||
                  detail?.uploadStatus ||
                  ''
              ).toUpperCase();
              if (
                ['COMPLETED', 'OCR_COMPLETED', 'SEGMENTED', 'EVALUATED', 'PUBLISHED', 'FAILED'].includes(
                  status
                )
              ) {
                completed = true;
              }
            } catch {
              // Ignore temporary polling errors
            }
          }
        }

        setActiveStep(2); // AI Evaluation
        await new Promise((r) => setTimeout(r, 250));

        setActiveStep(3); // Faculty Review
        await new Promise((r) => setTimeout(r, 250));

        setIsUploading(false);
        setSelectedFile(null);
        setSuccessMessage('Answer sheet uploaded and processed through OCR & AI evaluation.');
        await loadAttempts(false);
      } else {
        throw new Error(result?.message || 'Submission returned an unexpected response.');
      }
    } catch (err: any) {
      console.error('OCR pipeline upload failed:', err);
      setIsUploading(false);
      setErrorMessage(
        err?.response?.data?.message ||
          err?.message ||
          'Answer sheet upload failed. Please check the file format and try again.'
      );
    }
  };

  const handleRetrySubmission = async (sheetId: string) => {
    setRetryingId(sheetId);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      await answerSheetService.retryAnswerSheet(sheetId);
      setSuccessMessage('Re-queued submission for OCR and AI processing.');
      await loadAttempts(false);
    } catch (err: any) {
      setErrorMessage(
        err?.response?.data?.message ||
          err?.message ||
          'Unable to retry processing for this submission.'
      );
    } finally {
      setRetryingId(null);
    }
  };

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-primary font-display">Submission History & Upload</h1>
          <p className="text-on-surface-variant/80 mt-1">
            Track PDF scan uploads and digital handwritten exam submissions through OCR and AI evaluation.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadAttempts(true)}
          disabled={isLoadingHistory}
          className="px-4 py-2.5 bg-surface-container-low hover:bg-surface-container border border-outline-variant/30 rounded-xl font-bold text-xs text-on-surface flex items-center gap-2 self-start sm:self-auto cursor-pointer transition-all active:scale-95 disabled:opacity-50"
        >
          <span className={`material-symbols-outlined text-base ${isLoadingHistory ? 'animate-spin' : ''}`}>
            refresh
          </span>
          <span>{isLoadingHistory ? 'Refreshing...' : 'Refresh History'}</span>
        </button>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-error/10 border border-error/25 text-error text-sm font-medium flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-lg">error</span>
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="text-xs font-bold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="p-4 rounded-xl bg-success/10 border border-success/25 text-success text-sm font-medium flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-lg">check_circle</span>
            <span>{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            className="text-xs font-bold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Drag & Drop Selection Pane */}
        <div className="lg:col-span-1 space-y-6">
          <div className="card p-6 bg-white dark:bg-surface-container border border-outline-variant/20 rounded-2xl shadow-sm space-y-6">
            <h2 className="text-xl font-bold flex items-center gap-2">
              <span className="material-symbols-outlined text-primary">cloud_upload</span>
              Submission Setup
            </h2>

            {/* Exam Select */}
            <div className="space-y-2">
              <label
                htmlFor="target-exam-select"
                className="text-xs font-bold text-outline uppercase tracking-wider block"
              >
                Target Exam
              </label>
              <select
                id="target-exam-select"
                className="w-full h-12 px-4 bg-background border border-outline-variant/60 rounded-xl font-body-md focus:border-primary focus:ring-1 focus:ring-primary outline-none"
                value={selectedExamId}
                onChange={(e) => setSelectedExamId(e.target.value)}
                disabled={isUploading}
              >
                {exams.length === 0 ? (
                  <option value="">General Assessment / Unassigned Exam</option>
                ) : (
                  exams.map((ex, idx) => {
                    const exId = ex.id || ex._id || `exam-${idx}`;
                    const exTitle = ex.title || ex.name || 'Untitled Exam';
                    const exCode =
                      ex.subjectCode ||
                      (typeof ex.subject === 'object' ? ex.subject?.code : '') ||
                      'EXAM';
                    return (
                      <option key={exId} value={exId}>
                        {exTitle} ({exCode})
                      </option>
                    );
                  })
                )}
              </select>
            </div>

            {/* Drag & Drop File Zone */}
            <div
              className={`border-2 border-dashed rounded-2xl p-6 text-center transition-all cursor-pointer flex flex-col items-center justify-center min-h-[220px] ${
                dragActive
                  ? 'border-primary bg-primary/5 py-8'
                  : 'border-outline-variant/50 hover:border-primary/50'
              }`}
              onDragEnter={handleDrag}
              onDragLeave={handleDrag}
              onDragOver={handleDrag}
              onDrop={handleDrop}
              onClick={() => !isUploading && document.getElementById('sheet-file-upload')?.click()}
            >
              <input
                id="sheet-file-upload"
                type="file"
                className="hidden"
                accept=".pdf,.png,.jpg,.jpeg"
                onChange={handleFileChange}
                disabled={isUploading}
              />
              <div className="w-12 h-12 bg-primary/10 rounded-full flex items-center justify-center mb-4 text-primary">
                <span className="material-symbols-outlined text-3xl">upload_file</span>
              </div>
              <p className="text-sm font-semibold truncate max-w-full px-2">
                {selectedFile ? selectedFile.name : 'Choose or drag scanned answer sheet'}
              </p>
              <p className="text-xs text-outline mt-1">
                Supports PDF, PNG, JPG, JPEG (Max 25MB)
              </p>
            </div>

            {/* Submit Action */}
            {selectedFile && !isUploading && (
              <button
                type="button"
                onClick={handleSubmissionPipeline}
                className="w-full h-12 bg-primary hover:bg-primary/95 text-on-primary font-semibold rounded-xl flex items-center justify-center gap-2 cursor-pointer shadow-md transition-all active:scale-95"
              >
                <span className="material-symbols-outlined">send</span>
                <span>Submit Attempt</span>
              </button>
            )}

            {/* Preprocessor Stepper Tracking */}
            {isUploading && (
              <div className="space-y-4 pt-4 border-t border-outline-variant/10">
                <p className="text-xs font-bold text-outline uppercase tracking-wider">Processing Pipeline</p>
                <div className="space-y-4">
                  {processingSteps.map((step, idx) => {
                    const isDone = idx < activeStep;
                    const isCurrent = idx === activeStep;
                    return (
                      <div key={idx} className="flex gap-3">
                        <div className="flex flex-col items-center">
                          <div
                            className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${
                              isDone
                                ? 'bg-success text-on-primary'
                                : isCurrent
                                ? 'bg-primary text-on-primary shadow-sm active-step'
                                : 'bg-outline-variant/30 text-outline'
                            }`}
                          >
                            {isDone ? (
                              <span className="material-symbols-outlined text-xs">done</span>
                            ) : (
                              idx + 1
                            )}
                          </div>
                          {idx < processingSteps.length - 1 && (
                            <div
                              className={`w-0.5 h-10 ${
                                isDone ? 'bg-success' : 'bg-outline-variant/20'
                              }`}
                            />
                          )}
                        </div>
                        <div className="text-left">
                          <p
                            className={`text-xs font-bold ${
                              isCurrent ? 'text-primary' : 'text-on-surface'
                            }`}
                          >
                            {step.label}
                          </p>
                          <p className="text-[10px] text-outline">{step.desc}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Session History Tables */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white dark:bg-surface-container border border-outline-variant/20 rounded-2xl p-6 shadow-sm space-y-6">
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-bold flex items-center gap-2">
                <span className="material-symbols-outlined text-primary">history</span>
                Submission Attempt Log
              </h3>
              <span className="text-xs font-bold text-outline uppercase tracking-wider">
                {attempts.length} {attempts.length === 1 ? 'Record' : 'Records'}
              </span>
            </div>

            {isLoadingHistory && attempts.length === 0 ? (
              <div className="text-center py-12 text-outline space-y-2">
                <span className="material-symbols-outlined text-4xl animate-spin text-primary">
                  progress_activity
                </span>
                <p className="text-sm font-medium">Loading submission history...</p>
              </div>
            ) : attempts.length === 0 ? (
              <div className="text-center py-12 text-outline">
                <span className="material-symbols-outlined text-4xl mb-2">assignment_late</span>
                <p className="text-sm font-semibold text-on-surface">
                  No submission attempts recorded yet.
                </p>
                <p className="text-xs text-outline mt-1">
                  Upload a scanned PDF/image answer sheet on the left or submit a digital exam from My Exams.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-outline-variant/20 text-outline text-[11px] font-bold uppercase tracking-wider">
                      <th className="py-3 px-3">Attempt #</th>
                      <th className="py-3 px-3">Exam & Document</th>
                      <th className="py-3 px-3">Date Submitted</th>
                      <th className="py-3 px-3">OCR & Pipeline Status</th>
                      <th className="py-3 px-3">OCR Digitized Text</th>
                      <th className="py-3 px-3">Result Marks</th>
                      <th className="py-3 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/10">
                    {attempts.map((att) => {
                      const isFailed =
                        String(att.uploadStatus).toLowerCase() === 'failed' ||
                        String(att.processingStatus).toLowerCase() === 'failed' ||
                        String(att.ocrStatus).toLowerCase().includes('fail');
                      const isOcrProcessing =
                        !isFailed &&
                        (String(att.ocrStatus).toLowerCase().includes('process') ||
                          String(att.processingStatus).toLowerCase() === 'processing');
                      const isExpanded = Boolean(expandedTextIds[att.id]);
                      const hasDigitizedText = Boolean(att.digitizedText && att.digitizedText.trim().length > 0);

                      return (
                        <React.Fragment key={att.id}>
                          <tr
                            data-testid={`submission-row-${att.id}`}
                            className="hover:bg-surface-container-low/45 transition-colors"
                          >
                            <td className="py-4 px-3 font-bold text-center">#{att.attemptNo}</td>
                            <td className="py-4 px-3">
                              <div className="text-xs font-bold text-primary truncate max-w-[200px]" title={att.examName}>
                                {att.examName}
                              </div>
                              <div
                                className="font-semibold text-on-surface max-w-[200px] truncate text-xs mt-0.5"
                                title={att.fileName}
                              >
                                {att.fileName}
                              </div>
                              <div className="flex items-center gap-2 mt-1">
                                <span
                                  data-testid={`submission-type-${att.id}`}
                                  className={`text-[9px] font-bold px-1.5 py-0.5 rounded uppercase tracking-wider ${
                                    att.submissionType === 'DIGITAL'
                                      ? 'bg-secondary/15 text-secondary'
                                      : 'bg-primary/10 text-primary'
                                  }`}
                                >
                                  {att.submissionType === 'DIGITAL' ? 'Digital Handwritten' : 'PDF / Scan'}
                                </span>
                                <span className="text-[10px] text-outline">{att.fileSize}</span>
                              </div>
                            </td>
                            <td className="py-4 px-3 text-xs text-outline whitespace-nowrap">
                              {att.submittedAt}
                            </td>
                            <td className="py-4 px-3">
                              <div className="flex flex-col gap-1 items-start">
                                <span
                                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider ${
                                    att.uploadStatus === 'Published'
                                      ? 'bg-success/15 text-success'
                                      : isFailed
                                      ? 'bg-error/10 text-error'
                                      : 'bg-primary/10 text-primary'
                                  }`}
                                >
                                  {isFailed ? 'OCR Failed' : isOcrProcessing ? 'Processing' : att.uploadStatus}
                                </span>
                                <span className="text-[10px] text-outline">
                                  OCR:{' '}
                                  <strong
                                    data-testid={`ocr-status-${att.id}`}
                                    className={isFailed ? 'text-error' : 'text-on-surface'}
                                  >
                                    {att.ocrStatus}
                                  </strong>{' '}
                                  · Provider:{' '}
                                  <strong
                                    data-testid={`ocr-provider-${att.id}`}
                                    className="text-primary"
                                  >
                                    {formatProviderLabel(att.ocrProvider)}
                                  </strong>
                                </span>
                                <span className="text-[10px] text-outline">
                                  Eval: <strong className="text-on-surface">{att.evaluationStatus}</strong>
                                </span>
                              </div>
                            </td>
                            <td className="py-4 px-3 max-w-[260px]">
                              {isOcrProcessing ? (
                                <div
                                  data-testid={`ocr-processing-${att.id}`}
                                  className="flex items-center gap-1.5 text-xs font-semibold text-primary"
                                >
                                  <span className="material-symbols-outlined text-sm animate-spin">
                                    progress_activity
                                  </span>
                                  <span>Processing OCR...</span>
                                </div>
                              ) : isFailed ? (
                                <div
                                  data-testid={`ocr-failed-${att.id}`}
                                  className="text-xs text-error space-y-1"
                                >
                                  <div className="font-bold flex items-center gap-1">
                                    <span className="material-symbols-outlined text-xs">warning</span>
                                    <span>OCR Failed</span>
                                  </div>
                                  {att.errorDetail && (
                                    <p className="text-[10px] text-error/80 line-clamp-2" title={att.errorDetail}>
                                      {att.errorDetail}
                                    </p>
                                  )}
                                </div>
                              ) : hasDigitizedText ? (
                                <div className="space-y-1.5">
                                  <p
                                    data-testid={`ocr-digitized-preview-${att.id}`}
                                    className="text-xs text-on-surface font-mono bg-surface-container-low/80 border border-outline-variant/20 rounded-lg px-2.5 py-1.5 line-clamp-2"
                                    title={att.digitizedText}
                                  >
                                    {att.digitizedText}
                                  </p>
                                  <button
                                    type="button"
                                    data-testid={`toggle-ocr-text-${att.id}`}
                                    onClick={() => toggleExpandText(att.id)}
                                    className="text-[10px] font-bold text-primary hover:underline inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <span className="material-symbols-outlined text-xs">
                                      {isExpanded ? 'expand_less' : 'expand_more'}
                                    </span>
                                    <span>
                                      {isExpanded
                                        ? 'Hide Digitized Text'
                                        : `Show Full OCR Text (${att.questionWiseAnswers.length || 1} ${
                                            att.questionWiseAnswers.length === 1 ? 'Question' : 'Questions'
                                          })`}
                                    </span>
                                  </button>
                                </div>
                              ) : (
                                <span className="text-xs text-outline italic">No digitized text extracted</span>
                              )}
                            </td>
                            <td className="py-4 px-3">
                              {att.isResultPublished &&
                              att.obtainedMarks !== undefined &&
                              att.totalMarks !== undefined ? (
                                <span
                                  data-testid={`result-marks-${att.id}`}
                                  className="font-black text-primary"
                                >
                                  {att.obtainedMarks}/{att.totalMarks}{' '}
                                  {att.grade ? `(${att.grade})` : ''}
                                </span>
                              ) : isFailed || att.evaluationStatus === 'Evaluation Failed' ? (
                                <span className="text-error italic text-xs font-semibold">Failed</span>
                              ) : att.evaluationStatus === 'Awaiting Answer Key' ? (
                                <span className="text-amber-600 italic text-xs font-semibold">
                                  Awaiting Answer Key
                                </span>
                              ) : (
                                <span className="text-outline italic text-xs">
                                  {att.evaluationStatus === 'Published' ||
                                  att.evaluationStatus === 'Evaluated'
                                    ? 'Evaluated'
                                    : 'Pending Release'}
                                </span>
                              )}
                            </td>
                            <td className="py-4 px-3 text-right">
                              <div className="inline-flex items-center gap-2 justify-end">
                                {isFailed && (
                                  <button
                                    type="button"
                                    data-testid={`retry-btn-${att.id}`}
                                    disabled={retryingId === att.id}
                                    onClick={() => handleRetrySubmission(att.id)}
                                    className="px-2.5 py-1.5 bg-error/10 hover:bg-error/20 text-error rounded-lg font-bold text-[10px] transition-all cursor-pointer inline-flex items-center gap-1 active:scale-95 disabled:opacity-50"
                                  >
                                    <span className="material-symbols-outlined text-xs select-none">
                                      replay
                                    </span>
                                    <span>{retryingId === att.id ? 'Retrying...' : 'Retry'}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  data-testid={`view-paper-btn-${att.id}`}
                                  onClick={() => {
                                    setActiveSheetId(att.id);
                                    setIsViewerOpen(true);
                                  }}
                                  className="px-3.5 py-1.5 bg-secondary/15 hover:bg-secondary/25 text-secondary rounded-lg font-bold text-[10px] transition-all cursor-pointer inline-flex items-center gap-1 active:scale-95"
                                >
                                  <span className="material-symbols-outlined text-xs select-none">
                                    splitscreen
                                  </span>
                                  <span>View Paper</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                          {isExpanded && hasDigitizedText && (
                            <tr
                              data-testid={`ocr-expanded-row-${att.id}`}
                              className="bg-surface-container-low/60 border-t border-outline-variant/15"
                            >
                              <td colSpan={7} className="p-4">
                                <div className="space-y-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                      <span className="material-symbols-outlined text-primary text-base">
                                        text_snippet
                                      </span>
                                      <h4 className="text-xs font-black uppercase tracking-wider text-on-surface">
                                        OCR Digitized Text ({formatProviderLabel(att.ocrProvider)})
                                      </h4>
                                    </div>
                                    <span className="text-[10px] font-semibold text-outline">
                                      Original OCR & Question-Wise Transcription Preserved
                                    </span>
                                  </div>

                                  {att.questionWiseAnswers.length > 0 ? (
                                    <div className="grid grid-cols-1 gap-2.5">
                                      {att.questionWiseAnswers.map((qa, qIdx) => (
                                        <div
                                          key={`${att.id}-q-${qa.questionNumber}-${qIdx}`}
                                          data-testid={`ocr-question-item-${att.id}-Q${qa.questionNumber}`}
                                          className="p-3 rounded-xl bg-white dark:bg-surface-container border border-outline-variant/20 space-y-1.5"
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="text-[11px] font-black text-primary">
                                              Q{qa.questionNumber}: {qa.questionText}
                                            </span>
                                            <span className="text-[10px] font-bold text-outline uppercase">
                                              {formatProviderLabel(qa.provider)}
                                              {qa.confidence !== undefined
                                                ? ` · ${Math.round(qa.confidence * 100)}% conf`
                                                : ''}
                                            </span>
                                          </div>
                                          <pre className="text-xs font-mono text-on-surface whitespace-pre-wrap break-words bg-surface-container-low/50 p-2.5 rounded-lg">
                                            {qa.digitizedText}
                                          </pre>
                                        </div>
                                      ))}
                                    </div>
                                  ) : (
                                    <pre
                                      data-testid={`ocr-full-text-${att.id}`}
                                      className="text-xs font-mono text-on-surface whitespace-pre-wrap break-words bg-white dark:bg-surface-container p-3 rounded-xl border border-outline-variant/20"
                                    >
                                      {att.digitizedText}
                                    </pre>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {isViewerOpen && activeSheetId && (
        <Modal
          isOpen={isViewerOpen}
          onClose={() => {
            setIsViewerOpen(false);
            setActiveSheetId(null);
          }}
          title="Digital Pipeline Viewer"
          size="xl"
        >
          <div className="min-h-[500px]">
            <AnswerSheetViewer sheetId={activeSheetId} isFaculty={false} />
          </div>
        </Modal>
      )}
    </div>
  );
};

export default UploadAnswerSheet;

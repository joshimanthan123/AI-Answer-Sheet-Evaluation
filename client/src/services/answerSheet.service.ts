import apiClient from '../api/axios';
import { mockAnswerSheets } from '../mocks/db';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_ID_REGEX = /^[0-9a-f]{24}$/i;

const isRealSheetId = (id: string) => {
  console.log('[Digital Viewer] sheetId:', id);
  console.log('[Digital Viewer] Is UUID:', UUID_REGEX.test(id));
  console.log('[Digital Viewer] Is MongoDB ObjectId:', OBJECT_ID_REGEX.test(id));
  return UUID_REGEX.test(id) || OBJECT_ID_REGEX.test(id);
};

const getAuthHeaders = () => {
  const userJson = localStorage.getItem('gradeai_user');
  if (userJson) {
    try {
      const user = JSON.parse(userJson);
      return {
        'X-User-Id': user.id || user._id || 'stud-1',
        'X-User-Role': user.role || 'student',
      };
    } catch (e) {
      console.error(e);
    }
  }
  return {
    'X-User-Id': 'stud-1',
    'X-User-Role': 'student',
  };
};

const normalizeUrl = (url: any): string => {
  if (typeof url !== 'string') return '';
  let clean = url.replace(/\\/g, '/').trim();
  if (!clean) return '';
  // Convert legacy absolute filesystem paths like /app/applet/uploads/foo.jpg or C:/.../uploads/foo.jpg to /uploads/foo.jpg
  const uploadsIdx = clean.toLowerCase().lastIndexOf('/uploads/');
  if (uploadsIdx !== -1 && !clean.startsWith('http://') && !clean.startsWith('https://')) {
    clean = clean.slice(uploadsIdx);
  } else if (clean.startsWith('./')) {
    clean = clean.substring(2);
  }
  return clean;
};

const isRenderableMediaBlob = (value: unknown): value is Blob => {
  if (!(value instanceof Blob) || value.size <= 0) return false;
  const mime = (value.type || '').toLowerCase();
  if (mime.includes('application/json') || mime.includes('text/html') || mime.includes('text/plain')) {
    return false;
  }
  return mime === '' || mime.startsWith('image/') || mime === 'application/pdf' || mime === 'application/octet-stream';
};

const normalizeSheetData = (sheet: any) => {
  if (!sheet) return sheet;

  // Helper to safely extract text from any answer item
  const extractText = (ans: any): string => {
    const candidates = [
      ans?.text,
      ans?.answer_text,
      ans?.recognizedText,
      ans?.extracted_text,
      ans?.extractedText,
      ans?.studentAnswer,
      ans?.studentAnswerText,
      ans?.answer,
      ans?.answerText,
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && c.trim().length > 0) {
        return c.trim();
      }
    }
    return '';
  };

  let digital_answers = sheet.digital_answers;

  // 1. If digital_answers exists as non-empty array, normalize its items
  if (Array.isArray(digital_answers) && digital_answers.length > 0) {
    digital_answers = digital_answers.map((ans: any, idx: number) => {
      let strokes: any[] = ans.strokes || [];
      if ((!strokes || strokes.length === 0) && ans.handwrittenData) {
        try {
          const parsed = typeof ans.handwrittenData === 'string' ? JSON.parse(ans.handwrittenData) : ans.handwrittenData;
          if (parsed && Array.isArray(parsed.strokes)) {
            strokes = parsed.strokes;
          }
        } catch (e) {}
      }
      const textVal = (ans.verified_text || ans.verifiedText || extractText(ans)).trim();
      const origOcr = (ans.original_ocr_text || ans.originalOcrText || extractText(ans)).trim();
      const suggOcr = (ans.suggested_corrected_text || ans.suggestedCorrectedText || textVal).trim();
      return {
        ...ans,
        question_number: String(ans.question_number || ans.questionNumber || ans.normalized_question_number || idx + 1),
        text: textVal,
        answer_text: textVal,
        recognizedText: textVal,
        original_ocr_text: origOcr,
        suggested_corrected_text: suggOcr,
        verified_text: ans.verified_text || ans.verifiedText || '',
        word_confidence: ans.word_confidence || ans.wordConfidence || [],
        bounding_boxes: ans.bounding_boxes || ans.boundingBoxes || [],
        source_image_reference: ans.source_image_reference || ans.sourceImageReference || '',
        generated_ocr_image_reference: ans.generated_ocr_image_reference || ans.generatedOcrImageReference || '',
        review_status: ans.review_status || ans.ocrReviewStatus || 'PENDING_REVIEW',
        hwrStatus: ans.hwrStatus || (textVal ? 'Completed' : (strokes.length > 0 ? 'Pending' : 'Completed')),
        provider: ans.provider || 'textract',
        strokes
      };
    });
  } else {
    digital_answers = null;
  }

  // 2. If digital_answers is empty/null but sheet.answers exists and is non-empty, convert sheet.answers
  if (!digital_answers && Array.isArray(sheet.answers) && sheet.answers.length > 0) {
    digital_answers = sheet.answers.map((ans: any, idx: number) => {
      let strokes: any[] = [];
      if (ans.handwrittenData) {
        try {
          const parsed = typeof ans.handwrittenData === 'string' ? JSON.parse(ans.handwrittenData) : ans.handwrittenData;
          if (parsed && Array.isArray(parsed.strokes)) {
            strokes = parsed.strokes;
          } else if (Array.isArray(parsed)) {
            strokes = parsed;
          }
        } catch (e) {}
      }

      const qObj = typeof ans.questionId === 'object' ? ans.questionId : null;
      const baseTxt = extractText(ans);
      const textVal = (ans.verifiedText || ans.verified_text || baseTxt).trim();
      const origOcr = (ans.originalOcrText || ans.original_ocr_text || baseTxt).trim();
      const suggOcr = (ans.suggestedCorrectedText || ans.suggested_corrected_text || textVal).trim();

      return {
        question_id: qObj?._id || ans.questionId,
        question_number: String(ans.question_number || qObj?.questionNumber || ans.normalized_question_number || idx + 1),
        question_text: qObj?.questionText || ans.questionText || '',
        max_marks: qObj?.maximumMarks || ans.maximumMarks || 10,
        text: textVal,
        answer_text: textVal,
        recognizedText: textVal,
        original_ocr_text: origOcr,
        suggested_corrected_text: suggOcr,
        verified_text: ans.verifiedText || ans.verified_text || '',
        word_confidence: ans.wordConfidence || ans.word_confidence || [],
        bounding_boxes: ans.boundingBoxes || ans.bounding_boxes || [],
        source_image_reference: ans.sourceImageReference || ans.source_image_reference || '',
        generated_ocr_image_reference: ans.generatedOcrImageReference || ans.generated_ocr_image_reference || '',
        review_status: ans.ocrReviewStatus || ans.review_status || 'PENDING_REVIEW',
        hwrStatus: ans.hwrStatus || (textVal ? 'Completed' : (strokes.length > 0 ? 'Pending' : 'Completed')),
        provider: ans.provider || 'textract',
        handwrittenData: ans.handwrittenData,
        strokes,
        page_number: ans.page_number || ans.pageNumber || 1,
        confidence: ans.confidence !== undefined ? ans.confidence : 1.0
      };
    });
  }

  const hasAnyText = (items: any[]) => items && items.some((item: any) => extractText(item).length > 0);

  // 3. Fallback: If digital_answers is empty OR has no text across all items, build from sheet.extractedText or sheet.extracted_text
  if (!digital_answers || digital_answers.length === 0 || !hasAnyText(digital_answers)) {
    const rawText = sheet.extractedText ?? sheet.extracted_text ?? '';
    if (rawText.trim().length > 0) {
      const parts = rawText.split(/\n\n+/).filter((p: string) => p.trim().length > 0);
      const parsedAnswers = parts.map((part: string, idx: number) => {
        const match = part.match(/^(?:Q|Page\s*)(\d+)[:.]\s*(.*)/is);
        const qNum = match ? match[1] : String(idx + 1);
        const qText = match ? match[2] : part;
        return {
          question_number: qNum,
          text: qText.trim(),
          answer_text: qText.trim(),
          recognizedText: qText.trim(),
          page_number: idx + 1,
          confidence: 1.0,
          strokes: []
        };
      });
      if (digital_answers && digital_answers.length > 0) {
        digital_answers = digital_answers.map((da: any, idx: number) => {
          const match = parsedAnswers.find((pa: any) => String(pa.question_number) === String(da.question_number)) || parsedAnswers[idx];
          const textVal = da.text || (match ? match.text : '');
          return {
            ...da,
            text: textVal,
            answer_text: textVal,
            recognizedText: textVal,
          };
        });
      } else {
        digital_answers = parsedAnswers;
      }
    }
  }

  // 4. Fallback: If still empty or lacking text, build from page-level extracted text or line array
  if ((!digital_answers || digital_answers.length === 0 || !hasAnyText(digital_answers)) && sheet.pages && Array.isArray(sheet.pages)) {
    const pageAnswers: any[] = [];
    sheet.pages.forEach((p: any, idx: number) => {
      let pageText = p.extracted_text ?? p.extractedText ?? p.text ?? p.recognizedText ?? '';
      if (!pageText && Array.isArray(p.lines) && p.lines.length > 0) {
        pageText = p.lines.map((l: any) => (typeof l === 'string' ? l : l.text || '')).join('\n');
      }
      if (pageText.trim().length > 0) {
        pageAnswers.push({
          question_number: String(idx + 1),
          text: pageText.trim(),
          answer_text: pageText.trim(),
          recognizedText: pageText.trim(),
          page_number: p.page_number || p.pageNumber || idx + 1,
          confidence: p.average_confidence || p.confidence || 0.90,
          strokes: []
        });
      }
    });
    if (pageAnswers.length > 0) {
      if (digital_answers && digital_answers.length > 0) {
        digital_answers = digital_answers.map((da: any, idx: number) => {
          const match = pageAnswers[idx] || pageAnswers[0];
          const textVal = da.text || (match ? match.text : '');
          return {
            ...da,
            text: textVal,
            answer_text: textVal,
            recognizedText: textVal,
          };
        });
      } else {
        digital_answers = pageAnswers;
      }
    }
  }

  // Map pages
  let pages = sheet.pages;
  if (pages && Array.isArray(pages) && pages.length > 0) {
    pages = pages.map((p: any) => ({
      page_number: p.pageNumber || p.page_number,
      original_file_reference: normalizeUrl(p.originalFileReference || p.original_file_reference || p.sourceImageReference || p.source_image_reference),
      processed_file_reference: normalizeUrl(p.processedFileReference || p.processed_file_reference || p.generatedOcrImageReference || p.generated_ocr_image_reference),
      width: p.width,
      height: p.height,
      processing_status: p.processingStatus || p.processing_status,
      extracted_text: p.verifiedText || p.verified_text || p.extractedText || p.extracted_text || '',
      original_ocr_text: p.originalOcrText || p.original_ocr_text || p.extractedText || p.extracted_text || '',
      suggested_corrected_text: p.suggestedCorrectedText || p.suggested_corrected_text || '',
      verified_text: p.verifiedText || p.verified_text || '',
      word_confidence: p.wordConfidence || p.word_confidence || [],
      bounding_boxes: p.boundingBoxes || p.bounding_boxes || [],
      confidence: p.confidence ?? p.average_confidence ?? 0.9,
      provider: p.provider || 'textract',
      text_layer_type: p.textLayerType || p.text_layer_type || 'SCANNED_HANDWRITTEN',
      review_status: p.ocrReviewStatus || p.review_status || 'PENDING_REVIEW',
    }));
  } else {
    pages = [];
  }

  const uploadedUrl = normalizeUrl(
    sheet.uploadedFileUrl ||
    sheet.fileUrl ||
    sheet.uploadedFileRef ||
    sheet.documentReference ||
    sheet.originalImageReference ||
    sheet.original_file_reference
  );
  const rawProcStatus = sheet.processingStatus || sheet.processing_status || sheet.ocrStatus || sheet.uploadStatus || 'completed';
  if (pages.length === 0 && uploadedUrl) {
    pages = [
      {
        page_number: 1,
        original_file_reference: uploadedUrl,
        processed_file_reference: uploadedUrl,
        width: 800,
        height: 1000,
        processing_status: String(rawProcStatus).toUpperCase(),
      }
    ];
  }

  const fastapiSheetId = sheet.fastapiSheetId || sheet.fastapi_sheet_id || (UUID_REGEX.test(sheet.id || sheet._id) ? (sheet.id || sheet._id) : undefined);

  const obtainedMarks = sheet.obtainedMarks !== undefined 
    ? sheet.obtainedMarks 
    : (sheet.evaluation?.obtainedMarks !== undefined 
        ? sheet.evaluation.obtainedMarks 
        : (sheet.evaluationSummary && (sheet.evaluationSummary.evaluatedQuestions > 0 || sheet.evaluationSummary.totalMaximumMarks > 0)
            ? sheet.evaluationSummary.totalAwardedMarks 
            : undefined));

  const totalMarks = sheet.totalMarks !== undefined 
    ? sheet.totalMarks 
    : (sheet.evaluation?.totalMarks !== undefined 
        ? sheet.evaluation.totalMarks 
        : (sheet.evaluationSummary && (sheet.evaluationSummary.evaluatedQuestions > 0 || sheet.evaluationSummary.totalMaximumMarks > 0)
            ? sheet.evaluationSummary.totalMaximumMarks 
            : undefined));

  const grade = sheet.grade || sheet.evaluation?.grade || (sheet.evaluationSummary?.percentage !== undefined ? (sheet.evaluationSummary.percentage >= 40 ? 'Pass' : 'Fail') : undefined);
  const resolvedError = sheet.errorMessage || sheet.error_message || sheet.error_details || null;

  return {
    ...sheet,
    id: sheet._id || sheet.id,
    fastapiSheetId,
    exam_id: sheet.exam?._id || sheet.exam || sheet.examId,
    original_filename: sheet.uploadedFileName || sheet.original_filename || 'digital_canvas_submission',
    uploadedFileUrl: uploadedUrl || sheet.uploadedFileUrl,
    uploaded_at: sheet.submittedAt || sheet.createdAt || sheet.uploaded_at,
    processing_status: rawProcStatus,
    current_step: sheet.current_step || sheet.evaluationCurrentStep || null,
    errorMessage: resolvedError,
    error_message: resolvedError,
    submissionType: sheet.submissionType || (pages.length > 0 ? 'UPLOAD' : 'DIGITAL'),
    page_count: pages.length,
    pages,
    digital_answers: digital_answers || [],
    obtainedMarks,
    totalMarks,
    grade
  };
};

export const answerSheetService = {
  uploadAnswerSheet: async (
    file: File,
    examId?: string,
    onProgress?: (percent: number) => void
  ) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');

    // Primary: Upload to Express backend (/student/answer-sheet/upload) so MongoDB AnswerSheet record
    // is created and processed through the unified OCR + AI Evaluation pipeline.
    try {
      const expressFormData = new FormData();
      expressFormData.append('answerSheetFile', file);
      if (examId) {
        expressFormData.append('examId', examId);
      }

      const expressRes: any = await apiClient.post('/student/answer-sheet/upload', expressFormData, {
        headers: {
          ...headers,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'Content-Type': 'multipart/form-data',
        },
        timeout: 120000,
        onUploadProgress: (progressEvent) => {
          if (onProgress && progressEvent.total) {
            const percentCompleted = Math.round((progressEvent.loaded * 100) / progressEvent.total);
            onProgress(percentCompleted);
          }
        },
      });
      const sheetObj = expressRes?.data || expressRes;
      if (sheetObj && (sheetObj._id || sheetObj.id)) {
        return {
          success: true,
          data: normalizeSheetData(sheetObj),
        };
      }
    } catch (expressErr) {
      console.warn('[uploadAnswerSheet] Express /student/answer-sheet/upload failed, falling back to /v1/student/answer-sheets:', expressErr);
    }

    // Fallback: Direct FastAPI microservice endpoint
    const formData = new FormData();
    formData.append('file', file);
    formData.append('exam_id', examId || '');

    const response: any = await apiClient.post('/v1/student/answer-sheets', formData, {
      headers: {
        ...headers,
        'Content-Type': 'multipart/form-data',
      },
      timeout: 120000,
      onUploadProgress: (progressEvent) => {
        if (onProgress && progressEvent.total) {
          const percentCompleted = Math.round((progressEvent.loaded * 100) / progressEvent.total);
          onProgress(percentCompleted);
        }
      },
    });
    return response;
  },

  listStudentSheets: async () => {
    const headers = getAuthHeaders();
    let fastapiSheets: any[] = [];
    let expressSheets: any[] = [];

    try {
      const res: any = await apiClient.get('/v1/student/answer-sheets', { headers });
      const rawFast = res?.data?.data || res?.data || (Array.isArray(res) ? res : []);
      if (Array.isArray(rawFast)) {
        fastapiSheets = rawFast;
      }
    } catch (e) {
      console.warn('FastAPI listStudentSheets call bypassed/failed:', e);
    }

    try {
      const resExpress: any = await apiClient.get('/answer-sheets', { headers });
      const expData = resExpress?.data?.data || resExpress?.data || (Array.isArray(resExpress) ? resExpress : []);
      if (Array.isArray(expData)) {
        expressSheets = expData;
      }
    } catch (e) {
      console.warn('Express listStudentSheets call bypassed/failed:', e);
    }

    const combinedMap = new Map<string, any>();

    expressSheets.forEach((s: any) => {
      const norm = normalizeSheetData(s);
      if (norm && norm.id) combinedMap.set(String(norm.id), norm);
    });

    fastapiSheets.forEach((s: any) => {
      const norm = normalizeSheetData(s);
      if (norm && norm.id && !combinedMap.has(String(norm.id))) {
        combinedMap.set(String(norm.id), norm);
      }
    });

    return {
      success: true,
      data: Array.from(combinedMap.values()),
    };
  },

  getStudentSheetDetail: async (id: string) => {
    if (!isRealSheetId(id)) {
      const mockSheet = mockAnswerSheets.find(s => s.id === id) || mockAnswerSheets[0];
      return {
        success: true,
        data: {
          ...mockSheet,
          id: id,
          exam_id: mockSheet.examId,
          original_filename: mockSheet.fileName,
          processing_status: 'OCR_COMPLETED',
          uploaded_at: mockSheet.date + 'T10:00:00Z',
          page_count: 1,
          pages: [
            {
              page_number: 1,
              original_file_reference: 'source.png',
              processed_file_reference: 'processed.png',
              width: 800,
              height: 1000,
              processing_status: 'PROCESSED'
            }
          ],
          digital_answers: []
        }
      };
    }
    const headers = getAuthHeaders();
    const isUuid = UUID_REGEX.test(id);
    const primaryEndpoint = isUuid ? `/v1/student/answer-sheets/${id}` : `/v1/answer-sheets/${id}`;
    
    try {
      const res: any = await apiClient.get(primaryEndpoint, { headers });
      const rawData = res?.data || res;
      if (rawData) {
        const normalized = normalizeSheetData(rawData);
        return { success: true, data: normalized };
      }
    } catch (err) {
      console.warn(`[getStudentSheetDetail] Primary endpoint ${primaryEndpoint} failed for ${id}, attempting fallback endpoint.`);
    }

    // Fallback to Express MongoDB route if primary endpoint failed
    if (isUuid) {
      try {
        const fallbackRes: any = await apiClient.get(`/v1/answer-sheets/${id}`, { headers });
        const rawData = fallbackRes?.data || fallbackRes;
        if (rawData) {
          const normalized = normalizeSheetData(rawData);
          return { success: true, data: normalized };
        }
      } catch (fallbackErr) {
        console.error(`[getStudentSheetDetail] Fallback endpoint /v1/answer-sheets/${id} failed:`, fallbackErr);
      }
    }
    
    throw new Error('Answer sheet metadata could not be fetched.');
  },

  getStudentSheetDigitalAnswers: async (id: string) => {
    if (!isRealSheetId(id)) {
      return {
        success: true,
        data: []
      };
    }
    const headers = getAuthHeaders();
    try {
      return await apiClient.get(`/v1/student/answer-sheets/${id}/digital`, { headers });
    } catch (err) {
      console.warn(`[getStudentSheetDigitalAnswers] /digital endpoint failed for ${id}, fetching full sheet details as fallback.`);
      try {
        const detailRes: any = await answerSheetService.getStudentSheetDetail(id);
        const data = detailRes?.data || detailRes;
        return {
          success: true,
          data: data?.digital_answers || data?.answers || []
        };
      } catch (fallbackErr) {
        console.error('[getStudentSheetDigitalAnswers] Fallback failed:', fallbackErr);
        return { success: true, data: [] };
      }
    }
  },

  listFacultySheets: async () => {
    const headers = getAuthHeaders();
    return apiClient.get('/v1/faculty/answer-sheets', { headers });
  },

  getExamAnswerSheets: async (examId: string) => {
    const headers = getAuthHeaders();
    return apiClient.get(`/v1/exams/${examId}/answer-sheets`, { headers });
  },

  uploadFacultySheets: async (
    examId: string,
    files: File[],
    studentIdentifier?: string,
    onProgress?: (percent: number) => void
  ) => {
    const formData = new FormData();
    files.forEach((file) => {
      formData.append('files', file); // Use 'files' field name as defined in multer array
    });
    formData.append('examId', examId);
    if (studentIdentifier) {
      formData.append('studentIdentifier', studentIdentifier);
    }

    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    
    return apiClient.post('/v1/answer-sheets', formData, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
        'Content-Type': 'multipart/form-data',
      },
      timeout: 180000, // 3 minutes timeout
      onUploadProgress: (progressEvent) => {
        if (onProgress && progressEvent.total) {
          const percentCompleted = Math.round((progressEvent.loaded * 100) / progressEvent.total);
          onProgress(percentCompleted);
        }
      }
    });
  },

  retryAnswerSheet: async (id: string) => {
    const headers = getAuthHeaders();
    return apiClient.post(`/v1/answer-sheets/${id}/retry`, {}, { headers });
  },

  deleteAnswerSheet: async (id: string) => {
    const headers = getAuthHeaders();
    return apiClient.delete(`/v1/answer-sheets/${id}`, { headers });
  },

  getFacultySheetDetail: async (id: string) => {
    if (!isRealSheetId(id)) {
      const mockSheet = mockAnswerSheets.find(s => s.id === id) || mockAnswerSheets[0];
      return {
        success: true,
        data: {
          ...mockSheet,
          id: id,
          exam_id: mockSheet.examId,
          original_filename: mockSheet.fileName,
          processing_status: 'OCR_COMPLETED',
          uploaded_at: mockSheet.date + 'T10:00:00Z',
          page_count: 1,
          pages: [
            {
              page_number: 1,
              original_file_reference: 'source.png',
              processed_file_reference: 'processed.png',
              width: 800,
              height: 1000,
              processing_status: 'PROCESSED'
            }
          ],
          digital_answers: []
        }
      };
    }
    const headers = getAuthHeaders();
    const isUuid = UUID_REGEX.test(id);
    const primaryEndpoint = isUuid ? `/v1/faculty/answer-sheets/${id}` : `/v1/answer-sheets/${id}`;
    
    try {
      const res: any = await apiClient.get(primaryEndpoint, { headers });
      const rawData = res?.data || res;
      if (rawData) {
        const normalized = normalizeSheetData(rawData);
        return { success: true, data: normalized };
      }
    } catch (err) {
      console.warn(`[getFacultySheetDetail] Primary endpoint ${primaryEndpoint} failed for ${id}, attempting fallback endpoint.`);
    }

    // Fallback to Express MongoDB route if primary endpoint failed
    if (isUuid) {
      try {
        const fallbackRes: any = await apiClient.get(`/v1/answer-sheets/${id}`, { headers });
        const rawData = fallbackRes?.data || fallbackRes;
        if (rawData) {
          const normalized = normalizeSheetData(rawData);
          return { success: true, data: normalized };
        }
      } catch (fallbackErr) {
        console.error(`[getFacultySheetDetail] Fallback endpoint /v1/answer-sheets/${id} failed:`, fallbackErr);
      }
    }

    throw new Error('Answer sheet metadata could not be fetched.');
  },

  getFacultySheetDigitalAnswers: async (id: string) => {
    if (!isRealSheetId(id)) {
      return {
        success: true,
        data: []
      };
    }
    const headers = getAuthHeaders();
    try {
      return await apiClient.get(`/v1/faculty/answer-sheets/${id}/digital`, { headers });
    } catch (err) {
      console.warn(`[getFacultySheetDigitalAnswers] /digital endpoint failed for ${id}, fetching full sheet details as fallback.`);
      try {
        const detailRes: any = await answerSheetService.getFacultySheetDetail(id);
        const data = detailRes?.data || detailRes;
        return {
          success: true,
          data: data?.digital_answers || data?.answers || []
        };
      } catch (fallbackErr) {
        console.error('[getFacultySheetDigitalAnswers] Fallback failed:', fallbackErr);
        return { success: true, data: [] };
      }
    }
  },

  getPageImageObjectURL: async (id: string, pageNumber: number, isFaculty = false, type: 'original' | 'processed' = 'original'): Promise<string> => {
    const buildSvgFallback = (titleText: string, subtitleText: string, bodyLines: string[] = []): string => {
      const esc = (s: string) =>
        String(s || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      const linesSvg = bodyLines
        .slice(0, 14)
        .map(
          (ln, i) =>
            `<text x="72" y="${260 + i * 42}" font-family="monospace" font-size="16" fill="#1e293b">${esc(
              ln.slice(0, 72)
            )}</text>`
        )
        .join('');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000" viewBox="0 0 800 1000"><rect width="800" height="1000" fill="#f8fafc"/><rect x="40" y="40" width="720" height="920" rx="16" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/><text x="72" y="110" font-family="sans-serif" font-weight="bold" font-size="22" fill="#1e40af">${esc(
        titleText
      )}</text><text x="72" y="145" font-family="sans-serif" font-size="14" fill="#64748b">${esc(
        subtitleText
      )}</text><line x1="72" y1="175" x2="728" y2="175" stroke="#e2e8f0" stroke-width="1.5"/>${linesSvg}</svg>`;
      return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
    };

    if (!isRealSheetId(id)) {
      return buildSvgFallback('Local Attempt Fallback Page Scan', `Sheet ID: ${id} · Page ${pageNumber}`);
    }

    const headers = getAuthHeaders();
    const prefix = isFaculty ? 'faculty' : 'student';
    const isUuid = UUID_REGEX.test(id);

    // 1. If UUID, attempt FastAPI page endpoint first
    if (isUuid) {
      try {
        const response = await apiClient.get(`/v1/${prefix}/answer-sheets/${id}/pages/${pageNumber}?type=${type}`, {
          headers,
          responseType: 'blob',
        });
        if (isRenderableMediaBlob(response)) {
          return URL.createObjectURL(response);
        }
      } catch {
        // Fall through to Express page endpoint
      }
    }

    // 2. Attempt Express page endpoint (/v1/answer-sheets/:id/pages/:pageNumber)
    try {
      const expressPageBlob = await apiClient.get(`/v1/answer-sheets/${id}/pages/${pageNumber}?type=${type}`, {
        headers,
        responseType: 'blob',
      });
      if (isRenderableMediaBlob(expressPageBlob)) {
        return URL.createObjectURL(expressPageBlob);
      }
    } catch {
      // Fall through to static uploaded file fallback
    }

    // 3. Static uploaded file fallback from sheet metadata
    let sheetData: any = null;
    try {
      const detailRes: any = isFaculty
        ? await answerSheetService.getFacultySheetDetail(id)
        : await answerSheetService.getStudentSheetDetail(id);
      sheetData = detailRes?.data || detailRes;

      const pageObj = sheetData?.pages?.[pageNumber - 1] || sheetData?.pages?.[0];
      const refUrl =
        (type === 'processed'
          ? pageObj?.processed_file_reference || pageObj?.processedFileReference
          : pageObj?.original_file_reference || pageObj?.originalFileReference) ||
        pageObj?.original_file_reference ||
        pageObj?.originalFileReference ||
        sheetData?.uploadedFileUrl ||
        sheetData?.documentReference ||
        sheetData?.originalImageReference ||
        sheetData?.uploadedFileRef ||
        sheetData?.original_file_reference;

      if (refUrl && refUrl !== 'source') {
        const cleanRef = normalizeUrl(refUrl);
        if (cleanRef.startsWith('http://') || cleanRef.startsWith('https://') || cleanRef.startsWith('data:')) {
          return cleanRef;
        }

        const relativePath = cleanRef.replace(/^[/\\]+/, '');
        const requestPath = relativePath.startsWith('uploads/') ? `/${relativePath}` : `/uploads/${relativePath}`;

        const staticBlobRes = await apiClient.get(requestPath, {
          headers,
          responseType: 'blob',
        });
        if (isRenderableMediaBlob(staticBlobRes)) {
          return URL.createObjectURL(staticBlobRes);
        }
      }
    } catch {
      // Fall through to check whether a digitized preview applies or throw
    }

    // Only synthesize a text-preview SVG for digital submissions that actually have digitized text (never for failed uploads)
    const pageText =
      sheetData?.pages?.[pageNumber - 1]?.extracted_text ||
      sheetData?.pages?.[pageNumber - 1]?.rawText ||
      sheetData?.extractedText ||
      sheetData?.digitizedText ||
      (Array.isArray(sheetData?.digital_answers)
        ? sheetData.digital_answers
            .map((a: any) => `Q${a.question_number || 1}: ${a.text || a.recognizedText || ''}`)
            .filter((ln: string) => ln.replace(/^Q\d+:\s*/, '').trim().length > 0)
            .join('\n')
        : '');

    const textLines = String(pageText || '')
      .split(/\r?\n/)
      .filter((l: string) => l.trim().length > 0);

    if (textLines.length > 0 && sheetData?.submissionType === 'DIGITAL') {
      return buildSvgFallback(
        `${sheetData?.original_filename || sheetData?.uploadedFileName || 'Answer Sheet'} — Page ${pageNumber}`,
        `Digitized Document Preview (Sheet ID: ${id})`,
        textLines
      );
    }

    throw new Error(`Scanned source image for page ${pageNumber} could not be loaded.`);
  },

  getPageMedia: async (
    id: string,
    pageNumber: number,
    isFaculty: boolean = false,
    type: 'original' | 'processed' = 'original'
  ): Promise<{ url: string; mimeType: string }> => {
    const headers = getAuthHeaders();
    const prefix = isFaculty ? 'faculty' : 'student';
    const isUuid = UUID_REGEX.test(id);

    if (isUuid) {
      try {
        const response: any = await apiClient.get(`/v1/${prefix}/answer-sheets/${id}/pages/${pageNumber}?type=${type}`, {
          headers,
          responseType: 'blob',
        });
        if (isRenderableMediaBlob(response)) {
          return { url: URL.createObjectURL(response), mimeType: response.type || 'image/png' };
        }
      } catch {
        // Fall through
      }
    }

    try {
      const expressPageBlob: any = await apiClient.get(`/v1/answer-sheets/${id}/pages/${pageNumber}?type=${type}`, {
        headers,
        responseType: 'blob',
      });
      if (isRenderableMediaBlob(expressPageBlob)) {
        return { url: URL.createObjectURL(expressPageBlob), mimeType: expressPageBlob.type || 'image/png' };
      }
    } catch {
      // Fall through
    }

    const fallbackUrl = await answerSheetService.getPageImageObjectURL(id, pageNumber, isFaculty, type);
    const inferredMime =
      fallbackUrl.startsWith('data:image/') || fallbackUrl.startsWith('data:image/svg')
        ? 'image/png'
        : fallbackUrl.toLowerCase().includes('.pdf')
          ? 'application/pdf'
          : 'image/png';
    return { url: fallbackUrl, mimeType: inferredMime };
  },

  reviewAnswer: async (answerId: string, reviewData: { action: 'approve' | 'modify' | 're_evaluate'; finalMarks?: number; comment?: string; questionId?: string }) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.patch(`/v1/evaluation/${answerId}/review`, reviewData, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },

  getEvaluationSummary: async (answerSheetId: string) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.get(`/v1/evaluation/answersheet/${answerSheetId}/summary`, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },

  finalizeAnswerSheet: async (answerSheetId: string) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.post(`/v1/evaluation/answersheet/${answerSheetId}/finalize`, {}, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },

  getReviewDashboardData: async (examId: string) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.get(`/v1/evaluations/exam/${examId}/review-dashboard`, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },

  getEvaluationDetail: async (evaluationId: string) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.get(`/v1/evaluations/${evaluationId}/detail`, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },

  updateReviewStatus: async (evaluationId: string, reviewStatus: string, comment?: string) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.patch(`/v1/evaluations/${evaluationId}/review-status`, { reviewStatus, comment }, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },

  acceptAiMarks: async (evaluationOrSheetId: string, questionIdOrNumber: string) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.post(`/v1/evaluations/${evaluationOrSheetId}/questions/${questionIdOrNumber}/accept-ai`, {}, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },

  overrideQuestionMarks: async (
    evaluationOrSheetId: string,
    questionIdOrNumber: string,
    payload: { facultyMarks: number; overrideReason: string; comment?: string }
  ) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.patch(`/v1/evaluations/${evaluationOrSheetId}/questions/${questionIdOrNumber}/review`, payload, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },

  finalizeSingleQuestion: async (evaluationOrSheetId: string, questionIdOrNumber: string) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.post(`/v1/evaluations/${evaluationOrSheetId}/questions/${questionIdOrNumber}/finalize`, {}, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },

  finalizeStudentEvaluation: async (evaluationOrSheetId: string) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.post(`/v1/evaluations/${evaluationOrSheetId}/finalize-student`, {}, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },

  saveOcrCorrection: async (
    sheetId: string,
    payload: {
      questionId?: string;
      questionNumber?: string | number;
      pageNumber?: number;
      correctedText: string;
      reEvaluate?: boolean;
    }
  ) => {
    const headers = getAuthHeaders();
    const token = localStorage.getItem('gradeai_token');
    return apiClient.patch(`/v1/answer-sheets/${sheetId}/ocr-correction`, payload, {
      headers: {
        ...headers,
        'Authorization': token ? `Bearer ${token}` : '',
      }
    });
  },
};


export default answerSheetService;

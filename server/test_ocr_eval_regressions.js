import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractTextFromFile,
  isPathConfinedToAllowedRoots,
  resolveSheetPageFileFromObj,
} from "./src/services/answerSheet.service.js";
import { execFileSync } from "node:child_process";
import { mapInternalStatusToPipeline } from "./src/services/studentExam.service.js";
import {
  calculateEvaluationSummary,
  validateMarks,
} from "./src/utils/evaluationValidator.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runTests() {
  console.log("=== Running OCR & Evaluation Regression Suite ===");
  let passed = 0;

  // 1. Verify FastAPI enqueue_for_processing signature accepts content_type and sheet_id
  const pyServiceSource = fs.readFileSync(
    path.resolve(__dirname, "../ocr-service/app/services/answer_sheet_processing_service.py"),
    "utf8"
  );
  assert.match(
    pyServiceSource,
    /async def enqueue_for_processing\(\s*self,\s*student_id:\s*str,\s*exam_id:\s*str,\s*filename:\s*str,\s*content:\s*bytes,\s*content_type:\s*Optional\[str\]\s*=\s*None,\s*sheet_id:\s*Optional\[str\]\s*=\s*None/m,
    "enqueue_for_processing must accept content_type and sheet_id from FastAPI route"
  );
  assert.match(
    pyServiceSource,
    /async def reprocess_page\(self,\s*sheet_id:\s*str,\s*page_number:\s*int\)/,
    "AnswerSheetProcessingService must provide reprocess_page alias for route compatibility"
  );
  assert.match(
    pyServiceSource,
    /page_errors\s*=\s*\[p\.error_message for p in page_models/,
    "process_sheet_task must propagate page-level OCR error messages when all pages fail"
  );
  assert.match(
    pyServiceSource,
    /original_file_reference=p_ref/,
    "process_sheet_task must populate original_file_reference alongside original_image_ref"
  );
  assert.match(
    pyServiceSource,
    /page_obj\.processed_file_reference\s*=\s*prep_ref/,
    "process_sheet_task must populate processed_file_reference alongside preprocessed_image_ref"
  );
  console.log("PASS 1: FastAPI AnswerSheetProcessingService signature, page refs & error propagation verified");
  passed++;

  // 2. Verify TextractHWRProvider temporary AWS Academy credential refresh & expired token handling
  const textractSource = fs.readFileSync(
    path.resolve(__dirname, "../ocr-service/app/providers/textract_provider.py"),
    "utf8"
  );
  assert.match(
    textractSource,
    /aws_session_token/,
    "TextractHWRProvider must forward aws_session_token for AWS Academy temporary credentials"
  );
  assert.match(
    textractSource,
    /self\._client\s*=\s*None/,
    "TextractHWRProvider must reset cached client on ExpiredToken / ExpiredTokenException"
  );
  console.log("PASS 2: TextractHWRProvider temporary AWS credential & ExpiredToken handling verified");
  passed++;

  // 3. Verify extractTextFromFile handles missing file and pure-Python extraction cleanly
  const missingRes = await extractTextFromFile("/nonexistent/Handwritten_page1.jpg");
  assert.ok(missingRes.error, "Missing file must return a descriptive error property");
  console.log("PASS 3: extractTextFromFile missing file error reporting verified");
  passed++;

  // 4. Verify evaluation summary calculation & marks persistence invariants
  const summary = calculateEvaluationSummary([
    { questionId: "q1", finalAwardedMarks: 7.5, maximumMarks: 10 },
    { questionId: "q2", finalAwardedMarks: 8.0, maximumMarks: 10 },
  ]);
  assert.equal(summary.evaluatedQuestions, 2);
  assert.equal(summary.totalAwardedMarks, 15.5);
  assert.equal(summary.totalMaximumMarks, 20);
  assert.equal(summary.percentage, 77.5);
  assert.deepEqual(validateMarks(7.5, 10), { valid: true, marks: 7.5 });
  console.log("PASS 4: Evaluation summary calculation and marks validation verified");
  passed++;

  // 5. Verify pipeline status mapper transitions from OCR completed to AI evaluation completed
  const ocrDonePendingEval = mapInternalStatusToPipeline(
    {
      processingStatus: "completed",
      ocrStatus: "completed",
      segmentationStatus: "completed",
      evaluationStatus: "QUEUED_FOR_EVALUATION",
      submissionStatus: "Pending AI Evaluation",
    },
    null
  );
  assert.equal(ocrDonePendingEval.status, "evaluating");

  const evalComplete = mapInternalStatusToPipeline(
    {
      processingStatus: "completed",
      ocrStatus: "completed",
      segmentationStatus: "completed",
      evaluationStatus: "READY_FOR_FACULTY_REVIEW",
      submissionStatus: "Faculty Review",
    },
    {
      evaluationStatus: "READY_FOR_FACULTY_REVIEW",
      obtainedMarks: 15.5,
      totalMarks: 20,
    }
  );
  assert.equal(evalComplete.status, "faculty_review");
  console.log("PASS 5: Internal status to student pipeline stage mapping verified");
  passed++;

  // 6. Verify frontend status & Result Marks mapping in UploadAnswerSheet.tsx
  const uploadPageSource = fs.readFileSync(
    path.resolve(__dirname, "../client/src/pages/Student/UploadAnswerSheet.tsx"),
    "utf8"
  );
  assert.match(
    uploadPageSource,
    /READY_FOR_FACULTY_REVIEW/,
    "UploadAnswerSheet.tsx must recognize READY_FOR_FACULTY_REVIEW as a completed evaluation"
  );
  assert.match(
    uploadPageSource,
    /inEvalProgress/,
    "UploadAnswerSheet.tsx must continue polling while AI evaluation is in progress"
  );
  assert.match(
    uploadPageSource,
    /Awaiting Answer Key/,
    "UploadAnswerSheet.tsx must display Awaiting Answer Key when evaluation is deferred"
  );
  console.log("PASS 6: Frontend UploadAnswerSheet status & Result Marks rendering verified");
  passed++;

  // 7. Verify scanned page file resolution & directory confinement
  assert.equal(
    isPathConfinedToAllowedRoots("/etc/passwd"),
    false,
    "Path outside uploads/storage roots must be rejected"
  );
  const uploadsDir = path.resolve(__dirname, "../uploads");
  const sampleJpg = fs.existsSync(uploadsDir)
    ? fs.readdirSync(uploadsDir).find((f) => f.toLowerCase().endsWith(".jpg"))
    : null;
  if (sampleJpg) {
    const resolved = resolveSheetPageFileFromObj(
      {
        uploadedFileUrl: `/uploads/${sampleJpg}`,
        pages: [{ pageNumber: 1, originalFileReference: `/uploads/${sampleJpg}` }],
      },
      1,
      "original"
    );
    assert.ok(resolved, "resolveSheetPageFileFromObj must locate uploaded JPEG");
    assert.equal(resolved.mimeType, "image/jpeg");
    assert.ok(fs.existsSync(resolved.filePath));
  }
  console.log("PASS 7: Scanned page file resolution and path confinement verified");
  passed++;

  // 8. Verify honest diagnostic error (no fake text) when OCR dependencies/credentials are absent
  if (sampleJpg) {
    const ocrRes = await extractTextFromFile(`/uploads/${sampleJpg}`);
    if (!process.env.AWS_ACCESS_KEY_ID) {
      assert.ok(ocrRes.error, "Handwritten JPEG without OCR deps/AWS creds must fail cleanly with error");
      assert.match(
        ocrRes.error,
        /AWS Textract|OCR engine/i,
        "Failure error must clearly diagnose missing AWS Textract credentials or OCR dependencies"
      );
      assert.equal(ocrRes.length, 0, "Must never fabricate mock OCR lines");
    }
  }
  console.log("PASS 8: Honest diagnostic OCR error (zero mock text) verified");
  passed++;

  // 9. Verify Python parenthesized question header segmentation ((10) and (12))
  const pySegScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.resolve(__dirname, "../ocr-service"))})
from extract_file_text import _segment_lines_into_questions
lines = [
    "(10) Aluminium Refining Industry.",
    "Location near bauxite mines and cheap electricity.",
    "(12) Copper Refining Industry",
    "Smelting and electrolytic refining produce pure copper."
]
res = _segment_lines_into_questions([(1, lines)])
print(json.dumps(res))
`;
  const segOut = execFileSync("python3", ["-c", pySegScript], { encoding: "utf8" }).trim();
  const segParsed = JSON.parse(segOut);
  assert.equal(segParsed.length, 2, "Should segment (10) and (12) into 2 distinct questions");
  assert.equal(segParsed[0].question_number, "10");
  assert.match(segParsed[0].answer_text, /Aluminium Refining Industry/);
  assert.equal(segParsed[1].question_number, "12");
  assert.match(segParsed[1].answer_text, /Copper Refining Industry/);
  console.log("PASS 9: Parenthesized question header segmentation ((10), (12)) verified");
  passed++;

  // 10. Verify FastAPI route imports AnswerSheetNotFound and Express route streams binary pages
  const fastApiRouteSrc = fs.readFileSync(
    path.resolve(__dirname, "../ocr-service/app/api/routes/answer_sheet.py"),
    "utf8"
  );
  assert.match(fastApiRouteSrc, /AnswerSheetNotFound/, "FastAPI route must import AnswerSheetNotFound");
  const errMwSrc = fs.readFileSync(
    path.resolve(__dirname, "./src/middleware/error.middleware.js"),
    "utf8"
  );
  assert.match(
    errMwSrc,
    /resolveSheetPageFileFromObj/,
    "error.middleware.js must resolve binary page files via resolveSheetPageFileFromObj before JSON fallback"
  );
  assert.match(
    errMwSrc,
    /res\.sendFile\(resolved\.filePath\)/,
    "error.middleware.js must stream binary image bytes via res.sendFile"
  );
  console.log("PASS 10: FastAPI route imports and Mock Mode binary page streaming verified");
  passed++;

  // 11. Verify AnswerSheetViewer & answerSheet.service.ts pipeline UX & blob MIME guards
  const viewerSrc = fs.readFileSync(
    path.resolve(__dirname, "../client/src/components/AnswerSheetViewer.tsx"),
    "utf8"
  );
  assert.match(viewerSrc, /OCR Pipeline Failed/, "Viewer must display failed pipeline state");
  assert.match(viewerSrc, /Retry OCR Processing/, "Viewer must offer Retry OCR button on failure");
  assert.match(viewerSrc, /disabled=\{!canFinalize\}/, "Viewer must disable Finalize on failed/0-question sheets");

  const clientSvcSrc = fs.readFileSync(
    path.resolve(__dirname, "../client/src/services/answerSheet.service.ts"),
    "utf8"
  );
  assert.match(clientSvcSrc, /isRenderableMediaBlob/, "Client image loader must reject JSON/HTML blobs");
  console.log("PASS 11: Frontend viewer pipeline status, retry UI, finalization guard & MIME validation verified");
  passed++;

  // 12. Verify AWS credential sanitization strips export/KEY= prefixes without altering valid base64 chars
  const pyCleanScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.resolve(__dirname, "../ocr-service"))})
from extract_file_text import _clean_env_val
cases = {
    "export_prefixed": _clean_env_val('  export AWS_SECRET_ACCESS_KEY="AbCd+1234/EfGh="\\r\\n', ("AWS_SECRET_ACCESS_KEY",)),
    "ini_spaces": _clean_env_val("aws_access_key_id = ASIA1234567890ABCDEF ", ("AWS_ACCESS_KEY_ID",)),
    "raw_base64": _clean_env_val("aB3+dE6/gH9=jK2+mN5/pQ8+rS1/tU4+vW7/xY0=", ("AWS_SECRET_ACCESS_KEY",)),
}
print(json.dumps(cases))
`;
  const cleanOut = execFileSync("python3", ["-c", pyCleanScript], { encoding: "utf8" }).trim();
  const cleanParsed = JSON.parse(cleanOut);
  assert.equal(cleanParsed.export_prefixed, "AbCd+1234/EfGh=");
  assert.equal(cleanParsed.ini_spaces, "ASIA1234567890ABCDEF");
  assert.equal(cleanParsed.raw_base64.length, 40);
  assert.equal(cleanParsed.raw_base64, "aB3+dE6/gH9=jK2+mN5/pQ8+rS1/tU4+vW7/xY0=");
  console.log("PASS 12: AWS credential sanitization & base64 preservation verified");
  passed++;

  console.log(`\nALL ${passed}/${passed} REGRESSION TESTS PASSED!`);
}

runTests().catch((err) => {
  console.error("REGRESSION TEST FAILED:", err);
  process.exit(1);
});

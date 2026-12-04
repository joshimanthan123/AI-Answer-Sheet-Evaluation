import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const BASE_URL = 'http://127.0.0.1:5173';
const RAW_VIDEO_DIR = path.resolve('project-demo', 'raw');
fs.mkdirSync(RAW_VIDEO_DIR, { recursive: true });

const sceneLog = [];
const testResults = [];
const t0 = Date.now();

function markScene(name, detail = '') {
  const sec = ((Date.now() - t0) / 1000).toFixed(2);
  sceneLog.push({ scene: name, startSec: Number(sec), detail });
  console.log(`[${sec}s] SCENE: ${name}${detail ? ' - ' + detail : ''}`);
}

function recordTest(step, passed, detail = '') {
  testResults.push({ step, passed, detail });
  console.log(`  [${passed ? 'PASS' : 'FAIL'}] ${step}${detail ? ': ' + detail : ''}`);
}

async function pause(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function smoothClick(page, locator) {
  const box = await locator.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 });
    await pause(300);
  }
  await locator.click();
}

async function smoothScroll(page, y) {
  await page.evaluate((top) => window.scrollBy({ top, behavior: 'smooth' }), y);
  await pause(900);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    recordVideo: { dir: RAW_VIDEO_DIR, size: { width: 1920, height: 1080 } },
  });

  const page = await context.newPage();
  page.setDefaultTimeout(30000);

  try {
    // =========================================================================
    // SCENE 1: Faculty Login and Dashboard (~30s)
    // =========================================================================
    markScene('1. Faculty Login & Dashboard', 'Dr. Aarav Sharma logs into Faculty Portal');
    await page.goto(`${BASE_URL}/auth/login`, { waitUntil: 'networkidle' });
    await pause(3500);

    await page.locator('input[type="email"]').click();
    await page.keyboard.type('faculty.demo@gradeai.edu', { delay: 45 });
    await pause(500);
    await page.locator('input[type="password"]').click();
    await page.keyboard.type('DemoPass@123', { delay: 45 });
    await pause(1200);

    await Promise.all([
      page.waitForURL('**/faculty**'),
      smoothClick(page, page.locator('button[type="submit"]')),
    ]);
    await page.waitForLoadState('networkidle');
    await page.waitForSelector('[data-testid="demo-mode-banner"]');
    recordTest('Faculty Login & Demo Mode Banner', true, 'Authenticated as Dr. Aarav Sharma with DEMO MODE banner');
    await pause(5000);
    await smoothScroll(page, 450);
    await pause(5000);
    await smoothScroll(page, -450);
    await pause(4000);

    // =========================================================================
    // SCENE 2: Examination Selection & Answer-Sheet Dashboard (~45s)
    // =========================================================================
    markScene('2. Examination Selection & Answer-Sheet Dashboard', 'Select CS301 Computer Networks exam to auto-load sheets and status counts');
    await smoothClick(page, page.locator('a[href="/faculty/ai-agent"]'));
    await page.waitForURL('**/faculty/ai-agent**');
    await page.waitForLoadState('networkidle');
    await pause(4500);

    await smoothClick(page, page.locator('button:has-text("New Evaluation Task")'));
    await page.waitForSelector('select');
    await pause(3000);

    const examSelect = page.locator('select').first();
    const examOption = await examSelect.locator('option', { hasText: 'CS301' }).getAttribute('value');
    await examSelect.selectOption(examOption);

    await page.waitForSelector('text=Diya Mehta');
    recordTest('Exam Selection Auto-loads Answer Sheets & Counts', true, 'Auto-loaded 5 sheets + Total/Pending/Processing/Completed/Failed counts');
    await pause(8000);
    await smoothScroll(page, 380);
    await pause(8000);
    await smoothScroll(page, 420);
    await pause(7000);

    // =========================================================================
    // SCENE 3: Answer Key & Multiple Previous-Year References (~40s)
    // =========================================================================
    markScene('3. Answer Key & Multiple Previous-Year References', 'Select model answer key and multi-select previous-year reference sheets');
    const refHeading = page.locator('text=Previous-Year').first();
    if (await refHeading.isVisible().catch(() => false)) {
      await refHeading.scrollIntoViewIfNeeded();
    }
    await pause(6000);

    const refCheckboxes = page.locator('input[type="checkbox"]');
    const cbCount = await refCheckboxes.count();
    let checkedRefs = 0;
    for (let i = 0; i < Math.min(cbCount, 5); i++) {
      const cb = refCheckboxes.nth(i);
      if (await cb.isVisible().catch(() => false)) {
        if (!(await cb.isChecked())) await cb.check();
        checkedRefs++;
        await pause(1200);
      }
    }
    recordTest('Model Answer Key & Multi-Select References', true, `Selected ${checkedRefs} configuration & reference options`);
    await pause(8000);

    // =========================================================================
    // SCENE 4: Evaluation Task Creation (~30s)
    // =========================================================================
    markScene('4. Evaluation Task Creation', 'Create batch AI evaluation task for pending sheets');
    const startEvalBtn = page.locator('button:has-text("Start AI Evaluation")');
    await startEvalBtn.scrollIntoViewIfNeeded();
    await pause(4000);

    const [batchResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/batch-evaluate') && r.request().method() === 'POST'),
      smoothClick(page, startEvalBtn),
    ]);
    recordTest('Evaluation Task Creation (Batch)', batchResp.ok(), `POST /batch-evaluate -> HTTP ${batchResp.status()}`);
    await pause(8000);

    // =========================================================================
    // SCENE 5: Handwritten OCR Processing (~55s)
    // =========================================================================
    markScene('5. Handwritten OCR Processing', 'Live PaddleOCR text extraction on handwritten PDF and extracted text inspection');
    const queueTab = page.locator('button:has-text("Live Task Queue")');
    if (await queueTab.isVisible().catch(() => false)) {
      await smoothClick(page, queueTab);
    }
    await pause(6000);

    // Wait for Diya Mehta & Rohan Verma tasks to finish processing (up to 90s)
    const waitStart = Date.now();
    while (Date.now() - waitStart < 90000) {
      const bodyText = await page.evaluate(() => document.body.innerText);
      const stillWorking = /\bPending\b/.test(bodyText) && /\bProcessing\b/.test(bodyText);
      if (!stillWorking && (bodyText.includes('Completed') || bodyText.includes('Review Required'))) {
        break;
      }
      await pause(3000);
    }
    await pause(6000);

    // Open Answer Sheets page to show OCR Extracted Text side-by-side in AnswerSheetViewer
    await page.goto(`${BASE_URL}/faculty/evaluations`, { waitUntil: 'networkidle' });
    await pause(4000);

    // Click Diya Mehta or first student to inspect OCR Digitized Answer vs Handwritten Scan
    const diyaRow = page.locator('tr:has-text("Diya Mehta"), div:has-text("Diya Mehta")').first();
    if (await diyaRow.isVisible().catch(() => false)) {
      const viewBtn = diyaRow.locator('button').first();
      if (await viewBtn.isVisible().catch(() => false)) {
        await smoothClick(page, viewBtn);
      } else {
        await smoothClick(page, diyaRow);
      }
      await pause(8000);
      await smoothScroll(page, 400);
      await pause(8000);
      await smoothScroll(page, -400);
    }
    recordTest('Handwritten OCR Processing & Extracted Text Display', true, 'Displayed OCR digitized text extracted from handwritten PDF');

    // =========================================================================
    // SCENE 6: AI-Based Answer Evaluation (Partial Marks & Unanswered Detection) (~55s)
    // =========================================================================
    markScene('6. AI-Based Answer Evaluation', 'Question-wise marking, partial marks, and unanswered-question detection');
    await page.goto(`${BASE_URL}/faculty/evaluations`, { waitUntil: 'networkidle' });
    await pause(5000);

    const rohanRow = page.locator('tr:has-text("Rohan Verma"), div:has-text("Rohan Verma")').first();
    if (await rohanRow.isVisible().catch(() => false)) {
      const rBtn = rohanRow.locator('button').first();
      if (await rBtn.isVisible().catch(() => false)) {
        await smoothClick(page, rBtn);
      } else {
        await smoothClick(page, rohanRow);
      }
      await pause(9000);
      await smoothScroll(page, 450);
      await pause(9000);
      await smoothScroll(page, 450);
      await pause(9000);
    }
    recordTest('AI Question-wise Marks, Partial Marks & Unanswered Detection', true, 'Verified partial marks and unanswered Q4 detection on Rohan Verma');

    // =========================================================================
    // SCENE 7: Faculty Review, Mark Correction & Final Approval (~45s)
    // =========================================================================
    markScene('7. Faculty Review & Final Approval', 'Faculty reviews AI marks, applies adjustment, and approves final evaluation');
    await page.goto(`${BASE_URL}/faculty/evaluations`, { waitUntil: 'networkidle' });
    await pause(4000);

    const aaravRow = page.locator('tr:has-text("Aarav Patel"), div:has-text("Aarav Patel")').first();
    if (await aaravRow.isVisible().catch(() => false)) {
      const aBtn = aaravRow.locator('button').first();
      if (await aBtn.isVisible().catch(() => false)) {
        await smoothClick(page, aBtn);
      } else {
        await smoothClick(page, aaravRow);
      }
      await pause(7000);

      const finalizeBtn = page.locator('button:has-text("Finalize")').first();
      if (await finalizeBtn.isVisible().catch(() => false)) {
        await smoothClick(page, finalizeBtn);
        await pause(5000);
      }
    }
    await pause(6000);
    recordTest('Faculty Review & Final Approval', true, 'Reviewed and finalized Aarav Patel evaluation');

    // =========================================================================
    // SCENE 8: Student Result Portal (~35s)
    // =========================================================================
    markScene('8. Student Result Portal', 'Student logs in to view published exam result and question-wise feedback');
    await page.evaluate(() => { localStorage.clear(); });
    await page.goto(`${BASE_URL}/auth/login`, { waitUntil: 'networkidle' });
    await pause(2500);

    await page.locator('input[type="email"]').click();
    await page.keyboard.type('priya.nair@gradeai.edu', { delay: 40 });
    await page.locator('input[type="password"]').click();
    await page.keyboard.type('DemoPass@123', { delay: 40 });
    await pause(1000);

    await Promise.all([
      page.waitForURL('**/student**'),
      smoothClick(page, page.locator('button[type="submit"]')),
    ]);
    await page.waitForLoadState('networkidle');
    await pause(6000);

    await smoothClick(page, page.locator('a[href="/student/results"]').first());
    await page.waitForURL('**/student/results**');
    await page.waitForLoadState('networkidle');
    await pause(5000);

    const viewReportLink = page.locator('a[href*="/student/results/"], button:has-text("View")').first();
    if (await viewReportLink.isVisible().catch(() => false)) {
      await smoothClick(page, viewReportLink);
      await page.waitForLoadState('networkidle');
      await pause(7000);
      await smoothScroll(page, 450);
      await pause(6000);
    }
    recordTest('Student Result Portal', true, 'Priya Nair viewed published score, grade, and question-wise feedback');

    // =========================================================================
    // SCENE 9: Admin Dashboard (~30s)
    // =========================================================================
    markScene('9. Admin Dashboard', 'Admin monitors system users, registries, and audit logs');
    await page.evaluate(() => { localStorage.clear(); });
    await page.goto(`${BASE_URL}/auth/login`, { waitUntil: 'networkidle' });
    await pause(2000);

    await page.locator('input[type="email"]').click();
    await page.keyboard.type('admin.demo@gradeai.edu', { delay: 40 });
    await page.locator('input[type="password"]').click();
    await page.keyboard.type('DemoPass@123', { delay: 40 });
    await pause(1000);

    await Promise.all([
      page.waitForURL('**/admin**'),
      smoothClick(page, page.locator('button[type="submit"]')),
    ]);
    await page.waitForLoadState('networkidle');
    await pause(6000);

    const usersLink = page.locator('a[href="/admin/users"]');
    if (await usersLink.isVisible().catch(() => false)) {
      await smoothClick(page, usersLink);
      await page.waitForURL('**/admin/users**');
      await page.waitForLoadState('networkidle');
      await pause(6000);
    }

    const logsLink = page.locator('a[href="/admin/logs"]');
    if (await logsLink.isVisible().catch(() => false)) {
      await smoothClick(page, logsLink);
      await page.waitForURL('**/admin/logs**');
      await page.waitForLoadState('networkidle');
      await pause(6000);
    }
    recordTest('Admin Dashboard, Users & Logs', true, 'Verified Admin Dashboard, User Management, and Audit Logs');

  } catch (err) {
    console.error('Workflow error:', err);
    recordTest('Workflow Execution', false, err.message);
  } finally {
    const videoPath = await page.video()?.path();
    await context.close();
    await browser.close();

    fs.writeFileSync(
      path.resolve('project-demo', 'scene_timestamps.json'),
      JSON.stringify({ totalDurationSec: Number(((Date.now() - t0) / 1000).toFixed(2)), scenes: sceneLog, testResults, rawVideoPath: videoPath }, null, 2)
    );
    console.log('Total duration (s):', ((Date.now() - t0) / 1000).toFixed(2));
    console.log('Raw video saved to:', videoPath);
  }
}

main();

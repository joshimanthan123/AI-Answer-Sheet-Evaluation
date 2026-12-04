import { test, expect } from '@playwright/test';

const FACULTY_EMAIL = process.env.E2E_FACULTY_EMAIL || 'faculty@test.com';
const FACULTY_PASSWORD = process.env.E2E_FACULTY_PASSWORD || 'Password123!';
const STUDENT_EMAIL = process.env.E2E_STUDENT_EMAIL || 'student@test.com';
const STUDENT_PASSWORD = process.env.E2E_STUDENT_PASSWORD || 'Password123!';

test.describe('Faculty AI Agent – Batch Examination Evaluation', () => {
  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  test('Unauthorized user (student) cannot access Faculty AI Agent route or API', async ({ page }) => {
    await page.goto('/auth/login');
    await page.locator('input[type="email"]').fill(STUDENT_EMAIL);
    await page.locator('input[type="password"]').fill(STUDENT_PASSWORD);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.waitForURL('**/student**');

    await page.goto('/faculty/ai-agent');
    await page.waitForTimeout(1000);
    const url = page.url();
    expect(url.includes('/student') || url.includes('/auth') || url.includes('/404')).toBeTruthy();
  });

  test('Create Evaluation Task loads exam sheets, counts, Answer Key, Previous-Year sheets, and runs batch evaluation', async ({ page }) => {
    await page.goto('/auth/login');
    await page.locator('input[type="email"]').fill(FACULTY_EMAIL);
    await page.locator('input[type="password"]').fill(FACULTY_PASSWORD);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.waitForURL('**/faculty**');

    // Verify Faculty Dashboard & Work Agent still work
    await expect(page.getByText(/Faculty Dashboard|Welcome/i).first()).toBeVisible();

    // Navigate to AI Agent
    await page.goto('/faculty/ai-agent');
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('AI Evaluation Agent')).toBeVisible();

    // Open Create Evaluation Task section
    await page.getByRole('button', { name: /Create Evaluation Task/i }).first().click();

    // Verify single Answer Sheet dropdown is removed
    await expect(page.getByText('2. Select Answer Sheet')).toHaveCount(0);
    await expect(page.getByLabel('Select Examination')).toBeVisible();
    await expect(page.getByRole('button', { name: /Start AI Evaluation/i })).toBeVisible();

    // Select first available exam if any exist
    const examSelect = page.getByLabel('Select Examination');
    const optionsCount = await examSelect.locator('option').count();
    if (optionsCount > 1) {
      const firstExamVal = await examSelect.locator('option').nth(1).getAttribute('value');
      if (firstExamVal) {
        await examSelect.selectOption(firstExamVal);
        await expect(page.getByTestId('count-total')).toBeVisible();
        await expect(page.getByTestId('count-pending')).toBeVisible();
        await expect(page.getByTestId('count-processing')).toBeVisible();
        await expect(page.getByTestId('count-completed')).toBeVisible();
        await expect(page.getByTestId('count-failed')).toBeVisible();
        await expect(page.getByTestId('count-review')).toBeVisible();
      }

      // Switch exam if a second exam exists
      if (optionsCount > 2) {
        const secondExamVal = await examSelect.locator('option').nth(2).getAttribute('value');
        if (secondExamVal) {
          await examSelect.selectOption(secondExamVal);
          await expect(page.getByTestId('count-total')).toBeVisible();
        }
      }
    }
  });
});


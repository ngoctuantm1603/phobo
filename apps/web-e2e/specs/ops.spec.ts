import { expect, test } from '@playwright/test';
import { TELEGRAM_CHAT_ID, TELEGRAM_TOKEN } from '../fixtures/constants.js';

test('notification secret masking, admin health and MFA audit event', async ({ page }) => {
  await test.step('save fake Telegram config and verify GET masks token', async () => {
    await page.goto('/notifications');
    await expect(page.getByRole('heading', { name: 'Thông báo Telegram' })).toBeVisible();
    await page.getByLabel(/Bot token/).fill(TELEGRAM_TOKEN);
    await page.getByLabel(/Chat ID/).fill(TELEGRAM_CHAT_ID);
    await page.getByRole('button', { name: 'Lưu cấu hình' }).click();
    await expect(page.getByText(/Đang cấu hình Chat ID \*\*\*6789/)).toBeVisible();
    const notificationResponse = await page.request.get('/api/v1/notifications/channels/telegram');
    expect(notificationResponse.ok()).toBeTruthy();
    expect(await notificationResponse.text()).not.toContain(TELEGRAM_TOKEN);
  });

  await test.step('admin health is visible', async () => {
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Admin operations' })).toBeVisible();
    await expect(page.getByText('Status', { exact: true })).toBeVisible();
    await expect(page.getByText('DB-INTENTIONAL-FAIL-QA01', { exact: true })).toBeVisible();
  });

  await test.step('audit contains the MFA enabled action', async () => {
    await page.goto('/audit');
    await page.getByPlaceholder('Action').fill('auth.mfa_enabled');
    await page.getByRole('button', { name: 'Lọc' }).click();
    await expect(page.getByRole('cell', { name: 'auth.mfa_enabled' }).first()).toBeVisible();
  });
});

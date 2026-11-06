import { expect, test } from '@playwright/test';
import { readFixtureState } from '../fixtures/db.js';

test('WEB-04: 14 ngày cho 2 Page, đối chiếu kỳ trước, brand, CSV và digest tuần', async ({ page }) => {
  const fixture = await readFixtureState();
  const today = new Date();
  const format = (offset: number) =>
    new Date(today.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
  await page.goto('/insights');
  await expect(page.getByRole('heading', { name: 'Insights' })).toBeVisible();
  await page.getByLabel('Từ ngày').fill(format(13));
  await page.getByLabel('Đến ngày').fill(format(0));
  await page.getByLabel('So sánh kỳ trước').check();
  await page.getByRole('button', { name: 'Áp dụng bộ lọc' }).click();
  await expect(page.getByText('Kỳ trước:', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('Δ', { exact: false }).first()).toBeVisible();
  const response = await page.request.get(
    `/api/v1/insights/pages?page_ids=${fixture.pageIds.join(',')}&metric[]=post_engagements&from=${format(13)}&to=${format(0)}&compare=previous_period`,
  );
  expect(response.ok()).toBeTruthy();
  const insights = (await response.json()) as { pages: Array<{ pageId: string; previous?: unknown }> };
  expect(insights.pages.length).toBeGreaterThanOrEqual(2);
  expect(insights.pages.every((item) => item.previous)).toBeTruthy();
  await page.getByRole('tab', { name: 'Theo brand' }).click();
  await expect(page.getByRole('tab', { name: 'Theo brand' })).toHaveAttribute('aria-selected', 'true');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Xuất CSV bảng tổng hợp' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/insights-brand.*\.csv$/);
  await page.getByRole('tab', { name: 'Theo nhóm' }).click();
  await expect(page.getByRole('tab', { name: 'Theo nhóm' })).toHaveAttribute('aria-selected', 'true');

  // Ops project configures a local fake Telegram channel; the API process stubs sendMessage.
  await page.goto('/notifications');
  const weeklyButton = page.getByRole('button', { name: 'Gửi thử báo cáo tuần' });
  await expect(weeklyButton).toBeVisible();
  const sendResponsePromise = page.waitForResponse((response) =>
    response.url().includes('/notifications/channels/telegram/test-weekly'),
  );
  await weeklyButton.click();
  const sendResponse = await sendResponsePromise;
  expect(sendResponse.status()).toBe(201);
  await expect(page.getByText('Đã gửi thử báo cáo tuần.')).toBeVisible();
  const logs = await page.request.get('/api/v1/notifications/log?limit=100');
  expect(logs.ok()).toBeTruthy();
  expect(JSON.stringify(await logs.json())).toContain('digest.weekly');
});

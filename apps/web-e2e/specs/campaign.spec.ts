import { expect, test } from '@playwright/test';
import { CAMPAIGN_NAME, CONTENT_TITLE, SEED_PAGE_NAMES } from '../fixtures/constants.js';
import { localDatetime } from '../fixtures/ui.js';

test('four-step campaign wizard previews and generates two publications', async ({ page }) => {
  await test.step('create campaign settings', async () => {
    await page.goto('/campaigns/new');
    await expect(page.getByRole('heading', { name: 'Tạo chiến dịch' })).toBeVisible();
    await page.getByLabel('Tên campaign').fill(CAMPAIGN_NAME);
    await page.getByLabel('Bắt đầu').fill(localDatetime(60 * 60_000));
    await page.getByLabel('Kết thúc').fill(localDatetime(5 * 60 * 60_000));
    await page.getByLabel('Kiểu lịch').selectOption('interval');
    await page.getByLabel('Khoảng cách (phút)').fill('120');
    await page.getByRole('button', { name: 'Tạo và mở wizard' }).click();
    await expect(page.getByRole('heading', { name: CAMPAIGN_NAME })).toBeVisible();
  });

  await test.step('select both seed pages', async () => {
    await expect(page.getByText('Bước 2')).toBeVisible();
    for (const pageName of SEED_PAGE_NAMES) {
      await page.getByRole('checkbox', { name: new RegExp(pageName) }).check();
    }
    await page.getByRole('button', { name: 'Lưu targets' }).click();
  });

  await test.step('select approved content', async () => {
    await expect(page.getByText('Bước 3')).toBeVisible();
    await page.getByRole('checkbox', { name: new RegExp(CONTENT_TITLE) }).check();
    await page.getByRole('button', { name: 'Lưu contents' }).click();
  });

  await test.step('preview exactly two items and generate publications', async () => {
    await expect(page.getByText('Bước 4')).toBeVisible();
    await page.getByRole('button', { name: 'Tính preview' }).click();
    const planned = page.getByText('Planned', { exact: true }).locator('..');
    await expect(planned).toContainText('2');
    await page.getByRole('button', { name: 'Generate 2 publications' }).click();
    await expect(page.getByText(/Trạng thái active · 2 Page · 1 nội dung/)).toBeVisible();
    await expect(page.getByText(/Tổng publication\s*2/)).toBeVisible();
  });
});

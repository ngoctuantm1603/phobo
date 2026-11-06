import { expect, test } from '@playwright/test';
import { CONTENT_TITLE, SEED_PAGE_NAMES } from '../fixtures/constants.js';
import { localDatetime } from '../fixtures/ui.js';

test('weekly calendar, detail cancel, standalone scheduling and table filters', async ({ page }) => {
  await test.step('weekly calendar shows both generated page cards', async () => {
    await page.goto('/publications');
    await expect(page.getByRole('heading', { name: 'Lịch đăng bài' })).toBeVisible();
    const week = page.getByLabel('Lịch đăng theo tuần');
    for (const pageName of SEED_PAGE_NAMES) {
      await expect(week.getByText(`Page: ${pageName}`).first()).toBeVisible();
    }
  });

  await test.step('open publication detail and cancel with confirmation', async () => {
    const week = page.getByLabel('Lịch đăng theo tuần');
    await week.getByRole('button').filter({ hasText: SEED_PAGE_NAMES[0] }).first().click();
    await expect(page.getByRole('heading', { name: 'Chi tiết publication' })).toBeVisible();
    await expect(page.getByText(`Page: ${SEED_PAGE_NAMES[0]}`).last()).toBeVisible();
    await page.getByRole('button', { name: 'Hủy', exact: true }).click();
    const cancelDialog = page.getByRole('alertdialog', { name: 'Xác nhận hủy publication' });
    await expect(cancelDialog).toBeVisible();
    await cancelDialog.getByRole('button', { name: 'Xác nhận' }).click();
    await expect(page.getByText(/Trạng thái:\s*Đã hủy/)).toBeVisible();
  });

  await test.step('schedule one standalone publication with selects', async () => {
    const scheduleSection = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Lên lịch một bài' }) });
    await scheduleSection.getByLabel('Nội dung đã duyệt').selectOption({ label: CONTENT_TITLE });
    await scheduleSection.getByLabel('Page').selectOption({ label: SEED_PAGE_NAMES[1] });
    await scheduleSection.getByLabel('Thời gian đăng').fill(localDatetime(3 * 60 * 60_000));
    await scheduleSection.getByRole('button', { name: 'Tạo publication' }).click();
    await expect(page.getByRole('status')).toContainText('Đã tạo lịch đăng.');
  });

  await test.step('table mode applies status and page filters', async () => {
    await page.getByRole('button', { name: 'Bảng' }).click();
    await page.getByLabel('Trạng thái').selectOption('scheduled');
    await page.getByLabel('Page', { exact: true }).last().selectOption({ label: SEED_PAGE_NAMES[1] });
    await page.getByRole('button', { name: 'Lọc' }).click();
    await expect(page.getByRole('cell', { name: SEED_PAGE_NAMES[1] }).first()).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Đã lên lịch' }).first()).toBeVisible();
  });
});

import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { disconnectPrisma, PageMetricSnapshotSystemRepository } from '@phobo/database';
import { systemContext } from '@phobo/shared';
import { OWNER_EMAIL, OWNER_PASSWORD, SEED_PAGE_NAMES } from '../fixtures/constants.js';
import { readFixtureState } from '../fixtures/db.js';
import { enterTotp, login } from '../fixtures/ui.js';

const OUT = fileURLToPath(new URL('../../../docs/img/', import.meta.url));
const LIMIT = 200 * 1024;

test('DOCS-01: chụp màn hình hướng dẫn vận hành', async ({ page }) => {
  await mkdir(OUT, { recursive: true });
  for (const file of await readdir(OUT)) if (file.endsWith('.png')) await unlink(resolve(OUT, file));

  await page.goto('/login');
  await snap(page, '01-login.png');
  await login(page, OWNER_EMAIL, OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/auth\/mfa\/setup$/);
  await page.getByRole('button', { name: 'Tạo mã thiết lập' }).click();
  await expect(page.getByAltText('Mã QR thiết lập MFA')).toBeVisible();
  const secret = (await page.locator('code').textContent())?.trim() ?? '';
  await snap(page, '02-mfa.png', [page.locator('code'), page.getByAltText('Mã QR thiết lập MFA')]);
  await enterTotp(page, secret);
  await page.getByRole('button', { name: 'Bật MFA' }).click();
  await expect(page).toHaveURL(/\/$/);

  const screens: Array<[string, string, RegExp | string]> = [
    ['/auth/sessions', '03-sessions.png', 'Phiên đăng nhập'],
    ['/org', '04-org.png', 'Thành viên & Brand'],
    ['/meta/connections', '05-meta.png', 'Kết nối Meta'],
    ['/pages', '06-pages.png', 'Pages'],
    ['/content/new', '07-content-new.png', 'Tạo nội dung'],
    ['/media', '08-media.png', 'Kho media'],
    ['/campaigns/new', '09-campaign.png', 'Tạo chiến dịch'],
    ['/publications', '10-publications.png', 'Lịch đăng bài'],
    ['/insights', '11-insights.png', 'Insights'],
    ['/notifications', '12-notifications.png', 'Thông báo Telegram'],
    ['/admin', '13-admin.png', 'Admin operations'],
    ['/audit', '14-audit.png', 'Audit log'],
  ];
  for (const [url, file, heading] of screens) {
    await page.goto(url);
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    if (file === '04-org.png') {
      const timezone = page.getByLabel('Múi giờ');
      await timezone.fill('Asia/Ho_Chi_Minh');
      await page.getByRole('button', { name: 'Lưu tổ chức' }).click();
      await expect(page.getByText('Đã cập nhật tổ chức.')).toBeVisible();
    }
    if (file === '06-pages.png') {
      await expect(page.getByRole('button', { name: SEED_PAGE_NAMES[0] })).toBeVisible();
      await expect(page.getByRole('button', { name: SEED_PAGE_NAMES[1] })).toBeVisible();
      await page.getByRole('button', { name: SEED_PAGE_NAMES[0] }).click();
      await expect(page.getByRole('dialog', { name: 'Chi tiết Page' })).toBeVisible();
    }
    await snap(page, file, sensitiveMasks(page));
  }

  await captureOverviewAttention(page);
  await page.goto('/help');
  await expect(page.getByRole('heading', { name: 'Trợ giúp PhoBo' })).toBeVisible();
  await snap(page, '16-help.png', sensitiveMasks(page));
});

async function captureOverviewAttention(page: Page) {
  const fixture = await readFixtureState();
  const firstPage = fixture.pageIds[0];
  if (!firstPage) throw new Error('Thiếu seed Page để tạo ảnh Tổng quan Cần chú ý');
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const metrics = new PageMetricSnapshotSystemRepository(systemContext('docs-capture-overview-attention'));
  const row = await metrics.findOne({
    facebookPageId: firstPage,
    metric: 'post_engagements',
    period: 'day',
    metricDate: today,
  });
  if (!row) throw new Error('Thiếu snapshot hôm nay để tạo ảnh Tổng quan Cần chú ý');
  try {
    await metrics.upsertMany([
      {
        organizationId: fixture.organizationId,
        facebookPageId: firstPage,
        metric: 'post_engagements',
        period: 'day',
        metricDate: today,
        value: 1n,
      },
    ]);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Tổng quan' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Cần chú ý' })).toBeVisible();
    await snap(page, '15-overview-attention.png', sensitiveMasks(page));
  } finally {
    await metrics.upsertMany([
      {
        organizationId: fixture.organizationId,
        facebookPageId: firstPage,
        metric: 'post_engagements',
        period: 'day',
        metricDate: today,
        value: row.value,
        fetchedAt: row.fetchedAt,
      },
    ]);
    await disconnectPrisma();
  }
}

function sensitiveMasks(page: Page): Locator[] {
  return [
    page.locator('input[type="password"]'),
    page.getByLabel(/Bot token/i),
    page.locator('td').filter({ hasText: /@/u }),
  ];
}

async function snap(page: Page, file: string, mask: Locator[] = []) {
  const path = resolve(OUT, file);
  await page.screenshot({ path, fullPage: false, animations: 'disabled', mask });
  const size = (await stat(path)).size;
  if (size > LIMIT) throw new Error(`${file} = ${size} byte, vượt 200 KB`);
}

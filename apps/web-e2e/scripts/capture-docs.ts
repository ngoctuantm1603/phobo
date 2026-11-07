import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { disconnectPrisma, PageMetricSnapshotSystemRepository } from '@phobo/database';
import { systemContext } from '@phobo/shared';
import { OWNER_EMAIL, OWNER_PASSWORD, SEED_PAGE_NAMES } from '../fixtures/constants.js';
import { readFixtureState } from '../fixtures/db.js';
import { enterTotp, localDatetime, login } from '../fixtures/ui.js';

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
  await captureCrossPromo(page);
  await page.goto('/help');
  await expect(page.getByRole('heading', { name: 'Trợ giúp PhoBo' })).toBeVisible();
  await snap(page, '16-help.png', sensitiveMasks(page));
});

async function captureCrossPromo(page: Page) {
  const fixture = await readFixtureState();
  const target = fixture.pages[0];
  if (!target) throw new Error('Thiếu Page fixture đẩy chéo');
  const title = 'E2E-Docs-Cross-Promo';

  await page.goto('/content/new');
  const editor = page.locator('section').first();
  await editor.getByPlaceholder('Tiêu đề').fill(title);
  await editor.locator('select').first().selectOption('text');
  await editor.getByPlaceholder('Body').fill('Theo dõi {{target.mention}} tại {{target.link}}');
  await editor.getByRole('button', { name: 'Tạo nội dung' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await page.getByRole('button', { name: 'Gửi duyệt' }).click();
  await page.getByRole('button', { name: 'Duyệt', exact: true }).click();

  await page.goto('/campaigns/new');
  await page.getByLabel('Tên campaign').fill('E2E-Docs-Cross-Promo-Campaign');
  await page.getByLabel('Loại chiến dịch').selectOption('cross_promo');
  await page.getByLabel('Bắt đầu').fill(localDatetime(60 * 60_000));
  await page.getByLabel('Kết thúc').fill(localDatetime(5 * 60 * 60_000));
  await page.getByLabel('Kiểu lịch').selectOption('interval');
  await page.getByLabel('Khoảng cách (phút)').fill('120');
  await page.getByRole('button', { name: 'Tạo và mở wizard' }).click();
  await expect(page.getByRole('heading', { name: 'Chọn Page mục tiêu' })).toBeVisible();
  await snap(page, '17-cross-promo-target.png', sensitiveMasks(page));

  await page.getByLabel('Page mục tiêu').selectOption(target.id);
  await expect(page.getByRole('heading', { name: 'Chọn Page nguồn' })).toBeVisible();
  await page.getByRole('checkbox', { name: new RegExp(SEED_PAGE_NAMES[1]) }).check();
  await page.getByRole('button', { name: 'Lưu targets' }).click();
  await page.getByRole('checkbox', { name: new RegExp(title) }).check();
  await page.getByRole('button', { name: 'Lưu contents' }).click();
  await page.getByRole('button', { name: 'Tính preview' }).click();
  await expect(page.getByText(`@[${target.providerPageId}]`, { exact: false })).toBeVisible();
  await snap(page, '18-cross-promo-preview.png', sensitiveMasks(page));

  await page.getByRole('button', { name: 'Generate 1 publications' }).click();
  await expect(page.getByRole('heading', { name: 'Hiệu quả đẩy chéo' })).toBeVisible();
  await snap(page, '19-cross-promo-growth.png', sensitiveMasks(page));
}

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

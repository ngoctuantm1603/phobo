import { expect, test } from '@playwright/test';
import { readFixtureState } from '../fixtures/db.js';
import { localDatetime } from '../fixtures/ui.js';
import { SEED_PAGE_NAMES } from '../fixtures/constants.js';

const CONTENT_TITLE = 'E2E-Cross-Promo-Content';
const CAMPAIGN_NAME = 'E2E-Cross-Promo-Campaign';

test('GROWTH-01: chọn Page mục tiêu, render mention/link, generate và xem hiệu quả', async ({ page }) => {
  const fixture = await readFixtureState();
  const target = fixture.pages[0]!;

  await test.step('tạo và duyệt nội dung chứa biến mẫu', async () => {
    await page.goto('/content/new');
    const createSection = page.locator('section').first();
    await createSection.getByPlaceholder('Tiêu đề').fill(CONTENT_TITLE);
    await createSection.locator('select').first().selectOption('text');
    await createSection
      .getByPlaceholder('Body')
      .fill('Hãy theo dõi {{target.name}} tại {{target.mention}} — {{target.link}}');
    await createSection.getByRole('button', { name: 'Tạo nội dung' }).click();
    await expect(page.getByRole('heading', { name: CONTENT_TITLE })).toBeVisible();
    await page.getByRole('button', { name: 'Gửi duyệt' }).click();
    await expect(page.getByRole('status')).toContainText('Đã gửi duyệt');
    await page.getByRole('button', { name: 'Duyệt', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Đã duyệt');
  });

  await test.step('tạo chiến dịch đẩy chéo', async () => {
    await page.goto('/campaigns/new');
    await page.getByLabel('Tên campaign').fill(CAMPAIGN_NAME);
    await page.getByLabel('Loại chiến dịch').selectOption('cross_promo');
    await page.getByLabel('Bắt đầu').fill(localDatetime(60 * 60_000));
    await page.getByLabel('Kết thúc').fill(localDatetime(5 * 60 * 60_000));
    await page.getByLabel('Kiểu lịch').selectOption('interval');
    await page.getByLabel('Khoảng cách (phút)').fill('120');
    await page.getByRole('button', { name: 'Tạo và mở wizard' }).click();
    await expect(page.getByRole('heading', { name: CAMPAIGN_NAME })).toBeVisible();
  });

  await test.step('chọn Page mục tiêu và chỉ một Page nguồn', async () => {
    await expect(page.getByRole('heading', { name: 'Chọn Page mục tiêu' })).toBeVisible();
    await page.getByLabel('Page mục tiêu').selectOption(target.id);
    await expect(page.getByRole('heading', { name: 'Chọn Page nguồn' })).toBeVisible();
    await expect(page.getByText('Page nguồn gợi ý')).toBeVisible();
    const source = page.getByRole('checkbox', { name: new RegExp(SEED_PAGE_NAMES[1]) });
    await source.check();
    await expect(page.getByRole('checkbox', { name: new RegExp(SEED_PAGE_NAMES[0]) })).toHaveCount(0);
    await page.getByRole('button', { name: 'Lưu targets' }).click();
  });

  await test.step('chọn nội dung đã duyệt và kiểm tra payload render', async () => {
    await page.getByRole('checkbox', { name: new RegExp(CONTENT_TITLE) }).check();
    await page.getByRole('button', { name: 'Lưu contents' }).click();
    await page.getByRole('button', { name: 'Tính preview' }).click();
    await expect(page.getByText('Nội dung sau render')).toBeVisible();
    await expect(page.getByText(`@[${target.providerPageId}]`, { exact: false })).toBeVisible();
    await expect(
      page.getByText(`https://www.facebook.com/${target.providerPageId}`, { exact: false }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Generate 1 publications' }).click();
    await expect(page.getByRole('heading', { name: 'Hiệu quả đẩy chéo' })).toBeVisible();
  });

  await test.step('growth endpoint có T0 và tab Insights đẩy chéo', async () => {
    const campaignId = new URL(page.url()).pathname.split('/').pop();
    expect(campaignId).toBeTruthy();
    const response = await page.request.get(`/api/v1/campaigns/${campaignId}/growth`);
    expect(response.ok()).toBeTruthy();
    const growth = (await response.json()) as Record<string, unknown>;
    expect(JSON.stringify(growth)).toMatch(/T0|t0|baseline/);
    await page.goto('/insights');
    await page.getByRole('tab', { name: 'Đẩy chéo' }).click();
    await expect(page.getByText(CAMPAIGN_NAME)).toBeVisible();
  });
});

import { expect, test } from '@playwright/test';
import { BRAND_NAME, BRAND_SLUG, INVITE_EMAIL, SEED_PAGE_NAMES, VIEWER_NAME } from '../fixtures/constants.js';
import { readFixtureState } from '../fixtures/db.js';

test('brand, viewer invitation and page grant management', async ({ page }) => {
  await test.step('create an E2E brand', async () => {
    await page.goto('/org');
    await expect(page.getByRole('heading', { name: 'Thành viên & Brand' })).toBeVisible();
    await page.getByLabel('Tên Brand').fill(BRAND_NAME);
    await page.getByLabel('Slug Brand').fill(BRAND_SLUG);
    await page.getByRole('button', { name: 'Tạo Brand' }).click();
    await expect(page.getByRole('cell', { name: BRAND_NAME, exact: true })).toBeVisible();
  });

  await test.step('invite a viewer member', async () => {
    await page.getByLabel('Email mời').fill(INVITE_EMAIL);
    await page.getByLabel('Vai trò lời mời').selectOption('viewer');
    await page.getByRole('button', { name: 'Mời thành viên' }).click();
    await expect(page.getByText('Liên kết mời:')).toBeVisible();
  });

  await test.step('grant fixture viewer access to the first seed page', async () => {
    await page.goto('/pages');
    await page.getByRole('button', { name: SEED_PAGE_NAMES[0] }).click();
    const drawer = page.getByRole('dialog', { name: 'Chi tiết Page' });
    const viewerGrant = drawer.getByRole('checkbox', { name: `${VIEWER_NAME} view` });
    await expect(viewerGrant).toBeVisible();
    await viewerGrant.check();
    await drawer.getByRole('button', { name: 'Lưu toàn bộ grants' }).click();
  });

  await test.step('GET grants matches the saved membership permission', async () => {
    const state = await readFixtureState();
    const response = await page.request.get(`/api/v1/pages/${state.pageIds[0]}/grants`);
    expect(response.ok()).toBeTruthy();
    const body = (await response.json()) as {
      data: Array<{ membership_id: string; permissions: string[] }>;
    };
    expect(body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          membership_id: state.viewerMembershipId,
          permissions: expect.arrayContaining(['view']),
        }),
      ]),
    );
  });
});

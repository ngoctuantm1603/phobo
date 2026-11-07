import { expect, test } from '@playwright/test';
import {
  OWNER_EMAIL,
  OWNER_PASSWORD,
  OWNER_STORAGE_STATE,
  VIEWER_EMAIL,
  VIEWER_PASSWORD,
} from '../fixtures/constants.js';
import { resetOwnerAuthFixture } from '../fixtures/db.js';
import { enterTotp, expectOverview, login } from '../fixtures/ui.js';

test('login, forced MFA, MFA challenge and viewer RBAC', async ({ page }) => {
  await resetOwnerAuthFixture();
  let secret = '';
  await test.step('unauthenticated route preserves returnTo', async () => {
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/login\?returnTo=%2Fadmin$/);
  });

  await test.step('owner is forced through MFA setup', async () => {
    await login(page, OWNER_EMAIL, OWNER_PASSWORD);
    await expect(page).toHaveURL(/\/auth\/mfa\/setup$/);
    await expect(page.getByText('Tài khoản Owner/Admin bắt buộc bật MFA.')).toBeVisible();
    await page.getByRole('button', { name: 'Tạo mã thiết lập' }).click();
    secret = (await page.locator('code').textContent())?.trim() ?? '';
    expect(secret).toBeTruthy();
    await enterTotp(page, secret);
    await page.getByRole('button', { name: 'Bật MFA' }).click();
    await expectOverview(page);
  });

  await test.step('subsequent owner login requires MFA challenge', async () => {
    await page.getByRole('button', { name: 'Đăng xuất' }).click();
    await login(page, OWNER_EMAIL, OWNER_PASSWORD);
    await expect(page).toHaveURL(/\/auth\/mfa$/);
    await enterTotp(page, secret, 30_000);
    await page.getByRole('button', { name: 'Xác nhận' }).click();
    await expectOverview(page);
    await page.context().storageState({ path: OWNER_STORAGE_STATE });
  });

  await test.step('viewer keeps read menus and receives 403 for admin', async () => {
    // Keep the stored owner session valid for all dependent projects; switch this context by dropping cookies only.
    await page.context().clearCookies();
    await login(page, VIEWER_EMAIL, VIEWER_PASSWORD);
    await expectOverview(page);
    const nav = page.getByRole('navigation', { name: 'Điều hướng chính' });
    await expect(nav.getByRole('link', { name: 'Pages' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Nội dung' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Media' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Thành viên & Brand' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Chiến dịch' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Quản trị' })).toHaveCount(0);
    await page.goto('/admin');
    await expect(page.getByRole('alert')).toContainText('Không có quyền truy cập (403)');
  });
});

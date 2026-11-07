import { expect, type Page } from '@playwright/test';
import { generateTotpCode } from '@phobo/shared';

export async function login(page: Page, email: string, password: string): Promise<void> {
  // The auth guard may still be finishing its redirect with returnTo attached.
  // Reusing that login page avoids racing a second navigation against it.
  if (new URL(page.url()).pathname !== '/login') {
    try {
      await page.goto('/login');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('net::ERR_ABORTED')) throw error;
      await page.waitForURL((url) => url.pathname === '/login', { timeout: 5_000 });
    }
  }
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  // The API and Vite can be cold on the first login. Accept all legitimate
  // post-auth routes; the calling spec asserts its specific destination.
  await page.waitForURL((url) => /^\/(?:auth\/mfa(?:\/setup)?)?\/?$/.test(url.pathname), { timeout: 30_000 });
}

export async function enterTotp(page: Page, secret: string, offsetMs = 0): Promise<void> {
  await page.getByLabel('Mã xác thực').fill(generateTotpCode(secret, Date.now() + offsetMs));
}

export function localDatetime(offsetMs: number): string {
  const value = new Date(Date.now() + offsetMs);
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export async function expectOverview(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('navigation', { name: 'Điều hướng chính' })).toBeVisible();
}

import { expect, test } from '@playwright/test';

test('Grok fake drafts can be applied without saving', async ({ page }, testInfo) => {
  await page.goto('/content/new');
  const brand = page.getByLabel('Thương hiệu');
  await expect(brand.locator('option').nth(1)).toBeAttached();
  await brand.selectOption({ index: 1 });
  await page.getByRole('button', { name: /Gợi ý bằng Grok/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Gợi ý bằng Grok' });
  await dialog.getByLabel('Ý chính (brief)').fill('Giới thiệu tính năng quản lý nội dung Facebook');
  await dialog.getByRole('checkbox').uncheck();
  await dialog.getByRole('button', { name: 'Tạo', exact: true }).click();
  await expect(dialog.getByRole('article')).toHaveCount(3);
  await dialog.screenshot({ path: testInfo.outputPath('grok-three-drafts.png') });
  await dialog.getByRole('button', { name: 'Dùng bản này' }).first().click();
  await expect(page.getByPlaceholder('Body')).toHaveValue(/Bản nháp mẫu 1/);
  await expect(page).toHaveURL(/\/content\/new$/);
});

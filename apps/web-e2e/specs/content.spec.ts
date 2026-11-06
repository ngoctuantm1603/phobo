import { expect, test, type Locator } from '@playwright/test';
import { CONTENT_TITLE, IMAGE_NAME, IMAGE_PATH } from '../fixtures/constants.js';

test('upload image, create photo content, submit and approve', async ({ page }) => {
  let createSection = page.locator('section').first();
  await test.step('open content creator and upload a 64x64 image through media picker', async () => {
    await page.goto('/content');
    await expect(page.getByRole('heading', { name: 'Nội dung', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Tạo nội dung' }).click();
    await expect(page).toHaveURL(/\/content\/new$/);
    await expect(page.getByRole('heading', { name: 'Tạo nội dung', exact: true })).toBeVisible();
    createSection = page.locator('section').first();
    await createSection.getByPlaceholder('Tiêu đề').fill(CONTENT_TITLE);
    await createSection.locator('select').first().selectOption('photo');
    await createSection.getByPlaceholder('Body').fill('Nội dung ảnh QA-01');
    await createSection.getByPlaceholder('Seed comments, mỗi dòng một comment').fill('E2E seed comment');
    await createSection.getByRole('button', { name: 'Mở thư viện / tải file' }).click();
    const dialog = page.getByRole('dialog', { name: 'Chọn media từ thư viện' });
    await dialog.getByLabel('Chọn ảnh/video để tải lên').setInputFiles(IMAGE_PATH);
    await waitForReadyMedia(dialog, IMAGE_NAME);
    await dialog.getByRole('button', { name: new RegExp(IMAGE_NAME) }).click();
    await dialog.getByRole('button', { name: /Xong \(1\)/ }).click();
  });

  await test.step('create photo content with seed comment', async () => {
    await createSection.getByRole('button', { name: 'Tạo nội dung' }).click();
    await expect(page).toHaveURL(/\/content\/[0-9a-f-]+$/);
    await expect(page.getByRole('heading', { name: CONTENT_TITLE })).toBeVisible();
  });

  await test.step('submit and approve the current version', async () => {
    await page.getByRole('button', { name: 'Gửi duyệt' }).click();
    await expect(page.getByRole('status')).toContainText('Đã gửi duyệt.');
    await page.getByRole('button', { name: 'Duyệt', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Đã duyệt current version.');
    await expect(page.getByText(/photo · approved · current v1/)).toBeVisible();
  });
});

async function waitForReadyMedia(dialog: Locator, fileName: string): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await dialog.getByLabel('Lọc trạng thái').selectOption(attempt % 2 === 0 ? 'processing' : 'ready');
    await dialog.page().waitForTimeout(350);
    await dialog.getByLabel('Lọc trạng thái').selectOption('ready');
    await dialog.page().waitForTimeout(350);
    if ((await dialog.getByText(fileName, { exact: true }).count()) > 0) return;
  }
  throw new Error(`Media ${fileName} không chuyển sang ready trong thời gian chờ.`);
}

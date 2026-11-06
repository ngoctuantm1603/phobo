import { resolve } from 'node:path';

export const PREFIX = 'E2E-';
export const OWNER_EMAIL = 'e2e-owner@test.local';
export const OWNER_PASSWORD = 'E2E-Owner-Password!26';
export const OWNER_NAME = 'E2E-Owner';
export const VIEWER_EMAIL = 'e2e-viewer@test.local';
export const VIEWER_PASSWORD = 'E2E-Viewer-Password!26';
export const VIEWER_NAME = 'E2E-Viewer';
export const INVITE_EMAIL = 'e2e-invite@test.local';
export const CONTENT_TITLE = 'E2E-Photo-Content';
export const CAMPAIGN_NAME = 'E2E-Campaign';
export const BRAND_NAME = 'E2E-Brand';
export const BRAND_SLUG = 'e2e-brand';
export const IMAGE_NAME = 'E2E-image-64.png';
export const TELEGRAM_TOKEN = '123:ABC';
export const TELEGRAM_CHAT_ID = '-100123456789';
export const SEED_PAGE_IDS = ['seed-page-1', 'seed-page-2'] as const;
export const SEED_PAGE_NAMES = ['TDH Seed Page 1', 'TDH Seed Page 2'] as const;

export const STATE_DIR = resolve(process.cwd(), '.state');
export const DB_STATE_PATH = resolve(STATE_DIR, 'db-state.json');
export const OWNER_STORAGE_STATE = resolve(STATE_DIR, 'owner.json');
export const IMAGE_PATH = resolve(process.cwd(), 'fixtures', IMAGE_NAME);

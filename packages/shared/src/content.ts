export const ContentTypes = ['text', 'photo', 'multi_photo', 'link', 'video', 'reel', 'story'] as const;
export type ContentTypeValue = (typeof ContentTypes)[number];

export const ContentStatuses = ['draft', 'pending_approval', 'approved', 'rejected', 'archived'] as const;
export type ContentStatusValue = (typeof ContentStatuses)[number];

export const MediaModes = ['inherit', 'override'] as const;
export type MediaModeValue = (typeof MediaModes)[number];

export interface ContentMediaRef {
  id: string;
  kind: 'image' | 'video';
  status: 'processing' | 'ready' | 'invalid';
}

export interface ContentPayloadInput {
  body?: string | null;
  linkUrl?: string | null;
  seedComments?: string[];
  media?: ContentMediaRef[];
}

export interface ContentValidationIssue {
  field: string;
  message: string;
}

export type ContentTemplateUsage = 'library' | 'standard' | 'cross_promo';

export interface ContentValidationOptions {
  templateUsage?: ContentTemplateUsage;
}

export interface CrossPromoTemplateTarget {
  name?: string | null;
  providerPageId?: string | null;
}

const CROSS_PROMO_TEMPLATE_VARIABLES = new Set(['target.name', 'target.mention', 'target.link']);
const TEMPLATE_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;

export function validateContentPayload(
  contentType: ContentTypeValue,
  input: ContentPayloadInput,
  options: ContentValidationOptions = {},
): ContentValidationIssue[] {
  const issues: ContentValidationIssue[] = [];
  const body = input.body?.trim() ?? '';
  const link = input.linkUrl?.trim() ?? '';
  const media = input.media ?? [];
  const seedComments = input.seedComments ?? [];

  issues.push(...validateTemplateVariables(body, options.templateUsage ?? 'library'));

  if (seedComments.length > 10) {
    issues.push({ field: 'seed_comments', message: 'Tối đa 10 seed comment' });
  }
  seedComments.forEach((comment, index) => {
    if (comment.length > 1000) {
      issues.push({ field: 'seed_comments.' + index, message: 'Seed comment tối đa 1000 ký tự' });
    }
  });
  if (media.some((item) => item.status !== 'ready')) {
    issues.push({ field: 'media_ids', message: 'Media phải ở trạng thái ready' });
  }

  if (contentType === 'text') {
    if (!body) issues.push({ field: 'body', message: 'Text content cần body' });
    if (media.length) issues.push({ field: 'media_ids', message: 'Text content không nhận media' });
  } else if (contentType === 'link') {
    if (!isHttpUrl(link)) issues.push({ field: 'link_url', message: 'Link phải là URL http/https hợp lệ' });
  } else if (contentType === 'photo') {
    validateMediaCount(issues, media, 'image', 1, 1);
  } else if (contentType === 'multi_photo') {
    validateMediaCount(issues, media, 'image', 2, 10);
  } else if (contentType === 'story') {
    validateStoryMedia(issues, media);
  } else {
    validateMediaCount(issues, media, 'video', 1, 1);
  }
  return issues;
}

export function validateTemplateVariables(
  body: string,
  usage: ContentTemplateUsage = 'library',
): ContentValidationIssue[] {
  const issues: ContentValidationIssue[] = [];
  for (const variable of templateVariables(body)) {
    if (!CROSS_PROMO_TEMPLATE_VARIABLES.has(variable)) {
      issues.push({ field: 'body', message: `Biến mẫu không hỗ trợ: {{${variable}}}` });
      continue;
    }
    if (usage === 'standard') {
      issues.push({
        field: 'body',
        message: `Biến {{${variable}}} chỉ dùng cho chiến dịch cross_promo`,
      });
    }
  }
  return issues;
}

export function renderCrossPromoTemplate(
  body: string | null,
  target: CrossPromoTemplateTarget,
): string | null {
  if (body === null) return null;
  const variables = templateVariables(body);
  const invalid = variables.find((variable) => !CROSS_PROMO_TEMPLATE_VARIABLES.has(variable));
  if (invalid) throw new Error(`Biến mẫu không hỗ trợ: {{${invalid}}}`);

  const name = target.name?.trim() ?? '';
  const providerPageId = target.providerPageId?.trim() ?? '';
  const values: Record<string, string> = {
    'target.name': name,
    'target.mention': providerPageId ? `@[${providerPageId}]` : '',
    'target.link': providerPageId ? `https://www.facebook.com/${encodeURIComponent(providerPageId)}` : '',
  };
  for (const variable of variables) {
    if (!values[variable]) throw new Error(`Thiếu giá trị cho biến {{${variable}}}`);
  }
  return body.replace(TEMPLATE_PATTERN, (_match, raw: string) => values[raw.trim()] ?? _match);
}

function templateVariables(body: string): string[] {
  return [...body.matchAll(TEMPLATE_PATTERN)].map((match) => match[1]!.trim());
}

export class ContentNotApprovedError extends Error {
  constructor(readonly itemId: string) {
    super('Content chưa được duyệt hoặc approval không khớp current version');
    this.name = 'ContentNotApprovedError';
  }
}

function validateMediaCount(
  issues: ContentValidationIssue[],
  media: ContentMediaRef[],
  kind: ContentMediaRef['kind'],
  min: number,
  max: number,
) {
  if (media.length < min || media.length > max) {
    issues.push({
      field: 'media_ids',
      message: min === max ? 'Cần đúng ' + min + ' media' : 'Cần từ ' + min + ' đến ' + max + ' media',
    });
  }
  if (media.some((item) => item.kind !== kind)) {
    issues.push({ field: 'media_ids', message: 'Sai loại media cho content_type' });
  }
}

function validateStoryMedia(issues: ContentValidationIssue[], media: ContentMediaRef[]) {
  if (media.length !== 1) {
    issues.push({ field: 'media_ids', message: 'Cần đúng 1 media' });
  }
  if (media.some((item) => item.kind !== 'image' && item.kind !== 'video')) {
    issues.push({ field: 'media_ids', message: 'Sai loại media cho content_type' });
  }
}

function isHttpUrl(value: string): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

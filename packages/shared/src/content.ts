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

export function validateContentPayload(
  contentType: ContentTypeValue,
  input: ContentPayloadInput,
): ContentValidationIssue[] {
  const issues: ContentValidationIssue[] = [];
  const body = input.body?.trim() ?? '';
  const link = input.linkUrl?.trim() ?? '';
  const media = input.media ?? [];
  const seedComments = input.seedComments ?? [];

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

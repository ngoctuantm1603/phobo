import { createHash } from 'node:crypto';

export interface PublicationFingerprintInput {
  pageId: string;
  contentType: string;
  body?: string | null;
  link?: string | null;
  media?: readonly { sha256: string }[];
}

/** The same canonical representation must be used for frozen publications and provider reconciliation. */
export function normalizePublicationBody(body: string | null | undefined): string {
  return (body ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
}

export function publicationFingerprint(input: PublicationFingerprintInput): string {
  const canonical = [
    input.pageId,
    input.contentType,
    normalizePublicationBody(input.body),
    input.link?.trim() ?? '',
    ...(input.media ?? []).map((item) => item.sha256.toLowerCase()),
  ];
  return createHash('sha256').update(canonical.join('|'), 'utf8').digest('hex');
}

/** Provider results do not include media hashes; only text/link posts can be matched reliably. */
export function fingerprintPublishedText(pageId: string, body: string | null): string {
  return publicationFingerprint({ pageId, contentType: 'text', body });
}

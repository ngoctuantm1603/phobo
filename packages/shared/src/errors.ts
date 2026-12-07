// Error envelope chuẩn: { error: { code, message, details? } } (API-BOUNDARIES-v0.2 §1).
export const ErrorCodes = {
  INTERNAL: 'INTERNAL',
  VALIDATION: 'VALIDATION',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  TENANT_MISMATCH: 'TENANT_MISMATCH',
  META_UNAVAILABLE: 'META_UNAVAILABLE',
  AI_UNAVAILABLE: 'AI_UNAVAILABLE',
  AI_PROVIDER_ERROR: 'AI_PROVIDER_ERROR',
  AI_TIMEOUT: 'AI_TIMEOUT',
  AI_BAD_OUTPUT: 'AI_BAD_OUTPUT',
  META_PERMISSION: 'META_PERMISSION',
  STALE_VERSION: 'STALE_VERSION',
  SELF_APPROVAL: 'SELF_APPROVAL',
  PLAN_CHANGED: 'PLAN_CHANGED',
  CROSS_PROMO_RATE: 'CROSS_PROMO_RATE',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  NOTIFICATION_UNAVAILABLE: 'NOTIFICATION_UNAVAILABLE',
  TELEGRAM_TOKEN_INVALID: 'TELEGRAM_TOKEN_INVALID',
  BRAND_IN_USE: 'BRAND_IN_USE',
  MFA_REQUIRED: 'MFA_REQUIRED',
  MFA_CODE_INVALID: 'MFA_CODE_INVALID',
  MFA_CHALLENGE_EXPIRED: 'MFA_CHALLENGE_EXPIRED',
  MFA_ALREADY_ENABLED: 'MFA_ALREADY_ENABLED',
  MFA_REQUIRED_FOR_ROLE: 'MFA_REQUIRED_FOR_ROLE',
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly status = 500,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export interface ErrorEnvelope {
  error: { code: string; message: string; details?: unknown };
}

export function toErrorEnvelope(err: AppError): ErrorEnvelope {
  return {
    error: {
      code: err.code,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    },
  };
}

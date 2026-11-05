import { AppError, ErrorCodes } from '@phobo/shared';
import { can, Roles, type Action, type Role } from '@phobo/permissions';

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function requireAction(role: Role, action: Action): void {
  if (!can({ role }, action))
    throw new AppError(ErrorCodes.FORBIDDEN, 'Không có quyền thực hiện thao tác này', 403);
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (Roles as readonly string[]).includes(value);
}

export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.trim().toLowerCase().split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

export function notFound(message = 'Không tìm thấy tài nguyên'): AppError {
  return new AppError(ErrorCodes.NOT_FOUND, message, 404);
}

export function conflict(message: string, reason?: string): AppError {
  return new AppError(ErrorCodes.CONFLICT, message, 409, reason ? { reason } : undefined);
}

export function isUniqueError(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'P2002',
  );
}

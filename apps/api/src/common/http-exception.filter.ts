import {
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, ErrorCodes, toErrorEnvelope } from '@phobo/shared';

const STATUS_TO_CODE: Record<number, string> = {
  400: ErrorCodes.VALIDATION,
  401: ErrorCodes.UNAUTHENTICATED,
  403: ErrorCodes.FORBIDDEN,
  404: ErrorCodes.NOT_FOUND,
  409: ErrorCodes.CONFLICT,
  429: ErrorCodes.RATE_LIMITED,
};

/** Mọi lỗi ra ngoài đều theo envelope { error: { code, message } } (API-BOUNDARIES-v0.2 §1). */
export function toEnvelope(exception: unknown): { status: number; body: ReturnType<typeof toErrorEnvelope> } {
  if (exception instanceof AppError) return { status: exception.status, body: toErrorEnvelope(exception) };
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const res = exception.getResponse();
    const message =
      typeof res === 'string' ? res : ((res as { message?: string | string[] }).message ?? exception.message);
    const code = STATUS_TO_CODE[status] ?? (status >= 500 ? ErrorCodes.INTERNAL : ErrorCodes.VALIDATION);
    return {
      status,
      body: { error: { code, message: Array.isArray(message) ? message.join('; ') : String(message) } },
    };
  }
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    body: { error: { code: ErrorCodes.INTERNAL, message: 'Lỗi hệ thống' } },
  };
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    const { status, body } = toEnvelope(exception);
    // Lỗi 5xx không bao giờ được nuốt im: log stack (message đã qua envelope nên không lộ ra ngoài).
    if (status >= 500) {
      this.logger.error(
        exception instanceof Error ? (exception.stack ?? exception.message) : String(exception),
      );
    }
    reply.status(status).send(body);
  }
}

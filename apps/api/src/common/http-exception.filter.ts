import { Catch, HttpException, HttpStatus, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError, ErrorCodes, redactString, toErrorEnvelope } from '@phobo/shared';
import { MetaApiError } from '@phobo/meta-adapter';

const STATUS_TO_CODE: Record<number, string> = {
  400: ErrorCodes.VALIDATION,
  401: ErrorCodes.UNAUTHENTICATED,
  403: ErrorCodes.FORBIDDEN,
  404: ErrorCodes.NOT_FOUND,
  409: ErrorCodes.CONFLICT,
  429: ErrorCodes.RATE_LIMITED,
  413: 'PAYLOAD_TOO_LARGE',
};

/** Mọi lỗi ra ngoài đều theo envelope { error: { code, message } } (API-BOUNDARIES-v0.2 §1). */
export function toEnvelope(exception: unknown): { status: number; body: ReturnType<typeof toErrorEnvelope> } {
  if (
    exception &&
    typeof exception === 'object' &&
    'statusCode' in exception &&
    exception.statusCode === 413
  ) {
    return {
      status: 413,
      body: {
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Nội dung yêu cầu vượt quá giới hạn dung lượng' },
      },
    };
  }
  if (exception instanceof MetaApiError && exception.message === 'META_NOT_CONFIGURED') {
    return {
      status: 503,
      body: { error: { code: ErrorCodes.META_UNAVAILABLE, message: 'META_NOT_CONFIGURED' } },
    };
  }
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

/** Chuẩn hóa lỗi 5xx thành bản ghi log đã redact (ARCHITECTURE-v0.2 §8: không secret ra log). */
export function toLogRecord(exception: unknown): { err: string; stack?: string } {
  if (exception instanceof Error) {
    return {
      err: redactString(`${exception.name}: ${exception.message}`),
      ...(exception.stack ? { stack: redactString(exception.stack) } : {}),
    };
  }
  return { err: redactString(String(exception)) };
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const reply = http.getResponse<FastifyReply>();
    const { status, body } = toEnvelope(exception);
    // Lỗi 5xx không bao giờ được nuốt im, nhưng chỉ đi qua pino của Fastify (có redact paths)
    // và message/stack đã qua redactString của shared trước khi log.
    if (status >= 500) {
      const log = http.getRequest<FastifyRequest>()?.log ?? reply.log;
      log?.error(toLogRecord(exception), 'unhandled 5xx');
    }
    reply.status(status).send(body);
  }
}

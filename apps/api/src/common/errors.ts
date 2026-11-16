import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';

/** The single error shape every route returns. `code` is stable; `message` is for developers. */
export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

/** A typed, expected failure. Clients branch on `code`, never on `message`. */
export class AppError extends HttpException {
  constructor(status: HttpStatus, code: string, message: string, details?: unknown) {
    const body: ErrorBody = { error: { code, message, ...(details === undefined ? {} : { details }) } };
    super(body, status);
  }
}

const DEFAULT_CODES: Partial<Record<number, string>> = {
  400: 'validation_failed',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  // Raised by the body parser before a route runs: a file too big, or of a type no route accepts.
  413: 'too_large',
  415: 'unsupported_type',
  429: 'rate_limited',
};

/** Validation issues keep only what a client needs; internal patterns stay internal. */
function publicIssue(issue: unknown): { path: unknown; code: unknown; message: unknown } {
  const i = (typeof issue === 'object' && issue !== null ? issue : {}) as Record<string, unknown>;
  return { path: i.path, code: i.code, message: i.message };
}

function isErrorBody(value: unknown): value is ErrorBody {
  return typeof value === 'object' && value !== null && 'error' in value &&
    typeof (value as ErrorBody).error?.code === 'string';
}

@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<FastifyReply>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();
      if (isErrorBody(response)) {
        void reply.status(status).send(response);
        return;
      }
      // Framework errors (validation pipe, unknown route) are reshaped into the typed form.
      const raw = typeof response === 'object' && response !== null ? (response as Record<string, unknown>) : {};
      const body: ErrorBody = {
        error: {
          code: DEFAULT_CODES[status] ?? 'http_error',
          message: typeof raw.message === 'string' ? raw.message : exception.message,
          ...(Array.isArray(raw.errors) ? { details: raw.errors.map(publicIssue) } : {}),
        },
      };
      void reply.status(status).send(body);
      return;
    }

    this.logger.error(exception);
    const body: ErrorBody = { error: { code: 'internal_error', message: 'Unexpected error' } };
    void reply.status(HttpStatus.INTERNAL_SERVER_ERROR).send(body);
  }
}

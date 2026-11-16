import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { AppError } from '../common/errors';
import { ENV, Env } from '../config/env';
import { ActiveSession, SESSION_COOKIE, SessionService } from './session.service';

const IS_PUBLIC = 'ufe:isPublic';

/** Opts a route out of the default: every route requires a signed-in, verified user (FR-009). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export type AuthedRequest = FastifyRequest & { auth?: ActiveSession };

export const CurrentSession = createParamDecorator((_: unknown, ctx: ExecutionContext): ActiveSession => {
  const auth = ctx.switchToHttp().getRequest<AuthedRequest>().auth;
  if (!auth) throw new Error('CurrentSession used on a public route');
  return auth;
});

/** Default-deny: no route answers an anonymous caller unless it is marked @Public(). */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    const auth = await this.sessions.resolve(req.cookies?.[SESSION_COOKIE]);
    if (auth) req.auth = auth;
    if (isPublic || auth) return true;
    throw new AppError(HttpStatus.UNAUTHORIZED, 'unauthenticated', 'Sign in to continue.');
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence alongside SameSite cookies (NFR-01): a state-changing request that says where it
 * came from must come from the web app's own origin.
 */
@Injectable()
export class OriginGuard implements CanActivate {
  private readonly allowed: string;

  constructor(@Inject(ENV) env: Env) {
    this.allowed = new URL(env.WEB_URL).origin;
  }

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<FastifyRequest>();
    if (SAFE_METHODS.has(req.method)) return true;
    const origin = req.headers.origin;
    if (origin === undefined || origin === this.allowed) return true;
    throw new AppError(HttpStatus.FORBIDDEN, 'origin_not_allowed', 'Request origin is not allowed.');
  }
}

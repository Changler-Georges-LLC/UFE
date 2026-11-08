import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Post, Put, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ENV, Env } from '../config/env';
import type { User } from '../db/schema';
import { SpacesService } from '../spaces/spaces.service';
import {
  ForgotPasswordDto,
  RegisterDto,
  ResendVerificationDto,
  ResetPasswordDto,
  ChangePasswordDto,
  SignInDto,
  SwitchSpaceDto,
  VerifyEmailDto,
} from './auth.dto';
import { PasswordResetService } from './password-reset.service';
import { RegistrationService, VerifyResult } from './registration.service';
import { CurrentSession, Public } from './session.guard';
import { ActiveSession, SESSION_COOKIE, SessionService } from './session.service';
import { SignInService } from './sign-in.service';

type PublicUser = { id: string; email: string; locale: string };
const publicUser = (u: User): PublicUser => ({ id: u.id, email: u.email, locale: u.locale });

@Controller('auth')
export class AuthController {
  private readonly secureCookies: boolean;

  constructor(
    @Inject(ENV) env: Env,
    private readonly registration: RegistrationService,
    private readonly signInService: SignInService,
    private readonly sessions: SessionService,
    private readonly passwordReset: PasswordResetService,
    private readonly spaces: SpacesService,
  ) {
    this.secureCookies = env.NODE_ENV === 'production' || env.WEB_URL.startsWith('https://');
  }

  /** POST /v1/auth/register — queue verification; no space is usable until verified. */
  @Public()
  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  async register(@Body() body: RegisterDto): Promise<{ status: 'verification_pending' }> {
    await this.registration.register(body);
    return { status: 'verification_pending' };
  }

  @Public()
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  verify(@Body() body: VerifyEmailDto): Promise<VerifyResult> {
    return this.registration.verify(body.token);
  }

  @Public()
  @Post('verification/resend')
  @HttpCode(HttpStatus.ACCEPTED)
  async resend(@Body() body: ResendVerificationDto): Promise<{ status: 'verification_pending' }> {
    await this.registration.resend(body.email !== undefined ? { email: body.email } : { token: body.token! });
    return { status: 'verification_pending' };
  }

  /** POST /v1/auth/session — sign in; always issues a new session token. */
  @Public()
  @Post('session')
  @HttpCode(HttpStatus.OK)
  async signIn(
    @Body() body: SignInDto,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ user: PublicUser }> {
    const result = await this.signInService.signIn(body, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      presentedToken: req.cookies?.[SESSION_COOKIE],
    });
    reply.setCookie(SESSION_COOKIE, result.token, {
      httpOnly: true,
      secure: this.secureCookies,
      sameSite: 'lax',
      path: '/',
      expires: result.expiresAt,
    });
    return { user: publicUser(result.user) };
  }

  @Get('session')
  current(@CurrentSession() auth: ActiveSession): {
    user: PublicUser;
    activeSpaceId: string | null;
    expiresAt: string;
  } {
    return {
      user: publicUser(auth.user),
      activeSpaceId: auth.activeSpaceId,
      expiresAt: auth.session.expiresAt.toISOString(),
    };
  }

  /**
   * PUT /v1/auth/session/space — US-006 / FR-006. Switches the active space for this session,
   * with no re-authentication. Membership is checked first; a refusal changes nothing.
   */
  @Put('session/space')
  @HttpCode(HttpStatus.OK)
  async switchSpace(
    @CurrentSession() auth: ActiveSession,
    @Body() body: SwitchSpaceDto,
  ): Promise<{ activeSpaceId: string }> {
    await this.spaces.requireMembership(auth.user.id, body.spaceId);
    await this.sessions.setActiveSpace(auth.session.id, body.spaceId);
    return { activeSpaceId: body.spaceId };
  }

  /** Sign out of this device. */
  @Delete('session')
  @HttpCode(HttpStatus.NO_CONTENT)
  async signOut(
    @CurrentSession() auth: ActiveSession,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.sessions.revoke(auth.session.id, 'sign_out');
    this.clearCookie(reply);
  }

  /** FR-002: sign out of every device, this one included. */
  @Post('sessions/revoke-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async signOutEverywhere(
    @CurrentSession() auth: ActiveSession,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.sessions.revokeAllForUser(auth.user.id, 'sign_out_everywhere');
    this.clearCookie(reply);
  }

  /** US-070: a new password, from inside — other devices are signed out, this one stays. */
  @Post('password/change')
  @HttpCode(HttpStatus.NO_CONTENT)
  async changePassword(@CurrentSession() auth: ActiveSession, @Body() body: ChangePasswordDto): Promise<void> {
    await this.passwordReset.change(auth.user, auth.session.id, body.currentPassword, body.newPassword);
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(HttpStatus.ACCEPTED)
  async forgot(@Body() body: ForgotPasswordDto, @Req() req: FastifyRequest): Promise<{ status: 'reset_requested' }> {
    await this.passwordReset.request(body.email, req.ip);
    return { status: 'reset_requested' };
  }

  @Public()
  @Post('password/reset')
  @HttpCode(HttpStatus.OK)
  async reset(
    @Body() body: ResetPasswordDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ status: 'password_reset' }> {
    await this.passwordReset.reset(body.token, body.password);
    this.clearCookie(reply);
    return { status: 'password_reset' };
  }

  private clearCookie(reply: FastifyReply): void {
    reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, secure: this.secureCookies, sameSite: 'lax' });
  }
}

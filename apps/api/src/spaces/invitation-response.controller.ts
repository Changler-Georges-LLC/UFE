import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession, Public } from '../auth/session.guard';
import { ActiveSession, SessionService } from '../auth/session.service';
import type { Role } from '../db/schema';
import { InvitationPreview, InvitationResponseService } from './invitation-response.service';

// The token travels in a body, never a URL path, so it stays out of access logs.
export const InvitationTokenSchema = z.object({ token: z.string().min(20).max(200) });
export class InvitationTokenDto extends createZodDto(InvitationTokenSchema) {}

@Controller('invitations')
export class InvitationResponseController {
  constructor(
    private readonly responses: InvitationResponseService,
    private readonly sessions: SessionService,
  ) {}

  /** What the link is for, before the invitee decides. */
  @Public()
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  async preview(@Body() body: InvitationTokenDto): Promise<{ invitation: InvitationPreview }> {
    return { invitation: await this.responses.preview(body.token) };
  }

  /** US-008: join the space with the invited role, then work in it straight away. */
  @Post('accept')
  @HttpCode(HttpStatus.OK)
  async accept(
    @CurrentSession() auth: ActiveSession,
    @Body() body: InvitationTokenDto,
  ): Promise<{ spaceId: string; role: Role }> {
    const joined = await this.responses.accept(body.token, auth.user);
    await this.sessions.setActiveSpace(auth.session.id, joined.spaceId);
    return joined;
  }

  @Public()
  @Post('decline')
  @HttpCode(HttpStatus.OK)
  async decline(@Body() body: InvitationTokenDto): Promise<{ status: 'declined' }> {
    await this.responses.decline(body.token);
    return { status: 'declined' };
  }
}

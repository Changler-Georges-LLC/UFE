import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { InvitationsService, InvitationView, MAX_SEAT_DAYS, MemberView } from './invitations.service';
import { Requires } from '../commercial/requires';

export const InviteSchema = z.object({
  email: z.string().trim().pipe(z.email().max(254)),
  role: z.enum(['administrator', 'contributor', 'viewer', 'professional']),
  /** E31 / FR-306: a professional seat's length in days; 90 when not given. */
  seatDays: z.number().int().min(1).max(MAX_SEAT_DAYS).optional(),
});
export class InviteDto extends createZodDto(InviteSchema) {}

export const SeatSchema = z.object({ days: z.number().int().min(1).max(MAX_SEAT_DAYS) }).strict();
export class SeatDto extends createZodDto(SeatSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

@Controller('spaces/:id')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  /** POST /v1/spaces/:id/invitations — invite a member with a role; grants nothing until accepted. */
  @Requires('members')
  @Post('invitations')
  @HttpCode(HttpStatus.CREATED)
  async invite(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Body() body: InviteDto,
  ): Promise<{ invitation: InvitationView }> {
    return { invitation: await this.invitations.invite(auth.user, spaceId, body) };
  }

  @Get('invitations')
  async pending(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
  ): Promise<{ invitations: InvitationView[] }> {
    return { invitations: await this.invitations.listPending(auth.user.id, spaceId) };
  }

  @Delete('invitations/:invitationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('invitationId', new ParseUUIDPipe({ version: '4' })) invitationId: string,
  ): Promise<void> {
    await this.invitations.revoke(auth.user.id, spaceId, invitationId);
  }

  /** POST /v1/spaces/:id/leave — US-040: leave a household or business; history stays. */
  @Post('leave')
  @HttpCode(HttpStatus.NO_CONTENT)
  async leave(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<void> {
    await this.invitations.leave(auth.user, spaceId);
  }

  /** DELETE /v1/spaces/:id/members/:userId — FR-010: access ends on the next request. */
  @Delete('members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeMember(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
  ): Promise<void> {
    await this.invitations.removeMember(auth.user, spaceId, userId);
  }

  /** PUT /v1/spaces/:id/members/:userId/seat — E31 / FR-306: a professional seat given a new end. */
  @Put('members/:userId/seat')
  async extendSeat(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
    @Body() body: SeatDto,
  ): Promise<{ members: MemberView[] }> {
    return { members: await this.invitations.extendSeat(auth.user, spaceId, userId, body.days) };
  }

  @Get('members')
  async members(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
  ): Promise<{ members: MemberView[] }> {
    return { members: await this.invitations.listMembers(auth.user.id, spaceId) };
  }
}

import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession, Public } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { ENV, Env } from '../config/env';
import { AccountDeletionPreview, DeletionService, DeletionState, SpaceDeletionPreview } from './deletion.service';

const ConfirmSchema = z.object({ password: z.string().min(1).max(200), offerId: z.uuid() });
class ConfirmDto extends createZodDto(ConfirmSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

/** US-068 / FR-137: your account, deleted in two steps — asked for, then carried out after the delay. */
@Controller('me/deletion')
export class AccountDeletionController {
  constructor(private readonly deletions: DeletionService) {}

  /** What would be deleted and what would remain; opening it offers the export (FR-138). */
  @Get()
  async preview(@CurrentSession() auth: ActiveSession): Promise<{ deletion: AccountDeletionPreview }> {
    return { deletion: await this.deletions.previewAccount(auth.user) };
  }

  @Get('state')
  async state(@CurrentSession() auth: ActiveSession): Promise<{ state: DeletionState | null }> {
    return { state: await this.deletions.state(auth.user.id) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async request(@CurrentSession() auth: ActiveSession, @Body() body: ConfirmDto): Promise<{ state: DeletionState }> {
    return { state: await this.deletions.requestAccount(auth.user, body) };
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancel(@CurrentSession() auth: ActiveSession): Promise<void> {
    await this.deletions.cancelAccount(auth.user);
  }
}

/** US-068 / FR-138, AC-01.5: one space, deleted at once by its owner. */
@Controller('spaces/:id/deletion')
export class SpaceDeletionController {
  constructor(private readonly deletions: DeletionService) {}

  @Get()
  async preview(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ deletion: SpaceDeletionPreview }> {
    return { deletion: await this.deletions.previewSpace(auth.user, spaceId) };
  }

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: ConfirmDto): Promise<void> {
    await this.deletions.deleteSpace(auth.user, spaceId, body);
  }
}

/** Deletions whose delay has passed (AC-12.4); the daily cron runs the same, an operator can start it here. */
@Controller('internal/deletions')
export class DeletionRunController {
  constructor(
    private readonly deletions: DeletionService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Post('run')
  @HttpCode(HttpStatus.OK)
  async run(@Headers('x-internal-token') token: string | undefined): Promise<{ completed: number; blocked: number; expired: number }> {
    const expected = this.env.INTERNAL_TOKEN;
    if (!expected) throw new AppError(HttpStatus.NOT_FOUND, 'not_found', 'Not found.');
    const a = Buffer.from(token ?? '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError(HttpStatus.UNAUTHORIZED, 'unauthenticated', 'Missing or wrong internal token.');
    return this.deletions.runDue();
  }
}

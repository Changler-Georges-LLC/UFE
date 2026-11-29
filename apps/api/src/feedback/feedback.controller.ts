import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Inject, Post, Query } from '@nestjs/common';
import { FEEDBACK_CATEGORIES, FEEDBACK_MAX_LENGTH, LOCALES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession, Public } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { assertInternalToken } from '../common/internal-token';
import { ENV, Env } from '../config/env';
import { FeedbackForTeam, FeedbackService, FeedbackView } from './feedback.service';

const FeedbackSchema = z
  .object({
    category: z.enum(FEEDBACK_CATEGORIES),
    message: z.string().trim().min(1).max(FEEDBACK_MAX_LENGTH),
    page: z.string().max(500).optional(),
    locale: z.enum(LOCALES),
    contactAllowed: z.boolean(),
  })
  .strict();
class FeedbackDto extends createZodDto(FeedbackSchema) {}
const ListSchema = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) });
class ListDto extends createZodDto(ListSchema) {}

/** A person's feedback to the team, and what they have sent. Open to anyone signed in, whatever their plan. */
@Controller('me/feedback')
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Post()
  async send(@CurrentSession() auth: ActiveSession, @Body() body: FeedbackDto): Promise<{ feedback: FeedbackView }> {
    return { feedback: await this.feedback.send(auth.user, body) };
  }

  @Get()
  async mine(@CurrentSession() auth: ActiveSession): Promise<{ feedback: FeedbackView[] }> {
    return { feedback: await this.feedback.mine(auth.user) };
  }
}

/** The team reads every message here, with the internal token, when no inbox is set or to look back. */
@Controller('internal/feedback')
export class InternalFeedbackController {
  constructor(
    private readonly feedback: FeedbackService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Get()
  @HttpCode(HttpStatus.OK)
  async all(@Headers('x-internal-token') token: string | undefined, @Query() q: ListDto): Promise<{ feedback: FeedbackForTeam[] }> {
    assertInternalToken(this.env.INTERNAL_TOKEN, token);
    return { feedback: await this.feedback.all(q.limit) };
  }
}

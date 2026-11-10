import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { ClientView, PreparationView, ReviewItemView, ReviewService } from './review.service';

export const RaiseSchema = z
  .object({
    kind: z.enum(['flag', 'document_request']),
    targetKind: z.enum(['month', 'account', 'entry']),
    targetId: z.uuid().optional(),
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
    note: z.string().trim().min(1).max(1000),
  })
  .strict();
export class RaiseDto extends createZodDto(RaiseSchema) {}
export const CommentSchema = z.object({ body: z.string().trim().min(1).max(2000) }).strict();
export class CommentDto extends createZodDto(CommentSchema) {}
export const AnswerSchema = z.object({ answer: z.string().trim().min(1).max(1000), attachmentId: z.uuid().optional() }).strict();
export class AnswerDto extends createZodDto(AnswerSchema) {}
export const PrepareSchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), note: z.string().max(1000).optional() }).strict();
export class PrepareDto extends createZodDto(PrepareSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });
const ItemId = new ParseUUIDPipe({ version: '4' });

/** E31 / US-131 / FR-307: flags, document requests, comments and prepared closes — none of it posts. */
@Controller('spaces/:id')
export class ReviewController {
  constructor(private readonly review: ReviewService) {}

  @Get('review-items')
  async list(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ items: ReviewItemView[] }> {
    return { items: await this.review.list(auth.user.id, spaceId) };
  }

  @Post('review-items')
  @HttpCode(HttpStatus.CREATED)
  async raise(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: RaiseDto): Promise<{ item: ReviewItemView }> {
    return { item: await this.review.raise(auth.user, spaceId, body) };
  }

  @Post('review-items/:itemId/comments')
  @HttpCode(HttpStatus.CREATED)
  async comment(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('itemId', ItemId) itemId: string, @Body() body: CommentDto): Promise<{ item: ReviewItemView }> {
    return { item: await this.review.comment(auth.user, spaceId, itemId, body.body) };
  }

  @Post('review-items/:itemId/answer')
  async answer(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('itemId', ItemId) itemId: string, @Body() body: AnswerDto): Promise<{ item: ReviewItemView }> {
    return { item: await this.review.answer(auth.user, spaceId, itemId, body) };
  }

  @Post('review-items/:itemId/withdraw')
  async withdraw(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Param('itemId', ItemId) itemId: string): Promise<{ item: ReviewItemView }> {
    return { item: await this.review.withdraw(auth.user, spaceId, itemId) };
  }

  @Get('close-preparations')
  async preparations(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string): Promise<{ preparations: PreparationView[] }> {
    return { preparations: await this.review.preparations(auth.user.id, spaceId) };
  }

  @Post('close-preparations')
  @HttpCode(HttpStatus.CREATED)
  async prepare(@CurrentSession() auth: ActiveSession, @Param('id', SpaceId) spaceId: string, @Body() body: PrepareDto): Promise<{ preparation: PreparationView }> {
    return { preparation: await this.review.prepare(auth.user, spaceId, body.month, body.note ?? null) };
  }
}

/** FR-308: GET /v1/me/clients — a professional's businesses, each on its own. */
@Controller('me/clients')
export class ClientsController {
  constructor(private readonly review: ReviewService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession): Promise<{ clients: ClientView[] }> {
    return { clients: await this.review.clients(auth.user.id) };
  }
}

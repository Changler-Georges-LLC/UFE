import { Body, Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { CSV_ENTITIES, CsvEntity, ExportService } from './export.service';
import { RestoredSpace, RestoreService } from './restore.service';
import { AppError } from '../common/errors';

const ExportSchema = z.object({ names: z.record(z.string().max(60), z.string().max(200)).optional() });
class ExportDto extends createZodDto(ExportSchema) {}

const SpaceId = new ParseUUIDPipe({ version: '4' });

/**
 * US-065 / FR-131, FR-133, FR-134: take everything, any time, free. There is no plan check here and
 * there never will be one (AC-12.2). POST, so the reader's own words for account names travel with it.
 */
@Controller()
export class ExportController {
  constructor(
    private readonly exports: ExportService,
    private readonly restores: RestoreService,
  ) {}

  /** US-066 / FR-132: an export read back into a fresh space, checked figure by figure. The body is the ZIP. */
  @Post('restore')
  @HttpCode(HttpStatus.CREATED)
  async restore(@CurrentSession() auth: ActiveSession, @Body() body: unknown): Promise<{ spaces: RestoredSpace[] }> {
    if (!Buffer.isBuffer(body)) throw new AppError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'archive_unreadable', 'Send the export as application/zip.');
    return this.restores.restore(auth.user.id, body);
  }

  @Post('export')
  @HttpCode(HttpStatus.OK)
  async everything(@CurrentSession() auth: ActiveSession, @Body() body: ExportDto, @Res({ passthrough: true }) reply: FastifyReply): Promise<Buffer> {
    const { archive, filename } = await this.exports.everything(auth.user.id, body.names);
    void reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${filename}"`).header('cache-control', 'no-store');
    return archive;
  }

  @Post('spaces/:id/export')
  @HttpCode(HttpStatus.OK)
  async space(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Body() body: ExportDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Buffer> {
    const { archive, filename } = await this.exports.space(auth.user.id, spaceId, body.names);
    void reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${filename}"`).header('cache-control', 'no-store');
    return archive;
  }

  /** FR-134: one entity as a spreadsheet. */
  @Post('spaces/:id/export/:entity')
  @HttpCode(HttpStatus.OK)
  async csv(
    @CurrentSession() auth: ActiveSession,
    @Param('id', SpaceId) spaceId: string,
    @Param('entity') entity: string,
    @Body() body: ExportDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Buffer> {
    const parsed = z.enum(CSV_ENTITIES).safeParse(entity.replace(/\.csv$/, ''));
    if (!parsed.success) {
      void reply.status(HttpStatus.NOT_FOUND);
      return Buffer.from(JSON.stringify({ error: { code: 'not_found', message: 'No such export.' } }));
    }
    const data = await this.exports.csv(auth.user.id, spaceId, parsed.data as CsvEntity, body.names);
    void reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${parsed.data}.csv"`).header('cache-control', 'no-store');
    return data;
  }
}

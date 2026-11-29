import { Controller, Get, HttpStatus, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { DGII_FORMATS, type DgiiFormat } from '@ufe/shared';
import type { FastifyReply } from 'fastify';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { Requires } from '../commercial/requires';
import { DgiiFormatsService, DgiiFormatView } from './dgii-formats.service';

const PeriodSchema = z.object({ period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/) });
class PeriodDto extends createZodDto(PeriodSchema) {}
const Id = new ParseUUIDPipe({ version: '4' });

function format(value: string): DgiiFormat {
  if (!(DGII_FORMATS as readonly string[]).includes(value)) throw new AppError(HttpStatus.NOT_FOUND, 'format_not_found', 'UFE builds the 606 and the 607.');
  return value as DgiiFormat;
}

/** The DGII formats 606 and 607 for a month, as a draft file to check and send yourself. */
@Requires('business')
@Controller('spaces/:id/dgii-formats')
export class DgiiFormatsController {
  constructor(private readonly formats: DgiiFormatsService) {}

  @Get(':format')
  async preview(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('format') f: string, @Query() q: PeriodDto): Promise<{ file: DgiiFormatView }> {
    return { file: await this.formats.build(auth.user.id, spaceId, format(f), q.period) };
  }

  /** The TXT itself, named as the DGII's tool names its files: the format, the RNC and the period. */
  @Get(':format/file')
  async file(@CurrentSession() auth: ActiveSession, @Param('id', Id) spaceId: string, @Param('format') f: string, @Query() q: PeriodDto, @Res({ passthrough: true }) reply: FastifyReply): Promise<string> {
    const built = await this.formats.build(auth.user.id, spaceId, format(f), q.period);
    void reply
      .header('content-type', 'text/plain; charset=utf-8')
      .header('content-disposition', `attachment; filename="DGII_F_${built.format}_${built.taxId}_${q.period.replace('-', '')}.TXT"`)
      .header('cache-control', 'private, no-store');
    return built.text;
  }
}

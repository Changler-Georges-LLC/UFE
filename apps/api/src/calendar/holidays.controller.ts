import { Controller, Get, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { Public } from '../auth/session.guard';
import { HolidaysService, HolidayView } from './holidays.service';

const YearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) });
class YearQueryDto extends createZodDto(YearQuery) {}

/** The Dominican holidays of a year, each with where it was read — open to anyone. */
@Controller('holidays')
export class HolidaysController {
  constructor(private readonly holidays: HolidaysService) {}

  @Public()
  @Get()
  async list(@Query() q: YearQueryDto): Promise<{ year: number; published: boolean; holidays: HolidayView[] }> {
    const list = await this.holidays.between(`${q.year}-01-01`, `${q.year}-12-31`);
    return { year: q.year, published: list.length > 0, holidays: list };
  }
}

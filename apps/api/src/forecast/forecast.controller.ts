import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { AppError } from '../common/errors';
import { Forecast, ForecastService } from './forecast.service';
import { ScenariosService, ScenarioView } from './scenarios.service';

const Uuid = new ParseUUIDPipe({ version: '4' });
const ID = /^[a-z_]+(:[a-z]+)?(:[0-9a-f-]{36}|:none)?$/;

/**
 * `exclude=a,b` leaves inputs out; `scale=a=80,b=120` scales them by a percentage (0–300). An input's id is
 * its kind, then what it is about.
 */
export function parseOverrides(exclude?: string, scale?: string): { exclude: string[]; scale: Record<string, number> } {
  const ids = (exclude ?? '').split(',').filter(Boolean);
  const pairs = (scale ?? '').split(',').filter(Boolean);
  const out: Record<string, number> = {};
  for (const p of pairs) {
    const at = p.lastIndexOf('=');
    const id = p.slice(0, at);
    const percent = Number(p.slice(at + 1));
    if (at < 1 || !ID.test(id) || !Number.isInteger(percent) || percent < 0 || percent > 300) throw invalid();
    out[id] = percent;
  }
  if (ids.some((i) => !ID.test(i))) throw invalid();
  return { exclude: ids, scale: out };
}

const invalid = () => new AppError(HttpStatus.BAD_REQUEST, 'override_invalid', 'Exclude inputs by id; scale them by id=percent, 0 to 300.');

/** E29 / US-125: where the money is headed, with the baseline beside it and every assumption named. */
@Controller('spaces/:id/forecast')
export class ForecastController {
  constructor(private readonly forecasts: ForecastService) {}

  @Get()
  async forecast(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Uuid) spaceId: string,
    @Query('months') months?: string,
    @Query('exclude') exclude?: string,
    @Query('scale') scale?: string,
  ): Promise<Forecast> {
    const n = months === undefined ? 3 : Number(months);
    if (!Number.isInteger(n) || n < 1 || n > 12) throw new AppError(HttpStatus.BAD_REQUEST, 'months_invalid', 'Look 1 to 12 months ahead.');
    return this.forecasts.forecast(auth.user.id, spaceId, { months: n, ...parseOverrides(exclude, scale) });
  }
}

const AssumptionId = z.string().regex(ID);
const Overrides = {
  months: z.number().int().min(1).max(12).optional(),
  exclude: z.array(AssumptionId).max(100).optional(),
  scale: z.record(AssumptionId, z.number().int().min(0).max(300)).optional(),
  note: z.string().trim().min(1).max(300).optional(),
};
export const ScenarioSchema = z.object({ name: z.string().trim().min(1).max(80), ...Overrides }).strict();
export class ScenarioDto extends createZodDto(ScenarioSchema) {}
export const ScenarioVersionSchema = z.object(Overrides).strict();
export class ScenarioVersionDto extends createZodDto(ScenarioVersionSchema) {}

/** E29 / US-127: scenarios saved, versioned and held against what happened. */
@Controller('spaces/:id/scenarios')
export class ScenariosController {
  constructor(private readonly scenarios: ScenariosService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string): Promise<{ scenarios: ScenarioView[] }> {
    return { scenarios: await this.scenarios.list(auth.user.id, spaceId) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(@CurrentSession() auth: ActiveSession, @Param('id', Uuid) spaceId: string, @Body() body: ScenarioDto): Promise<{ scenarios: ScenarioView[] }> {
    return { scenarios: await this.scenarios.create(auth.user, spaceId, body) };
  }

  @Post(':scenarioId/versions')
  @HttpCode(HttpStatus.CREATED)
  async version(
    @CurrentSession() auth: ActiveSession,
    @Param('id', Uuid) spaceId: string,
    @Param('scenarioId', Uuid) scenarioId: string,
    @Body() body: ScenarioVersionDto,
  ): Promise<{ scenarios: ScenarioView[] }> {
    return { scenarios: await this.scenarios.addVersion(auth.user, spaceId, scenarioId, body) };
  }
}

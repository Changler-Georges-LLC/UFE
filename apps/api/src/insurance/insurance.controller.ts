import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CLAIM_STATUSES, POLICY_KINDS, PREMIUM_CADENCES } from '@ufe/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { InsuranceService, PolicyView } from './insurance.service';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const minor = z.string().regex(/^\d{1,15}$/).nullable().default(null);
const text = (max: number) => z.string().trim().max(max).nullable().default(null);
/** FR-260: nowhere to put an estimated payout or a reading of an exclusion — nothing of the kind is accepted. */
const PolicySchema = z
  .object({
    insurer: z.string().trim().min(1).max(120),
    policyNumber: text(60),
    kind: z.enum(POLICY_KINDS),
    insured: z.string().trim().min(1).max(160),
    coverage: text(2000),
    currency: z.enum(['DOP', 'USD']).default('DOP'),
    sumInsuredMinor: minor,
    premiumMinor: minor,
    premiumCadence: z.enum(PREMIUM_CADENCES).nullable().default(null),
    startsOn: day,
    endsOn: day,
  })
  .strict();
class PolicyDto extends createZodDto(PolicySchema) {}
const RenewSchema = z.object({ startsOn: day.nullable().default(null), endsOn: day }).strict();
class RenewDto extends createZodDto(RenewSchema) {}
const EndSchema = z.object({ endedOn: day }).strict();
class EndDto extends createZodDto(EndSchema) {}
/** FR-259: a status is reported by the person; `source` cannot be chosen — an insurer's comes only from an insurer. */
const ClaimSchema = z
  .object({ claimNumber: text(60), incidentOn: day, description: z.string().trim().min(3).max(1000), status: z.enum(CLAIM_STATUSES).default('filed'), reportedOn: day, note: text(500) })
  .strict();
class ClaimDto extends createZodDto(ClaimSchema) {}
const ReportSchema = z.object({ status: z.enum(CLAIM_STATUSES), reportedOn: day, note: text(500) }).strict();
class ReportDto extends createZodDto(ReportSchema) {}
const uuid = new ParseUUIDPipe({ version: '4' });

/** E25 / US-114: a space's insurance policies, renewals and claims. */
@Controller('spaces/:spaceId/insurance')
export class InsuranceController {
  constructor(private readonly insurance: InsuranceService) {}

  @Get()
  async list(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string): Promise<{ policies: PolicyView[] }> {
    return { policies: await this.insurance.list(auth.user.id, spaceId) };
  }

  @Post()
  async create(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Body() body: PolicyDto): Promise<{ policy: PolicyView }> {
    return { policy: await this.insurance.create(auth.user.id, spaceId, body) };
  }

  @Post(':policyId/renew')
  @HttpCode(HttpStatus.OK)
  async renew(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('policyId', uuid) id: string, @Body() body: RenewDto): Promise<{ policy: PolicyView }> {
    return { policy: await this.insurance.renew(auth.user.id, spaceId, id, body) };
  }

  @Post(':policyId/end')
  @HttpCode(HttpStatus.OK)
  async end(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('policyId', uuid) id: string, @Body() body: EndDto): Promise<{ policy: PolicyView }> {
    return { policy: await this.insurance.end(auth.user.id, spaceId, id, body.endedOn) };
  }

  @Post(':policyId/claims')
  async claim(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('policyId', uuid) id: string, @Body() body: ClaimDto): Promise<{ policy: PolicyView }> {
    return { policy: await this.insurance.claim(auth.user.id, spaceId, id, body) };
  }

  @Post('claims/:claimId/statuses')
  async report(@CurrentSession() auth: ActiveSession, @Param('spaceId', uuid) spaceId: string, @Param('claimId', uuid) id: string, @Body() body: ReportDto): Promise<{ policy: PolicyView }> {
    return { policy: await this.insurance.report(auth.user.id, spaceId, id, body) };
  }
}

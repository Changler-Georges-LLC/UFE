import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentSession } from '../auth/session.guard';
import type { ActiveSession } from '../auth/session.service';
import { SessionService } from '../auth/session.service';
import { ONBOARDING_PATHS, ONBOARDING_STEPS } from '../db/schema';
import { OnboardingService, OnboardingView } from './onboarding.service';

const StartSchema = z.object({ path: z.enum(ONBOARDING_PATHS), spaceName: z.string().trim().min(1).max(80).optional() });
class StartDto extends createZodDto(StartSchema) {}
const StepSchema = z.object({ step: z.enum(ONBOARDING_STEPS) });
class StepDto extends createZodDto(StepSchema) {}

/** US-059: the guided first run. */
@Controller('onboarding')
export class OnboardingController {
  constructor(
    private readonly onboarding: OnboardingService,
    private readonly sessions: SessionService,
  ) {}

  @Get()
  async status(@CurrentSession() auth: ActiveSession): Promise<{ onboarding: OnboardingView }> {
    return { onboarding: await this.onboarding.status(auth.user) };
  }

  /** Choosing the path also makes its space the active one, so every later step writes there. */
  @Post('start')
  @HttpCode(HttpStatus.OK)
  async start(@CurrentSession() auth: ActiveSession, @Body() body: StartDto): Promise<{ onboarding: OnboardingView }> {
    const view = await this.onboarding.start(auth.user, body);
    await this.sessions.setActiveSpace(auth.session.id, view.spaceId!);
    return { onboarding: view };
  }

  @Post('step')
  @HttpCode(HttpStatus.OK)
  async step(@CurrentSession() auth: ActiveSession, @Body() body: StepDto): Promise<{ onboarding: OnboardingView }> {
    return { onboarding: await this.onboarding.goTo(auth.user, body.step) };
  }

  @Post('dismiss')
  @HttpCode(HttpStatus.OK)
  async dismiss(@CurrentSession() auth: ActiveSession): Promise<{ onboarding: OnboardingView }> {
    return { onboarding: await this.onboarding.dismiss(auth.user) };
  }
}

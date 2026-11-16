import { Controller, Get } from '@nestjs/common';
import { Public } from '../auth/session.guard';

@Controller('health')
export class HealthController {
  @Public()
  @Get()
  check(): { status: 'ok' } {
    return { status: 'ok' };
  }
}

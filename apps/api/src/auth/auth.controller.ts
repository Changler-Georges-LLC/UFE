import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { RegisterDto, ResendVerificationDto, VerifyEmailDto } from './auth.dto';
import { RegistrationService, VerifyResult } from './registration.service';

@Controller('auth')
export class AuthController {
  constructor(private readonly registration: RegistrationService) {}

  /** POST /v1/auth/register — queue verification; no space is usable until verified. */
  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  async register(@Body() body: RegisterDto): Promise<{ status: 'verification_pending' }> {
    await this.registration.register(body);
    return { status: 'verification_pending' };
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  verify(@Body() body: VerifyEmailDto): Promise<VerifyResult> {
    return this.registration.verify(body.token);
  }

  @Post('verification/resend')
  @HttpCode(HttpStatus.ACCEPTED)
  async resend(@Body() body: ResendVerificationDto): Promise<{ status: 'verification_pending' }> {
    await this.registration.resend(body.email !== undefined ? { email: body.email } : { token: body.token! });
    return { status: 'verification_pending' };
  }
}

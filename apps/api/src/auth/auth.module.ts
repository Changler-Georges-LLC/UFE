import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MailModule } from '../mail/mail-queue';
import { InvitationResponseController } from '../spaces/invitation-response.controller';
import { InvitationResponseService } from '../spaces/invitation-response.service';
import { SpacesModule } from '../spaces/spaces.module';
import { AuthController } from './auth.controller';
import { PasswordResetService } from './password-reset.service';
import { RateLimitService } from './rate-limit.service';
import { RegistrationService } from './registration.service';
import { OriginGuard, SessionGuard } from './session.guard';
import { SessionService } from './session.service';
import { SignInService } from './sign-in.service';

@Module({
  imports: [MailModule, SpacesModule],
  // Answering an invitation changes the session's active space, so it lives beside the sessions.
  controllers: [AuthController, InvitationResponseController],
  providers: [
    RegistrationService,
    SignInService,
    SessionService,
    PasswordResetService,
    RateLimitService,
    InvitationResponseService,
    // Order matters: the origin check runs before any session is looked up.
    { provide: APP_GUARD, useClass: OriginGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
  exports: [SessionService, RateLimitService],
})
export class AuthModule {}

import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail-queue';
import { AuthController } from './auth.controller';
import { RegistrationService } from './registration.service';

@Module({
  imports: [MailModule],
  controllers: [AuthController],
  providers: [RegistrationService],
})
export class AuthModule {}

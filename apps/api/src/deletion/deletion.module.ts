import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MailModule } from '../mail/mailer';
import { SpacesModule } from '../spaces/spaces.module';
import { AccountDeletionController, DeletionRunController, SpaceDeletionController } from './deletion.controller';
import { DeletionService } from './deletion.service';

/** E12: deleting a space or the whole account (US-068). */
@Module({
  imports: [AuthModule, MailModule, SpacesModule],
  controllers: [AccountDeletionController, SpaceDeletionController, DeletionRunController],
  providers: [DeletionService],
  exports: [DeletionService],
})
export class DeletionModule {}

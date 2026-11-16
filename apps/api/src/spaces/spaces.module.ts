import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail-queue';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { SpacesController } from './spaces.controller';
import { SpacesService } from './spaces.service';

@Module({
  imports: [MailModule],
  controllers: [SpacesController, InvitationsController],
  providers: [SpacesService, InvitationsService],
  exports: [SpacesService, InvitationsService],
})
export class SpacesModule {}

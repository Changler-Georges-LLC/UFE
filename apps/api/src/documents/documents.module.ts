import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { AttachmentsService } from './attachments.service';
import { DocumentsController } from './documents.controller';
import { EvidenceService } from './evidence.service';

/** E11: documents that stay attached to what they prove (US-062; links and search follow in US-064). */
@Module({
  imports: [SpacesModule],
  controllers: [DocumentsController],
  providers: [AttachmentsService, EvidenceService],
  exports: [AttachmentsService],
})
export class DocumentsModule {}

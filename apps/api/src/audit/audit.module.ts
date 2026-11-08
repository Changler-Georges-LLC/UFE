import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';

/** E12: the audit trail (US-067). Written by the database on every change; read here by the owner. */
@Module({
  imports: [SpacesModule],
  controllers: [AuditController],
  providers: [AuditService],
})
export class AuditModule {}

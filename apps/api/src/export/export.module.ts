import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { ExportController } from './export.controller';
import { ExportService } from './export.service';
import { RestoreService } from './restore.service';

/** E12: taking everything with you (US-065); bringing it back (US-066). */
@Module({
  imports: [SpacesModule],
  controllers: [ExportController],
  providers: [ExportService, RestoreService],
  exports: [ExportService],
})
export class ExportModule {}

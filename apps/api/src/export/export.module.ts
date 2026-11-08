import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { ExportController } from './export.controller';
import { ExportService } from './export.service';

/** E12: taking everything with you (US-065); re-importing it follows (US-066). */
@Module({
  imports: [SpacesModule],
  controllers: [ExportController],
  providers: [ExportService],
  exports: [ExportService],
})
export class ExportModule {}

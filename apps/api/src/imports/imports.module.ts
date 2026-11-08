import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { ImportsController } from './imports.controller';
import { FileImportService } from './file-import.service';
import { NotebookService } from './notebook.service';

/** E11: import paths (FR-121). The notebook page first; spreadsheets and bank files follow. */
@Module({
  imports: [SpacesModule],
  controllers: [ImportsController],
  providers: [NotebookService, FileImportService],
})
export class ImportsModule {}

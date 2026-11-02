import { Module } from '@nestjs/common';
import { SpacesModule } from '../spaces/spaces.module';
import { LedgerController } from './ledger.controller';
import { LedgerService } from './ledger.service';

@Module({
  imports: [SpacesModule],
  controllers: [LedgerController],
  providers: [LedgerService],
})
export class LedgerModule {}

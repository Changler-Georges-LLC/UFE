import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { SpacesModule } from '../spaces/spaces.module';
import { PettyCashController } from './petty-cash.controller';
import { PettyCashService } from './petty-cash.service';

/** US-049: its own module, since it opens accounts through the ledger (which itself uses the business module). */
@Module({
  imports: [SpacesModule, LedgerModule],
  controllers: [PettyCashController],
  providers: [PettyCashService],
})
export class PettyCashModule {}

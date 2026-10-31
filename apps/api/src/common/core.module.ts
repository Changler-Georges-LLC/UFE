import { Global, Module } from '@nestjs/common';
import { ENV, loadEnv } from '../config/env';
import { Clock, SystemClock } from './clock';

@Global()
@Module({
  providers: [
    { provide: ENV, useFactory: () => loadEnv() },
    { provide: Clock, useClass: SystemClock },
  ],
  exports: [ENV, Clock],
})
export class CoreModule {}

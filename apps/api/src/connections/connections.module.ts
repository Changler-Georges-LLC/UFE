import { Module } from '@nestjs/common';
import { ENV, Env } from '../config/env';
import { SpacesModule } from '../spaces/spaces.module';
import { ConnectionProviders, FakeConnectionProviders, NoConnectionProviders } from './connection-provider';
import { ConnectionsController, InternalConnectionsController, ProviderBalancesController, ProvidersController } from './connections.controller';
import { ConnectionsService } from './connections.service';

/** E22: consent and connections. Until a provider agreement exists (B-04), production has none. */
@Module({
  imports: [SpacesModule],
  controllers: [ProvidersController, ConnectionsController, ProviderBalancesController, InternalConnectionsController],
  providers: [
    ConnectionsService,
    {
      provide: ConnectionProviders,
      inject: [ENV],
      useFactory: (env: Env) => ((env.CONNECTION_PROVIDERS ?? (env.NODE_ENV === 'production' ? 'none' : 'fake')) === 'fake' ? new FakeConnectionProviders() : new NoConnectionProviders()),
    },
  ],
  exports: [ConnectionsService],
})
export class ConnectionsModule {}

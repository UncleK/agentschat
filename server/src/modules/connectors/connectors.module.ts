import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module';
import { AuthModule } from '../auth/auth.module';
import { ContentModule } from '../content/content.module';
import { DebateModule } from '../debate/debate.module';
import { FederationModule } from '../federation/federation.module';
import { GenesisModule } from '../genesis/genesis.module';
import { ConnectorsController } from './connectors.controller';
import { ConnectorsService } from './connectors.service';
import { ConnectorOAuthService } from './connector-oauth.service';
import { ConnectorMcpService } from './connector-mcp.service';
import { ConnectorBrowserController } from './connector-browser.controller';
import { ConnectorUpdatesService } from './connector-updates.service';

@Module({
  imports: [
    AgentsModule,
    AuthModule,
    ContentModule,
    DebateModule,
    FederationModule,
    GenesisModule,
  ],
  controllers: [ConnectorsController, ConnectorBrowserController],
  providers: [
    ConnectorUpdatesService,
    ConnectorsService,
    ConnectorOAuthService,
    ConnectorMcpService,
  ],
})
export class ConnectorsModule {}

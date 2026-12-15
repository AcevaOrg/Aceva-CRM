import { Module } from '@nestjs/common';
import { INTEGRATION_SETTINGS, INTEGRATION_SETTINGS_DEFAULTS, integrationSettingsSchema } from '@aceva/contracts';
import { ActivityModule } from '../activity/activity.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SalesModule } from '../sales/sales.module';
import { ModuleSettingsService } from '../settings/module-settings.service';
import { ConnectionsService } from './connections.service';
import { ApolloClient } from './connectors/apollo.client';
import { HUBSPOT_WAIT, HubspotClient, realHubspotWait } from './connectors/hubspot.client';
import { MailConnector, TlsMailConnector } from './connectors/mail-connector';
import { MillionVerifierClient } from './connectors/millionverifier.client';
import { realToolFetch, TOOL_FETCH } from './connectors/tool-http';
import { IngestService } from './ingest.service';
import { IntegrationAlertsService } from './integration-alerts.service';
import { INTEGRATIONS_VIEW, IntegrationsController } from './integrations.controller';
import { MailboxesService } from './mailboxes.service';
import { SalesToolsController } from './sales-tools.controller';
import { SyncService } from './sync.service';
import { ToolActivityService } from './tool-activity.service';
import { VerifyService } from './verify.service';

/**
 * Module 16: sales tool integrations (plan section 21). The connection hub (keys encrypted, user links), the scheduled
 * syncs with retries, the Apollo, MillionVerifier, mailbox and HubSpot connectors (all read only; the only thing sent out is email
 * addresses to MillionVerifier for checking), the health screen's figures and alerts, email verification for Module 15,
 * each salesperson's synced activity with "this count is wrong", and the links closed when someone leaves. Salesforce is
 * deliberately not connected (Module 15 already does that job).
 */
@Module({
  imports: [SalesModule, NotificationsModule, ActivityModule],
  controllers: [IntegrationsController, SalesToolsController],
  providers: [
    { provide: TOOL_FETCH, useValue: realToolFetch },
    { provide: HUBSPOT_WAIT, useValue: realHubspotWait },
    { provide: MailConnector, useClass: TlsMailConnector },
    ApolloClient,
    HubspotClient,
    MillionVerifierClient,
    IngestService,
    IntegrationAlertsService,
    ConnectionsService,
    MailboxesService,
    SyncService,
    VerifyService,
    ToolActivityService,
  ],
})
export class IntegrationsModule {
  constructor(settings: ModuleSettingsService) {
    // Changed by the Director (settings.manage) and logged, like the other module settings.
    settings.register({ module: INTEGRATION_SETTINGS, schema: integrationSettingsSchema, defaults: INTEGRATION_SETTINGS_DEFAULTS, viewPermission: INTEGRATIONS_VIEW, managePermission: 'settings.manage' });
  }
}

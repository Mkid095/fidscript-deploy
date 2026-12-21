import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '@/modules/auth/auth.module';
import { ProjectsModule } from '@/modules/projects/projects.module';
import { RealtimeModule } from '@/modules/realtime/realtime.module';
import { RedisModule } from '@/modules/redis/redis.module';
import { DomainsModule } from '@/modules/domains/domains.module';
import { QueuesModule } from '@/modules/queues/queues.module';
import { StorageModule } from '@/modules/storage/storage.module';
import { InfrastructureModule } from '@/modules/infrastructure/infrastructure.module';

import { EmailDomainController } from './controllers/email-domain.controller';
import { EmailMailboxController } from './controllers/email-mailbox.controller';
import { EmailAliasController } from './controllers/email-alias.controller';
import { EmailSenderIdentityController } from './controllers/email-sender-identity.controller';
import { EmailApiKeyController } from './controllers/email-api-key.controller';
import { EmailMessageController } from './controllers/email-message.controller';
import { EmailResendController } from './controllers/email-resend.controller';
import { EmailMessagesTransferController } from './controllers/email-messages-transfer.controller';
import { EmailMessageListController } from './controllers/email-message-list.controller';
import { EmailTemplateController } from './controllers/email-template.controller';
import { EmailTemplateActionController } from './controllers/email-template-action.controller';
import { EmailCatchAllController } from './controllers/email-catch-all.controller';
import { EmailInboundController } from './controllers/email-inbound.controller';
import { EmailEventsController } from './controllers/email-events.controller';
import { PlatformMailboxController } from './controllers/platform-mailbox-message.controller';
import { PlatformAdminMailController } from './controllers/platform-admin-mail.controller';
import { AttachmentConfigController } from './controllers/attachment-config.controller';
import { MailConnectionController } from './controllers/email-connection.controller';
import { EmailTrackingController } from './controllers/email-tracking.controller';
import { EmailWebhookSubscriptionController } from './controllers/email-webhook-subscription.controller';
import { EmailAnalyticsController } from './controllers/email-analytics.controller';
import { EmailStatusController } from './controllers/email-status.controller';
import { EmailActivationController } from './controllers/email-activation.controller';
import { EmailReputationController } from './controllers/email-reputation.controller';
import { EmailOpsController } from './controllers/email-ops.controller';

import { emailProviders } from './email-module.providers';

@Module({
  imports: [
    // forwardRef: the domains module's repair pipeline uses the email
    // module's DNS writer (MailDnsService) as the source of truth, so the
    // two import each other and both declare the edge as forwardRef.
    forwardRef(() => DomainsModule),
    forwardRef(() => QueuesModule),
    forwardRef(() => StorageModule),
    InfrastructureModule,
    forwardRef(() => AuthModule),
    // forwardRef: the projects module reaches back into this cluster
    // (through deployments, which it imports for the purge path), so a
    // hard import would leave a binding undefined mid-cycle.
    forwardRef(() => ProjectsModule),
    RealtimeModule,
    RedisModule,
  ],
  controllers: [
    EmailDomainController, EmailMailboxController, EmailAliasController,
    EmailSenderIdentityController, EmailApiKeyController, EmailMessageController,
    EmailResendController,
    EmailMessagesTransferController,
    EmailMessageListController, EmailTemplateController, EmailTemplateActionController,
    EmailCatchAllController, EmailInboundController, EmailEventsController,
    PlatformMailboxController, PlatformAdminMailController, AttachmentConfigController,
    MailConnectionController, EmailTrackingController, EmailWebhookSubscriptionController,
    EmailAnalyticsController, EmailStatusController, EmailActivationController,
    EmailReputationController, EmailOpsController,
  ],
  providers: emailProviders,
  exports: emailProviders,
})
export class EmailModule {}

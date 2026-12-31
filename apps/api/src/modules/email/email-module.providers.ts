/**
 * Email module provider list — single source of truth for the
 * providers/exports arrays on EmailModule. Kept separate from
 * `email.module.ts` so the module file stays under the 150-line limit.
 */
import { IEmailProvider, EMAIL_PROVIDER } from './providers/i-email-provider';
import { StalwartEmailProvider } from './providers/stalwart-email.provider';
import { MailDnsService } from './dns/mail-dns.service';
import { DkimService } from './dns/dkim.service';
import { EmailDnsWatchService } from './services/email-dns-watch.service';
import { EmailBlocklistSweepService } from './services/email-blocklist-sweep.service';
import { SmtpSendService } from './smtp/smtp-send.service';
import { SmtpSendPrecheckService } from './smtp/smtp-send-precheck.service';
import { StalwartJmapService } from './stalwart/stalwart-core.service';
import { StalwartAccountService } from './stalwart/stalwart-account.service';
import { StalwartIdentityService } from './stalwart/stalwart-identity.service';
import { StalwartMtaSetupService } from './stalwart/stalwart-mta-setup.service';
import { StalwartMtaHostnameService } from './stalwart/stalwart-mta-hostname.service';
import { StalwartEventWebhookSetupService } from './stalwart/stalwart-event-webhook-setup.service';
import { StalwartDomainTlsService } from './stalwart/stalwart-domain-tls.service';
import { PlatformMailService } from './platform-mail.service';
import { MailConsoleService } from './services/mail-console.service';

import { EmailDomainService } from './services/domain.service';
import { EmailActivationService } from './services/email-activation.service';
import { EmailActivationQueueService } from './services/email-activation-queue.service';
import { EmailActivationWorkerService } from './services/email-activation-worker.service';
import { EmailActivationSweeperService } from './services/email-activation-sweeper.service';
import { EmailAutoIntegrationService } from './services/email-auto-integration.service';
import { EmailMailboxService, MailboxCrudService, MailboxAccessService } from './services/mailbox-split-index';
import { EmailAliasService } from './services/alias.service';
import { EmailSenderIdentityService } from './services/sender-identity.service';
import { EmailApiKeyService } from './services/api-key.service';
import { EmailMessageService } from './services/message.service';
import { EgressService } from './services/email-egress.service';
import {
  EmailTemplateService, EmailTemplateCrudService, EmailTemplateRenderService,
} from './services/email-template-split-index';
import {
  EmailTrackingService, EmailTrackingStoreService,
} from './services/email-tracking-split-index';
import { EmailMetricsService } from './services/email-metrics.service';
import { BounceParserService, BounceRuleMatcherService } from './services/bounce-split-index';
import {
  EmailWebhookSubscriptionService, EmailWebhookSubscriptionCrudService, EmailWebhookDispatchService,
} from './services/email-webhook-split-index';
import { WebhookSignatureService } from './services/webhook-signature.service';
import { WebmailSsoService } from './services/webmail-sso.service';
import { EmailInboundService } from './services/inbound.service';
import { EmailCatchallCrudService } from './services/email-catchall-crud.service';
import { EmailCatchallDeliveryService } from './services/email-catchall-delivery.service';
import { BounceHandlerService } from './services/bounce-handler.service';
import { StalwartEventWebhookService } from './services/stalwart-event-webhook.service';
import { EmailWarmupService } from './services/email-warmup.service';
import { DkimRotationService } from './services/dkim-rotation.service';
import { EmailHealthService } from './services/email-health.service';
import { RateLimitService } from './services/rate-limit.service';
import {
  EmailRateLimitService, EmailRateLimitStoreService, EmailRateLimitCheckerService,
} from './services/email-rate-limit-split-index';
import { MailboxCleanupService } from './services/mailbox-cleanup.service';
import { DomainCleanupService } from './services/domain-cleanup.service';
import { WebhookService } from './services/webhook.service';
import { EmailMailboxListService } from './services/email-mailbox-crud.service';
import { EmailBootstrapService } from './services/email-bootstrap.service';
import {
  PlatformMailboxMessageService, PlatformMailboxMessageQueryService,
  PlatformMailboxMessageQueryHelpers, PlatformMailboxMessageActionService,
  PlatformMailboxJmapClientService,
} from './services/platform-mailbox-split-index';
import {
  AttachmentConfigService, AttachmentConfigCrudService, AttachmentConfigValidationService,
} from './services/attachment-config-split-index';
import {
  AttachmentStorageService, AttachmentStorageS3Service, AttachmentExtractInboundService,
} from './services/attachment-storage-split-index';
import { EmailAttachmentListener } from './services/attachment-event-listener.service';
import {
  EmailSyncService, EmailSyncPullService, EmailSyncStateService,
  EmailSyncBroadcastService, EmailSyncEmailMapperService,
  EmailSyncMessageStoreService, EmailSyncPollService,
} from './services/email-sync-split-index';
import { EmailSendQueueService, EmailSendWorkerService } from './services/queue/email-send-split-index';
import { EmailIdempotencyService, IdempotencyStoreService } from './services/idempotency-split-index';
import { EmailReputationService, EmailReputationStoreService } from './services/email-reputation-split-index';
import { AbuseDetectionService, AbuseDetectionStoreService } from './services/abuse-detection-split-index';
import { EmailAuditService } from './services/email-audit.service';
import { ConversationService, ConversationStoreService } from './services/conversation-split-index';
import { RetentionPolicyService } from './services/retention-policy.service';
import { LegalHoldService } from './services/legal-hold.service';
import { EmailBrandIdentityService } from './services/brand-identity.service';
import { EmailOutboxArchiveService } from './services/email-outbox-archive.service';

export const emailProviders = [
  EmailDomainService, EmailMailboxService, MailboxCrudService, MailboxAccessService,
  EmailAliasService, EmailSenderIdentityService, EmailApiKeyService, EmailMessageService,
  EmailTemplateService, EmailTemplateCrudService, EmailTemplateRenderService,
  EmailTrackingService, EmailTrackingStoreService, EmailMetricsService,
  BounceParserService, BounceRuleMatcherService,
  EmailWebhookSubscriptionService, EmailWebhookSubscriptionCrudService, EmailWebhookDispatchService,
  EmailInboundService,
  WebhookSignatureService, WebmailSsoService, EmailCatchallCrudService, EmailCatchallDeliveryService, SmtpSendService, SmtpSendPrecheckService,
  EgressService,
  BounceHandlerService, StalwartEventWebhookService, RateLimitService,
  EmailRateLimitService, EmailRateLimitStoreService, EmailRateLimitCheckerService,
  MailboxCleanupService, DomainCleanupService,
  MailDnsService, DkimService, EmailDnsWatchService, EmailBlocklistSweepService,
  EmailActivationService, EmailActivationQueueService, EmailActivationWorkerService,
  EmailActivationSweeperService,
  EmailAutoIntegrationService,
  StalwartJmapService, StalwartAccountService, StalwartIdentityService,
  StalwartMtaSetupService, StalwartMtaHostnameService, StalwartEventWebhookSetupService, StalwartDomainTlsService,
  StalwartEmailProvider, { provide: EMAIL_PROVIDER, useExisting: StalwartEmailProvider },
  EmailWarmupService, DkimRotationService, EmailHealthService,
  WebhookService, EmailMailboxListService, EmailBootstrapService, PlatformMailService, MailConsoleService,
  PlatformMailboxMessageService, PlatformMailboxMessageQueryService, PlatformMailboxMessageQueryHelpers,
  PlatformMailboxMessageActionService, PlatformMailboxJmapClientService,
  AttachmentConfigService, AttachmentConfigCrudService, AttachmentConfigValidationService,
  AttachmentStorageService, AttachmentStorageS3Service, AttachmentExtractInboundService,
  EmailAttachmentListener,
  EmailSyncService, EmailSyncPullService, EmailSyncStateService, EmailSyncBroadcastService,
  EmailSyncEmailMapperService, EmailSyncMessageStoreService, EmailSyncPollService,
  EmailSendQueueService, EmailSendWorkerService,
  EmailOutboxArchiveService,
  EmailIdempotencyService, IdempotencyStoreService,
  EmailReputationService, EmailReputationStoreService,
  AbuseDetectionService, AbuseDetectionStoreService,
  EmailAuditService, ConversationService, ConversationStoreService,
  RetentionPolicyService, LegalHoldService,
  EmailBrandIdentityService,
];

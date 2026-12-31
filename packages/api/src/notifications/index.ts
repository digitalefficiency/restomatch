export * from './types';
export { DEDUPE_INDEX_PREDICATE, enqueueNotification, markSent, markFailed, markSkippedNoProvider, storedPayload } from './outbox';
export { MockWhatsAppNotifier } from './whatsapp';
export { WhatsAppCloudNotifier, type WhatsAppCloudConfig } from './whatsappCloud';
export { MockPushNotifier } from './push';
export { EmailNotifier } from './email';
export { makeResendDispatcher, ResendEmailNotifier, type ResendConfig } from './resend';
export {
  renderEmail,
  ilsSpan,
  emailLink,
  emailCodeHtml,
  emailNoteHtml,
  EMAIL_COLORS,
  magicLinkEmail,
  passwordResetEmail,
  inviteEmail,
  supplierDelayEmail,
  orderNotPlacedEmail,
  approvalNeededEmail,
  weeklyLeakReportEmail,
  endOfDayReportEmail,
  invoiceOcrFailedEmail,
  taskNoticeEmail,
  DECISION_COPY,
  type RenderedEmail,
  type EmailLocale,
  type EmailLayout,
} from './templates';
export { EMAIL_COPY, fill as fillEmailCopy, type EmailCopy, type CopyShape } from './copy';
export {
  recipientsForRestaurant,
  MANAGER_ROLES,
  type Recipient,
} from './recipients';
export {
  createNotifiers,
  createEmailNotifier,
  createWhatsAppNotifier,
  createPushNotifier,
  isResendConfigured,
  isWhatsAppCloudConfigured,
  type Notifiers,
  type NotifierFactoryEnv,
} from './factory';
export * from './send';

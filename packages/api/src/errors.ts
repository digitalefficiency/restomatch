import { TRPCError } from '@trpc/server';

/**
 * Stable, machine-readable domain error codes ("appCode").
 *
 * Router messages stay human Hebrew (logs, legacy callers), but clients must
 * never key off message text: every known domain error carries one of these
 * codes, exposed to tRPC clients as `error.data.appCode` by the errorFormatter
 * in trpc.ts (and readable server-side as `error.cause.appCode`).
 */
export const APP_ERROR_CODES = [
  'team.alreadyMember',
  'team.pendingInvite',
  'team.inviteNotFound',
  'team.resendPendingOnly',
  'team.memberNotFound',
  'team.lastOwner',
  'team.inviteUsed',
  'team.inviteExpired',
  'team.userNotFound',
  'team.inviteWrongEmail',
  'onboarding.accountGone',
  'signup_closed',
  'settings.invalidTimezone',
  'settings.noChanges',
  'dsr.soleOwner',
  'admin.lastOwner',
  'admin.notFound',
  'admin.noSubscription',
  'admin_requires_2fa',
  'subscription.inactive',
  'quota.exceeded',
  'entitlement.required',
  'auth.unauthorized',
  'auth.forbidden',
  'capability.required',
  'input.invalid',
  'invoice.numberTaken',
  // G-08 hold: a manual re-match while an invoice line is still a question.
  'invoice.unlinkedLines',
  'order.unlinkedLines',
  'FEATURE_DISABLED',
  'leakCheck.invalidLink',
  'growth.referralInvalid',
  'growth.referralSelf',
  'growth.referralAlreadyRedeemed',
  'invoice.linesLocked',
  'invoice.receiptOpen',
  'invoice.beingRead',
  // AU-02: someone linked this invoice to a supplier first (params: supplier, role).
  'intake.supplierAlreadySet',
  // AU-10: the option is off for this restaurant; a sender proposal or a copy question that no longer stands.
  'OPTION_OFF',
  'intake.proposalStale',
  'intake.copyStale',
  // G-09: a decision while a page of the invoice still waits in the inbox.
  'invoice.pageQuestionOpen',
  'invoice.partialHeaderClear',
  'invoice.claimInProgress',
  // G-05 lifecycle kernel: a stale or concurrent move (params: currentStatus,
  // actorName, at, machine, event, entityId) and a refused precondition (params: reason).
  'lifecycle.conflict',
  'lifecycle.refused',
  // AU-01: the owner tried to switch a flag that is admin-only (not on OWNER_TOGGLEABLE).
  'automations.notOwnerToggleable',
  // G-15b: ₪N and above, or a new supplier's first invoice → only the owner approves for
  // payment (owner 11.11). params: reasons ('over_amount,new_supplier'), amount, threshold.
  'payment.ownerApprovalRequired',
  // Goods that arrived with no order: the count is closed; it is not empty; nothing was counted;
  // the delivery changed since the screen was read; the sum is the owner's alone (params: limit);
  // the answer can no longer be taken back.
  'walkIn.countClosed',
  'walkIn.notEmpty',
  'walkIn.nothingCounted',
  'walkIn.stale',
  'walkIn.ownerOnly',
  'walkIn.undoTooLate',
  // The delivery note's number: not one that a month invoice can name; the receipt is closed for the
  // receiving staff; the receipt or the invoice changed since the screen was read.
  'deliveryNote.unreadable',
  'deliveryNote.receiptClosed',
  'deliveryNote.stale',
  // Marking as paid and its undo (payRun/markPaid.ts): the screen is behind, a hold stands, there is
  // no amount to pay, an undo needs a reason, is the owner's, or has no record to go back to.
  'payment.changed',
  'payment.held',
  'payment.noAmount',
  'payment.badDate',
  'payment.reasonRequired',
  'payment.ownerUndo',
  'payment.noRecord',
  // A supplier's bank details (routers/supplierBank.ts): no usable key on the site, details that are not
  // numbers of a possible length, and a change that was replaced by another one meanwhile.
  'bank.keyMissing',
  'bank.notValid',
  'bank.changedAgain',
  // The bank file (payRun/bank/transfers.ts): no institute code, a day out of range, invoices that changed
  // or are already in a file (params: numbers), details of a supplier that cannot go in (params: supplier).
  'bankFile.noCode',
  'bankFile.badDate',
  'bankFile.changed',
  'bankFile.already',
  'bankFile.unreadable',
  'bankFile.doesNotFit',
  'bankFile.setAside',
  // A supplier's credit (recovery/creditUse.ts): nothing of it is left to come off; its document
  // cannot be taken back because it was already used.
  'credit.alreadyUsed',
  'credit.inUse',
] as const;

export type AppErrorCode = (typeof APP_ERROR_CODES)[number];
export type AppErrorParams = Record<string, string | number>;

export function isAppErrorCode(value: unknown): value is AppErrorCode {
  return typeof value === 'string' && (APP_ERROR_CODES as readonly string[]).includes(value);
}

/** The `cause` carried by an appError — duck-typed by clients via `.appCode`. */
export class AppErrorCause extends Error {
  constructor(
    readonly appCode: AppErrorCode,
    readonly appParams?: AppErrorParams,
  ) {
    super(appCode);
    this.name = 'AppErrorCause';
  }
}

/** A TRPCError with a stable appCode (message stays the human Hebrew text). */
export function appError(
  code: TRPCError['code'],
  appCode: AppErrorCode,
  message: string,
  appParams?: AppErrorParams,
): TRPCError {
  return new TRPCError({ code, message, cause: new AppErrorCause(appCode, appParams) });
}

interface ZodLikeIssue {
  params?: { appCode?: unknown };
}

/**
 * Resolve the appCode of any procedure error: an explicit appError cause, an
 * entitlement/quota error, a zod input issue that declares `params.appCode`,
 * or a generic role/auth/input failure. Null = no stable code (callers fall
 * back to the message).
 */
export function resolveAppError(error: TRPCError): { appCode: AppErrorCode; appParams?: AppErrorParams } | null {
  const cause = error.cause as
    | (Error & { appCode?: unknown; appParams?: AppErrorParams; limit?: number | null; issues?: ZodLikeIssue[] })
    | undefined;

  if (cause && isAppErrorCode(cause.appCode)) {
    return { appCode: cause.appCode, ...(cause.appParams ? { appParams: cause.appParams } : {}) };
  }
  if (cause?.name === 'QuotaExceededError') {
    // limit 0 ⇔ inactive subscription (see meterOcrScan); otherwise the cap.
    return cause.limit === 0 || cause.limit == null
      ? { appCode: 'subscription.inactive' }
      : { appCode: 'quota.exceeded', appParams: { limit: cause.limit } };
  }
  if (error.message.startsWith('ENTITLEMENT_REQUIRED:')) {
    return { appCode: 'entitlement.required', appParams: { feature: error.message.slice('ENTITLEMENT_REQUIRED:'.length) } };
  }
  if (cause?.name === 'ZodError' && Array.isArray(cause.issues)) {
    const declared = cause.issues.map((i) => i.params?.appCode).find(isAppErrorCode);
    return { appCode: declared ?? 'input.invalid' };
  }
  if (error.code === 'UNAUTHORIZED') return { appCode: 'auth.unauthorized' };
  if (error.code === 'FORBIDDEN') return { appCode: 'auth.forbidden' };
  return null;
}

/** Generic text shown instead of an unexpected server error's raw message. */
export const GENERIC_INTERNAL_MESSAGE = 'Internal server error';

/**
 * The message a client may see. In production an INTERNAL_SERVER_ERROR without
 * a stable appCode is an unexpected failure (driver/DB/bug) whose raw text can
 * reveal schema, constraint names or SQL — replace it with a generic string.
 * Deliberate errors (any other code, or a coded one) keep their message. Dev
 * keeps everything for debugging.
 */
export function publicErrorMessage(
  error: TRPCError,
  resolved: { appCode: AppErrorCode } | null,
  isProduction: boolean,
): string {
  if (isProduction && error.code === 'INTERNAL_SERVER_ERROR' && !resolved) {
    return GENERIC_INTERNAL_MESSAGE;
  }
  return error.message;
}

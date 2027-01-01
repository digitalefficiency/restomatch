/** AU-04 role briefs: pure builders for the existing schedules (06:00, 09:00, 10:00, 19:00, match). */
export type { BriefContext, BriefLocale, BriefMessage } from './types';
export { briefCopy, type BriefCopy } from './copy';
export { briefIls } from './money';
export { goLink, mailtoLink, waDigits, waMeLink } from './links';
export { briefOptionOn, type BriefOptionKey } from './options';
export { isPerishableSkip, PERISHABLE_CUTOFF_HOUR } from './perishable';
export { receiverMorningBrief, type ReceiverDelivery, type ReceiverMorningInput } from './receiverMorning';
export { consolidatedReceivedBrief, type ConsolidatedReceivedInput } from './consolidatedReceived';
export { EVENING_ROLES, eveningBrief, eveningIntake, eveningLines, type EveningInput, type EveningRole } from './evening';
// AU-12: the per-person evening message, the 24 h / 48 h reminders and the bookkeeper's week.
export { eveningDays } from './eveningDay';
export { endOfDayFigures } from './caught';
export { basisIls, type BasisAgorot } from './money';
export { eveningFacts, eveningInputFor, weekStartOf, type EveningFacts } from './facts';
export { dueWaiting, recordTold, SLA_AUDIT_ACTION, waitingGaps, waitingSections, type WaitingGap } from './waiting';
export { weeklyData, weeklyDigest, weeklyEvening, weeklyPayments, WEEKLY_ROLES, type WeeklyData } from './weekly';
export { allocationBrief } from './allocation';
export { newOrderPath, orderReminderBrief, type OrderReminderInput } from './orderReminder';
export {
  lateTruckManagerBrief,
  lateTruckReceiverBrief,
  lateTruckSupplierText,
  type LateTruckInput,
  type LateTruckManagerMessage,
} from './lateTruck';
export {
  findingIdentity,
  identitySetHash,
  matchAlertBrief,
  newFindingKeys,
  type FindingIdentityInput,
  type MatchAlertInput,
} from './matchAlert';

/**
 * The outbox `payload` every AU-04 send carries: `automationId` (AU-07 KPI hook)
 * and, when the message concerns one invoice, `invoiceId`.
 */
export function briefPayload(msg: { automationId: string; invoiceId?: string }): Record<string, string> {
  return msg.invoiceId ? { automationId: msg.automationId, invoiceId: msg.invoiceId } : { automationId: msg.automationId };
}

/**
 * AU-01 · the catalogue of automations an owner can see and control.
 *
 * Pure data, no DB. Each row says what runs, when (an existing cron slot or an
 * event — never a new schedule), who receives it, whether the message carries
 * ₪, what switches it (a feature flag, an AU option in
 * `restaurants.settings.automations`, or nothing), and how to recognise its
 * runs in `notifications_outbox` for "last run" / "this week".
 *
 * The A-ids are the research catalogue ids (docs/ux/automation); AU-07 counts
 * KPI events by them. Copy (name / what / when / who) lives in the web i18n
 * bundle `messages/automations`, keyed by `key`.
 */
import type { UserRole } from '@restomatch/db';
import { MASAV_LAYOUT_CONFIRMED } from '../payRun/bank/masav';
import { FEATURE_KEYS, OWNER_TOGGLEABLE, featureEnabled, type FeatureKey, type OwnerToggleableKey } from '../lib/features';

/** Option keys (not flag keys): stored in `restaurants.settings.automations`. */
export const AUTOMATION_OPTION_KEYS = [
  'orderReminders',
  'supplierDelays',
  'eveningDigest',
  'receiverBrief',
  // AU-04 (orchestrator 14.11): NEW sends → default OFF.
  'receiverLateNotice',
  'rematchAlerts',
  'recoveryBookkeeper',
  'chaseAcknowledged',
  // AU-13 (A18) price-creep sections: digest + contract expiry default ON (they replace behaviour on main), list diff OFF.
  'priceCreepDigest',
  'contractExpiry',
  'priceListDiff',
  // W3-09 / AU-11 (orchestrator 14.11): the order autopilot. preparedOrderDraft ON since
  // 01.01.2027: the owner approved it and icp-keeper signed it with changes (AU-12: its words, and
  // only for a supplier ordered from in the app within 30 days); backorderDraft ON (an in-app draft only); sendRescue ON (a staff
  // notice only — it never sends anything to a supplier).
  'preparedOrderDraft',
  'backorderDraft',
  'sendRescue',
  // AU-12: the day-old reminder and the bookkeeper's week ON (owner approval 01.01.2027).
  // The allocation countdown (08:15) OFF: a new message, the owner turns it on.
  'slaNudge',
  'weeklyDigest',
  'allocationCountdown',
  // AU-15 (A20): a price accepted three times is proposed as the contract price. ON: it only shows a card.
  'ruleSuggestions',
  // AU-10 (catalogue A15): intake with less handwork. All ON: two only ask a person, the third only holds.
  'senderProposals',
  'crossChannelHold',
  'looseUpload',
  // AU-18: the missing-documents list on the 8th. OFF: a new message, the owner turns it on.
  'missingDocsReport',
  // AU-19: the bank file. OFF; its row below appears with MASAV_LAYOUT_CONFIRMED, since until a person
  // confirms the layout with a bank no restaurant may be offered it.
  'masavFile',
] as const;
export type AutomationOptionKey = (typeof AUTOMATION_OPTION_KEYS)[number];

/** AU-12 (AD6): the restaurant's own bookkeeper gets the week unless the owner turns it off. */
export const WEEKLY_DIGEST_DEFAULT = true;

export type AutomationControl =
  | { kind: 'flag'; flag: FeatureKey }
  | { kind: 'option'; option: AutomationOptionKey; default: boolean }
  | { kind: 'always' };

/** Existing Asia/Jerusalem slots (cron.ts) or an event / view-only surface. */
export type AutomationSlot =
  | '06:00'
  | '07:00'
  | '08:15'
  | '08:30'
  | '09:00'
  | '10:00'
  | '19:00'
  | 'Sun 08:00'
  | '8th 08:00'
  | '10th 07:45'
  | 'event'
  | 'view';

/**
 * How a row's runs are recognised in `notifications_outbox`. A plain prefix is
 * not enough on today's producers (match alerts have no dedupe key; late trucks
 * share `po:` with the PO "placed" send), so each row names its own matcher.
 * `none` = no reliable matcher yet → the UI says "עוד לא נמדד".
 */
export type OutboxKeyMatch = { kind: 'prefix'; prefix: string } | { kind: 'like'; like: string };
export type OutboxMatch =
  | OutboxKeyMatch
  /** Any of these key matchers: a producer whose key format changed counts its historic rows too. */
  | { kind: 'anyOf'; matchers: ReadonlyArray<OutboxKeyMatch> }
  | { kind: 'relatedEntityType'; type: string }
  | { kind: 'none' };

export interface AutomationDef {
  /** Research-catalogue id (KPI key for AU-07). */
  id: string;
  /** Stable row key (i18n key, URL-safe). */
  key: string;
  control: AutomationControl;
  slot: AutomationSlot;
  audience: ReadonlyArray<UserRole>;
  /** The message / surface shows ₪ amounts. Never true for a receiver-only row. */
  carriesIls: boolean;
  outboxMatch: OutboxMatch;
  /** Inactive (whatever its switch says) until this flag is on — e.g. WhatsApp ingest. */
  requires?: FeatureKey;
}

/** AU-19: shown once the layout of the file is confirmed (payRun/bank/masav.ts). */
export const MASAV_ROW: AutomationDef = {
  id: 'A24',
  key: 'masavFile',
  control: { kind: 'option', option: 'masavFile', default: false },
  slot: 'view',
  audience: ['owner', 'manager', 'bookkeeper'],
  carriesIls: true,
  outboxMatch: { kind: 'none' },
};

export const AUTOMATIONS: ReadonlyArray<AutomationDef> = [
  {
    id: 'A3',
    key: 'priceAlerts',
    control: { kind: 'flag', flag: 'priceAlerts' },
    slot: '07:00',
    audience: ['owner', 'manager'],
    carriesIls: true,
    outboxMatch: { kind: 'prefix', prefix: 'price-alert:' },
  },
  {
    id: 'A8',
    key: 'recovery',
    control: { kind: 'flag', flag: 'recovery' },
    slot: '08:30',
    audience: ['owner', 'manager'],
    carriesIls: true,
    outboxMatch: { kind: 'prefix', prefix: 'recovery-reminder:' },
  },
  {
    id: 'A9',
    key: 'monthlyReport',
    control: { kind: 'flag', flag: 'monthlyReport' },
    slot: '10th 07:45',
    audience: ['owner', 'manager'],
    carriesIls: true,
    outboxMatch: { kind: 'prefix', prefix: 'monthly-report:' },
  },
  {
    id: 'A10',
    key: 'vatAtRisk',
    control: { kind: 'flag', flag: 'vatAtRisk' },
    slot: 'view',
    audience: ['owner', 'bookkeeper'],
    carriesIls: true,
    outboxMatch: { kind: 'none' },
  },
  {
    id: 'A5',
    key: 'orderReminders',
    control: { kind: 'option', option: 'orderReminders', default: true },
    slot: '09:00',
    // The job e-mails the chef too (ORDER_REMINDER_ROLES; the chef orders directly).
    audience: ['owner', 'manager', 'chef'],
    carriesIls: false,
    // AU-04: the job dedupes on `au:A5:<rid>:<userId>:<sid>:<day>`.
    outboxMatch: { kind: 'prefix', prefix: 'au:A5:' },
  },
  {
    id: 'A6',
    key: 'supplierDelays',
    // AU-04: supplierDelays.ts honours the option. Default ON: every tenant already gets
    // the late-truck mail today (continuity). Its day-1 receiver notice is a NEW send on
    // its own switch (A6b receiverLateNotice, default OFF).
    control: { kind: 'option', option: 'supplierDelays', default: true },
    slot: '10:00',
    audience: ['owner', 'manager'],
    carriesIls: false,
    // Historic `po:<id>:late:d<n>:<email>` rows + AU-04's `au:A6:d<n>:…` keys.
    outboxMatch: {
      kind: 'anyOf',
      matchers: [
        { kind: 'like', like: 'po:%:late:%' },
        { kind: 'prefix', prefix: 'au:A6:' },
      ],
    },
  },
  {
    id: 'A7',
    key: 'eveningDigest',
    // AU-04: endOfDayReport.ts honours the option. A7 IS the 19:00 end-of-day digest
    // (one per recipient per Israel day), never a second evening mail. Default ON (today's behaviour).
    // AU-12: one message per person by role, so the bookkeeper gets their own too.
    control: { kind: 'option', option: 'eveningDigest', default: true },
    slot: '19:00',
    audience: ['owner', 'manager', 'bookkeeper'],
    carriesIls: true,
    // Historic `eod-report:` rows; `au:A7:` since AU-12 (one message per person through notify()).
    outboxMatch: {
      kind: 'anyOf',
      matchers: [
        { kind: 'prefix', prefix: 'eod-report:' },
        { kind: 'prefix', prefix: 'au:A7:' },
      ],
    },
  },
  {
    id: 'A4',
    key: 'receiverBrief',
    // AU-04: dailyExpectations.ts sends it (06:00, e-mail per AD3). Default ON since the owner
    // approved it (01.01.2027, AU-12); the owner's off switch stays.
    control: { kind: 'option', option: 'receiverBrief', default: true },
    slot: '06:00',
    audience: ['receiver'],
    carriesIls: false,
    outboxMatch: { kind: 'prefix', prefix: 'au:A4:' },
  },
  {
    id: 'A6b',
    key: 'receiverLateNotice',
    // AU-04: the day-1 "the truck is late" notice to receivers (no ₪, no supplier link),
    // sent by supplierDelays.ts at 10:00. A NEW send → default OFF.
    control: { kind: 'option', option: 'receiverLateNotice', default: false },
    slot: '10:00',
    audience: ['receiver'],
    carriesIls: false,
    outboxMatch: { kind: 'prefix', prefix: 'au:A6:d1:receiver:' },
  },
  {
    id: 'A1',
    key: 'matchAlerts',
    control: { kind: 'always' },
    slot: 'event',
    // The first-match alert goes to the roles the findings route to (rolesNeedingNotification).
    audience: ['owner', 'manager', 'bookkeeper'],
    carriesIls: true,
    outboxMatch: { kind: 'relatedEntityType', type: 'match_run' },
  },
  {
    id: 'A1b',
    key: 'rematchAlerts',
    // AU-04: a RE-match (OCR edit, receiving count, mapping confirm) that finds NEW
    // findings tells their deciders. Main sends nothing on a re-match → a NEW send,
    // no owner decision → default OFF (orchestrator review B1, 14.11).
    control: { kind: 'option', option: 'rematchAlerts', default: false },
    slot: 'event',
    audience: ['owner', 'manager', 'bookkeeper'],
    carriesIls: true,
    outboxMatch: { kind: 'prefix', prefix: 'au:A1:' },
  },
  {
    id: 'A8b',
    key: 'recoveryBookkeeper',
    control: { kind: 'option', option: 'recoveryBookkeeper', default: true },
    slot: '08:30',
    audience: ['bookkeeper'],
    carriesIls: true,
    outboxMatch: { kind: 'none' },
  },
  {
    id: 'A8c',
    key: 'chaseAcknowledged',
    control: { kind: 'option', option: 'chaseAcknowledged', default: true },
    slot: '08:30',
    audience: ['owner', 'manager', 'bookkeeper'],
    carriesIls: true,
    outboxMatch: { kind: 'none' },
  },
  {
    id: 'A11',
    key: 'orderCapture',
    control: { kind: 'flag', flag: 'orderCapture' },
    slot: 'event',
    audience: ['owner', 'manager', 'chef'],
    carriesIls: false,
    outboxMatch: { kind: 'none' },
    requires: 'ingestWhatsapp',
  },
  // AU-13 (catalogue A18): sections of the 07:00 price mail. priceCreepDigest + contractExpiry default ON
  // (they replace behaviour already on main), priceListDiff default OFF (orchestrator 7.11).
  {
    id: 'A18',
    key: 'priceCreepDigest',
    control: { kind: 'option', option: 'priceCreepDigest', default: true },
    slot: '07:00',
    audience: ['owner', 'manager'],
    carriesIls: true,
    outboxMatch: { kind: 'prefix', prefix: 'au:A18:' },
  },
  {
    id: 'A18b',
    key: 'contractExpiry',
    control: { kind: 'option', option: 'contractExpiry', default: true },
    slot: '07:00',
    audience: ['owner', 'manager'],
    carriesIls: true,
    outboxMatch: { kind: 'none' },
  },
  {
    id: 'A18c',
    key: 'priceListDiff',
    control: { kind: 'option', option: 'priceListDiff', default: false },
    slot: '07:00',
    audience: ['owner', 'manager'],
    carriesIls: true,
    outboxMatch: { kind: 'none' },
  },
  // W3-09 / AU-11 (catalogue A16, orchestrator 14.11): the order autopilot. Nothing here
  // sends to a supplier: drafts wait for a person; notices go to the orderers only.
  {
    id: 'A16',
    key: 'orderPrepared',
    control: { kind: 'option', option: 'preparedOrderDraft', default: true },
    slot: '09:00',
    audience: ['owner', 'manager', 'chef'],
    carriesIls: false,
    outboxMatch: { kind: 'prefix', prefix: 'au:A16:' },
  },
  {
    id: 'A16b',
    key: 'orderBackorder',
    control: { kind: 'option', option: 'backorderDraft', default: true },
    slot: 'event',
    audience: ['owner', 'manager', 'chef'],
    carriesIls: false,
    outboxMatch: { kind: 'prefix', prefix: 'au:A16b:' },
  },
  {
    id: 'A16c',
    key: 'orderSendRescue',
    control: { kind: 'option', option: 'sendRescue', default: true },
    slot: '09:00',
    audience: ['owner', 'manager', 'chef'],
    carriesIls: false,
    outboxMatch: { kind: 'prefix', prefix: 'au:A16c:' },
  },
  // AU-12 (catalogue A17): a section of the 19:00 message, never a message of its own slot.
  {
    id: 'A17',
    key: 'slaNudge',
    control: { kind: 'option', option: 'slaNudge', default: true },
    slot: '19:00',
    audience: ['owner', 'manager', 'bookkeeper'],
    carriesIls: true,
    // It rides the evening message's row; AU-07 counts it by the audit action `approvals.sla_nudged`.
    outboxMatch: { kind: 'none' },
  },
  {
    id: 'A17w',
    key: 'weeklyDigest',
    control: { kind: 'option', option: 'weeklyDigest', default: WEEKLY_DIGEST_DEFAULT },
    slot: 'Sun 08:00',
    audience: ['bookkeeper'],
    carriesIls: true,
    outboxMatch: { kind: 'prefix', prefix: 'au:A17w:' },
  },
  // AU-12 (catalogue A13): the owner gets it in a restaurant with no bookkeeper.
  {
    id: 'A13',
    key: 'allocationCountdown',
    control: { kind: 'option', option: 'allocationCountdown', default: false },
    slot: '08:15',
    audience: ['bookkeeper', 'owner'],
    carriesIls: true,
    outboxMatch: { kind: 'prefix', prefix: 'au:A13:' },
    requires: 'vatAtRisk',
  },
  // AU-18 (catalogue A23): what is missing for last month. The owner gets it when no bookkeeper can be reached.
  {
    id: 'A23',
    key: 'missingDocsReport',
    control: { kind: 'option', option: 'missingDocsReport', default: false },
    slot: '8th 08:00',
    audience: ['bookkeeper', 'owner'],
    carriesIls: true,
    outboxMatch: { kind: 'prefix', prefix: 'au:A23:' },
  },
  {
    id: 'A20',
    key: 'ruleSuggestions',
    control: { kind: 'option', option: 'ruleSuggestions', default: true },
    slot: 'view',
    audience: ['owner', 'manager'],
    carriesIls: true,
    outboxMatch: { kind: 'none' },
    requires: 'contracts',
  },
  // AU-10 (catalogue A15): intake. Nothing here sends a message, pays or adds a sender by itself.
  {
    id: 'A15',
    key: 'senderProposals',
    control: { kind: 'option', option: 'senderProposals', default: true },
    slot: 'view',
    audience: ['owner', 'manager'],
    carriesIls: false,
    outboxMatch: { kind: 'none' },
  },
  {
    id: 'A15c',
    key: 'crossChannelHold',
    control: { kind: 'option', option: 'crossChannelHold', default: true },
    slot: 'event',
    audience: ['owner', 'manager', 'bookkeeper'],
    carriesIls: true,
    outboxMatch: { kind: 'none' },
  },
  {
    id: 'A15d',
    key: 'looseUpload',
    control: { kind: 'option', option: 'looseUpload', default: true },
    slot: 'view',
    audience: ['owner', 'manager', 'bookkeeper'],
    carriesIls: false,
    outboxMatch: { kind: 'none' },
  },
  ...(MASAV_LAYOUT_CONFIRMED ? [MASAV_ROW] : []),
];

export function isAutomationOptionKey(key: string): key is AutomationOptionKey {
  return (AUTOMATION_OPTION_KEYS as ReadonlyArray<string>).includes(key);
}

export function isFeatureKey(key: string): key is FeatureKey {
  return (FEATURE_KEYS as ReadonlyArray<string>).includes(key);
}

export function isOwnerToggleable(key: string): key is OwnerToggleableKey {
  return (OWNER_TOGGLEABLE as ReadonlyArray<string>).includes(key);
}

/** The registry default of an option key (FALSE when no row names it: never a silent default-on). */
export function optionDefault(key: AutomationOptionKey): boolean {
  for (const a of AUTOMATIONS) {
    if (a.control.kind === 'option' && a.control.option === key) return a.control.default;
  }
  return false;
}

/** True when the FEATURES_OFF kill-switch turns `flag` off for every tenant. */
export function flagKilled(flag: FeatureKey, env: NodeJS.ProcessEnv = process.env): boolean {
  return !featureEnabled({ features: { [flag]: true } }, flag, env);
}

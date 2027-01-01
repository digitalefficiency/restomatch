import type { Shape } from '../../translate';
import type { he } from './he';

export const en: Shape<typeof he> = {
  page: {
    title: 'Automations',
    subtitle: 'What runs for you, when and for whom, and every change is logged.',
    readOnly: 'Only the owner can switch these on or off.',
    forbiddenTitle: 'The ‘Automations’ screen is not open to your role',
    forbiddenAllowed: 'This screen is available to: {roles}.',
    back: 'Back to settings',
    adminTitle: 'Automations (read-only)',
    adminHint: 'What the owner sees, and flags change only in the features panel.',
  },
  row: {
    line: '{when}, {audience}, {amounts}. {run}.',
    withIls: 'with amounts',
    noIls: 'no amounts',
    lastRun: 'Last run: {when}',
    lastRunWeek: 'Last run: {when}, this week: {count}',
    neverRan: 'Has not run yet',
    notMeasured: 'Not measured yet',
    on: 'On',
    off: 'Off',
    killed: 'Turned off by the system administrator',
    blocked: 'Inactive: needs the WhatsApp channel',
    always: 'Always on',
    adminOnly: 'Switched on by the RestoMatch team',
    switchLabel: '{name}: {state}',
  },
  audience: {
    first: 'to the {role}',
    middle: ', {role}',
    last: ' and {role}',
  },
  confirm: {
    onTitle: 'Turn on ‘{name}’?',
    onBody: 'From now on this goes {audience}. The first one comes at the next slot: {when}. Nothing is sent for the past.',
    offTitle: 'Turn off ‘{name}’?',
    offBody: 'From now on this no longer goes {audience}. You can turn it back on at any time.',
    on: 'Turn on',
    off: 'Turn off',
    cancel: 'Cancel',
    saved: 'Saved',
    killedNote: 'Saved, but the system administrator has turned this off for everyone for now.',
  },
  items: {
    priceAlerts: {
      name: 'Price increase alert',
      what: 'A supplier raised a product price beyond the usual: an email with the product, supplier and change.',
      when: 'Every day at 07:00',
    },
    recovery: {
      name: 'Open credit request reminder',
      what: 'A credit request still open after 7 days: a reminder listing the suppliers.',
      when: 'Every day at 08:30',
    },
    monthlyReport: {
      name: 'Monthly report',
      what: 'Last month in summary: what was found, sent and returned.',
      when: 'On the 1st of each month at 07:45',
    },
    vatAtRisk: {
      name: 'VAT at risk',
      what: 'A card in Month close: tax invoices without an allocation number.',
      when: 'Shown in Month close, no messages',
    },
    orderReminders: {
      name: 'Supplier order reminder',
      what: "On a supplier's regular order day: a reminder to prepare the order.",
      when: 'Every day at 09:00',
    },
    supplierDelays: {
      name: 'Late delivery',
      what: 'An order that did not arrive on time: a message with the supplier and order number.',
      when: 'Every day at 10:00',
    },
    eveningDigest: {
      name: 'Daily summary',
      what: 'What arrived today, what was checked and what awaits a decision.',
      when: 'Every day at 19:00',
    },
    receiverBrief: {
      name: 'Morning brief for the receiver',
      what: 'Which deliveries are due today and what to check on receipt.',
      when: 'Every day at 06:00',
    },
    receiverLateNotice: {
      name: 'Late delivery: notice to the receiver',
      what: 'Day one of a delay: the receiver hears management is on it.',
      when: 'Every day at 10:00',
    },
    rematchAlerts: {
      name: 'New gap after a re-check',
      what: 'A re-check (correction, count or product link) found a new gap.',
      when: 'As soon as a re-check finds a new gap',
    },
    matchAlerts: {
      name: 'Invoice gap alert',
      what: 'An invoice was checked and a gap was found against the order or the agreed price.',
      when: 'As soon as an invoice is checked',
    },
    recoveryBookkeeper: {
      name: 'Credit requests to the bookkeeper too',
      what: 'The bookkeeper also gets the open credit request reminder.',
      when: 'Every day at 08:30',
    },
    chaseAcknowledged: {
      name: 'Gentle reminder to a supplier who agreed',
      what: 'Supplier agreed to a credit request, no credit invoice yet: draft ready.',
      when: 'Every day at 08:30',
    },
    // W3-09 / AU-11 — the order autopilot (nothing is sent to a supplier by itself).
    orderPrepared: {
      name: 'Prepared order draft',
      what: 'On an order day: a draft from the order guide, sent only on your tap.',
      when: 'Every day at 09:00',
    },
    orderBackorder: {
      name: 'Follow-up draft for a short delivery',
      what: 'A short delivery: a draft of the missing quantities the invoice does not bill.',
      when: 'When a partial receipt is closed',
    },
    orderSendRescue: {
      name: 'Order that was not sent',
      what: 'An order that did not reach the supplier: its sender resends from WhatsApp.',
      when: 'Every day at 09:00',
    },
    senderProposals: {
      name: 'Known senders suggested',
      what: 'A sender you know is suggested for the list. Only the owner or manager adds it.',
      when: 'In the incoming invoices inbox',
    },
    crossChannelHold: {
      name: 'One invoice, two channels',
      what: 'An invoice that came by WhatsApp and by email waits for a decision before matching.',
      when: 'After an invoice is read',
    },
    looseUpload: {
      name: 'Upload without a delivery',
      what: 'Upload the file of an invoice that came without a goods receipt.',
      when: 'In the incoming invoices inbox',
    },
    orderCapture: {
      name: 'Order capture from WhatsApp',
      what: 'An order sent on WhatsApp becomes a draft in the system.',
      when: 'When a message arrives',
    },
    priceCreepDigest: {
      name: 'Price increase summary',
      what: "All of yesterday's price increases in one email.",
      when: 'Every day at 07:00',
    },
    contractExpiry: {
      name: 'Agreed price about to end',
      what: 'An agreed supplier price that ends within 14 days.',
      when: 'Every day at 07:00',
    },
    priceListDiff: {
      name: 'Supplier price list changes',
      what: 'A new price list was loaded: what changed from the previous one.',
      when: 'Every day at 07:00',
    },
  },
};

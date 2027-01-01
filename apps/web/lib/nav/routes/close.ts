import type { RouteDef } from '../types';

export const routes: RouteDef[] = [
  {
    // W3-05a month close checklist: each step links to the queue where its number lives.
    // Owner and bookkeeper close; the manager reads (the same ₪ they see on approvals).
    key: 'close',
    path: '/dashboard/close',
    group: 'money',
    rank: 75,
    roles: ['owner', 'manager', 'bookkeeper'],
    nav: 'item',
    aliases: ['סגירת חודש', 'סגירה חודשית', 'צ׳קליסט סגירה', 'month close', 'close'],
  },
  // AU-18: what is missing for the month, per supplier. The close's own roles (longest prefix).
  // Reached from its e-mail; `linked` once the close page carries the link.
  { key: 'missingDocs', path: '/dashboard/close/missing-docs', group: 'money', parent: 'close', nav: 'detail' },
];

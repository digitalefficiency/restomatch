import type { RouteDef } from '../types';

export const routes: RouteDef[] = [
  {
    // S13 invoice inbox (WhatsApp / e-mail ingestion): owner, manager and bookkeeper
    // approve intake (G-07 intake.approve). The bookkeeper's bar slot 4 moved to the
    // register (`/dashboard/invoices`, W2-02); the inbox is its "נכנסות" tab.
    // AU-10: no flag gate. With WhatsApp and e-mail intake off, an invoice is still uploaded here.
    // `?view=settings` = intake addresses + approved senders (off the queue).
    key: 'inbox',
    path: '/dashboard/inbox',
    group: 'money',
    rank: 30,
    roles: ['owner', 'manager', 'bookkeeper'],
    nav: 'item',
    aliases: ['תיבת חשבוניות', 'נכנסות', 'inbox'],
  },
  {
    // G-09: a page question's two invoices side by side ("בדקו את שתיהן יחד"); opened from an inbox row.
    key: 'inboxCompare',
    path: '/dashboard/inbox/compare',
    group: 'money',
    parent: 'inbox',
    nav: 'detail',
  },
];

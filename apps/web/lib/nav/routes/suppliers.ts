import type { RouteDef } from '../types';

export const routes: RouteDef[] = [
  {
    key: 'suppliers',
    path: '/dashboard/suppliers',
    group: 'procure',
    rank: 30,
    // Owner decision (orchestrator, 7.11): the bookkeeper reads everything. A
    // read-only hub for them; the writes stay managerProcedure on the server.
    roles: ['owner', 'manager', 'bookkeeper'],
    nav: 'item',
    aliases: ['ספק', 'suppliers', 'vendors'],
  },
  {
    // Supplier ledger grid (flag supplierLedger): owner, manager and the
    // bookkeeper's CSV — never the chef. First nav path for the bookkeeper
    // (SUP-01). Owner decision (2026-10-25): the receiver sees no supplier
    // ledger or ₪ screens, so the route gate excludes them; the matching block
    // in suppliers.ledgerGrid is H-11 (human PR).
    key: 'ledger',
    path: '/dashboard/suppliers/ledger',
    group: 'money',
    rank: 60,
    parent: 'suppliers',
    roles: ['owner', 'manager', 'bookkeeper'],
    features: ['supplierLedger'],
    nav: 'item',
    aliases: ['כרטסת', 'כרט', 'הנה״ח', 'ledger'],
  },
  { key: 'supplierDetail', path: '/dashboard/suppliers/[id]', group: 'procure', parent: 'suppliers', named: true, nav: 'detail' },
  {
    // The old address of the printed card: it leads to the meeting page (AU-22).
    key: 'supplierLeakCard',
    path: '/dashboard/suppliers/[id]/leak-card',
    group: 'procure',
    parent: 'supplierDetail',
    nav: 'detail',
  },
  // Owner only: the page and supplierPack.* decide that; a rule by address cannot name a page under [id].
  { key: 'supplierPack', path: '/dashboard/suppliers/[id]/pack', group: 'procure', parent: 'supplierDetail', nav: 'detail' },
];

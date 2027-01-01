import type { RouteDef } from '../types';

export const routes: RouteDef[] = [
  {
    // Settings holds PERSONAL security (password, 2FA, language, DSR) for every
    // role; the restaurant sections inside are owner-edit / manager+bookkeeper
    // read-only / hidden for receiver + chef (see app/dashboard/settings/page.tsx).
    key: 'settings',
    path: '/dashboard/settings',
    group: 'admin',
    rank: 30,
    roles: ['owner', 'manager', 'receiver', 'bookkeeper', 'chef'],
    nav: 'item',
    aliases: ['הגדרות', 'סיסמה', 'אימות דו-שלבי', 'settings', 'password', '2fa'],
  },
  {
    // AU-01: the owner's automations page (owner edits; manager + bookkeeper read).
    key: 'automations',
    path: '/dashboard/settings/automations',
    parent: 'settings',
    group: 'admin',
    roles: ['owner', 'manager', 'bookkeeper'],
    nav: 'hidden',
  },
  {
    // W3-03b: this phone's push subscription + per-event switches. Inherits the
    // settings gate (every role); the data is the caller's own.
    key: 'notificationSettings',
    path: '/dashboard/settings/notifications',
    parent: 'settings',
    group: 'admin',
    nav: 'hidden',
  },
  {
    // AU-12: the evening message and the weekly summary before they are sent. They carry ₪ and
    // go to the three finance roles only, so the receiver and the chef never open it.
    key: 'digestPreview',
    path: '/dashboard/settings/notifications/digest-preview',
    parent: 'notificationSettings',
    group: 'admin',
    roles: ['owner', 'manager', 'bookkeeper'],
    nav: 'hidden',
  },
];

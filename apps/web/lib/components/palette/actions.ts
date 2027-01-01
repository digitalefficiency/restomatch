import type { UserRole } from '@restomatch/db';
import { deliveriesHref } from '@/lib/nav/deliveries';
import type { PaletteAction } from './sections';
import type { PaletteCopy } from './copy';

/**
 * The palette's "פעולות". Every action is a link: money moves (`money: true`)
 * open their confirm screen and never act from the palette. The caller drops
 * the ones the role cannot open (`canSeeRoute(role, href)`). `role` only decides
 * where "receive a delivery" leads: a receiver's deliveries wait on their home.
 */
export function defaultActions(c: PaletteCopy, role?: UserRole): PaletteAction[] {
  return [
    {
      id: 'approvals',
      label: c.actions.approvals,
      href: '/dashboard/approvals',
      keywords: ['אישור', 'approve', 'פער'],
      money: true,
    },
    {
      id: 'payRun',
      label: c.actions.payRun,
      href: '/dashboard/approvals/pay-run',
      keywords: ['תשלום', 'pay'],
      money: true,
    },
    {
      id: 'claims',
      label: c.actions.claims,
      href: '/dashboard/recovery',
      keywords: ['זיכוי', 'בקשה', 'דרישה', 'דרישות', 'claim', 'credit', 'request'],
      money: true,
    },
    {
      id: 'newOrder',
      label: c.actions.newOrder,
      href: '/dashboard/orders/new',
      keywords: ['הזמנה', 'order', 'po'],
    },
    {
      id: 'receive',
      label: c.actions.receive,
      href: deliveriesHref(role),
      keywords: ['משלוח', 'קבלה', 'receive'],
    },
    {
      id: 'newRecipe',
      label: c.actions.newRecipe,
      href: '/dashboard/recipes/new',
      keywords: ['מתכון', 'recipe'],
    },
  ];
}

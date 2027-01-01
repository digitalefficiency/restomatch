// Machine translation — pending native review.
import type { Shape } from '../../../../translate';
import type { DeliveryNoteReceiverSlice } from '../deliveryNote';

/** deliveryNote — ar (Arabic) overlay. */
export const deliveryNote: Shape<DeliveryNoteReceiverSlice> = {
  receipt: {
    label: 'رقم سند التسليم',
    short: 'سند {number}',
    add: 'أضيفوا رقم السند',
    edit: 'غيّروا الرقم',
    save: 'احفظوا الرقم',
    cancel: 'إلغاء',
    saved: 'تم حفظ الرقم.',
    removed: 'تمت إزالة الرقم.',
    none: 'لا يوجد رقم',
    offline: 'لا يوجد اتصال، وحفظ الرقم يحتاج إلى اتصال.',
  },
  door: {
    recorded: 'سند تسليم، سُجّل في الاستلام',
    unread: 'هذا سند تسليم، اكتبوا رقمه.',
  },
};

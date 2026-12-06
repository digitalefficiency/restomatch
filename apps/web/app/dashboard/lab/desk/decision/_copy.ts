import type { Locale } from '@/lib/i18n/config';

/** Decision-lab copy (platform-admin only; the same keys in he and en). */
const he = {
  title: 'מעבדת ההחלטה',
  intro: 'ההחלטה על פער אחד, כמו שמסך החשבונית יציג אותה: כרטיס, מגש בטלפון והודעת הביטול.',
  card: 'כרטיס הפער',
  dock: 'המגש בטלפון',
  message: 'הודעת הביטול',
  dialog: 'המסך המלא',
  dialogOpen: 'פתיחת המסך המלא',
  dialogClose: 'סגירת המסך המלא',
  log: 'יומן האירועים',
  empty: 'אין פער פתוח בחשבונית הזאת.',
};

const en: typeof he = {
  title: 'Decision lab',
  intro: 'One gap’s decision, as the invoice screen will show it: a card, a phone dock and the undo message.',
  card: 'The gap’s card',
  dock: 'The phone dock',
  message: 'The undo message',
  dialog: 'The full screen',
  dialogOpen: 'Open the full screen',
  dialogClose: 'Close the full screen',
  log: 'Event log',
  empty: 'This invoice has no open gap.',
};

export function decisionLabCopy(locale: Locale): typeof he {
  return locale === 'en' ? en : he;
}

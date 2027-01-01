export const he = {
  /** Muted sub-line on a price-higher line at the dock / on the invoice: "<usual> ₪8.50 <window>". */
  usual: 'המחיר הרגיל שלכם:',
  /** H-11: the same hint for a role without ₪, no price. */
  higher: 'מחיר גבוה מהרגיל',
  window: '({days} יום)',
  title: 'החציון של מה ששילמתם לספק על הפריט ב-{days} הימים האחרונים ({count, plural, one {חשבונית אחת} other {# חשבוניות}})',
} as const;

import type { Shape } from '../../translate';

/**
 * The invoice screen's own strings, merged into the 'invoices' namespace as `screen.*` by
 * ./index.ts. Owner: INV-01 (the invoice screen). Created empty by INV-00 (seam S3); both
 * languages live here, Hebrew first. Role words, rule phrases, the wait, the result of a decision
 * and every amount with its VAT basis come from `apps/web/lib/invoices/words.ts` (INV-00), never
 * from here. Keys under an `aria` segment are names for assistive technology.
 */
export const screenHe = {
  /** The top row and the header (SPEC §4.3). The state's word is the frozen `state` group's. */
  header: {
    /** "חשבונית 1 מתוך 4 שנמצא בהן פער": the words around the numbers stay for a screen reader on a phone. */
    place: { word: 'חשבונית', of: '{i} מתוך {n}', gaps: 'שנמצא בהן פער' },
    facts: { total: 'סכום החשבונית', date: 'תאריך החשבונית', payBy: 'לתשלום עד' },
    /** A page included in another invoice (pull request 190): the invoice that is paid, as the pay run says it. */
    includedLink: 'לחשבונית שמשולמת',
  },
  /** The payment block, "התשלום" (SPEC §4.6), in the pay run's terms (`invoices.detail.payment`). */
  payment: {
    title: 'התשלום',
    held: 'בהשהיה',
    payable: 'ניתן לשלם',
    onlyOpenGap: 'ההחלטה על הפער תשחרר את החשבונית לתשלום.',
    nothingHolds: 'אין פער פתוח, והחשבונית בין אלה שניתן לשלם.',
    /** A hold among others, in this screen's words; a hold the pay run names in its own words is said in those. */
    reason: {
      decision: 'פער פתוח מחכה להחלטה',
      /** The two holds of pull request 190 (SPEC §4.6: held, never "ניתן לשלם"), said briefly. */
      pageQuestion: 'עמוד פתוח בתיבת הקליטה',
      includedIn: 'משולמת במסגרת חשבונית אחרת',
    },
    /** The check of the lines, with no percentage (an invoice with no VAT never reads "18%"). */
    check: {
      ok: 'השורות מסתכמות בסכום שלפני מע״מ, והמע״מ תואם.',
      vatOff: 'השורות מסתכמות בסכום שלפני מע״מ, והמע״מ אינו תואם.',
      linesOff: 'השורות אינן מסתכמות בסכום שלפני מע״מ, והמע״מ תואם.',
      bothOff: 'השורות אינן מסתכמות בסכום שלפני מע״מ, והמע״מ אינו תואם.',
    },
    allocation: {
      number: 'מספר הקצאה {number}',
      missing: 'חסר מספר הקצאה.',
    },
  },
  /** The lines by the three documents (SPEC §4.7). The order, the receipt and the invoice are `cockpit.flow`'s words. */
  lines: {
    title: 'שורות החשבונית',
    basis: 'המחירים והפער לפני מע״מ',
    switch: {
      gapsButton: 'שורות עם פער',
      allButton: 'כל {count} השורות',
      aria: { label: 'אילו שורות להציג' },
    },
    more: '{count, plural, one {ועוד שורה אחת בלי פער.} other {ועוד {count} שורות בלי פער.}}',
    /** Dense rows carry ₪ once in the heads (the bookkeeper at a desk). */
    col: {
      price: 'מחיר',
      priceDense: 'מחיר, ₪',
      expectedDense: 'מחיר צפוי, ₪',
      gap: 'פער לפני מע״מ',
      gapDense: 'פער, ₪ לפני מע״מ',
    },
  },
  /** What happened, "מה קרה עם החשבונית" (SPEC §4.8): roles only; the decision's words are INV-00's. */
  history: {
    title: 'מה קרה עם החשבונית',
    notLoaded: 'מה שקרה עם החשבונית לא נטען.',
    orderSent: 'ההזמנה נשלחה לספק',
    received: 'הסחורה התקבלה',
    receivedCounted: 'הסחורה התקבלה ונספרה',
    read: {
      photo: 'החשבונית נקלטה מצילום',
      email: 'החשבונית נקלטה מהמייל',
      whatsapp: 'החשבונית נקלטה מוואטסאפ',
      platform: 'החשבונית נקלטה ממערכת הרכש',
      upload: 'החשבונית הועלתה כקובץ',
      manual: 'החשבונית הוקלדה ביד',
    },
    checked: '{count, plural, one {החשבונית נבדקה מול ההזמנה והקבלה, נמצא פער אחד} other {החשבונית נבדקה מול ההזמנה והקבלה, נמצאו {count} פערים}}',
    checkedNone: 'החשבונית נבדקה מול ההזמנה והקבלה, ולא נמצא פער',
    checkedShort: 'החשבונית נבדקה מול ההזמנה והקבלה: חלק מהסחורה לא הגיע ולא חויב',
    /** Goods that came without an order: what was counted is all there is to check against. */
    checkedCount: '{count, plural, one {החשבונית נבדקה מול הספירה, נמצא פער אחד} other {החשבונית נבדקה מול הספירה, נמצאו {count} פערים}}',
    checkedCountNone: 'החשבונית נבדקה מול הספירה, ולא נמצא פער',
    /** `role` is the role word with its "to" ("לבעלים"). */
    routed: 'הפער הגיע {role}',
    passedOn: 'הועבר {role}',
    decided: 'הוחלט על הפער',
    undoneDecision: 'ההחלטה בוטלה',
    setChecked: 'תעודות המשלוח סומנו כנבדקות',
    setUndone: 'הסימון בוטל',
    released: 'החשבונית שוחררה לתשלום',
    releaseUndone: 'השחרור לתשלום בוטל',
    markedPaid: 'החשבונית סומנה כשולמה',
    markedPaidOn: 'החשבונית סומנה כשולמה, יום התשלום {date}',
    markedPaidPast: 'החשבונית סומנה כשולמה עם החשבוניות הישנות',
    unmarkedPaid: 'הסימון כשולמה בוטל',
    undonePassOn: 'ההעברה בוטלה',
    /** The flag beside the role when the person reading did it. */
    you: 'אתם',
    /** Before an entry added since the screen first drew it (read aloud only). */
    fresh: 'חדש',
    rematched: 'החשבונית הותאמה מחדש, ולכן חלק מהפרטים הישנים חסרים.',
  },
  /** The phone's chain of documents above the history (SPEC §4.8). The names are `cockpit.flow`'s. */
  chain: {
    title: 'המסמכים שנבדקו',
    claimToday: 'נפתחה היום',
    claimOn: 'נפתחה ב-{date}',
    aria: { label: 'שרשרת המסמכים' },
  },
  /** The divider between the data and the document (SPEC §4.4). */
  divider: {
    tip: 'גררו לשינוי רוחב המסמך',
    aria: { label: 'רוחב המסמך' },
  },
  /** The document viewer (SPEC §4.4). INV-06 reuses `kind.pdfPages` and `cannotShow`. */
  viewer: {
    kind: { image: 'תמונה', pdf: 'PDF', pdfPages: 'PDF · עמוד {page} מתוך {count}' },
    cannotShow: 'אי אפשר להציג את הקובץ כאן.',
    aria: {
      toolbar: 'כלי המסמך',
      size: 'גודל התצוגה',
      fit: 'התאימו לרוחב',
      turn: 'סובבו ברבע סיבוב',
      full: 'פתחו במסך מלא',
      canvas: 'המסמך מהספק',
      picture: 'המסמך כפי שהגיע מ{supplier}, {number}',
      frame: 'המסמך מהספק, קובץ PDF',
    },
  },
  /** The whole-screen document (SPEC §4.4). */
  dialog: {
    aria: { label: 'המסמך מהספק במסך מלא', close: 'סגרו את המסמך' },
    /** The gap in one line at the foot (SPEC §4.4): the two numbers the engine compared. */
    line: {
      billed: 'חויבו {billed}, התקבלו {received}',
      received: 'הוזמנו {ordered}, התקבלו {received}',
      price: 'מחיר צפוי {expected}, בחשבונית {actual}',
    },
  },
  /** The phone's window onto the document (SPEC §4.1). */
  window: {
    open: 'פתחו את המסמך',
    aria: { label: 'פתחו את המסמך במסך מלא' },
  },
  /** The gap card, "הפער וההחלטה" (SPEC §4.5). The kind of gap is the desk's own word (`approvals` types). */
  card: {
    amount: 'הפער',
    billedMore: 'חויבו {qty} יותר',
    billedLess: 'חויבו {qty} פחות',
    /** A gap of what was received against what was ordered (the engine's rule 5a). */
    receivedMore: 'התקבלו {qty} יותר מההזמנה',
    receivedLess: 'התקבלו {qty} פחות מההזמנה',
    higherBy: '{pct} יותר',
    lowerBy: '{pct} פחות',
    quantity: 'כמות',
    pricesBasis: 'המחירים ליחידה, לפני מע״מ.',
    arithmetic: '{qty} × {price}',
    /** The open gaps could not be read: in the cards' place, with a retry (never "no gap"). */
    notLoaded: 'הפערים לא נטענו.',
    /** The effect line of a decided gap, from `invoices.detail` (INV-05 writes none of these). */
    effect: {
      credit: '{amount} נוספו לבקשת הזיכוי לספק.',
      asBilled: 'הפער נסגר בלי בקשת זיכוי.',
    },
    aria: { label: 'הפער וההחלטה' },
  },
  /** The pinned amount at the data pane's head once the card's numbers scrolled away (a desk). */
  bar: {
    open: 'הפער · {amount} · {item}',
    openNoItem: 'הפער · {amount}',
    decided: '{result} · {amount}',
  },
  /** A gap's amount with its VAT basis (`amountText()`), alone or with its item (the dock, the dialog's foot). */
  gap: {
    amount: 'הפער {amount}',
    amountItem: 'הפער {amount} · {item}',
  },
  /** The phone's dock, fixed at the foot above the bottom bar (SPEC §4.5). */
  dock: {
    aria: { label: 'ההחלטה על הפער' },
  },
  /** The action where the screen acts on a gap (gap-actions.tsx): the desk's address in INV-01. */
  actions: {
    decideButton: 'להחלטה',
    detailsButton: 'לפרטי הפער',
  },
  /** What to look for on the document (decision 7, step one): the item in bold, the SKU isolated. */
  lookFor: {
    withSku: 'חפשו במסמך: {item}, מק״ט {sku}.',
    itemOnly: 'חפשו במסמך: {item}.',
    captionWithSku: '{kind} · חפשו במסמך: {item}, מק״ט {sku}',
    captionItemOnly: '{kind} · חפשו במסמך: {item}',
  },
};

export const screenEn: Shape<typeof screenHe> = {
  header: {
    place: { word: 'Invoice', of: '{i} of {n}', gaps: 'with a gap' },
    facts: { total: 'Invoice total', date: 'Invoice date', payBy: 'Pay by' },
    includedLink: 'To the invoice that is paid',
  },
  payment: {
    title: 'Payment',
    held: 'On hold',
    payable: 'Can be paid',
    onlyOpenGap: 'Deciding the gap releases the invoice for payment.',
    nothingHolds: 'No open gap; the invoice is among those that can be paid.',
    reason: {
      decision: 'An open gap waits for a decision',
      pageQuestion: 'A page is open in the inbox',
      includedIn: 'Paid as part of another invoice',
    },
    check: {
      ok: 'The lines add up to the pre-VAT total, and VAT matches.',
      vatOff: 'The lines add up to the pre-VAT total, but VAT does not match.',
      linesOff: 'The lines do not add up to the pre-VAT total, but VAT matches.',
      bothOff: 'The lines and VAT both differ from the invoice totals.',
    },
    allocation: {
      number: 'Allocation number {number}',
      missing: 'The allocation number is missing.',
    },
  },
  lines: {
    title: 'Invoice lines',
    basis: 'Prices and the gap before VAT',
    switch: {
      gapsButton: 'Lines with a gap',
      allButton: 'All {count} lines',
      aria: { label: 'Which lines to show' },
    },
    more: '{count, plural, one {And one more line with no gap.} other {And {count} more lines with no gap.}}',
    col: {
      price: 'Price',
      priceDense: 'Price, ₪',
      expectedDense: 'Expected price, ₪',
      gap: 'Gap before VAT',
      gapDense: 'Gap, ₪ before VAT',
    },
  },
  history: {
    title: 'What happened with the invoice',
    notLoaded: 'What happened with the invoice did not load.',
    orderSent: 'The order was sent to the supplier',
    received: 'The goods were received',
    receivedCounted: 'The goods were received and counted',
    read: {
      photo: 'The invoice came in as a photo',
      email: 'The invoice came in by e-mail',
      whatsapp: 'The invoice came in on WhatsApp',
      platform: 'The invoice came in from the purchasing system',
      upload: 'The invoice was uploaded as a file',
      manual: 'The invoice was typed in by hand',
    },
    checked: '{count, plural, one {Checked against the order and the receipt: one gap found} other {Checked against the order and the receipt: {count} gaps found}}',
    checkedNone: 'Checked against the order and the receipt: no gap found',
    checkedShort: 'Checked against the order and the receipt: some goods did not arrive and were not billed',
    checkedCount: '{count, plural, one {Checked against the count: one gap found} other {Checked against the count: {count} gaps found}}',
    checkedCountNone: 'Checked against the count: no gap found',
    routed: 'The gap went {role}',
    passedOn: 'Passed on {role}',
    decided: 'The gap was decided',
    undoneDecision: 'The decision was undone',
    setChecked: 'The delivery notes were marked as checked',
    setUndone: 'The mark was undone',
    released: 'The invoice was released for payment',
    releaseUndone: 'The release was undone',
    markedPaid: 'The invoice was marked as paid',
    markedPaidOn: 'The invoice was marked as paid, payment date {date}',
    markedPaidPast: 'The invoice was marked as paid with the old invoices',
    unmarkedPaid: 'Marking as paid was undone',
    undonePassOn: 'The pass-on was undone',
    you: 'you',
    fresh: 'New',
    rematched: 'The invoice was matched again, so some older details are missing.',
  },
  chain: {
    title: 'Documents checked',
    claimToday: 'Opened today',
    claimOn: 'Opened on {date}',
    aria: { label: 'The chain of documents' },
  },
  divider: {
    tip: "Drag to change the document's width",
    aria: { label: 'Document width' },
  },
  viewer: {
    kind: { image: 'Image', pdf: 'PDF', pdfPages: 'PDF · page {page} of {count}' },
    cannotShow: 'The file cannot be shown here.',
    aria: {
      toolbar: 'Document tools',
      size: 'Display size',
      fit: 'Fit to width',
      turn: 'Turn a quarter',
      full: 'Open full screen',
      canvas: "The supplier's document",
      picture: 'The document as it came from {supplier}, {number}',
      frame: "The supplier's document, a PDF file",
    },
  },
  dialog: {
    aria: { label: "The supplier's document, full screen", close: 'Close the document' },
    line: {
      billed: '{billed} billed, {received} received',
      received: '{ordered} ordered, {received} received',
      price: 'Expected {expected}, invoiced {actual}',
    },
  },
  window: {
    open: 'Open the document',
    aria: { label: 'Open the document full screen' },
  },
  card: {
    amount: 'The gap',
    billedMore: '{qty} more billed',
    billedLess: '{qty} less billed',
    receivedMore: '{qty} more received than ordered',
    receivedLess: '{qty} less received than ordered',
    higherBy: '{pct} higher',
    lowerBy: '{pct} lower',
    quantity: 'Quantity',
    pricesBasis: 'Unit prices, before VAT.',
    arithmetic: '{qty} × {price}',
    notLoaded: 'The gaps did not load.',
    effect: {
      credit: '{amount} added to the credit request to the supplier.',
      asBilled: 'The gap closed without a credit request.',
    },
    aria: { label: 'The gap and the decision' },
  },
  bar: {
    open: 'The gap · {amount} · {item}',
    openNoItem: 'The gap · {amount}',
    decided: '{result} · {amount}',
  },
  gap: {
    amount: 'The gap {amount}',
    amountItem: 'The gap {amount} · {item}',
  },
  dock: {
    aria: { label: 'The decision on the gap' },
  },
  actions: {
    decideButton: 'To decide',
    detailsButton: 'Gap details',
  },
  lookFor: {
    withSku: 'Look on the document for: {item}, SKU {sku}.',
    itemOnly: 'Look on the document for: {item}.',
    captionWithSku: '{kind} · Look on the document for: {item}, SKU {sku}',
    captionItemOnly: '{kind} · Look on the document for: {item}',
  },
};

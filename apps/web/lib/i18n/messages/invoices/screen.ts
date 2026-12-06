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
    /** A hold among others; a hold another part of the screen says is said there only. */
    reason: {
      decision: 'פער פתוח מחכה להחלטה',
      question: 'שאלה על פריט מחכה לתשובה',
      noteBilledTwice: 'אפשר שתעודת משלוח חויבה פעמיים',
    },
    /** The check of the lines, with no percentage (an invoice with no VAT never reads "18%"). */
    check: {
      ok: 'השורות מסתכמות בסכום שלפני מע״מ, והמע״מ תואם.',
      vatOff: 'השורות מסתכמות בסכום שלפני מע״מ, והמע״מ אינו תואם.',
      linesOff: 'השורות אינן מסתכמות בסכום שלפני מע״מ, והמע״מ תואם.',
      bothOff: 'השורות אינן מסתכמות בסכום שלפני מע״מ, והמע״מ אינו תואם.',
    },
    allocation: {
      notRequired: 'מספר הקצאה לא נדרש בסכום הזה.',
      number: 'מספר הקצאה {number}',
      missing: 'חסר מספר הקצאה.',
    },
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
      question: 'A question about an item waits for an answer',
      noteBilledTwice: 'A delivery note may be billed twice',
    },
    check: {
      ok: 'The lines add up to the pre-VAT total, and VAT matches.',
      vatOff: 'The lines add up to the pre-VAT total, but VAT does not match.',
      linesOff: 'The lines do not add up to the pre-VAT total, but VAT matches.',
      bothOff: 'The lines and VAT both differ from the invoice totals.',
    },
    allocation: {
      notRequired: 'No allocation number is needed for this amount.',
      number: 'Allocation number {number}',
      missing: 'The allocation number is missing.',
    },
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
  },
  window: {
    open: 'Open the document',
    aria: { label: 'Open the document full screen' },
  },
  card: {
    amount: 'The gap',
    billedMore: '{qty} more billed',
    billedLess: '{qty} less billed',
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

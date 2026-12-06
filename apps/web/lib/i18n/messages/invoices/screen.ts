import type { Shape } from '../../translate';

/**
 * The invoice screen's own strings, merged into the 'invoices' namespace as `screen.*` by
 * ./index.ts. Owner: INV-01 (the invoice screen). Created empty by INV-00 (seam S3); both
 * languages live here, Hebrew first. Role words, rule phrases, the wait, the result of a decision
 * and every amount with its VAT basis come from `apps/web/lib/invoices/words.ts` (INV-00), never
 * from here. Keys under an `aria` segment are names for assistive technology.
 */
export const screenHe = {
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

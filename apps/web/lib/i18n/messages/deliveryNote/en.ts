import type { Shape } from '../../translate';
import type { he } from './he';

export const en: Shape<typeof he> = {
  receipt: {
    label: 'Delivery note number',
    short: 'DN {number}',
    add: 'Add number',
    edit: 'Change number',
    save: 'Save number',
    cancel: 'Cancel',
    saved: 'The number is saved.',
    removed: 'The number was removed.',
    none: 'No number',
    offline: 'No connection, and saving the number needs one.',
  },
  door: {
    recorded: 'Delivery note, recorded on the receipt',
    unread: 'This is a delivery note, enter its number.',
  },
  paper: {
    body: 'This is a delivery note, and it is not counted as an invoice.',
    isInvoice: 'Mark as an invoice',
    done: 'The document is back with the invoices.',
  },
  missing: {
    title: 'Notes with no receipt',
    body: 'Choose the receipt of each note.',
    inGap: 'Until you choose, the gap includes these notes too.',
    printed: 'dated {date}',
    offer: 'One receipt is from this date.',
    receipt: 'Receipt of {date}',
    order: 'Order {ref}',
    noOrder: 'No order',
    items: '{count, plural, one {# item} other {# items}}',
    link: 'Link to receipt',
    choose: 'Choose a receipt',
    chooseOther: 'Choose another receipt',
    none: 'The period has no closed receipt without a number.',
    linked: 'DN {number} is recorded on the receipt.',
    undo: 'Undo',
    undone: 'The number was removed from the receipt.',
  },
};

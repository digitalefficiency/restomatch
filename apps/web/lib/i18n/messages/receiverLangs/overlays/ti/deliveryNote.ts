// Machine translation — pending native review.
import type { Shape } from '../../../../translate';
import type { DeliveryNoteReceiverSlice } from '../deliveryNote';

/** deliveryNote — ti (Tigrinya) overlay. */
export const deliveryNote: Shape<DeliveryNoteReceiverSlice> = {
  receipt: {
    label: 'ቁጽሪ ናይ መረከቢ ወረቐት',
    short: 'መረከቢ {number}',
    add: 'ቁጽሪ መረከቢ ወስኹ',
    edit: 'ቁጽሪ ቀይሩ',
    save: 'ቁጽሪ ዓቅቡ',
    cancel: 'ሰርዙ',
    saved: 'እቲ ቁጽሪ ተዓቂቡ።',
    removed: 'እቲ ቁጽሪ ተኣልዩ።',
    none: 'ቁጽሪ የለን',
    offline: 'ርክብ የለን። ቁጽሪ ንምዕቃብ ርክብ የድሊ።',
  },
  door: {
    recorded: 'መረከቢ ወረቐት፡ ኣብ ምቕባል ተመዝጊቡ',
    unread: 'እዚ መረከቢ ወረቐት እዩ፡ ቁጽሩ ጽሓፉ።',
  },
};

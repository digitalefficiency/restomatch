// Machine translation — pending native review.
import type { Shape } from '../../../../translate';
import type { DeliveryNoteReceiverSlice } from '../deliveryNote';

/** deliveryNote — th (Thai) overlay. */
export const deliveryNote: Shape<DeliveryNoteReceiverSlice> = {
  receipt: {
    label: 'เลขที่ใบส่งของ',
    short: 'ใบส่งของ {number}',
    add: 'เพิ่มเลขที่ใบส่งของ',
    edit: 'เปลี่ยนเลขที่',
    save: 'บันทึกเลขที่',
    cancel: 'ยกเลิก',
    saved: 'บันทึกเลขที่แล้ว',
    removed: 'ลบเลขที่แล้ว',
    none: 'ไม่มีเลขที่',
    offline: 'ไม่มีการเชื่อมต่อ ต้องเชื่อมต่อเพื่อบันทึกเลขที่',
  },
  door: {
    recorded: 'ใบส่งของ บันทึกในการรับแล้ว',
    unread: 'นี่คือใบส่งของ กรุณาใส่เลขที่',
  },
};

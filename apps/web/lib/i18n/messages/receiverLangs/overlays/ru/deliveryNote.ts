// Machine translation — pending native review.
import type { Shape } from '../../../../translate';
import type { DeliveryNoteReceiverSlice } from '../deliveryNote';

/** deliveryNote — ru (Russian) overlay. */
export const deliveryNote: Shape<DeliveryNoteReceiverSlice> = {
  receipt: {
    label: 'Номер накладной',
    short: 'Накладная {number}',
    add: 'Добавьте номер накладной',
    edit: 'Измените номер',
    save: 'Сохраните номер',
    cancel: 'Отмена',
    saved: 'Номер сохранён.',
    removed: 'Номер удалён.',
    none: 'Нет номера',
    offline: 'Нет связи, а для сохранения номера она нужна.',
  },
  door: {
    recorded: 'Накладная записана в приёмке',
    unread: 'Это накладная, введите её номер.',
  },
};

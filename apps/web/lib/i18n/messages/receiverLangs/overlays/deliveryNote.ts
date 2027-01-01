// Machine translation — pending native review.
import type { CompleteOverlays } from '../../../translate';
import type { he } from '../../deliveryNote/he';
import { deliveryNote as ar } from './ar/deliveryNote';
import { deliveryNote as ru } from './ru/deliveryNote';
import { deliveryNote as th } from './th/deliveryNote';
import { deliveryNote as ti } from './ti/deliveryNote';

/** What the receiver sees of 'deliveryNote': the field on the receipt and the sentence at the door. */
export type DeliveryNoteReceiverSlice = Pick<typeof he, 'receipt' | 'door'>;

export const deliveryNoteOverlays: CompleteOverlays<DeliveryNoteReceiverSlice> = { ar, ru, th, ti };

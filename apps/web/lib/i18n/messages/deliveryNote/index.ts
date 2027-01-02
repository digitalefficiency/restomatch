import { defineMessages, withReceiverLocales } from '../../translate';
import { deliveryNoteOverlays } from '../receiverLangs/overlays/deliveryNote';
import { en } from './en';
import { he } from './he';

/** Receiver languages (ar/ru/th/ti) cover the field on the receipt and the sentence at the door. */
export const deliveryNote = withReceiverLocales(defineMessages('deliveryNote', he, en), deliveryNoteOverlays);

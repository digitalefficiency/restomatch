import { defineMessages, withReceiverLocales } from '../../translate';
import { walkInOverlays } from '../receiverLangs/overlays/walkIn';
import { en } from './en';
import { he } from './he';

/** Receiver languages (ar/ru/th/ti) cover what the door and the count show; the answer is the owner's and management's. */
export const walkIn = withReceiverLocales(defineMessages('walkIn', he, en), walkInOverlays);

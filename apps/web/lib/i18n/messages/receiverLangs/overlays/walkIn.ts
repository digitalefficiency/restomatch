// Machine translation — pending native review.
import type { CompleteOverlays } from '../../../translate';
import type { he } from '../../walkIn/he';
import { walkIn as ar } from './ar/walkIn';
import { walkIn as ru } from './ru/walkIn';
import { walkIn as th } from './th/walkIn';
import { walkIn as ti } from './ti/walkIn';

/** What the receiver sees of 'walkIn': the door, the items and the count. */
export type WalkInReceiverSlice = Pick<typeof he, 'door' | 'count' | 'items'>;

export const walkInOverlays: CompleteOverlays<WalkInReceiverSlice> = { ar, ru, th, ti };

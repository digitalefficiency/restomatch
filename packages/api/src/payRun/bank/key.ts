import { fieldKeyStatus, parseFieldKeys, type FieldKeys } from '@restomatch/crypto/field';
import { appError } from '../../errors';

/**
 * BANK_ENC_KEY: `kid:key` pairs, the first one writes (packages/crypto/src/field.ts). Read when it is
 * needed, never at boot: without it bank details cannot be saved and no file is made; the rest works.
 */
export const bankKeyStatus = () => fieldKeyStatus(process.env.BANK_ENC_KEY);

export function bankKeys(): FieldKeys {
  try {
    return parseFieldKeys(process.env.BANK_ENC_KEY);
  } catch {
    throw appError('PRECONDITION_FAILED', 'bank.keyMissing', 'bank.keyMissing');
  }
}

/** Binds a number to its restaurant and its supplier. */
export const bankAad = (restaurantId: string, supplierId: string) => `${restaurantId.toLowerCase()}:${supplierId.toLowerCase()}`;

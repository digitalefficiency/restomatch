/** AU-15 · the name of one proposal: the same supplier, product and unit are the same proposal tomorrow. */
export interface ContractPriceKey {
  supplierId: string;
  productId: string;
  unit: string;
}

const KEY = /^cp:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):(.{1,32})$/;

export const contractPriceKey = (k: ContractPriceKey): string => `cp:${k.supplierId}:${k.productId}:${k.unit}`;

export function parseContractPriceKey(key: string): ContractPriceKey | null {
  const m = KEY.exec(key);
  return m ? { supplierId: m[1]!, productId: m[2]!, unit: m[3]! } : null;
}

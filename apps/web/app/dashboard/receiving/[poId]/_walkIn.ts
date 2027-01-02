import { adaptReconciliation, type PoLineRow } from './_adapters';
import { localizePoLines, type LocalNames } from './_localize';

type Input = Parameters<typeof adaptReconciliation>[0];
type Adapted = ReturnType<typeof adaptReconciliation>;

/**
 * The count of a delivery. Goods that came without an order (owner decision 21) are counted on the
 * lines the receiver added: no ordered quantity exists, so none is shown, filled in or compared with.
 */
export function adaptCount(walkIn: boolean | undefined, input: Input): Adapted {
  const adapted = adaptReconciliation(input);
  if (!walkIn) return adapted;
  return {
    ...adapted,
    result: {
      ...adapted.result,
      lines: adapted.result.lines.map((l) => ({ ...l, noOrder: true, poQty: null, poUnitPrice: null, status: 'pending_review' as const, deltaIls: 0 })),
    },
  };
}

interface ServerLine {
  id: string;
  productId?: string | null;
  rawDescription?: string | null;
  rawDescriptionEn?: string | null;
  productNameEn?: string | null;
  qtyOrdered: string | number;
  unit: string;
}

/** `receiving.getPo`'s lines as the count takes them, without any price. */
export function walkInLines(lines: readonly ServerLine[], names: LocalNames): PoLineRow[] {
  return localizePoLines(
    lines.map((l) => ({
      id: l.id,
      productId: l.productId ?? null,
      rawDescription: l.rawDescription ?? null,
      rawDescriptionEn: l.rawDescriptionEn ?? null,
      productNameEn: l.productNameEn ?? null,
      qtyOrdered: Number(l.qtyOrdered),
      unit: l.unit,
      unitPriceExpected: null,
    })),
    names,
  );
}

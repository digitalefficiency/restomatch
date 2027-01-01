import { describe, expect, it } from 'vitest';
import { contractPriceSuggestionsFrom, type AgreedPrice, type SuggestionEvent } from '../suggestions/contractPrice';
import { contractPriceKey, parseContractPriceKey } from '../suggestions/keys';
import type { ContractRow } from '../contracts/core';

/** AU-15 · the pure rule: three agreed prices that agree with each other become one proposal. */
const S = '00000000-0000-4000-8000-000000000001';
const P = '00000000-0000-4000-8000-000000000002';
const NOW = new Date('2026-12-20T10:00:00Z');
const TODAY = '2026-12-20';
const ago = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
let n = 0;
/** Newest invoice first in every list below: `price(42, 1)` is one day old. */
const price = (value: number, daysAgo: number, over: Partial<AgreedPrice> = {}): AgreedPrice => {
  n += 1;
  return { discrepancyId: `d${n}`, invoiceId: `i${n}`, invoiceNumber: `N-${n}`, invoiceAt: ago(daysAgo), decidedAt: ago(daysAgo), supplierId: S, productId: P, unit: 'kg', price: value, ...over };
};
const contract = (value: number, over: Partial<ContractRow> = {}): ContractRow => ({ id: 'c', supplierId: S, productId: P, unit: 'kg', contractPrice: value, validFrom: '2026-01-01', validTo: null, ...over });
const event = (action: SuggestionEvent['action'], daysAgo: number, unit = 'kg'): SuggestionEvent => ({ key: contractPriceKey({ supplierId: S, productId: P, unit }), action, at: ago(daysAgo) });
const suggest = (prices: AgreedPrice[], o: { contracts?: ContractRow[]; events?: SuggestionEvent[] } = {}) =>
  contractPriceSuggestionsFrom({ prices, contracts: o.contracts ?? [], events: o.events ?? [], now: NOW, today: TODAY });
const three = () => [price(42, 1), price(42.1, 8), price(41.8, 15)];

describe('the rule', () => {
  it('two agreed prices are not enough, three are', () => {
    expect(suggest(three().slice(0, 2))).toEqual([]);
    const [s] = suggest(three());
    expect(s).toMatchObject({ key: `cp:${S}:${P}:kg`, kind: 'contract_price', unit: 'kg', price: 42, min: 41.8, max: 42.1, since: ago(15) });
    expect(s!.evidence).toHaveLength(3);
  });
  it('counts invoices, not rows: one invoice decided three times is one', () => {
    expect(suggest([price(42, 1, { invoiceId: 'x' }), price(42, 2, { invoiceId: 'x' }), price(42, 3, { invoiceId: 'x' })])).toEqual([]);
  });
  it('prices more than 2% from their median do not agree; exactly 2% still does', () => {
    expect(suggest([price(42, 1), price(42, 2), price(43.26, 3)])).toEqual([]);
    expect(suggest([price(100, 1), price(100, 2), price(102, 3)])[0]?.price).toBe(100);
    expect(suggest([price(100, 1), price(100, 2), price(102.01, 3)])).toEqual([]);
  });
  it('an older price does not stand in the way of three newer ones that agree', () => {
    expect(suggest([...three(), price(36, 40)])[0]).toMatchObject({ price: 42, min: 41.8, max: 42.1 });
  });
  it('a newer price that does not agree ends the proposal', () => {
    expect(suggest([price(47, 0), ...three()])).toEqual([]);
  });
  it('the median of an even count is rounded half up in ten-thousandths', () => {
    expect(suggest([price(10.0001, 1), price(10.0002, 2), price(10.0003, 3), price(10.0004, 4)])[0]?.price).toBe(10.0003);
  });
  it('only the last 120 days count', () => {
    expect(suggest([price(42, 1), price(42, 2), price(42, 121)])).toEqual([]);
    expect(suggest([price(42, 1), price(42, 2), price(42, 119)])).toHaveLength(1);
  });
  it('units are never mixed: kg and ק״ג are one, g is converted, a box stands alone', () => {
    expect(suggest([price(42, 1), price(42, 2, { unit: 'ק״ג' }), price(0.042, 3, { unit: 'g' })])[0]).toMatchObject({ unit: 'kg', price: 42 });
    expect(suggest([price(42, 1), price(42, 2), price(42, 3, { unit: 'ארגז' })])).toEqual([]);
  });
  it('the order of the rows does not matter', () => {
    expect(suggest(three().reverse())[0]).toMatchObject({ price: 42, since: ago(15) });
  });
});

describe('a price that is already agreed is not proposed', () => {
  it('a contract at or above it, in any unit that converts, hides it', () => {
    expect(suggest(three(), { contracts: [contract(42)] })).toEqual([]);
    expect(suggest(three(), { contracts: [contract(0.045, { unit: 'g' })] })).toEqual([]);
    expect(suggest(three(), { contracts: [contract(40)] })).toHaveLength(1);
  });
  it('one that starts later hides it too, one that ended does not', () => {
    expect(suggest(three(), { contracts: [contract(42, { validFrom: '2027-01-01' })] })).toEqual([]);
    expect(suggest(three(), { contracts: [contract(42, { validTo: '2026-12-19' })] })).toHaveLength(1);
  });
  it('a contract that cannot be compared means nothing is proposed', () => {
    expect(suggest(three(), { contracts: [contract(300, { unit: 'ארגז' })] })).toEqual([]);
  });
});

describe('put aside, accepted, taken back', () => {
  it('put aside 89 days ago: hidden; 91: shown again', () => {
    expect(suggest(three(), { events: [event('suggestion.dismissed', 89)] })).toEqual([]);
    expect(suggest(three(), { events: [event('suggestion.dismissed', 91)] })).toHaveLength(1);
  });
  it('taken back: shown at once', () => {
    expect(suggest(three(), { events: [event('suggestion.dismissed', 2), event('suggestion.restored', 1)] })).toHaveLength(1);
  });
  it('put aside under another spelling of the unit still counts', () => {
    expect(suggest(three(), { events: [event('suggestion.dismissed', 2, 'ק״ג')] })).toEqual([]);
  });
  it('accepted: only prices agreed afterwards count (a lower price was set)', () => {
    const contracts = [contract(40)];
    expect(suggest(three(), { contracts, events: [event('suggestion.accepted', 0.5)] })).toEqual([]);
    expect(suggest([...three(), price(42, 30)], { contracts, events: [event('suggestion.accepted', 20)] })).toHaveLength(1);
    expect(suggest(three(), { contracts, events: [event('suggestion.accepted', 10)] })).toEqual([]);
  });
});

describe('the key', () => {
  it('reads back what it wrote, and refuses anything else', () => {
    expect(parseContractPriceKey(`cp:${S}:${P}:ק״ג`)).toEqual({ supplierId: S, productId: P, unit: 'ק״ג' });
    for (const bad of ['', 'cp:x:y:kg', `cp:${S}:${P}:`, `xx:${S}:${P}:kg`]) expect(parseContractPriceKey(bad)).toBeNull();
  });
});

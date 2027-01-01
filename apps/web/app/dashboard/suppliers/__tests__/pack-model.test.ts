import { describe, expect, it } from 'vitest';
import { PACK_SECTIONS, SHARED_BY_DEFAULT } from '../../../../../../packages/api/src/supplierPack/document';
import { PACK_MONTHS } from '../../../../../../packages/api/src/supplierPack/facts';
import { MONTHS, monthsParam, pdfHref, SECTIONS, sectionsParam, SHARED, withText } from '../(pack)/[id]/pack/model';

describe('AU-22 · the page’s own lists', () => {
  it('are the server’s', () => {
    expect([SECTIONS, SHARED, MONTHS]).toEqual([PACK_SECTIONS, SHARED_BY_DEFAULT, PACK_MONTHS]);
  });
  it('the address keeps only what is known', () => {
    expect([monthsParam('12'), monthsParam('7'), monthsParam(undefined), monthsParam(['3', '6'])]).toEqual([12, 6, 6, 3]);
    expect(sectionsParam('record,prices,x,prices')).toEqual(['prices', 'record']);
    expect(pdfHref('a', 3, new Set(['record', 'prices']))).toBe('/dashboard/suppliers/a/pack/pdf?m=3&s=prices,record');
  });
  it('a changed draft opens as changed', () => {
    expect(withText('https://wa.me/972?text=a%20b', 'א&ב')).toBe(`https://wa.me/972?text=${encodeURIComponent('א&ב')}`);
    expect(withText('mailto:a@b.test?subject=s&body=a', 'x')).toBe('mailto:a@b.test?subject=s&body=x');
  });
});

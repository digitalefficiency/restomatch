import { describe, expect, it } from 'vitest';
import {
  approvalNeededEmail,
  endOfDayReportEmail,
  inviteEmail,
  magicLinkEmail,
  orderNotPlacedEmail,
  renderEmail,
  supplierDelayEmail,
  weeklyLeakReportEmail,
} from '../templates';

describe('email templates', () => {
  it('renderEmail produces an RTL Hebrew document with the heading and CTA', () => {
    const html = renderEmail({
      preview: 'preview',
      heading: 'כותרת',
      bodyHtml: '<p>גוף</p>',
      cta: { label: 'לחץ כאן', url: 'https://example.com/x' },
    });
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('כותרת');
    expect(html).toContain('https://example.com/x');
    expect(html).toContain('לחץ כאן');
  });

  it('escapes interpolated HTML to prevent injection', () => {
    const html = renderEmail({
      preview: 'p',
      heading: '<script>alert(1)</script>',
      bodyHtml: 'ok',
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('magicLinkEmail carries the login url in html + text', () => {
    const { subject, html, text } = magicLinkEmail({ url: 'https://app/login?t=abc' });
    expect(subject).toContain('התחברות');
    expect(html).toContain('https://app/login?t=abc');
    expect(text).toContain('https://app/login?t=abc');
  });

  it('inviteEmail names the restaurant and role', () => {
    const { subject, html } = inviteEmail({
      url: 'https://app/invite',
      restaurantName: 'כפר הזיתים',
      roleLabel: 'מנהל',
    });
    expect(subject).toContain('כפר הזיתים');
    expect(html).toContain('מנהל');
  });

  it('supplierDelayEmail states the lateness and supplier', () => {
    const { subject, html, text } = supplierDelayEmail({
      supplierName: 'תנובה',
      expectedAtLabel: '20.6.2026',
      daysLate: 2,
      lineCount: 5,
      poUrl: 'https://app/po/1',
    });
    expect(subject).toContain('תנובה');
    // W2-13: ICU plural with the Hebrew dual ("2 ימים" → "יומיים").
    expect(html).toContain('באיחור של יומיים');
    expect(text).toContain('תנובה');
  });

  it('orderNotPlacedEmail names the order day and cutoff', () => {
    const { html } = orderNotPlacedEmail({
      supplierName: 'שופרסל',
      orderDayLabel: 'יום ראשון',
      cutoffLabel: '12:00',
    });
    expect(html).toContain('יום ראשון');
    expect(html).toContain('12:00');
  });

  it('orderNotPlacedEmail with an unsent draft says a draft is not an order and links the draft (AU-04 A5)', () => {
    const m = orderNotPlacedEmail({
      supplierName: 'שופרסל',
      orderDayLabel: 'יום ראשון',
      cutoffLabel: '12:00',
      ordersUrl: 'https://app/new',
      draftUrl: 'https://app/orders/po-1',
    });
    expect(m.subject).toBe('טיוטת הזמנה מ-שופרסל עדיין לא נשלחה');
    expect(m.text).toContain('טיוטה היא עדיין לא הזמנה');
    expect(m.text).toContain('פתיחת הטיוטה: https://app/orders/po-1');
    expect(m.html).toContain('https://app/orders/po-1');
    expect(m.html + m.text).not.toContain('https://app/new');
    expect(m.html).toContain('12:00');
  });

  it('approvalNeededEmail surfaces the count and at-risk amount', () => {
    const { subject, html } = approvalNeededEmail({
      supplierName: 'תנובה',
      discrepancyCount: 3,
      atRiskIls: '₪1,240',
    });
    expect(subject).toContain('3');
    expect(html).toContain('₪1,240');
  });

  it('approvalNeededEmail: one gap "was found", two "were found"', () => {
    const body = (discrepancyCount: number) => approvalNeededEmail({ supplierName: 'תנובה', discrepancyCount, atRiskIls: '₪1,240' });
    for (const s of [body(1).html, body(1).text]) expect(s).toMatch(/נמצא פער אחד בחשבונית/);
    expect(body(2).text).toMatch(/נמצאו שני פערים בחשבונית/);
    expect(body(3).text).toMatch(/נמצאו 3 פערים בחשבונית/);
  });

  it('approvalNeededEmail for a review-only match names no ₪ (money review E)', () => {
    const { subject, html, text } = approvalNeededEmail({ supplierName: 'תנובה', discrepancyCount: 2, atRiskIls: null });
    // W2-13: ICU plural with the Hebrew dual ("2 פערים" → "שני פערים").
    expect(subject).toContain('שני פערים');
    expect(html).toContain('לבדיקה');
    for (const s of [subject, html, text]) {
      expect(s).not.toContain('₪');
      expect(s).not.toContain('סכום בסיכון');
    }
  });

  describe('approvalNeededEmail says which item and why (UI-14)', () => {
    const steak = { type: 'PRICE_HIGHER', item: 'אנטריקוט', itemEn: 'Entrecote' } as const;
    const chicken = { type: 'QTY_OVER', item: 'חזה עוף', itemEn: null } as const;
    const total = { type: 'TOTAL_MISMATCH', item: null, itemEn: null } as const;
    const unit = { type: 'UNIT_MISMATCH', item: 'שמן זית', itemEn: 'Olive oil' } as const;
    const arrival = { type: 'UNORDERED_ARRIVAL', item: null, itemEn: null } as const;
    const plain = (s: string) => s.replace(/[\u2066-\u2069\u200e\u200f]/g, '');
    const mail = (gaps: Parameters<typeof approvalNeededEmail>[0]['gaps'], over: Partial<Parameters<typeof approvalNeededEmail>[0]> = {}) =>
      approvalNeededEmail({ supplierName: 'קצביית הכרם', discrepancyCount: gaps!.length, atRiskIls: null, claimableIls: '131.32 ₪', invoiceUrl: 'https://app/x', gaps, ...over });
    /** What a reader sees of the HTML: its blocks as lines, without the hidden preview and the frame. */
    const seen = (html: string) =>
      plain(html.slice(html.indexOf('</h1>')))
        .replace(/<\/(p|li|td|a)>/g, '\n')
        .replace(/<[^>]+>/g, '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
    const preview = (html: string) => plain(/opacity:0">([^<]*)</.exec(html)![1]!);

    it('one gap: its item and its reason, between the count and the sum', () => {
      const m = mail([steak]);
      expect(plain(m.text).split('\n').slice(1, 5)).toEqual([
        'נמצא פער אחד בחשבונית מ-קצביית הכרם.',
        '• אנטריקוט: מחיר גבוה מהמצופה',
        'אפשר לבקש זיכוי: 131.32 ₪',
        'לכל פער שתי אפשרויות: בקשת זיכוי או שלמו כפי שחויב.',
      ]);
      expect(seen(m.html).slice(0, 3)).toEqual(['נמצא פער אחד בחשבונית מ-קצביית הכרם.', 'אנטריקוט: מחיר גבוה מהמצופה', 'אפשר לבקש זיכוי: 131.32 ₪']);
      expect(m.html + m.text).not.toContain('ועוד');
    });

    it('more: the first three in the order they were given, and how many are left', () => {
      const m = mail([total, steak, chicken, unit, steak]);
      const rows = plain(m.text).split('\n').slice(2, 6);
      expect(rows).toEqual(['• סה״כ לא תואם לשורות', '• אנטריקוט: מחיר גבוה מהמצופה', '• חזה עוף: חיוב על יותר ממה שהתקבל', 'ועוד שני פערים.']);
      expect(seen(m.html).slice(1, 5)).toEqual(rows.map((r) => r.replace('• ', '')));
      expect(m.html + m.text).not.toContain('שמן זית');
      expect(plain(mail([steak, steak, steak, steak]).text)).toContain('ועוד פער אחד.');
      expect(plain(mail([steak, steak, steak, steak, steak, steak, steak]).text)).toContain('ועוד 4 פערים.');
      expect(mail([steak, steak, steak]).text).not.toContain('ועוד');
    });

    it('the subject stays as short as it was; the line under it in the inbox names the sum and the first item', () => {
      const m = mail([steak, chicken, total, unit]);
      const before = approvalNeededEmail({ supplierName: 'קצביית הכרם', discrepancyCount: 4, atRiskIls: null, claimableIls: '131.32 ₪' });
      expect(m.subject).toBe(before.subject);
      expect(preview(m.html)).toBe('אפשר לבקש זיכוי: 131.32 ₪ · אנטריקוט: מחיר גבוה מהמצופה · חזה עוף: חיוב על יותר ממה שהתקבל · סה״כ לא תואם לשורות · ועוד פער אחד.');
    });

    it('nothing to claim: the items are named and no sum is', () => {
      const m = mail([chicken], { claimableIls: null });
      expect(plain(m.text)).toContain('פער אחד לבדיקה בחשבונית מ-קצביית הכרם.\n• חזה עוף: חיוב על יותר ממה שהתקבל\nלכל פער');
      expect(m.subject + m.html + m.text).not.toContain('₪');
    });

    it('an invoice that waits for its order and nothing else: that is said once', () => {
      const wait = { claimableIls: null, pendingLink: true };
      const alone = mail([arrival], wait);
      expect(alone.html + alone.text).not.toContain('ממתינה לשיוך להזמנה');
      expect(alone.text).toBe(approvalNeededEmail({ supplierName: 'קצביית הכרם', discrepancyCount: 1, atRiskIls: null, pendingLink: true, invoiceUrl: 'https://app/x' }).text);
      // With another gap beside it every gap has its row, so the rows are as many as the sentence says.
      expect(plain(mail([arrival, steak], wait).text)).toContain('• ממתינה לשיוך להזמנה\n• אנטריקוט: מחיר גבוה מהמצופה\n');
    });

    it('in English: the English name where there is one, and the English words', () => {
      const m = mail([steak, chicken, total, unit, unit], { locale: 'en', supplierName: 'HaKerem Butchery', claimableIls: '₪131.32' });
      expect(plain(m.text).split('\n').slice(2, 6)).toEqual(['• Entrecote: Price above expected', '• חזה עוף: Billed for more than received', '• Total does not match lines', 'And 2 more discrepancies.']);
      expect(plain(mail([steak, steak, steak, steak], { locale: 'en' }).text)).toContain('And 1 more discrepancy.');
    });

    it("an item's name is text: escaped in the HTML, and a Latin one keeps its place in the row", () => {
      const m = mail([{ type: 'PRICE_HIGHER', item: 'Coca-Cola 1.5L <b>x</b>', itemEn: null }]);
      expect(m.html).not.toContain('<b>x</b>');
      expect(m.html).toContain('<bdi>Coca-Cola 1.5L &lt;b&gt;x&lt;/b&gt;</bdi>');
      expect(m.text).toContain('\u2068Coca-Cola 1.5L <b>x</b>\u2069: מחיר גבוה מהמצופה');
    });
  });

  it('weeklyLeakReportEmail shows saved and leaked figures', () => {
    const { html } = weeklyLeakReportEmail({
      weekLabel: '13–19 ביוני',
      savedIls: '₪3,500',
      leakedIls: '₪820',
    });
    expect(html).toContain('₪3,500');
    expect(html).toContain('₪820');
  });

  it('endOfDayReportEmail leads with open credits in subject + body', () => {
    const { subject, html } = endOfDayReportEmail({
      dateLabel: '21.6.2026',
      openCreditsCount: 4,
      openCreditsIls: '₪2,100',
      todayCaughtCount: 2,
      todayCaughtIls: '₪640',
      pendingApprovals: 3,
      approvalsUrl: 'https://app/dashboard/approvals',
    });
    expect(subject).toContain('זיכויים פתוחים');
    expect(subject).toContain('₪2,100');
    expect(html).toContain('₪2,100');
    expect(html).toContain('₪640');
    expect(html).toContain('https://app/dashboard/approvals');
  });

  it('endOfDayReportEmail celebrates a clean day when no open credits', () => {
    const { html } = endOfDayReportEmail({
      dateLabel: '21.6.2026',
      openCreditsCount: 0,
      openCreditsIls: '₪0',
      todayCaughtCount: 1,
      todayCaughtIls: '₪120',
    });
    expect(html).toContain('אין זיכויים פתוחים');
  });
});

describe('auth email templates — English (client-ready S4)', () => {
  it('magicLinkEmail(locale=en) is an LTR English document with the link', () => {
    const e = magicLinkEmail({ url: 'https://app.test/m?t=1', locale: 'en' });
    expect(e.subject).toBe('Your RestoMatch sign-in link');
    expect(e.html).toContain('dir="ltr"');
    expect(e.html).toContain('lang="en"');
    expect(e.html).toContain('https://app.test/m?t=1');
    expect(e.html).not.toMatch(/[֐-׿]/);
    expect(e.text).toContain('https://app.test/m?t=1');
  });

  it('passwordResetEmail(locale=en) has no Hebrew left', async () => {
    const { passwordResetEmail } = await import('../templates');
    const e = passwordResetEmail({ url: 'https://app.test/reset?token=x', locale: 'en' });
    expect(e.subject).toMatch(/Reset/);
    expect(e.html).not.toMatch(/[֐-׿]/);
  });

  it('inviteEmail(locale=en) escapes names and keeps the Hebrew restaurant name as data', () => {
    const e = inviteEmail({
      url: 'https://app.test/login?x=1',
      restaurantName: 'כפר הזיתים',
      roleLabel: 'Receiver',
      inviterName: '<b>Dana</b>',
      locale: 'en',
    });
    expect(e.subject).toContain('כפר הזיתים');
    expect(e.html).toContain('dir="ltr"');
    expect(e.html).toContain('&lt;b&gt;Dana&lt;/b&gt;');
    expect(e.html).not.toContain('<b>Dana</b>');
  });

  it('Hebrew invite preview is escaped exactly once', () => {
    const e = inviteEmail({ url: 'u', restaurantName: 'R', roleLabel: 'r', inviterName: 'A&B' });
    // W2-13: plural address, no slash form ("A&B הזמין/ה אותך" → "קיבלתם הזמנה מ-A&B").
    // "A&B" is Latin + a neutral, so the runtime isolates it (FSI…PDI); compare without the marks.
    expect(e.html.replace(/[\u2066-\u2069]/g, '')).toContain('קיבלתם הזמנה מ-A&amp;B');
    expect(e.html).not.toContain('/ה');
    expect(e.html).not.toContain('&amp;amp;');
    expect(e.html).toContain('dir="rtl"');
  });
});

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

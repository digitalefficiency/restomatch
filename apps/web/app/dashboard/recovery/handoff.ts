/**
 * Where a letter or a reminder goes when a person presses it: the supplier's own WhatsApp chat or
 * address when there is one on file, else the phone's own picker. Only an address is built here; the
 * browser opens it from the press itself, and nothing is sent from the server.
 */

/** A number a person types, as wa.me wants it (digits, 0 → 972), or null when it cannot be an Israeli or a full international one. */
export function typedPhone(raw: string): string | null {
  const plain = raw.trim();
  if (!/^\+?[\d\s().-]+$/.test(plain)) return null;
  const digits = plain.replace(/\D/g, '');
  const full = digits.startsWith('00') ? digits.slice(2) : digits.startsWith('0') ? `972${digits.slice(1)}` : digits;
  if (!digits.startsWith('0') && !plain.startsWith('+') && !digits.startsWith('972')) return null;
  if (full.startsWith('972')) return /^972[2-9]\d{7,8}$/.test(full) ? full : null;
  return full.length >= 10 && full.length <= 15 ? full : null;
}

export const whatsappHref = (phone: string | null, text: string): string => `https://wa.me/${phone ?? ''}?text=${encodeURIComponent(text)}`;
export const mailHref = (to: string | null, subject: string, text: string): string =>
  `mailto:${encodeURIComponent(to ?? '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;

/** One sent letter as the way back names it. */
export interface SentLetterNotice {
  letterId: string;
  supplierId: string;
  supplier: string;
  channel: 'whatsapp' | 'email' | 'print';
  claimIds: string[];
  /** Until when the server takes it back. */
  takeBackUntil: string;
}

/** The letters that can still be taken back, newest first, from the requests they carry. */
export function takeBackable(
  claims: ReadonlyArray<{
    id: string;
    status: string;
    supplierId: string | null;
    letterId: string | null;
    letterChannel: SentLetterNotice['channel'] | null;
    takeBackUntil: string | null;
  }>,
  nameOf: (supplierId: string) => string,
  nowIso: string,
): SentLetterNotice[] {
  const letters = new Map<string, SentLetterNotice | null>();
  for (const c of claims) {
    if (!c.letterId || !c.supplierId) continue;
    const held = letters.get(c.letterId);
    // A letter goes back whole: once the supplier answered one of its lines, or its time passed, there is no way back.
    if (c.status !== 'letter_sent' || !c.takeBackUntil || c.takeBackUntil <= nowIso || held === null) {
      letters.set(c.letterId, null);
      continue;
    }
    if (held) held.claimIds.push(c.id);
    else
      letters.set(c.letterId, {
        letterId: c.letterId,
        supplierId: c.supplierId,
        supplier: nameOf(c.supplierId),
        channel: c.letterChannel ?? 'print',
        claimIds: [c.id],
        takeBackUntil: c.takeBackUntil,
      });
  }
  return [...letters.values()].filter((l): l is SentLetterNotice => l !== null).sort((a, b) => b.takeBackUntil.localeCompare(a.takeBackUntil));
}

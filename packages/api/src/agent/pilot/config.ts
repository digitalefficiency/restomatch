/**
 * Configuration of the owner trial (WA-00). Read from the environment on every
 * request; anything missing or malformed means the route does not exist.
 *
 * The names are the trial's own on purpose: setting WHATSAPP_PHONE_NUMBER_ID +
 * WHATSAPP_ACCESS_TOKEN would switch the notification outbox to real WhatsApp
 * sends, and WHATSAPP_APP_SECRET belongs to the invoice intake.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const Bindings = z
  .array(
    z
      .object({
        /** SHA-256 (hex) of the phone's digits with the country code and no '+', e.g. 9725XXXXXXXX. */
        phoneSha256: z.string().regex(/^[0-9a-f]{64}$/),
        userId: z.string().uuid(),
        restaurantId: z.string().uuid(),
      })
      .strict(),
  )
  .min(1)
  .max(5)
  // One phone = one binding: an ambiguous list is refused, never guessed.
  .refine((l) => new Set(l.map((b) => b.phoneSha256)).size === l.length);

export type PilotBinding = z.infer<typeof Bindings>[number];

export interface PilotConfig {
  /** The off switch: only the exact value '1' answers anyone. */
  enabled: boolean;
  appSecret: string;
  verifyToken: string;
  accessToken: string;
  phoneNumberId: string;
  bindings: PilotBinding[];
}

export function pilotConfig(env: Record<string, string | undefined> = process.env): PilotConfig | null {
  const v = (k: string) => env[k]?.trim() ?? '';
  const appSecret = v('WA_PILOT_APP_SECRET');
  const verifyToken = v('WA_PILOT_VERIFY_TOKEN');
  const accessToken = v('WA_PILOT_ACCESS_TOKEN');
  const phoneNumberId = v('WA_PILOT_PHONE_NUMBER_ID');
  const rawBindings = v('WA_PILOT_BINDINGS');
  if (!appSecret && !verifyToken && !accessToken && !phoneNumberId && !rawBindings) return null;
  const bad: string[] = [];
  if (appSecret.length < 16) bad.push('WA_PILOT_APP_SECRET');
  if (verifyToken.length < 16) bad.push('WA_PILOT_VERIFY_TOKEN');
  if (!accessToken) bad.push('WA_PILOT_ACCESS_TOKEN');
  if (!/^\d{5,30}$/.test(phoneNumberId)) bad.push('WA_PILOT_PHONE_NUMBER_ID');
  let bindings: PilotBinding[] = [];
  try {
    bindings = Bindings.parse(JSON.parse(rawBindings));
  } catch {
    bad.push('WA_PILOT_BINDINGS');
  }
  if (bad.length) {
    // Names only, never values.
    console.warn('[wa.pilot] off: missing or malformed', bad.join(', '));
    return null;
  }
  return { enabled: v('WA_PILOT_ENABLED') === '1', appSecret, verifyToken, accessToken, phoneNumberId, bindings };
}

export const sha256Hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(sha256Hex(a), 'hex');
  return timingSafeEqual(x, Buffer.from(sha256Hex(b), 'hex'));
}

/** The binding of a sender Meta asserted (digits, no '+'), or null. */
export function bindingOf(cfg: PilotConfig, from: string): PilotBinding | null {
  if (!/^\d{8,15}$/.test(from)) return null;
  const h = sha256Hex(from);
  return cfg.bindings.find((b) => safeEqual(b.phoneSha256, h)) ?? null;
}

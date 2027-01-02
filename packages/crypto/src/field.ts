import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/**
 * One text field encrypted at rest: AES-256-GCM in the envelope `v1:<kid>:<iv>:<tag>:<ct>`, every
 * part unpadded base64url (the CHECK of `supplier_bank_accounts`, migration 0072).
 *
 *  - The key variable holds `kid:key` pairs, comma separated. The first one writes, all of them read:
 *    a new key goes first, the old one stays until no row uses it.
 *  - A key is 32 bytes, as 64 hex characters or as base64. Nothing else: a passphrase is refused, not
 *    folded into a key.
 *  - `aad` binds the text to its row (`<restaurant>:<supplier>`): copied to another one it does not open.
 *  - Nothing thrown here holds the text, the envelope or a key: a fixed message and a reason.
 */
export type FieldKeyProblem = 'missing' | 'malformed' | 'unknown_key' | 'unreadable' | 'bad_input';

export class FieldKeyError extends Error {
  constructor(readonly reason: FieldKeyProblem) {
    super(`field encryption: ${reason}`);
    this.name = 'FieldKeyError';
  }
}

export interface FieldKeys {
  writeKid: string;
  byKid: ReadonlyMap<string, Buffer>;
}

const KID = /^[A-Za-z0-9_-]{1,64}$/;
const ENVELOPE = /^v1:([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{16}):([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]{2,})$/;

function keyOf(raw: string): Buffer | null {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  if (!/^(?:[A-Za-z0-9+/]{43}=?|[A-Za-z0-9_-]{43})$/.test(raw)) return null;
  const key = Buffer.from(raw, 'base64');
  return key.length === 32 ? key : null;
}

/** The keys of a variable. Throws `missing` or `malformed`; one broken pair makes all of it malformed. */
export function parseFieldKeys(raw: string | undefined): FieldKeys {
  if (!raw?.trim()) throw new FieldKeyError('missing');
  const byKid = new Map<string, Buffer>();
  for (const pair of raw.trim().split(',')) {
    const at = pair.indexOf(':');
    const kid = pair.slice(0, at).trim();
    const key = keyOf(pair.slice(at + 1).trim());
    if (at < 1 || !KID.test(kid) || !key || byKid.has(kid)) throw new FieldKeyError('malformed');
    byKid.set(kid, key);
  }
  return { writeKid: [...byKid.keys()][0]!, byKid };
}

export function fieldKeyStatus(raw: string | undefined): 'ok' | 'missing' | 'malformed' {
  try {
    parseFieldKeys(raw);
    return 'ok';
  } catch (e) {
    return (e as FieldKeyError).reason === 'missing' ? 'missing' : 'malformed';
  }
}

export function encryptField(plain: string, aad: string, keys: FieldKeys): string {
  if (!plain || !aad) throw new FieldKeyError('bad_input');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keys.byKid.get(keys.writeKid)!, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', keys.writeKid, ...[iv, cipher.getAuthTag(), ct].map((b) => b.toString('base64url'))].join(':');
}

export function decryptField(envelope: string, aad: string, keys: FieldKeys): string {
  const m = ENVELOPE.exec(envelope);
  if (!m) throw new FieldKeyError('unreadable');
  const key = keys.byKid.get(m[1]!);
  if (!key) throw new FieldKeyError('unknown_key');
  try {
    const open = createDecipheriv('aes-256-gcm', key, Buffer.from(m[2]!, 'base64url'), { authTagLength: 16 });
    open.setAAD(Buffer.from(aad, 'utf8'));
    open.setAuthTag(Buffer.from(m[3]!, 'base64url'));
    return Buffer.concat([open.update(Buffer.from(m[4]!, 'base64url')), open.final()]).toString('utf8');
  } catch {
    throw new FieldKeyError('unreadable');
  }
}

/**
 * A keyed fingerprint of a content, `<kid>:<hex>`. A plain hash of a short content with few unknown
 * digits can be guessed by trying them all; this one cannot without the key.
 */
export function fingerprint(content: Uint8Array, purpose: string, keys: FieldKeys): string {
  return `${keys.writeKid}:${createHmac('sha256', keys.byKid.get(keys.writeKid)!).update(`${purpose}\0`).update(content).digest('hex')}`;
}

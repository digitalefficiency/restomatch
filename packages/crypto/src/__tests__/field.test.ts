import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FieldKeyError, decryptField, encryptField, fieldKeyStatus, fingerprint, parseFieldKeys } from '../field';

// Made-up numbers only.
const ACCOUNT = '123456789';
const A = randomBytes(32).toString('hex');
const B = randomBytes(32).toString('base64');
const AAD = 'rest-1:supplier-1';
/** The CHECK of supplier_bank_accounts (0072). */
const ENVELOPE = /^v[0-9]{1,3}:[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{2,}$/;

const caught = (fn: () => unknown): FieldKeyError => {
  try {
    fn();
  } catch (e) {
    return e as FieldKeyError;
  }
  throw new Error('expected a throw');
};

describe('parseFieldKeys', () => {
  it('reads hex and base64 keys; the first one writes', () => {
    const keys = parseFieldKeys(`k2:${A}, k1:${B}`);
    expect(keys.writeKid).toBe('k2');
    expect([...keys.byKid.keys()]).toEqual(['k2', 'k1']);
  });

  it('a missing variable and a broken one are told apart, and neither says what it read', () => {
    expect(fieldKeyStatus(undefined)).toBe('missing');
    expect(fieldKeyStatus('  ')).toBe('missing');
    for (const bad of [A, 'k1:', `k1:${A.slice(2)}`, 'k1:a long passphrase of a person', `k 1:${A}`, `k1:${A},k1:${B}`, `k1:${A},,`, `k1:${A},k2:short`]) {
      expect(fieldKeyStatus(bad), bad).toBe('malformed');
      const e = caught(() => parseFieldKeys(bad));
      expect(e).toBeInstanceOf(FieldKeyError);
      expect(e.message).toBe('field encryption: malformed');
      expect(e.reason).toBe('malformed');
    }
    expect(fieldKeyStatus(`k1:${A}`)).toBe('ok');
  });
});

describe('encryptField / decryptField', () => {
  const keys = parseFieldKeys(`k1:${A}`);

  it('round trip, in the envelope the database accepts, and never twice the same', () => {
    const one = encryptField(ACCOUNT, AAD, keys);
    const two = encryptField(ACCOUNT, AAD, keys);
    expect(one).toMatch(ENVELOPE);
    expect(one).not.toBe(two);
    expect(one).not.toContain(ACCOUNT);
    expect(decryptField(one, AAD, keys)).toBe(ACCOUNT);
    expect(encryptField('1', AAD, keys)).toMatch(ENVELOPE);
  });

  it('a changed tag, text, iv or key id is refused', () => {
    const parts = encryptField(ACCOUNT, AAD, keys).split(':');
    const flip = (s: string) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
    for (const at of [2, 3, 4]) {
      const changed = parts.map((p, i) => (i === at ? flip(p) : p)).join(':');
      expect(caught(() => decryptField(changed, AAD, keys)).reason).toBe('unreadable');
    }
  });

  it('a short tag is not accepted in place of the whole one', () => {
    const parts = encryptField(ACCOUNT, AAD, keys).split(':');
    parts[3] = Buffer.from(parts[3]!, 'base64url').subarray(0, 4).toString('base64url');
    expect(caught(() => decryptField(parts.join(':'), AAD, keys)).reason).toBe('unreadable');
  });

  it('a row copied to another supplier or another restaurant does not open', () => {
    const e = encryptField(ACCOUNT, AAD, keys);
    expect(caught(() => decryptField(e, 'rest-1:supplier-2', keys)).reason).toBe('unreadable');
    expect(caught(() => decryptField(e, 'rest-2:supplier-1', keys)).reason).toBe('unreadable');
  });

  it('after a key is replaced, old rows still open and new ones are written with the new key', () => {
    const old = encryptField(ACCOUNT, AAD, keys);
    const rotated = parseFieldKeys(`k2:${B},k1:${A}`);
    expect(decryptField(old, AAD, rotated)).toBe(ACCOUNT);
    expect(encryptField(ACCOUNT, AAD, rotated)).toMatch(/^v1:k2:/);
  });

  it('a row of a key that is gone says so, and nothing thrown holds the number', () => {
    const e = encryptField(ACCOUNT, AAD, keys);
    const gone = caught(() => decryptField(e, AAD, parseFieldKeys(`k9:${B}`)));
    expect(gone.reason).toBe('unknown_key');
    for (const err of [gone, caught(() => decryptField(ACCOUNT, AAD, keys)), caught(() => encryptField('', AAD, keys)), caught(() => encryptField(ACCOUNT, '', keys))]) {
      expect(err).toBeInstanceOf(FieldKeyError);
      expect(`${err.message} ${err.stack} ${JSON.stringify(err)} ${String(err.cause)}`).not.toContain(ACCOUNT);
    }
  });
});

describe('fingerprint', () => {
  it('says whether a content is the same, and is of no use without the key', () => {
    const keys = parseFieldKeys(`k1:${A}`);
    const bytes = new TextEncoder().encode(ACCOUNT);
    const f = fingerprint(bytes, 'bank-file', keys);
    expect(f).toMatch(/^k1:[0-9a-f]{64}$/);
    expect(fingerprint(bytes, 'bank-file', keys)).toBe(f);
    expect(fingerprint(new TextEncoder().encode('123456780'), 'bank-file', keys)).not.toBe(f);
    expect(fingerprint(bytes, 'other', keys)).not.toBe(f);
    // Someone who tries every number with another key finds none that matches.
    expect(fingerprint(bytes, 'bank-file', parseFieldKeys(`k1:${B}`))).not.toBe(f);
  });
});

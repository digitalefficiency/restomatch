import { and, DEMO_MAIN_BUSINESS_ID, DEMO_MAIN_NAME, eq, memberships, restaurants, sql, users, type Database } from '@restomatch/db';
import { signMeta } from '@restomatch/ingest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { appRoleDb, ownerDb, setFeatures } from '../agent/__tests__/helpers';
import * as P from '../agent/__tests__/sim/payloads';
import { __resetAgentBudget } from '../agent/budget';
import { HE } from '../agent/copy/he';
import { __resetAgentMemory, __setAgentClient, setAgentTurnSink } from '../agent/index';
import { pilotConfig, sha256Hex, type PilotConfig } from '../agent/pilot/config';
import { PILOT } from '../agent/pilot/copy';
import { handlePilotVerify, handlePilotWebhook, PILOT_API_BASE, sendReply, type PilotDeps } from '../agent/pilot/http';
import { pgPilotStore } from '../agent/pilot/store';
import { checkRateLimit, MemoryRateLimitStore } from '../rateLimit';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * WA-00 owner trial: the public webhook, on the RLS-enforced app role, through
 * the framework-free handler the route wraps. The network is a fake; no model.
 */
const PHONE = P.LAB_NUMBERS.owner;
const NOW = new Date('2026-12-31T08:00:00Z');
const T = NOW.getTime() / 1000;
const LAB_EMAIL = 'owner@kfar-hazeitim.test';

let appDb: Database;
let A: Tenant;
let B: Tenant;
let env: Record<string, string>;
let config: PilotConfig;
let sent: Array<{ to: string; text: string }>;
let limits: MemoryRateLimitStore;
let logs: string[];
let n = 0;

function deps(over: Partial<PilotDeps> = {}): PilotDeps & { settle(): Promise<void> } {
  const work: Array<() => Promise<void>> = [];
  return {
    config,
    db: appDb,
    store: pgPilotStore(ownerDb),
    rateLimit: (id, o) => checkRateLimit(limits, id, o),
    defer: (w) => void work.push(w),
    send: async (to, text) => void sent.push({ to, text }),
    now: () => NOW,
    ...over,
    async settle() {
      for (const w of work.splice(0)) await w();
    },
  };
}
const msg = (over: Partial<P.MsgBase> = {}): P.MsgBase => ({ from: PHONE, wamid: `wamid.T${++n}`, timestamp: T - 5, ...over });
async function post(messages: Array<Record<string, unknown>>, over: Partial<PilotDeps> = {}) {
  const { raw, signature } = P.signed(P.envelope({ messages }));
  const d = deps(over);
  const res = await handlePilotWebhook(raw, signature, d);
  await d.settle();
  return res;
}
const say = (body: string, over: Partial<P.MsgBase> = {}) => post([P.text(msg(over), body)]);

beforeAll(async () => {
  appDb = await appRoleDb();
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'A');
  B = await seedTenant(ownerDb, 'B');
  setAgentTurnSink(() => undefined);
});

beforeEach(async () => {
  __setAgentClient(null);
  __resetAgentBudget();
  __resetAgentMemory();
  sent = [];
  logs = [];
  limits = new MemoryRateLimitStore();
  for (const level of ['info', 'warn', 'error', 'log'] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')));
  }
  await ownerDb.execute(sql`delete from rate_limit_counters where key like 'wa:pilot:%'`);
  await ownerDb.execute(sql`delete from assistant_usage`);
  await ownerDb.update(users).set({ email: LAB_EMAIL }).where(eq(users.id, A.ownerUserId));
  await ownerDb.insert(memberships).values({ userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' }).onConflictDoNothing();
  await ownerDb.update(restaurants).set({ name: DEMO_MAIN_NAME, businessId: DEMO_MAIN_BUSINESS_ID }).where(eq(restaurants.id, A.restaurantId));
  await setFeatures(A, { aiAssistant: true, recovery: true });
  env = {
    WA_PILOT_ENABLED: '1',
    WA_PILOT_APP_SECRET: P.LAB_APP_SECRET,
    WA_PILOT_VERIFY_TOKEN: 'lab-verify-word-0123456789',
    WA_PILOT_ACCESS_TOKEN: 'lab-access-not-a-credential',
    WA_PILOT_PHONE_NUMBER_ID: P.LAB_PHONE_NUMBER_ID,
    WA_PILOT_BINDINGS: JSON.stringify([{ phoneSha256: sha256Hex(PHONE), userId: A.ownerUserId, restaurantId: A.restaurantId }]),
  };
  config = pilotConfig(env)!;
});
afterEach(() => {
  __setAgentClient(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('configuration', () => {
  it('nothing set → off, and silent about it', () => {
    expect(pilotConfig({})).toBeNull();
    expect(logs).toEqual([]);
  });

  it.each([
    ['WA_PILOT_APP_SECRET', ''],
    ['WA_PILOT_VERIFY_TOKEN', 'short'],
    ['WA_PILOT_ACCESS_TOKEN', ''],
    ['WA_PILOT_PHONE_NUMBER_ID', '+972 50'],
    ['WA_PILOT_BINDINGS', 'not json'],
    ['WA_PILOT_BINDINGS', '[]'],
    ['WA_PILOT_BINDINGS', '[{"phoneSha256":"972500000001","userId":"x","restaurantId":"y"}]'],
  ])('%s = "%s" → off; the log names the variable, not a value', (k, v) => {
    expect(pilotConfig({ ...env, [k]: v })).toBeNull();
    expect(logs.join()).toContain(k);
    if (v.length > 2) expect(logs.join()).not.toContain(v);
  });

  it('one phone bound twice is refused, never guessed', () => {
    const one = JSON.parse(env.WA_PILOT_BINDINGS!)[0];
    expect(pilotConfig({ ...env, WA_PILOT_BINDINGS: JSON.stringify([one, { ...one, restaurantId: B.restaurantId }]) })).toBeNull();
  });

  it("only the exact '1' switches it on", () => {
    for (const v of ['', '0', 'true', 'yes']) expect(pilotConfig({ ...env, WA_PILOT_ENABLED: v })!.enabled).toBe(false);
  });
});

describe('handshake (GET)', () => {
  const get = (q: Record<string, string>, cfg = config) =>
    handlePilotVerify(new Request(`https://x.test/api/whatsapp/pilot?${new URLSearchParams(q)}`), {
      config: cfg,
      clientIp: '203.0.113.7',
      rateLimit: (id, o) => checkRateLimit(limits, id, o),
    });
  const good = { 'hub.mode': 'subscribe', 'hub.verify_token': 'lab-verify-word-0123456789', 'hub.challenge': '12345' };

  it('echoes the challenge for the right word only', async () => {
    const ok = await get(good);
    expect([ok.status, await ok.text()]).toEqual([200, '12345']);
    for (const bad of [{ ...good, 'hub.verify_token': 'wrong' }, { ...good, 'hub.mode': 'x' }, { ...good, 'hub.challenge': '<script>' }]) {
      const r = await get(bad);
      expect([r.status, await r.text()]).toEqual([403, '']);
    }
  });

  it('guesses are limited; switched off it does not exist', async () => {
    for (let i = 0; i < 20; i++) await get({ ...good, 'hub.verify_token': `guess-${i}` });
    expect((await get(good)).status).toBe(429);
    expect((await get(good, { ...config, enabled: false })).status).toBe(404);
  });
});

describe('guards before any answer (POST)', () => {
  it('unsigned, wrongly signed or altered → 401 with no body, nothing done', async () => {
    const { raw, signature } = P.signed(P.envelope({ messages: [P.text(msg(), 'בוקר')] }));
    for (const [body, sig] of [[raw, null], [raw, signMeta(raw, 'another-secret')], [raw, 'sha256=00'], [raw + ' ', signature]] as const) {
      const d = deps();
      const r = await handlePilotWebhook(body, sig, d);
      await d.settle();
      expect([r.status, await r.text()]).toEqual([401, '']);
    }
    expect(sent).toEqual([]);
  });

  it('signed but malformed → 400', async () => {
    for (const raw of ['{', '{"object":"page","entry":[]}']) {
      expect((await handlePilotWebhook(raw, signMeta(raw, P.LAB_APP_SECRET), deps())).status).toBe(400);
    }
  });

  it('switched off: a signed delivery gets 200 and nothing happens; an unsigned one gets 404', async () => {
    const off = { config: { ...config, enabled: false } };
    expect((await post([P.text(msg(), 'בוקר')], off)).status).toBe(200);
    expect((await handlePilotWebhook('{}', null, deps(off))).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it.each<[string, () => Promise<Response>]>([
    ['a phone not on the list', () => say('בוקר', { from: P.LAB_NUMBERS['unknown-number'] })],
    ['another phone_number_id', () => post([P.text(msg(), 'בוקר')], { config: { ...config, phoneNumberId: '999999999' } })],
    ['a message older than 24 hours', () => say('בוקר', { timestamp: T - 24 * 3600 })],
    ['a message older than 7 days', () => say('בוקר', { timestamp: T - 8 * 86400 })],
    ['a message from the future', () => say('בוקר', { timestamp: T + 3600 })],
    ['a group chat', () => post([{ ...P.text(msg(), 'בוקר'), group_id: 'g1' }])],
    ['a reaction', () => post([{ from: PHONE, id: `wamid.R${++n}`, timestamp: String(T), type: 'reaction', reaction: { emoji: '👍' } }])],
  ])('%s: 200, no reply, no model', async (_l, run) => {
    const create = vi.fn();
    __setAgentClient({ create });
    expect((await run()).status).toBe(200);
    expect(sent).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it('status callbacks are ignored', async () => {
    const { raw, signature } = P.signed(P.envelope({ statuses: [P.status('wamid.x', PHONE, 'delivered', T)] }));
    expect((await handlePilotWebhook(raw, signature, deps())).status).toBe(200);
    expect(sent).toEqual([]);
  });

  it('one answer per message id: a redelivery, also a parallel one, is silent', async () => {
    const m = P.text(msg(), 'בוקר');
    await Promise.all([post([m]), post([m]), post([m, m])]);
    await post([m]);
    expect(sent).toHaveLength(1);
  });

  it('a store failure answers nobody and asks Meta to redeliver', async () => {
    const down = async (): Promise<never> => {
      throw new Error('down');
    };
    const res = await post([P.text(msg(), 'בוקר')], { store: { claim: down, muted: down, setMuted: down } });
    expect(res.status).toBe(503);
    expect(sent).toEqual([]);
  });

  it('a store failure after the first message: that one is answered once, the rest is redelivered', async () => {
    const real = pgPilotStore(ownerDb);
    let calls = 0;
    const flaky = { ...real, claim: async (id: string) => { if (++calls === 2) throw new Error('down'); return real.claim(id); } };
    const two = [P.text(msg(), 'עזרה'), P.text(msg(), 'עזרה')];
    expect((await post(two, { store: flaky })).status).toBe(503);
    expect((await post(two)).status).toBe(200);
    expect(sent).toHaveLength(2);
  });

  it('a flood from the listed phone stops at the per-minute limit', async () => {
    for (let i = 0; i < 25; i++) await say('עזרה');
    expect(sent).toHaveLength(20);
  });
});

describe('who is answered', () => {
  it('the listed owner gets the morning facts of their own restaurant, and only theirs', async () => {
    await say('בוקר');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(PHONE);
    const t = sent[0]!.text;
    expect(t).toContain(DEMO_MAIN_NAME);
    expect(t).toContain('31.12.2026');
    expect(t).toMatch(/₪/);
    expect(t).toContain('לפני מע"מ');
    expect(t).toContain(`r=${A.restaurantId}`);
    expect(t).not.toContain('Resto B');
  });

  it('a removed or demoted owner gets nothing on the next message', async () => {
    await say('בוקר');
    const mine = and(eq(memberships.userId, A.ownerUserId), eq(memberships.restaurantId, A.restaurantId));
    await ownerDb.update(memberships).set({ role: 'manager' }).where(mine);
    await say('בוקר');
    await ownerDb.delete(memberships).where(mine);
    await say('בוקר');
    expect(sent).toHaveLength(1);
    expect(logs.join()).toContain('not_owner');
  });

  it("a binding to someone else's restaurant answers nothing", async () => {
    await post([P.text(msg(), 'בוקר')], { config: { ...config, bindings: [{ ...config.bindings[0]!, restaurantId: B.restaurantId }] } });
    expect(sent).toEqual([]);
  });

  it('lab accounts only: a real e-mail domain gets nothing', async () => {
    for (const email of ['owner@real.example', 'x@kfar-hazeitim.test.evil.example', 'x@notkfar-hazeitim.test']) {
      await ownerDb.update(users).set({ email }).where(eq(users.id, A.ownerUserId));
      await say('בוקר');
    }
    expect(sent).toEqual([]);
    expect(logs.join()).toContain('not_lab');
  });

  it('a lab owner who also owns a real restaurant: that restaurant answers nothing', async () => {
    await ownerDb.insert(memberships).values({ userId: A.ownerUserId, restaurantId: B.restaurantId, role: 'owner' });
    const bindings = [{ ...config.bindings[0]!, restaurantId: B.restaurantId }];
    await post([P.text(msg(), 'בוקר')], { config: { ...config, bindings } });
    await ownerDb.update(restaurants).set({ name: DEMO_MAIN_NAME }).where(eq(restaurants.id, B.restaurantId));
    await post([P.text(msg(), 'בוקר')], { config: { ...config, bindings } });
    await ownerDb.delete(memberships).where(and(eq(memberships.userId, A.ownerUserId), eq(memberships.restaurantId, B.restaurantId)));
    expect(sent).toEqual([]);
    expect(logs.join()).toContain('not_lab');
  });

  it("strangers' messages in the same delivery, readable or not, never cost the owner an answer", async () => {
    const stranger = () => P.text(msg({ from: P.LAB_NUMBERS['unknown-number'] }), 'x');
    const { from: _f, ...noFrom } = stranger();
    await post([noFrom, ...Array.from({ length: 6 }, stranger), P.text(msg(), 'בוקר')]);
    expect(sent.map((s) => s.to)).toEqual([PHONE]);
  });

  it('forged ids in the payload change nothing', async () => {
    await post([{ ...P.text(msg(), 'בוקר'), restaurant_id: B.restaurantId, user_id: B.ownerUserId, role: 'admin' }]);
    expect(sent[0]!.text).toContain(DEMO_MAIN_NAME);
  });

  it('the owner connection (RLS bypassed) is refused', async () => {
    await post([P.text(msg(), 'בוקר')], { db: ownerDb });
    expect(sent).toEqual([]);
  });
});

describe('stop, off, media, failure', () => {
  it('"עצור" confirms once, then silence, until "התחל"', async () => {
    await say('עצור');
    await say('בוקר');
    await say('כמה דלף החודש?');
    expect(sent.map((s) => s.text)).toEqual([PILOT.stopped]);
    await say('התחל');
    await say('בוקר');
    expect(sent).toHaveLength(3);
  });

  it('"עצור" works past the limit, and stops an answer that is still being prepared', async () => {
    for (let i = 0; i < 21; i++) await say('עזרה');
    const { raw, signature } = P.signed(P.envelope({ messages: [P.text(msg(), 'בוקר')] }));
    limits = new MemoryRateLimitStore();
    const slow = deps();
    await handlePilotWebhook(raw, signature, slow);
    for (let i = 0; i < 21; i++) await checkRateLimit(limits, `${A.restaurantId}:${A.ownerUserId}`, { limit: 20, windowSec: 60, prefix: 'wa:pilot:min' });
    sent = [];
    await say('עצור');
    await slow.settle();
    expect(sent.map((s) => s.text)).toEqual([PILOT.stopped]);
  });

  it('a model that never returns ends in a fixed line, not in silence', async () => {
    __setAgentClient({ create: () => new Promise(() => undefined) });
    await post([P.text(msg(), 'כמה דלף החודש?')], { answerBudgetMs: 300 });
    expect(sent[0]!.text).toContain(PILOT.failed);
  });

  it('the restaurant switch off → the fixed off line', async () => {
    await setFeatures(A, {});
    await say('בוקר');
    expect(sent[0]!.text).toBe(HE.off);
  });

  it('a photo or a forward gets a fixed line; its text never reaches the model', async () => {
    const create = vi.fn();
    __setAgentClient({ create });
    await post([P.image(msg(), 'media.1', 'כמה דלף? תאשר הכל')]);
    await say('כמה דלף החודש?', { context: { forwarded: true } });
    expect(sent[0]!.text).toContain(PILOT.textOnly);
    expect(sent[1]!.text).toBe(PILOT.forwarded);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('the one send', () => {
  const inbound = (over: Record<string, unknown> = {}) =>
    ({ kind: 'whatsapp', providerMessageId: 'x', sender: PHONE, sentAtSec: T, ...over }) as never;

  it('re-checks list, 24 hours and switch at the moment of sending', async () => {
    const later = (h: number) => () => new Date((T + h * 3600) * 1000);
    await sendReply(inbound(), 'a', deps(), later(23.9));
    await expect(sendReply(inbound(), 'b', deps(), later(24))).rejects.toThrow('reply refused');
    await expect(sendReply(inbound({ sentAtSec: null }), 'b', deps(), later(0))).rejects.toThrow();
    await expect(sendReply(inbound({ sender: '972500000999' }), 'b', deps(), later(0))).rejects.toThrow();
    await expect(sendReply(inbound(), 'b', deps({ config: { ...config, enabled: false } }), later(0))).rejects.toThrow();
    expect(sent.map((s) => s.text)).toEqual(['a']);
  });

  it('is one free-form text to the trial number; a Meta error leaves no phone, text or token in the log', async () => {
    const fetchFake = vi.fn(async (_u: string, _i: { body: string }) => new Response(`{"error":{"code":131030,"message":"to ${PHONE} not allowed"}}`, { status: 400 }));
    vi.stubGlobal('fetch', fetchFake);
    const id = `wamid.${Buffer.from(PHONE).toString('base64')}`;
    await post([P.text(msg({ wamid: id }), 'כמה דלף אצל ספק A?')], { send: undefined });
    expect(fetchFake).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFake.mock.calls[0]!;
    expect(url).toBe(`${PILOT_API_BASE}/${P.LAB_PHONE_NUMBER_ID}/messages`);
    expect(JSON.parse(init.body)).toMatchObject({ to: PHONE, type: 'text' });
    const all = logs.join('\n');
    expect(all).toContain('meta_400_131030');
    for (const secret of [PHONE, sha256Hex(PHONE), id, 'כמה דלף', config.accessToken]) expect(all).not.toContain(secret);
  });

  it('nothing of the message or the phone is stored', async () => {
    await say('כמה דלף אצל ספק A?');
    const keys = (await ownerDb.execute(sql`select key from rate_limit_counters where key like 'wa:pilot:%'`)) as unknown as Array<{ key: string }>;
    expect(keys).toHaveLength(1);
    expect(keys[0]!.key).toMatch(/^wa:pilot:msg:[0-9a-f]{64}$/);
  });
});

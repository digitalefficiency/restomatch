/**
 * The owner trial over WhatsApp (WA-00): the webhook, framework-free. It only
 * reads business data (a question does count in the restaurant's shared Ask
 * quota, `assistant_usage`), and only ever answers a listed phone that wrote in
 * the last 24 hours. A bridge: WA-05ʰ deletes it.
 *
 * Order, cheapest refusal first; nothing of the payload is read before the HMAC:
 *   1. configured, else 404 with no body (the route "does not exist")
 *   2. method, per-IP limit, 64 KB cap       (the web's guardPublicRequest)
 *   3. X-Hub-Signature-256 over the raw body → 401 (404 while switched off)
 *   4. off switch → 200, nothing happens
 *   5. parse → 400, each message on its own; status callbacks carry none
 *   6. the trial's phone_number_id · age ≤ 24 h · sender on the list → else silence
 *   7. muted by "עצור"? · message id taken once (Postgres) · per-person limit
 *   8. after the 200: owner role and lab restaurant re-read, answer, one send
 * Whatever is refused in 6–8 gets no reply: a stranger learns nothing.
 */
import { and, DEMO_EMAIL_DOMAIN, DEMO_MAIN_BUSINESS_ID, DEMO_MAIN_NAME, eq, memberships, restaurants, users, type Database } from '@restomatch/db';
import { parseWhatsAppWebhook, verifyMetaSignature, type InboundMessage } from '@restomatch/ingest';
import { WhatsAppCloudNotifier } from '../../notifications/whatsappCloud';
import type { RateLimitOptions, RateLimitResult } from '../../rateLimit';
import { assertAgentConnection, runInAgentTx, type AgentBinding } from '../caller';
import { isStart, isStop, pilotAnswer, withLink } from './answer';
import { bindingOf, safeEqual, sha256Hex, type PilotBinding, type PilotConfig } from './config';
import { PILOT } from './copy';
import type { PilotStore } from './store';

export const PILOT_MAX_BODY_BYTES = 64 * 1024;
export const PILOT_IP_LIMIT: RateLimitOptions = { limit: 300, windowSec: 60, prefix: 'wa:pilot:ip' };
export const PILOT_VERIFY_LIMIT: RateLimitOptions = { limit: 20, windowSec: 60, prefix: 'wa:pilot:verify' };
export const PILOT_MINUTE_LIMIT: RateLimitOptions = { limit: 20, windowSec: 60, prefix: 'wa:pilot:min' };
export const PILOT_DAY_LIMIT: RateLimitOptions = { limit: 300, windowSec: 86_400, prefix: 'wa:pilot:day' };
/** Meta's customer-service window: a free-form reply only within 24 h of the person's message. */
export const REPLY_WINDOW_SEC = 24 * 3600;
const MAX_FUTURE_SEC = 5 * 60;
const MAX_PER_DELIVERY = 5;
const MAX_TEXT = 1000;
/** All answers of one delivery; well inside the route's maxDuration, so a slow model ends in a reply, not in silence. */
const ANSWER_BUDGET_MS = 40_000;
const SEND_TIMEOUT_MS = 10_000;

export interface PilotDeps {
  config: PilotConfig;
  /** The RLS-enforced app-role connection. */
  db: Database;
  store: PilotStore;
  rateLimit: (identifier: string, opts: RateLimitOptions) => Promise<RateLimitResult>;
  /** Runs work after the response (Next's `after`): Meta wants its 200 quickly. */
  defer: (work: () => Promise<void>) => void;
  /** One text to one phone. Default: the Cloud API. Tests pass a fake. */
  send?: (to: string, text: string) => Promise<unknown>;
  now?: () => Date;
  answerBudgetMs?: number;
  env?: NodeJS.ProcessEnv;
}

const empty = (status: number) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });
export const pilotNotFound = () => empty(404);

const log = (e: Record<string, unknown>) => console.info('[wa.pilot]', JSON.stringify(e));

/** GET: Meta's subscription handshake. */
export async function handlePilotVerify(
  req: Request,
  deps: Pick<PilotDeps, 'config' | 'rateLimit'> & { clientIp: string },
): Promise<Response> {
  if (!deps.config.enabled) return pilotNotFound();
  if (!(await deps.rateLimit(deps.clientIp || 'unknown', PILOT_VERIFY_LIMIT)).allowed) return empty(429);
  const q = new URL(req.url).searchParams;
  const challenge = q.get('hub.challenge') ?? '';
  if (
    q.get('hub.mode') !== 'subscribe' ||
    !safeEqual(q.get('hub.verify_token') ?? '', deps.config.verifyToken) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(challenge)
  ) {
    return empty(403);
  }
  return new Response(challenge, { headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
}

interface MessageMeta {
  type: string;
  forwarded: boolean;
  group: boolean;
}
type Incoming = { m: InboundMessage; meta: MessageMeta };

/**
 * Each message through the shared intake parser ON ITS OWN, so one the parser
 * cannot read (a stranger's, batched by Meta with the owner's) is skipped and
 * not the whole delivery. Adds what that parser drops: type, "forwarded", group.
 * Throws when the delivery itself is not a WhatsApp one.
 */
function incoming(json: unknown): Incoming[] {
  const body = json as { object?: unknown; entry?: unknown };
  if (body?.object !== 'whatsapp_business_account' || !Array.isArray(body.entry)) throw new Error('not a WhatsApp delivery');
  const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
  const out: Incoming[] = [];
  let unreadable = 0;
  for (const change of body.entry.flatMap((e) => list(e?.changes))) {
    for (const raw of list(change?.value?.messages)) {
      const one = { field: change.field, value: { metadata: change.value.metadata, messages: [raw] } };
      try {
        const [m] = parseWhatsAppWebhook({ object: body.object, entry: [{ changes: [one] }] });
        if (!m) continue;
        const forwarded = Boolean(raw.context?.forwarded || raw.context?.frequently_forwarded);
        out.push({ m, meta: { type: String(raw.type), forwarded, group: Boolean(raw.group_id) } });
      } catch {
        unreadable += 1;
      }
    }
  }
  if (unreadable) log({ outcome: 'unreadable', count: unreadable });
  return out;
}

/** POST: a Meta delivery whose body was read under the size cap. */
export async function handlePilotWebhook(rawBody: string, signature: string | null, deps: PilotDeps): Promise<Response> {
  const { config } = deps;
  if (!verifyMetaSignature(rawBody, signature, config.appSecret)) return config.enabled ? empty(401) : pilotNotFound();
  if (!config.enabled) return empty(200);

  let messages: Incoming[];
  try {
    messages = incoming(JSON.parse(rawBody));
  } catch {
    return empty(400);
  }

  const now = deps.now ?? (() => new Date());
  const mine = messages.flatMap(({ m, meta }) => {
    if (meta.group || meta.type === 'reaction' || meta.type === 'system') return [];
    if (m.phoneNumberId !== config.phoneNumberId || !insideWindow(m.sentAtSec, now())) return [];
    const b = bindingOf(config, m.sender);
    return b ? [{ m, b, meta }] : [];
  });
  const accepted: typeof mine = [];
  let status = 200;
  for (const a of mine.slice(0, MAX_PER_DELIVERY)) {
    const { m, b } = a;
    const own = a.meta.type === 'text' && !a.meta.forwarded ? (m.body ?? '') : '';
    try {
      if ((await deps.store.muted(b)) && !isStart(own)) continue;
      if (!(await deps.store.claim(m.providerMessageId))) continue;
      // "עצור" counts at once and before any limit, so it also stops answers still being prepared.
      if (isStop(own)) {
        await deps.store.setMuted(b, true);
        accepted.push(a);
        continue;
      }
    } catch {
      // Let Meta redeliver; what was accepted above is taken and will not be answered twice.
      console.warn('[wa.pilot] store unavailable');
      status = 503;
      break;
    }
    const person = `${b.restaurantId}:${b.userId}`;
    if (!(await deps.rateLimit(person, PILOT_MINUTE_LIMIT)).allowed || !(await deps.rateLimit(person, PILOT_DAY_LIMIT)).allowed) {
      log({ msg: shortId(m), restaurantId: b.restaurantId, outcome: 'rate_limited' });
      continue;
    }
    accepted.push(a);
  }
  if (accepted.length) {
    deps.defer(async () => {
      const until = Date.now() + (deps.answerBudgetMs ?? ANSWER_BUDGET_MS);
      for (const a of accepted) await answerOne(a.m, a.b, a.meta, deps, now, until);
    });
  }
  return empty(status);
}

/** `p`, or a rejection after `ms`. The work itself is not cancelled (the agent still records what it spent). */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_r, reject) => {
    t = setTimeout(() => reject(Object.assign(new Error(what), { name: what })), Math.max(0, ms));
  });
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}

const shortId = (m: InboundMessage) => sha256Hex(m.providerMessageId).slice(0, 12);

function insideWindow(sentAtSec: number | null, at: Date): boolean {
  if (sentAtSec === null) return false;
  const age = at.getTime() / 1000 - sentAtSec;
  return age < REPLY_WINDOW_SEC && age > -MAX_FUTURE_SEC;
}

/**
 * The person behind a binding, as the database knows them NOW: still an owner
 * of that restaurant, and both the account and the restaurant are the lab's (the
 * same identity as packages/db demoTenants). The privacy pack is unsigned, so a
 * real restaurant cannot be bound even by mistake.
 */
async function loadOwner(db: Database, b: PilotBinding): Promise<{ binding: AgentBinding } | { refused: string }> {
  const claimed: AgentBinding = { userId: b.userId, restaurantId: b.restaurantId, role: 'owner', restaurantName: '' };
  const rows = await runInAgentTx(db, claimed, (tx) =>
    tx
      .select({ restaurant: restaurants.name, businessId: restaurants.businessId, email: users.email })
      .from(memberships)
      .innerJoin(restaurants, eq(restaurants.id, memberships.restaurantId))
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.userId, b.userId), eq(memberships.restaurantId, b.restaurantId), eq(memberships.role, 'owner')))
      .limit(1),
  );
  const row = rows[0];
  if (!row) return { refused: 'not_owner' };
  const lab =
    row.email.toLowerCase().endsWith(`@${DEMO_EMAIL_DOMAIN}`) &&
    row.businessId === DEMO_MAIN_BUSINESS_ID &&
    row.restaurant === DEMO_MAIN_NAME;
  if (!lab) return { refused: 'not_lab' };
  return { binding: { ...claimed, restaurantName: row.restaurant } };
}

async function answerOne(m: InboundMessage, b: PilotBinding, meta: MessageMeta, deps: PilotDeps, now: () => Date, until: number): Promise<void> {
  const started = now().getTime();
  const line: Record<string, unknown> = { msg: shortId(m), restaurantId: b.restaurantId };
  try {
    await assertAgentConnection(deps.db);
    const who = await loadOwner(deps.db, b);
    if ('refused' in who) {
      log({ ...line, outcome: who.refused });
      return;
    }
    const text = await replyFor(m, b, who.binding, meta, deps, now, line, until);
    // Stopped while this answer was being prepared.
    if (line.outcome !== 'stop' && (await deps.store.muted(b))) {
      log({ ...line, sent: false, stopped: true });
      return;
    }
    await within(sendReply(m, text, deps, now), SEND_TIMEOUT_MS, 'send_timeout');
    log({ ...line, sent: true, ms: now().getTime() - started });
  } catch (err) {
    // Never the message: Meta's and the database's errors can quote a phone or a row.
    const status = /^WhatsApp (\d{3}):/.exec(err instanceof Error ? err.message : '')?.[1];
    const code = /"code":\s*(\d+)/.exec(err instanceof Error ? err.message : '')?.[1];
    log({ ...line, sent: false, error: status ? `meta_${status}${code ? `_${code}` : ''}` : err instanceof Error ? err.name : 'error' });
  }
}

async function replyFor(
  m: InboundMessage,
  b: PilotBinding,
  owner: AgentBinding,
  meta: MessageMeta,
  deps: PilotDeps,
  now: () => Date,
  line: Record<string, unknown>,
  until: number,
): Promise<string> {
  const text = m.body?.slice(0, MAX_TEXT) ?? '';
  if (meta.type !== 'text' || !text.trim()) {
    line.outcome = 'text_only';
    return withLink(owner, PILOT.textOnly, undefined, deps.env);
  }
  if (meta.forwarded) {
    line.outcome = 'forwarded';
    return PILOT.forwarded;
  }
  if (isStop(text)) {
    line.outcome = 'stop'; // already muted at intake
    return PILOT.stopped;
  }
  if (isStart(text)) {
    await deps.store.setMuted(b, false);
    line.outcome = 'start';
    return PILOT.help;
  }
  try {
    const a = await within(
      pilotAnswer(deps.db, owner, text, { now: now(), ...(deps.env ? { env: deps.env } : {}) }),
      until - Date.now(),
      'answer_timeout',
    );
    Object.assign(line, { outcome: a.outcome, detail: a.detail ?? null, tools: a.tools });
    return a.text;
  } catch (err) {
    Object.assign(line, { outcome: 'failed', error: err instanceof Error ? err.name : 'error' });
    return withLink(owner, PILOT.failed, undefined, deps.env);
  }
}

/**
 * The only send of the trial, and the one deliberate exception to "everything
 * through the outbox": a free-form text back to the phone that wrote, re-checked
 * here against the list and the 24 hours. Never a template, never another number.
 */
export async function sendReply(m: InboundMessage, text: string, deps: PilotDeps, now: () => Date): Promise<void> {
  const to = m.sender;
  if (!deps.config.enabled || !bindingOf(deps.config, to) || !insideWindow(m.sentAtSec, now())) {
    throw new Error('reply refused');
  }
  const { phoneNumberId, accessToken } = deps.config;
  const send = deps.send ?? ((t: string, body: string) => new WhatsAppCloudNotifier({ phoneNumberId, accessToken, apiBase: PILOT_API_BASE }).dispatch(t, body));
  await send(to, text);
}

/** v26.0 (29.7.2026). The shared client's default, v20.0, is out of Meta's support. */
export const PILOT_API_BASE = 'https://graph.facebook.com/v26.0';

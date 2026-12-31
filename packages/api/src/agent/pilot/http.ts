/**
 * The owner trial over WhatsApp (WA-00): the webhook, framework-free. It reads,
 * it never writes a tenant row, and it only ever answers a listed phone that
 * wrote in the last 24 hours. A bridge: WA-05ʰ deletes it.
 *
 * Order, cheapest refusal first; nothing of the payload is read before the HMAC:
 *   1. configured, else 404 with no body (the route "does not exist")
 *   2. method, per-IP limit, 64 KB cap       (the web's guardPublicRequest)
 *   3. X-Hub-Signature-256 over the raw body → 401 (404 while switched off)
 *   4. off switch → 200, nothing happens
 *   5. parse → 400; status callbacks carry no message
 *   6. the trial's phone_number_id · age ≤ 24 h · sender on the list → else silence
 *   7. muted by "עצור"? · message id taken once (Postgres) · per-person limit
 *   8. after the 200: owner role and lab account re-read, answer, one send
 * Whatever is refused in 6–8 gets no reply: a stranger learns nothing.
 */
import { and, eq, memberships, restaurants, users, type Database } from '@restomatch/db';
import { parseWhatsAppWebhook, verifyMetaSignature, type InboundMessage } from '@restomatch/ingest';
import { WhatsAppCloudNotifier } from '../../notifications/whatsappCloud';
import { DEMO_EMAIL_DOMAIN_FOR_SENDING } from '../../notifications/sendWindow';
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
/** Fields the shared intake parser drops: the message type, "forwarded", and a group chat. */
function metaOf(json: unknown): Map<string, MessageMeta> {
  const out = new Map<string, MessageMeta>();
  const body = json as { entry: Array<{ changes: Array<{ value: { messages?: Array<Record<string, any>> } }> }> };
  for (const e of body.entry) {
    for (const c of e.changes) {
      for (const m of c.value.messages ?? []) {
        out.set(String(m.id), {
          type: String(m.type),
          forwarded: Boolean(m.context?.forwarded || m.context?.frequently_forwarded),
          group: Boolean(m.group_id),
        });
      }
    }
  }
  return out;
}

/** POST: a Meta delivery whose body was read under the size cap. */
export async function handlePilotWebhook(rawBody: string, signature: string | null, deps: PilotDeps): Promise<Response> {
  const { config } = deps;
  if (!verifyMetaSignature(rawBody, signature, config.appSecret)) return config.enabled ? empty(401) : pilotNotFound();
  if (!config.enabled) return empty(200);

  let messages: InboundMessage[];
  let meta: Map<string, MessageMeta>;
  try {
    const json: unknown = JSON.parse(rawBody);
    messages = parseWhatsAppWebhook(json);
    meta = metaOf(json);
  } catch {
    return empty(400);
  }

  const now = deps.now ?? (() => new Date());
  const accepted: Array<{ m: InboundMessage; b: PilotBinding; meta: MessageMeta }> = [];
  for (const m of messages.slice(0, MAX_PER_DELIVERY)) {
    const info = meta.get(m.providerMessageId);
    if (!info || info.group || info.type === 'reaction' || info.type === 'system') continue;
    if (m.phoneNumberId !== config.phoneNumberId || !insideWindow(m.sentAtSec, now())) continue;
    const b = bindingOf(config, m.sender ?? '');
    if (!b) continue;
    try {
      if ((await deps.store.muted(b)) && !isStart(m.body ?? '')) continue;
      if (!(await deps.store.claim(m.providerMessageId))) continue;
    } catch {
      // Nothing was answered: let Meta redeliver. Ids already taken above stay taken.
      console.warn('[wa.pilot] store unavailable');
      if (accepted.length === 0) return empty(503);
      break;
    }
    const person = `${b.restaurantId}:${b.userId}`;
    if (!(await deps.rateLimit(person, PILOT_MINUTE_LIMIT)).allowed || !(await deps.rateLimit(person, PILOT_DAY_LIMIT)).allowed) {
      log({ msg: shortId(m), restaurantId: b.restaurantId, outcome: 'rate_limited' });
      continue;
    }
    accepted.push({ m, b, meta: info });
  }
  if (accepted.length) {
    deps.defer(async () => {
      for (const a of accepted) await answerOne(a.m, a.b, a.meta, deps, now);
    });
  }
  return empty(200);
}

const shortId = (m: InboundMessage) => sha256Hex(m.providerMessageId).slice(0, 12);

function insideWindow(sentAtSec: number | null, at: Date): boolean {
  if (sentAtSec === null) return false;
  const age = at.getTime() / 1000 - sentAtSec;
  return age < REPLY_WINDOW_SEC && age > -MAX_FUTURE_SEC;
}

/**
 * The person behind a binding, as the database knows them NOW: still an owner
 * of that restaurant, on a lab account (the privacy pack is unsigned, so real
 * restaurants cannot be bound even by mistake).
 */
async function loadOwner(db: Database, b: PilotBinding): Promise<{ binding: AgentBinding } | { refused: string }> {
  const claimed: AgentBinding = { userId: b.userId, restaurantId: b.restaurantId, role: 'owner', restaurantName: '' };
  const rows = await runInAgentTx(db, claimed, (tx) =>
    tx
      .select({ restaurant: restaurants.name, email: users.email })
      .from(memberships)
      .innerJoin(restaurants, eq(restaurants.id, memberships.restaurantId))
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.userId, b.userId), eq(memberships.restaurantId, b.restaurantId), eq(memberships.role, 'owner')))
      .limit(1),
  );
  const row = rows[0];
  if (!row) return { refused: 'not_owner' };
  if (!row.email.toLowerCase().endsWith(`@${DEMO_EMAIL_DOMAIN_FOR_SENDING}`)) return { refused: 'not_lab' };
  return { binding: { ...claimed, restaurantName: row.restaurant } };
}

async function answerOne(m: InboundMessage, b: PilotBinding, meta: MessageMeta, deps: PilotDeps, now: () => Date): Promise<void> {
  const started = now().getTime();
  const line: Record<string, unknown> = { msg: shortId(m), restaurantId: b.restaurantId };
  try {
    await assertAgentConnection(deps.db);
    const who = await loadOwner(deps.db, b);
    if ('refused' in who) {
      log({ ...line, outcome: who.refused });
      return;
    }
    const text = await replyFor(m, b, who.binding, meta, deps, now, line);
    await sendReply(m, text, deps, now);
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
    await deps.store.setMuted(b, true);
    line.outcome = 'stop';
    return PILOT.stopped;
  }
  if (isStart(text)) {
    await deps.store.setMuted(b, false);
    line.outcome = 'start';
    return PILOT.help;
  }
  try {
    const a = await pilotAnswer(deps.db, owner, text, { now: now(), ...(deps.env ? { env: deps.env } : {}) });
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
  const to = m.sender ?? '';
  if (!deps.config.enabled || !bindingOf(deps.config, to) || !insideWindow(m.sentAtSec, now())) {
    throw new Error('reply refused');
  }
  const { phoneNumberId, accessToken } = deps.config;
  const send = deps.send ?? ((t: string, body: string) => new WhatsAppCloudNotifier({ phoneNumberId, accessToken, apiBase: PILOT_API_BASE }).dispatch(t, body));
  await send(to, text);
}

/** v26.0 (29.7.2026). The shared client's default, v20.0, is out of Meta's support. */
export const PILOT_API_BASE = 'https://graph.facebook.com/v26.0';

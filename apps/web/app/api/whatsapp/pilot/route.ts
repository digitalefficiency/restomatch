/**
 * WA-00: the owner trial over WhatsApp (read-only, listed phones, lab data).
 *
 * GET  = Meta's subscription handshake. POST = signed message events.
 * Public by design (lib/publicPaths.ts); every check lives in @restomatch/api
 * agent/pilot/http.ts and is covered by wa-pilot.attack.test.ts. Without the
 * WA_PILOT_* variables every method answers a bare 404 and touches nothing.
 * WA-05ʰ deletes this route, its publicPaths line and agent/pilot.
 */
import { after } from 'next/server';
import { handlePilotVerify, handlePilotWebhook, pgPilotStore, pilotConfig, pilotNotFound, PILOT_IP_LIMIT, PILOT_MAX_BODY_BYTES } from '@restomatch/api';
import { guardPublicRequest, publicClientIp } from '@/lib/publicGuard';
import { enforceRateLimit } from '@/lib/rateLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Answers stop at 40 s (agent/pilot/http.ts); the rest lets a slow model call end and record its cost.
export const maxDuration = 120;

export async function GET(req: Request) {
  const config = pilotConfig();
  if (!config) return pilotNotFound();
  return handlePilotVerify(req, { config, rateLimit: enforceRateLimit, clientIp: publicClientIp(req.headers) });
}

export async function POST(req: Request) {
  const config = pilotConfig();
  if (!config) return pilotNotFound();
  const g = await guardPublicRequest(req, { rateLimit: PILOT_IP_LIMIT, maxBodyBytes: PILOT_MAX_BODY_BYTES, bodyType: 'text' });
  if (!g.ok) return config.enabled ? g.response : pilotNotFound();
  // Loaded only for a configured trial: the unconfigured route opens no connection.
  const [{ db }, { authDb }] = await Promise.all([import('@/lib/db'), import('@/lib/authDb')]);
  return handlePilotWebhook(g.rawBody, req.headers.get('x-hub-signature-256'), {
    config,
    db,
    store: pgPilotStore(authDb),
    rateLimit: enforceRateLimit,
    defer: (work) => after(work),
  });
}

// Next would answer these with 405 / an Allow header, i.e. "there is something here".
export const HEAD = pilotNotFound;
export const OPTIONS = pilotNotFound;
export const PUT = pilotNotFound;
export const PATCH = pilotNotFound;
export const DELETE = pilotNotFound;

import { signMeta } from '@restomatch/ingest';
import { afterEach, describe, expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => ({ db: 0, limit: 0 }));
vi.mock('server-only', () => ({}));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: vi.fn() }));
vi.mock('@/lib/db', () => ((opened.db += 1), { db: {} }));
vi.mock('@/lib/authDb', () => ({ authDb: {} }));
vi.mock('@/lib/rateLimit', () => ({
  trustedProxyHops: () => 1,
  enforceRateLimit: async () => ((opened.limit += 1), { allowed: true, count: 1, limit: 9, remaining: 8, resetSec: 0 }),
}));
import * as route from '../route';

const URL_ = 'https://x.test/api/whatsapp/pilot';
const SECRET = 'route-test-secret-not-a-credential';
const post = (body: string, headers: Record<string, string> = {}) => route.POST(new Request(URL_, { method: 'POST', body, headers }));
function configure(enabled: string) {
  vi.stubEnv('WA_PILOT_ENABLED', enabled);
  vi.stubEnv('WA_PILOT_APP_SECRET', SECRET);
  vi.stubEnv('WA_PILOT_VERIFY_TOKEN', 'route-verify-word-0123456789');
  vi.stubEnv('WA_PILOT_ACCESS_TOKEN', 'x');
  vi.stubEnv('WA_PILOT_PHONE_NUMBER_ID', '100000000000001');
  vi.stubEnv('WA_PILOT_BINDINGS', JSON.stringify([{ phoneSha256: 'a'.repeat(64), userId: '11111111-1111-4111-8111-111111111111', restaurantId: '22222222-2222-4222-8222-222222222222' }]));
}
afterEach(() => vi.unstubAllEnvs());

describe('/api/whatsapp/pilot', () => {
  it('without variables: a bare 404 on every method, no database, no limiter', async () => {
    const all = [await route.GET(new Request(URL_)), await post('{}'), route.HEAD(), route.OPTIONS(), route.PUT(), route.PATCH(), route.DELETE()];
    for (const r of all) expect([r.status, await r.text(), r.headers.get('allow')]).toEqual([404, '', null]);
    expect(opened).toEqual({ db: 0, limit: 0 });
  });

  it('configured but switched off: strangers still see 404, also for an oversized body', async () => {
    configure('0');
    expect((await route.GET(new Request(`${URL_}?hub.mode=subscribe`))).status).toBe(404);
    expect((await post('{}')).status).toBe(404);
    expect((await post('x'.repeat(65 * 1024))).status).toBe(404);
  });

  it('on: unsigned 401, over 64 KB 413, a signed empty delivery 200', async () => {
    configure('1');
    expect((await post('{}')).status).toBe(401);
    expect((await post('x'.repeat(65 * 1024))).status).toBe(413);
    const body = '{"object":"whatsapp_business_account","entry":[]}';
    expect((await post(body, { 'x-hub-signature-256': signMeta(body, SECRET) })).status).toBe(200);
  });
});

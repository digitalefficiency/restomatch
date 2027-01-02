import { describe, expect, it } from 'vitest';
import { isPublicPath, looksLikeStaticAsset } from '../publicPaths';

describe('isPublicPath (middleware allowlist)', () => {
  it.each(['/', '/pricing', '/about', '/privacy', '/terms', '/cookies'])(
    'marketing + legal page %s is public',
    (p) => expect(isPublicPath(p)).toBe(true),
  );

  it('W3-06b: /product is public, a path under it is not', () => {
    expect(isPublicPath('/product')).toBe(true);
    expect(isPublicPath('/product/x')).toBe(false);
  });

  it.each(['/twitter-image', '/og/he.png', '/og/en.png', '/robots.txt', '/sitemap.xml', '/icon.svg'])(
    'SEO/social asset %s is public (crawlers have no session)',
    (p) => expect(isPublicPath(p)).toBe(true),
  );

  it('password reset is public, including the emailed token link', () => {
    expect(isPublicPath('/reset')).toBe(true);
    expect(isPublicPath('/reset/')).toBe(true);
  });

  it('login flow pages are public', () => {
    expect(isPublicPath('/login')).toBe(true);
    expect(isPublicPath('/login/2fa')).toBe(true);
    expect(isPublicPath('/login/check-email')).toBe(true);
  });

  it.each(['/api/auth/callback/nodemailer', '/api/trpc/leads.create', '/api/healthz', '/api/cron/worker-heartbeat', '/api/inbound/email', '/api/showcase/ocr'])(
    'per-request-authenticated API surface %s is not blocked by the page redirect',
    (p) => expect(isPublicPath(p)).toBe(true),
  );

  it.each(['/dashboard', '/dashboard/leaks', '/admin', '/admin/leads', '/scans/abc', '/set-password', '/onboarding', '/invite/accept'])(
    'protected route %s stays private',
    (p) => expect(isPublicPath(p)).toBe(false),
  );

  it('S13: exactly the two ingest webhooks are public — not a lookalike prefix, not the dashboard inbox', () => {
    expect(isPublicPath('/api/ingest/email')).toBe(true);
    expect(isPublicPath('/api/ingest/whatsapp/wa_0123456789abcdef0123456789abcdef')).toBe(true);
    expect(isPublicPath('/api/ingestion')).toBe(false);
    expect(isPublicPath('/api/ingest-admin')).toBe(false);
    expect(isPublicPath('/dashboard/inbox')).toBe(false);
  });

  it('WA-00: only the owner-trial webhook is public under /api/whatsapp', () => {
    expect(isPublicPath('/api/whatsapp/pilot')).toBe(true);
    for (const p of ['/api/whatsapp', '/api/whatsapp/agent', '/api/whatsapp/pilots']) expect(isPublicPath(p)).toBe(false);
  });

  it('the free leak check (page + its API) is public; look-alike paths are not', () => {
    for (const p of ['/leak-check', '/leak-check/result', '/leak-check/claim', '/api/leak-check/submit']) {
      expect(isPublicPath(p)).toBe(true);
    }
    expect(isPublicPath('/leak-checker')).toBe(false);
    expect(isPublicPath('/api/leak-checks')).toBe(false);
  });

  it('W3-07b: the invite join page is public; /welcome and look-alikes are not', () => {
    expect(isPublicPath('/join/abcDEF123_-xyz')).toBe(true);
    expect(isPublicPath('/joiner')).toBe(false);
    expect(isPublicPath('/welcome')).toBe(false);
  });

  it('prefix matching respects path boundaries', () => {
    expect(isPublicPath('/resetting-things')).toBe(false);
    expect(isPublicPath('/loginx')).toBe(false);
    expect(isPublicPath('/privacy-internal')).toBe(false);
  });

  it('treats a dotted last segment as a static asset, but not a dot mid-path', () => {
    expect(looksLikeStaticAsset('/favicon.ico')).toBe(true);
    expect(isPublicPath('/images/logo.svg')).toBe(true);
    expect(looksLikeStaticAsset('/scans/id.with.dots/')).toBe(false);
    expect(isPublicPath('/scans/a.b')).toBe(true); // by design: last segment has an extension-like suffix
  });

  // G-11: the four mandatory legal documents are public (no session, no redirect);
  // near-misses and traversal through them are not. Add-only: no new entry.
  it.each(['/accessibility', '/privacy', '/terms', '/cookies'])('legal document %s is public', (p) =>
    expect(isPublicPath(p)).toBe(true),
  );

  it.each(['/cookies-x', '/accessibility/../dashboard', '/accessibility/x', '/terms/admin'])(
    '%s is not public (exact match, no prefix)',
    (p) => expect(isPublicPath(p)).toBe(false),
  );
});

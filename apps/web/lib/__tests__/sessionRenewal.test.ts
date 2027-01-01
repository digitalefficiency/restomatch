import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dropSessionCookie, renewsSession, setsSession } from '../sessionRenewal';

const asked = (headers: Record<string, string>, path = '/dashboard') => renewsSession(new Headers(headers), path);

describe('which answers set the session cookie again', () => {
  it('the answer to a page navigation does', () => {
    expect(asked({ 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' })).toBe(true);
  });

  it.each([
    ['a query of the page', { 'sec-fetch-dest': 'empty' }, '/api/trpc/nav.badges'],
    ['a link prefetch or a client navigation', { 'sec-fetch-dest': 'empty', 'next-url': '/dashboard' }, '/dashboard/orders'],
    ['a server action', { 'sec-fetch-dest': 'empty', 'next-action': 'a1' }, '/dashboard'],
    ['the picture of an invoice', { 'sec-fetch-dest': 'image' }, '/scans/a1'],
    ['a document in a frame', { 'sec-fetch-dest': 'iframe' }, '/scans/a1'],
    ['a file from the API, also as a navigation', { 'sec-fetch-dest': 'document' }, '/api/export/a1'],
  ])('%s does not', (_, headers, path) => expect(asked(headers, path)).toBe(false));

  it('a browser that does not say what it asks for keeps its cookie renewed, but for the client router', () => {
    expect(asked({})).toBe(true);
    expect(asked({ 'next-url': '/dashboard' })).toBe(false);
    expect(asked({ rsc: '1' })).toBe(false);
  });
});

describe('taking the session cookie off an answer', () => {
  it('knows it by both names, whole and in chunks, and nothing else', () => {
    for (const name of ['authjs.session-token', '__Secure-authjs.session-token', 'authjs.session-token.0', '__Secure-authjs.session-token.12']) {
      expect(setsSession(`${name}=a=b; Path=/; HttpOnly`), name).toBe(true);
    }
    for (const name of ['authjs.csrf-token', 'rm_so', 'rm_locale', 'authjs.session-token.x', 'authjs.session-tokens', 'my.authjs.session-token']) {
      expect(setsSession(`${name}=authjs.session-token=1; Path=/`), name).toBe(false);
    }
  });

  it('keeps every other cookie, in its order', () => {
    const headers = new Headers({ 'x-other': '1' });
    for (const line of ['rm_locale=en; Path=/', 'authjs.session-token.0=a; Path=/', 'authjs.session-token.1=b; Path=/', 'rm_so=5; Path=/; Expires=Fri, 01 Jan 2027 00:00:00 GMT']) {
      headers.append('set-cookie', line);
    }
    dropSessionCookie(headers);
    expect(headers.getSetCookie()).toEqual(['rm_locale=en; Path=/', 'rm_so=5; Path=/; Expires=Fri, 01 Jan 2027 00:00:00 GMT']);
    expect(headers.get('x-other')).toBe('1');
  });

  it('the middleware does it to every answer that is not to a navigation (it cannot be imported here)', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'middleware.ts'), 'utf8');
    expect(src).toMatch(/export default async function middleware\(/);
    expect(src).toMatch(/!renewsSession\(req\.headers, req\.nextUrl\.pathname\)\) dropSessionCookie\(res\.headers\)/);
  });

  it('neither does the answer to "who is signed in" (Auth.js cannot be imported here)', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'app', 'api', 'auth', '[...nextauth]', 'route.ts'), 'utf8');
    expect(src).toMatch(/=== '\/api\/auth\/session'\) dropSessionCookie\(res\.headers\)/);
  });
});

import type { NextRequest } from 'next/server';
import { handlers } from '@/auth';
import { dropSessionCookie } from '@/lib/sessionRenewal';

export const { POST } = handlers;

/**
 * Reading who is signed in sets nothing. Auth.js sends the session cookie with that answer too, from the token the
 * request carried: the sign-in screen asks it, and an answer that came after the sign-in ended the new session.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const res = await handlers.GET(req);
  if (req.nextUrl.pathname === '/api/auth/session') dropSessionCookie(res.headers);
  return res;
}

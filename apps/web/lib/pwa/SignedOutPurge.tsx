'use client';

import { useEffect } from 'react';
import { purgeSnapshotIfSignedOut } from './fieldSnapshot';

/**
 * Mounted only on the signed-out sign-in screen. A session that lapsed or was
 * revoked server-side never ran our sign-out, so its receiving snapshot and
 * login stamp are dropped here and the offline worker then serves nobody's
 * board. The render alone is not trusted (the router can replay a cached
 * signed-out page while the person is signed in again elsewhere): it asks
 * the server for the session first and purges only when there is none.
 * Renders nothing.
 */
export function SignedOutPurge() {
  useEffect(() => {
    // The screen may leave (a sign-in) before the answer: never purge after that.
    const ctrl = new AbortController();
    void purgeSnapshotIfSignedOut(undefined, ctrl.signal);
    return () => ctrl.abort();
  }, []);
  return null;
}

'use client';

import { useEffect } from 'react';
import { purgeSignedOutSnapshot } from './fieldSnapshot';

/**
 * Mounted only on the signed-out sign-in screen (the server found no session).
 * A session that lapsed or was revoked server-side never ran our sign-out, so
 * its receiving snapshot and login stamp are dropped here: the offline worker
 * then serves nobody's board. Renders nothing; nothing goes to the network.
 */
export function SignedOutPurge() {
  useEffect(() => {
    void purgeSignedOutSnapshot();
  }, []);
  return null;
}

'use client';

import { useEffect } from 'react';

/** The page streams in after its skeleton, so a link to a part of it (`#prices`) is followed once the part is there. */
export function HashScroll({ id }: { id: string }) {
  useEffect(() => {
    if (window.location.hash === `#${id}`) document.getElementById(id)?.scrollIntoView();
  }, [id]);
  return null;
}

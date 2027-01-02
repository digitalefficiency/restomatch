'use client';

import { useMemo, useRef } from 'react';

/**
 * What a press asks for: the rear camera, a file or a PDF, or a photo the way this device takes one
 * (the camera on a phone or a tablet, the file dialog, PDF included, on a desk).
 */
export type PickKind = 'camera' | 'file' | 'photo';

export interface ScanInput {
  /** The hidden input. It has to be on the page BEFORE the press: an iPhone opens the camera only from inside the tap. */
  element: React.ReactElement;
  pick: (kind: PickKind) => void;
}

/** Two presses this close are one double tap: one camera, never two. */
export const DOUBLE_TAP_MS = 700;

/**
 * The one file input of a photo step. Its resting state is the rear camera
 * (`accept="image/*" capture="environment"`); a file or a PDF lifts the capture hint and widens
 * `accept` for that one pick. The demo's photo step has its own; the live flow keeps one from the
 * count through the photo step to the closing screen, so that the first press opens the camera.
 */
export function useScanInput(onFile: (file: File) => void): ScanInput {
  const ref = useRef<HTMLInputElement>(null);
  const latest = useRef(onFile);
  latest.current = onFile;
  const pressedAt = useRef(0);
  return useMemo<ScanInput>(() => {
    const restoreCamera = (input: HTMLInputElement) => {
      input.setAttribute('capture', 'environment');
      input.accept = 'image/*';
    };
    return {
      pick(kind) {
        const input = ref.current;
        const now = Date.now();
        if (!input || now - pressedAt.current < DOUBLE_TAP_MS) return;
        pressedAt.current = now;
        if (kind === 'file' || (kind === 'photo' && atADesk())) {
          input.removeAttribute('capture');
          input.accept = 'image/*,application/pdf';
        } else restoreCamera(input);
        input.click();
      },
      element: (
        <input
          ref={ref}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          data-testid="scan-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = ''; // picking the same photo again still fires
            restoreCamera(e.target);
            pressedAt.current = 0;
            if (file) latest.current(file);
          }}
        />
      ),
    };
  }, []);
}

/** A mouse and no finger. Asked at the press, never while drawing: the page is the same on every device. */
function atADesk(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

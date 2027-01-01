'use client';

import { useSharedDeferred } from '../../recovery/deferred';
import type { SentLetterNotice } from '../../recovery/handoff';
import { LetterNotices, LetterSendScope, useLetterSend } from '../../recovery/letter-send';
import { LetterActions } from './letter-actions';
import { LetterDocument } from './letter-document';
import type { LetterView } from './letter-view';

/** The page's letters, one sheet under the other. The first one not marked yet has the filled button. */
export function LetterList({
  letters,
  promptLetterhead,
  sentLetters,
  canAddPhone,
}: {
  letters: LetterView[];
  promptLetterhead: boolean;
  sentLetters: SentLetterNotice[];
  canAddPhone: boolean;
}) {
  const sends = useLetterSend(sentLetters, { canAddPhone });
  const deferred = useSharedDeferred();
  const next = letters.find((l) => l.claimIds.length > 0 && !sends.isUsed(l.handoff?.letterId) && !l.claimIds.every((id) => deferred.pendingTo(id) === 'letter_sent'));
  return (
    <LetterSendScope value={sends}>
      <div className="space-y-4">
        <LetterNotices className="sticky top-[calc(var(--rm-header-h,0px)+0.5rem)] z-20" />
        {letters.map((letter, i) => {
          const scope = `claim-letter-${i}`;
          return (
            <LetterDocument
              key={letter.key}
              letter={letter}
              scope={scope}
              promptLetterhead={promptLetterhead}
              actions={<LetterActions letter={letter} scope={scope} filled={letter.key === next?.key} />}
            />
          );
        })}
      </div>
    </LetterSendScope>
  );
}

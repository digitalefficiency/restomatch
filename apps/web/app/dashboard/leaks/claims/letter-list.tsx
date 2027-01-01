'use client';

import { useSharedDeferred } from '../../recovery/deferred';
import { LetterActions } from './letter-actions';
import { LetterDocument } from './letter-document';
import type { LetterView } from './letter-view';

/** The page's letters, one sheet under the other. The first one not marked yet has the filled button. */
export function LetterList({ letters, promptLetterhead }: { letters: LetterView[]; promptLetterhead: boolean }) {
  const deferred = useSharedDeferred();
  const next = letters.find((l) => l.claimIds.length > 0 && !l.claimIds.every((id) => deferred.pendingTo(id) === 'letter_sent'));
  return (
    <div className="space-y-4">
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
  );
}

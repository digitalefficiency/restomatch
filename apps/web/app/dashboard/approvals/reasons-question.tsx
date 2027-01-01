'use client';

import { useId, useState } from 'react';
import { useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { Button } from '@/lib/components/Button';
import { Textarea } from '@/lib/components/Input';
import type { DeskMode, How, ReasonsDraft } from './desk-types';
import type { WaiveReason } from './vocab';

/** Two literal class maps (§4.0): the landing ('single') takes the narrow values unprefixed. */
const CHIP: Record<DeskMode, string> = {
  desk: 'inline-flex min-h-8 items-center rounded-pill border border-line-strong bg-surface px-3 text-body-sm text-fg transition-colors duration-micro ease-standard hover:bg-surface-hover max-xl:min-h-11 max-xl:px-3.5',
  single:
    'inline-flex min-h-11 items-center rounded-pill border border-line-strong bg-surface px-3.5 text-body-sm text-fg transition-colors duration-micro ease-standard hover:bg-surface-hover',
};
/** "חזרה" (Button merges with cnMerge: the size override is safe). */
const BACK: Record<DeskMode, string> = {
  desk: 'ms-auto max-xl:order-last max-xl:min-h-11 max-xl:[&_[data-kbd]]:hidden',
  single: 'order-last ms-auto min-h-11 [&_[data-kbd]]:hidden',
};
/** The "אחר" buttons: 44 px on a phone and on the landing. */
const OTHER_BTN: Record<DeskMode, string> = {
  desk: 'max-xl:min-h-11',
  single: 'min-h-11',
};

/** pointer click (detail ≥ 1) · keyboard-activated button (detail 0). */
const howOf = (e: React.MouseEvent): How => (e.detail === 0 ? 'keyboard' : 'pointer');

export interface ReasonsQuestionProps {
  /** What paying costs, with its amount and its basis. */
  cost: React.ReactNode;
  codes: readonly WaiveReason[];
  mode: DeskMode;
  onPick: (code: WaiveReason, reason: string, how: How) => void;
  onBack: () => void;
  draft?: ReasonsDraft;
  onDraft?: (draft: ReasonsDraft) => void;
  /** The element ids start with it: another than the desk's where both can be on one page. */
  id?: string;
}

/** "למה לשלם כפי שחויב?": the cost, the reasons as buttons, "אחר" with its text, and "חזרה". It focuses nothing on mount. */
export function ReasonsQuestion({ cost, codes, mode, onPick, onBack, draft, onDraft, id = 'desk-reasons' }: ReasonsQuestionProps) {
  const t = useT(approvals);
  const [ownOpen, setOwnOpen] = useState(false);
  const [ownText, setOwnText] = useState('');
  const held = draft != null && onDraft != null ? { draft, onDraft } : null;
  const otherOpen = held ? held.draft.otherOpen : ownOpen;
  const text = held ? held.draft.text : ownText;
  const toggleOther = () => (held ? held.onDraft({ otherOpen: !otherOpen, text }) : setOwnOpen((o) => !o));
  const setText = (value: string) => (held ? held.onDraft({ otherOpen, text: value }) : setOwnText(value));
  const otherId = useId();

  return (
    <div
      id={id}
      role="group"
      aria-labelledby={`${id}-cost ${id}-q`}
      data-testid="waive-reasons"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onBack();
        }
      }}
      className="flex w-full flex-wrap items-center gap-2"
    >
      <p id={`${id}-cost`} data-testid="desk-cost-line" className="w-full text-body-sm text-fg-secondary">
        {cost}
      </p>
      <p id={`${id}-q`} className="me-auto text-body-sm font-medium text-fg">
        {t('reasons.title')}
      </p>
      <div className="flex w-full flex-wrap gap-2">
        {codes.map((code) => (
          <button
            type="button"
            data-reason-chip=""
            key={code}
            aria-pressed={code === 'other' ? otherOpen : undefined}
            className={CHIP[mode]}
            onClick={(e) => {
              if (code === 'other') toggleOther();
              else if (e.detail <= 1) onPick(code, t(`reasons.${code}`), howOf(e));
            }}
          >
            {t(`reasons.${code}`)}
          </button>
        ))}
        <Button
          variant="ghost"
          size="sm"
          kbd="Esc"
          aria-keyshortcuts="Escape"
          data-testid="reasons-back"
          className={BACK[mode]}
          onClick={onBack}
        >
          {t('desk.actions.back')}
        </Button>
      </div>
      {otherOpen ? (
        <div className="w-full space-y-2">
          <label htmlFor={otherId} className="block text-body-sm font-medium text-fg">
            {t('reasons.otherLabel')}
          </label>
          <Textarea id={otherId} autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={2} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="md" className={OTHER_BTN[mode]} onClick={onBack}>
              {t('reasons.cancel')}
            </Button>
            <Button
              variant="secondary"
              size="md"
              disabled={!text.trim()}
              className={OTHER_BTN[mode]}
              onClick={(e) => {
                if (e.detail <= 1) onPick('other', text.trim(), howOf(e));
              }}
            >
              {t('reasons.otherConfirm')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
